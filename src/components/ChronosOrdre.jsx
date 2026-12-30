import { useState } from "react";
import { dureeAffichee, peutPointerAutrui } from "../chronos.js";
import { chronoDepasseSeuil } from "../tempsOuvre.js";
import { peutModifierOrdre } from "../techniciensOrdre.js";

const heure = d => new Date(d).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/** Dernier résultat et panne de lecture : restent en haut de la fiche, quel que soit l'onglet ou le défilement. */
export function AvisChrono({ message, panne, onFermer }) {
  if (!message && !panne) return null;
  return <div className="chr-avis">
    {panne && <p role="alert" className="chr-erreur">{panne}</p>}
    {message && <p role={message.erreur ? "alert" : "status"} className={message.erreur ? "chr-erreur" : "chr-ok"}>{message.texte}</p>}
    {message && <button type="button" className="mag-second" onClick={onFermer}>Fermer</button>}
  </div>;
}

// Chronomètres en marche sur un OR ouvert. secondes : durée ouvrée de chacun, dans le même ordre.
export default function ChronosOrdre({ chronos, secondes, chargement, panne, envoi, role, personnes, onDemarrer, onArreter }) {
  const [choix, setChoix] = useState("");
  const aMoi = chronos.some(c => c.a_moi);

  return (
    <section className="chr" aria-label="Chronomètres en marche">
      <h3>Chronomètres en marche{chronos.length > 0 && ` (${chronos.length})`}</h3>
      {chronos.length === 0 && !panne && <p className="chr-vide">{chargement ? "Chargement…" : "Personne ne pointe sur cet ordre."}</p>}
      <ul>
        {chronos.map((c, i) => (
          <li key={c.id} className={c.a_moi ? "chr-moi" : undefined}>
            <div><b>{c.nom || "Sans nom"}{c.a_moi && " (vous)"}</b>{c.demarre_le && <small>Départ : {heure(c.demarre_le)}</small>}</div>
            <span className="chr-duree">{dureeAffichee(secondes[i] ?? 0)}</span>
            {c.arretable && <button type="button" className={c.a_moi ? "mag-fort" : "mag-second"} disabled={envoi} onClick={() => onArreter(c)} aria-label={`Arrêter le chronomètre de ${c.nom || "sans nom"}`}>Arrêter</button>}
            {c.demarre_le && chronoDepasseSeuil(c.demarre_le) && <p className="chr-oubli">En marche depuis plus de 8 h ouvrées : oubli probable.</p>}
          </li>
        ))}
      </ul>
      {peutModifierOrdre(role) && !aMoi && !chargement && (
        <button type="button" className="mag-fort chr-lancer" disabled={envoi} onClick={() => onDemarrer(null)}>{envoi ? "Enregistrement…" : "Lancer mon chronomètre"}</button>
      )}
      {peutPointerAutrui(role) && (
        <form onSubmit={async e => { e.preventDefault(); if (choix) { await onDemarrer(Number(choix)); setChoix(""); } }}>
          <label htmlFor="chr-personne">Lancer pour une autre personne</label>
          <select id="chr-personne" value={choix} onChange={e => setChoix(e.target.value)} disabled={envoi}>
            <option value="">Choisir un nom</option>
            {personnes.map(p => <option key={p.id} value={p.id}>{p.nom}{p.homonyme && ` (homonyme, compte ${p.id})`}</option>)}
          </select>
          <button type="submit" className="mag-second" disabled={envoi || !choix}>Lancer</button>
        </form>
      )}
      <p className="chr-note">Durées en heures ouvrées : pause de midi, soirs et week-ends exclus.</p>
    </section>
  );
}
