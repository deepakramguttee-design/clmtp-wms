import { useEffect } from "react"
import { TOUS, filtresOrdres } from "../listeOrdres.js"
import CarteOrdre from "./CarteOrdre.jsx"
import OngletsSites from "./OngletsSites.jsx"

const RANG_MAX = 8 // au-delà, les jauges s'animent ensemble

/**
 * Liste des OR sur téléphone. ordres : tous les OR du site ; affiches : ceux qui passent la recherche et le filtre.
 * nomAutreSite(ordre) : nom du site si l'OR n'est pas du site affiché, sinon "" (OR à lire seulement).
 * onglets, onglet, onOnglet : choix du site, absents sur la tablette d'atelier.
 * onPdf, onExcel : absents sur la tablette d'atelier.
 * chronoOublie(ordre) : vrai si un chrono tourne depuis trop longtemps. onSupprimer : null si le compte n'en a pas le droit.
 */
export default function ListeOrdres({ ordres, onglets, onglet = TOUS, onOnglet, affiches, statuts, filtre, onFiltre, recherche, onRecherche, chronoOublie, enLecture, onOuvrir, onNouvelOr, onPdf, onExcel, onSupprimer, nomAutreSite = () => "" }) {
  // La zone de page garde le défilement de l'écran précédent (accueil) : la liste s'ouvre en haut.
  useEffect(() => { document.getElementById("main-scroll")?.scrollTo(0, 0) }, [])
  const alertes = o => [nomAutreSite(o), o.priorite === "urgente" && "Urgent", chronoOublie(o) && "Chrono oublié ?"].filter(Boolean)
  const toutAfficher = () => { onRecherche(""); onFiltre(TOUS) }
  return (
    <div className="tel">
      <div className="tel-hero ors-hero">
        <h1>Ordres de réparation</h1>
        <button type="button" className="mag-fort" onClick={onNouvelOr}>Nouvel OR</button>
        <input type="search" aria-label="Rechercher un OR" placeholder="Numéro, engin, technicien" value={recherche} onChange={e => onRecherche(e.target.value)}/>
      </div>
      {onglets && <OngletsSites onglets={onglets} choisi={onglet} onChoisir={onOnglet}/>}
      <div className="ors-filtres" role="group" aria-label="Filtrer par état">
        {filtresOrdres(ordres, statuts).map(f => (
          <button key={f.id} type="button" aria-pressed={filtre === f.id} onClick={() => onFiltre(f.id)}>{f.label} <b>{f.nombre}</b></button>
        ))}
      </div>
      {affiches.length > 0 && <ul>
        {affiches.map((o, i) => (
          <li key={o.id} className="ors-ligne">
            <CarteOrdre ordre={o} rang={Math.min(i, RANG_MAX)} statut={statuts[o.statut]?.label ?? o.statut} alertes={alertes(o)} onOuvrir={onOuvrir}/>
            {onSupprimer && !enLecture(o) && <button type="button" className="ors-supprimer" aria-label={`Supprimer ${o.numero}`} onClick={() => onSupprimer(o)}>🗑</button>}
          </li>
        ))}
      </ul>}
      {ordres.length === 0 && <p className="tel-vide">{onglet === TOUS ? "Aucun ordre de réparation. Le bouton « Nouvel OR » crée le premier." : `Aucun OR à ${onglets.find(o => o.id === onglet).label}.`}</p>}
      {ordres.length > 0 && affiches.length === 0 && <div className="tel-vide" role="status">
        <p>Aucun OR ne correspond à votre recherche.</p>
        <button type="button" className="mag-second tel-tout" onClick={toutAfficher}>Afficher tous les OR</button>
      </div>}
      {affiches.length > 0 && onPdf && <p className="ors-export">Exporter cette liste
        <button type="button" onClick={onPdf}>PDF</button><button type="button" onClick={onExcel}>Excel</button>
      </p>}
    </div>
  )
}
