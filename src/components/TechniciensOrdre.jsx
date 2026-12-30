import { useEffect, useRef, useState } from "react";
import { homonymes } from "../chronos.js";
import { avancerTechniciens, choisirTechnicien, cleNom, nomsTechniciens, peutModifierOrdre, placeLibre, PLACES_TECHNICIEN as PLACES } from "../techniciensOrdre.js";

// Techniciens en haut de la fiche OR. Les noms affichés viennent de « ordre », que seul le serveur fait changer.
// onUpdate renvoie true quand la base a accepté la modification. listeSeule : jamais de nom tapé (tablette).
export default function TechniciensOrdre({ ordre, comptes, ordres, role, onUpdate, erreurNoms, listeSeule = false }) {
  const [champ, setChamp] = useState(null);
  const [saisie, setSaisie] = useState("");
  const [refus, setRefus] = useState("");
  const [fait, setFait] = useState("");
  const [enCours, setEnCours] = useState(false);
  const envoi = useRef(false);
  const liste = useRef(null);

  useEffect(() => { if (champ) liste.current?.focus(); }, [champ]);

  if (!peutModifierOrdre(role)) return null;

  const libre = placeLibre(ordre);
  const noms = champ ? nomsTechniciens(comptes, ordres) : [];
  const estHomonyme = homonymes(comptes);
  const saisieLibre = !listeSeule && comptes.length <= 1;

  const ouvrir = cible => { setChamp(cible); setSaisie(""); setRefus(""); setFait(""); };

  const enregistrer = async (cible, nom, message) => {
    if (envoi.current) return;
    envoi.current = true;
    setEnCours(true); setRefus(""); setFait("");
    try {
      if (await onUpdate(avancerTechniciens({ ...ordre, [cible]: nom })) === true) { setChamp(null); setFait(message); }
      else setRefus("Changement non enregistré.");
    } finally {
      envoi.current = false;
      setEnCours(false);
    }
  };

  const choisir = nom => {
    const choix = choisirTechnicien(ordre, champ, nom);
    if (choix.refus) { setRefus(choix.refus); return; }
    enregistrer(champ, choix.nom, `${choix.nom} est enregistré sur l'ordre.`);
  };

  return (
    <section className="tech-or" aria-label="Techniciens de l'ordre">
      {PLACES.filter(([c]) => cleNom(ordre[c])).map(([c, libelle]) => (
        <div className="tech-or-ligne" key={c}>
          <p><span>{libelle}</span><b>{ordre[c]}</b></p>
          <button type="button" className="mag-second" disabled={enCours} onClick={() => ouvrir(c)} aria-label={`Changer ${ordre[c]}`}>Changer</button>
          <button type="button" className="mag-second" disabled={enCours} onClick={() => enregistrer(c, "", `${ordre[c]} est retiré de l'ordre.`)} aria-label={`Retirer ${ordre[c]}`}>Retirer</button>
        </div>
      ))}
      {libre && champ !== libre && (
        <button type="button" className={libre === "technicien3" ? "mag-second tech-or-facultatif" : "mag-fort"} disabled={enCours} onClick={() => ouvrir(libre)}>{libre === "technicien3" ? "Ajouter un 3e technicien (facultatif)" : "Ajouter un technicien"}</button>
      )}
      {champ && (
        <div className="tech-or-choix" role="group" aria-label="Choisir un technicien" tabIndex={-1} ref={liste}
          onKeyDown={e => { if (e.key === "Escape") setChamp(null); }}>
          <p>{cleNom(ordre[champ]) ? `Qui remplace ${ordre[champ]} ?` : "Touchez un nom"}</p>
          {erreurNoms && <p className="tech-or-refus" role="alert">{erreurNoms}</p>}
          {noms.length > 0 && <ul>
            {noms.map(nom => {
              const pris = PLACES.some(([c]) => cleNom(ordre[c]) === cleNom(nom));
              return <li key={nom}><button type="button" disabled={enCours || pris} onClick={() => choisir(nom)}>
                {nom}{pris && <small>Déjà sur l'ordre</small>}{estHomonyme(nom) && <small>Homonyme : plusieurs comptes portent ce nom</small>}
              </button></li>;
            })}
          </ul>}
          {saisieLibre && <form onSubmit={e => { e.preventDefault(); choisir(saisie); }}>
            <label htmlFor="tech-or-nom">Autre nom</label>
            <input id="tech-or-nom" value={saisie} onChange={e => setSaisie(e.target.value)} autoComplete="off" disabled={enCours}/>
            <button type="submit" className="mag-second" disabled={enCours}>Valider</button>
          </form>}
          <button type="button" className="mag-second" disabled={enCours} onClick={() => setChamp(null)}>Annuler</button>
        </div>
      )}
      {refus && <p className="tech-or-refus" role="alert">{refus}</p>}
      <p className="tech-or-fait" role="status">{enCours ? "Enregistrement…" : fait}</p>
    </section>
  );
}
