import { useMemo, useState } from "react"
import { piecesSorties } from "../accueilAtelier.js"
import { TOUS, filtresOrdres } from "../listeOrdres.js"
import { affinerOrdres, enginsRepares, ordresParMois } from "../statsOrdres.js"
import { texteEquipe } from "../techniciensOrdre.js"
import GrapheMois from "./GrapheMois.jsx"
import OngletsSites from "./OngletsSites.jsx"

const PAR_PAGE = 40
const ENGINS_MONTRES = 8

function LigneOrdre({ ordre, statut, site, chrono, onOuvrir, onSupprimer }) {
  const pieces = piecesSorties(ordre), equipe = texteEquipe(ordre)
  return (
    <li className="por-ligne">
      <button type="button" className="por-ouvrir" onClick={() => onOuvrir(ordre)}>
        <span className="por-num"><b>{ordre.numero}</b><span>{new Date(ordre.dateOuverture).toLocaleDateString("fr-FR")}</span></span>
        <span className="por-engin">
          <b>{[ordre.machine, ordre.immat].filter(Boolean).join(", ") || "Engin non renseigné"}</b>
          <span className="por-travaux">{ordre.description || ordre.typePanne || "Travaux non décrits"}</span>
        </span>
        <span className="por-equipe">{equipe || "Sans mécanicien"}{site && <span>{site}</span>}</span>
        <span className="por-etat">
          <span className={`por-statut ${ordre.statut}`}>{statut}</span>
          {ordre.priorite === "urgente" && <span className="por-alerte">Urgent</span>}
          {chrono && <span className="por-alerte">Chrono oublié ?</span>}
          {pieces && <span className="por-pieces">{pieces.sorties} pièce{pieces.sorties > 1 ? "s" : ""} sur {pieces.total}</span>}
        </span>
      </button>
      {onSupprimer && <button type="button" className="por-supprimer" aria-label={`Supprimer ${ordre.numero}`} onClick={() => onSupprimer(ordre)}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>
      </button>}
    </li>
  )
}

/**
 * OR sur ordinateur et tablette. ordres : ceux de l'onglet ; onglets, onglet, onOnglet : choix du site ; affiches : ceux qui passent tous les filtres.
 * affinage : { mois, engin }. nomAutreSite(ordre) : "" si l'OR est du site affiché. onSupprimer : null sans le droit.
 */
export default function PageOrdres({ ordres, onglets, onglet, onOnglet, affiches, statuts, filtre, onFiltre, recherche, onRecherche, affinage, onAffinage, chronoOublie, nomAutreSite, enLecture, onOuvrir, onNouvelOr, onPdf, onExcel, onSupprimer }) {
  const filtres = [filtre, recherche, affinage.mois, affinage.engin].join("|"), cle = `${onglet}|${filtres}`
  const [suite, setSuite] = useState({ cle, pages: 1 })
  const montres = PAR_PAGE * (suite.cle === cle ? suite.pages : 1)
  const mois = useMemo(() => ordresParMois(affinerOrdres(ordres, { engin: affinage.engin })), [ordres, affinage.engin])
  const engins = useMemo(() => enginsRepares(affinerOrdres(ordres, { mois: affinage.mois }), ENGINS_MONTRES), [ordres, affinage.mois])
  const maxi = engins[0]?.nombre ?? 1
  const moisChoisi = mois.find(m => m.cle === affinage.mois)?.long
  const filtree = filtres !== [TOUS, "", "", ""].join("|")
  const site = onglet === TOUS ? null : onglets.find(o => o.id === onglet).label
  const toutAfficher = () => { onFiltre(TOUS); onRecherche(""); onAffinage({ mois: "", engin: "" }) }
  return (
    <div className="mag-accueil por">
      <header className="mag-hero por-hero">
        <div>
          <h1>Ordres de réparation</h1>
          <p>{ordres.length.toLocaleString("fr-FR")} OR {site ? `à ${site}` : "sur les 3 sites"}</p>
          <div className="mag-ligne">
            <input type="search" aria-label="Rechercher un OR" placeholder="Numéro, engin, mécanicien" value={recherche} onChange={e => onRecherche(e.target.value)}/>
            <button type="button" className="mag-fort" onClick={onNouvelOr}>Nouvel OR</button>
          </div>
        </div>
        <div className="por-mois"><GrapheMois mois={mois} choisi={affinage.mois} onMois={m => onAffinage({ ...affinage, mois: m })}/></div>
      </header>
      <div className="mag-corps por-corps">
        <section className="mag-bloc" aria-label="Liste des OR">
          <OngletsSites onglets={onglets} choisi={onglet} onChoisir={onOnglet}/>
          <div className="por-filtres" role="group" aria-label="Filtrer par état">
            {filtresOrdres(ordres, statuts).filter(f => f.id === TOUS || f.nombre > 0 || f.id === filtre).map(f => (
              <button key={f.id} type="button" aria-pressed={filtre === f.id} onClick={() => onFiltre(f.id)}>{f.label} <b>{f.nombre}</b></button>))}
          </div>
          <p className="por-resume" role="status">
            {affiches.length.toLocaleString("fr-FR")} OR{moisChoisi && `, ${moisChoisi}`}{affinage.engin && `, engin ${affinage.engin}`}
            {filtree && <button type="button" onClick={toutAfficher}>Tout afficher</button>}
          </p>
          {affiches.length === 0 && <p className="mag-vide">{ordres.length ? "Aucun OR ne correspond à ces filtres." : site ? `Aucun OR à ${site}.` : "Aucun ordre de réparation. Le bouton « Nouvel OR » crée le premier."}</p>}
          <ul>{affiches.slice(0, montres).map(o => {
            const autreSite = nomAutreSite(o)
            return <LigneOrdre key={o.id} ordre={o} statut={statuts[o.statut]?.label ?? o.statut} site={autreSite} chrono={chronoOublie(o)} onOuvrir={onOuvrir} onSupprimer={enLecture(o) ? null : onSupprimer}/>
          })}</ul>
          {affiches.length > montres && <button type="button" className="mag-second mag-tout" onClick={() => setSuite({ cle, pages: montres / PAR_PAGE + 1 })}>Afficher la suite ({(affiches.length - montres).toLocaleString("fr-FR")})</button>}
        </section>
        <div className="mag-colonne">
          <section className="mag-bloc">
            <h2>Engins les plus réparés <small>{moisChoisi ?? "nombre d'OR"}</small></h2>
            {engins.length === 0 && <p className="mag-vide">Aucun OR ce mois-là.</p>}
            <ul className="por-engins">{engins.map((e, i) => (
              <li key={e.code}><button type="button" aria-pressed={affinage.engin === e.code} onClick={() => onAffinage({ ...affinage, engin: affinage.engin === e.code ? "" : e.code })}>
                <span>{e.nom}</span><b>{e.nombre}</b><i style={{ "--w": `${(e.nombre / maxi) * 100}%`, "--rang": i }}/>
              </button></li>))}</ul>
          </section>
          {affiches.length > 0 && <section className="mag-bloc por-export">
            <h2>Exporter <small>{affiches.length.toLocaleString("fr-FR")} OR</small></h2>
            <div className="mag-ligne"><button type="button" className="mag-second" onClick={onPdf}>PDF</button><button type="button" className="mag-second" onClick={onExcel}>Excel</button></div>
          </section>}
        </div>
      </div>
    </div>
  )
}
