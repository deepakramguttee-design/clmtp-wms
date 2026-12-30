import { formatDecimal } from "../montants.js"
import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "../supabase.js";
import { arreterChrono, chronosOrdre, corrigerHeures, demarrerChrono, saisirHeures, supprimerHeures } from "../db.js";
import { texteEchec } from "../heures.js";

const RELECTURE_MS = 30000; // un collègue peut lancer ou arrêter le sien depuis un autre appareil
const PERIMEE = "Relecture impossible : l'affichage n'est peut-être plus à jour.";

// Chronomètres en marche et historique d'un OR. L'écran ne montre que ce que la base renvoie.
export function useChronosOrdre(ordreId, orClos) {
  const [chronos, setChronos] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [chargement, setChargement] = useState(true);
  const [envoi, setEnvoi] = useState(false);
  const [message, setMessage] = useState(null); // { texte, erreur }
  const [panneLecture, setPanneLecture] = useState("");
  const verrou = useRef(false);
  const lecture = useRef(0);

  // Renvoie les chronomètres relus, ou null si la lecture a échoué ou a été dépassée par une plus récente.
  const relire = useCallback(async () => {
    const numero = ++lecture.current;
    try {
      const [actifs, histo] = await Promise.all([
        chronosOrdre(ordreId),
        supabase.from("or_temps_passe").select("*").eq("or_id", String(ordreId)).order("created_at", { ascending: false }),
      ]);
      if (histo.error) throw histo.error;
      if (numero === lecture.current) { setChronos(actifs); setSessions(histo.data || []); setPanneLecture(""); }
      return actifs;
    } catch (e) {
      console.error("[chrono] lecture :", e);
      if (numero === lecture.current) setPanneLecture(`${PERIMEE} ${e.message || ""}`.trim());
      return null;
    } finally {
      if (numero === lecture.current) setChargement(false);
    }
  }, [ordreId]);

  // La base arrête elle-même les chronomètres d'un OR clos : on relit à chaque changement.
  useEffect(() => {
    relire();
    if (orClos) return undefined;
    const minuterie = setInterval(() => { if (!document.hidden && !verrou.current) relire(); }, RELECTURE_MS);
    return () => clearInterval(minuterie);
  }, [relire, orClos]);

  // Une action à la fois ; action() renvoie le message à afficher ou lève une erreur.
  const executer = async action => {
    if (verrou.current) return;
    verrou.current = true;
    setEnvoi(true); setMessage(null);
    try {
      setMessage(await action());
    } catch (e) {
      setMessage({ texte: e.message || "Opération non enregistrée.", erreur: true });
      await relire();
    } finally {
      verrou.current = false;
      setEnvoi(false);
    }
  };

  const demarrer = personneId => executer(async () => {
    const { resultat: { chrono, deja_en_cours: deja }, reprise } = await demarrerChrono(ordreId, personneId);
    const actifs = await relire();
    // Réponse d'un envoi ancien : ce chronomètre a pu être arrêté depuis.
    if (reprise && actifs && !actifs.some(c => c.id === chrono.id))
      return { texte: `Le chronomètre de ${chrono.nom} avait déjà été lancé puis arrêté. Recommencez pour en lancer un nouveau.`, erreur: true };
    return { texte: deja ? `Le chronomètre de ${chrono.nom} tournait déjà.` : `Le chronomètre de ${chrono.nom} est lancé.` };
  });

  const arreter = cibles => executer(async () => {
    const faits = [], echecs = [];
    for (const c of cibles) {
      try { faits.push((await arreterChrono(c.id)).resultat.chrono); }
      catch (e) { echecs.push(`${c.nom} : ${e.message}`); }
    }
    await relire();
    const texte = faits.map(c => `Chronomètre de ${c.nom} arrêté : ${formatDecimal(Number(c.duree_heures), 2)} h.`);
    return { texte: [...texte, ...echecs].join(" "), erreur: echecs.length > 0 };
  });

  // OR mis en attente : relit d'abord, puis arrête ce que ce compte a le droit d'arrêter.
  const mettreEnPause = async () => {
    const actifs = await relire();
    if (!actifs) { setMessage({ texte: "Chronomètres non arrêtés : la base ne répond pas.", erreur: true }); return; }
    const cibles = actifs.filter(c => c.arretable), restants = actifs.filter(c => !c.arretable).map(c => c.nom);
    if (cibles.length) await arreter(cibles);
    if (restants.length) setMessage(m => ({ texte: [m?.texte, `Tourne encore : ${restants.join(", ")}.`].filter(Boolean).join(" "), erreur: true }));
  };

  // Heures : renvoie true seulement si la base a confirmé ; sinon le formulaire garde la saisie.
  const changerHeures = async (envoyer, fait) => {
    let reussi = false;
    await executer(async () => {
      const { reprise } = await envoyer().catch(e => { throw new Error(texteEchec(e)); });
      reussi = true;
      await relire();
      return { texte: reprise ? `${fait} Un envoi précédent était resté sans réponse : l'opération n'est comptée qu'une fois.` : fait };
    });
    return reussi;
  };
  const saisirTemps = heures => changerHeures(() => saisirHeures(ordreId, heures), "Temps enregistré.");
  const corrigerTemps = (id, correction) => changerHeures(() => corrigerHeures(id, correction), "Temps corrigé.");
  const supprimerSession = id => changerHeures(() => supprimerHeures(id), "Temps supprimé.");

  return { chronos, sessions, chargement, envoi, message, setMessage, panneLecture, relire, demarrer, arreter, mettreEnPause, saisirTemps, corrigerTemps, supprimerSession };
}
