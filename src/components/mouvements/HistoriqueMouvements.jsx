import { useEffect, useState } from "react"
import { deleteMouvement } from "../../db.js"
import { libelleMouvement } from "../../destination.js"
import { formatQuantite } from "../../quantites.js"
import { sensMouvement } from "../../retours.js"
import { PAR_PAGE, RECHERCHE_MAX, pagesDe, phrasePortee } from "../../historique.js"
import { Avis, Bouton, BoutonConfirme } from "../ReceptionScanVues.jsx"
import useHistorique from "./useHistorique.js"

const FILTRES = [["tous", "Tous"], ["entree", "Entrées"], ["sortie", "Sorties"], ["retour", "Retours"]]
const NOMS = { entree: "Entrée", sortie: "Sortie", retour: "Retour" }
const SUPPRESSION_REFUSEE = "Suppression refusée : seul un administrateur peut supprimer un mouvement (ou il a déjà été supprimé)."

function Ligne({ m, onSupprimer }) {
  const sens = sensMouvement(m), date = new Date(m.created_at || m.date)
  const references = [["BL", m.num_bl], ["BDC", m.num_bdc], ["Réf.", m.reference !== m.destination_libelle && sens !== "retour" && m.reference]].filter(([, v]) => v)
  return (
    <tr data-sens={sens}>
      <td className="mvt-date">{date.toLocaleDateString("fr-FR")}<span>{date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}</span></td>
      <td><span className="mvt-sens">{NOMS[sens]}</span></td>
      <td><b>{m.article_name}</b><span>{m.article_id}</span></td>
      <td className="droite mvt-nombre">{sens === "sortie" ? "−" : "+"}{formatQuantite(m.quantite)}</td>
      <td className="droite mvt-stock">{formatQuantite(m.stock_avant)} <i aria-label="puis">→</i> <b>{formatQuantite(m.stock_apres)}</b></td>
      <td>{libelleMouvement(m) || "Non précisé"}</td>
      <td>{references.map(([nom, valeur]) => <div key={nom}>{nom} <b>{valeur}</b></div>)}</td>
      {onSupprimer && <td className="actions">{sens !== "retour" && <BoutonConfirme libelle="Supprimer" question="Supprimer ?" oui="Oui" onOui={() => onSupprimer(m)}/>}</td>}
    </tr>
  )
}

/** Tout l'historique du site, lu dans la base au fil des pages : filtres et recherche portent sur l'ensemble. Suppression réservée à l'administrateur, en base aussi. */
export default function HistoriqueMouvements({ siteId, mouvements, admin, onSupprime }) {
  const [sens, setSens] = useState("tous")
  const [recherche, setRecherche] = useState("")
  const [page, setPage] = useState(1)
  const [refus, setRefus] = useState("")
  const { lignes, lus, total, fini, lecture, panne, suite, reessayer, retirer } = useHistorique({ siteId, locaux: mouvements, sens, recherche })
  const pages = lus ? pagesDe({ total, lignes: lignes.length, fini }) : Math.max(1, Math.ceil(lignes.length / PAR_PAGE))
  const montrees = lignes.slice((page - 1) * PAR_PAGE, page * PAR_PAGE)
  const manque = lus !== null && !fini && lignes.length < page * PAR_PAGE

  useEffect(() => { if (manque && !lecture && !panne) suite() }, [manque, lecture, panne, suite])
  useEffect(() => { if (!lecture && page > pages) setPage(pages) }, [lecture, page, pages]) // dernière page vidée par une suppression

  // La ligne ne quitte l'écran que si la base a réellement supprimé le mouvement.
  const supprimer = async m => {
    setRefus("")
    try {
      if (await deleteMouvement(m.id)) { retirer(m.id); onSupprime(m) }
      else setRefus(SUPPRESSION_REFUSEE)
    } catch (e) { setRefus(e.message) } // sortie déjà rendue
  }

  return (
    <section className="mag-bloc mvt-historique" aria-labelledby="mvt-historique">
      <h2 id="mvt-historique">Historique</h2>
      <div className="mvt-filtres">
        <input type="search" maxLength={RECHERCHE_MAX} value={recherche} onChange={e => { setRecherche(e.target.value); setPage(1) }} aria-label="Rechercher dans l'historique" placeholder="Article, BL, OR, chantier…"/>
        <div role="group" aria-label="Type de mouvement">
          {FILTRES.map(([cle, nom]) => <button key={cle} type="button" aria-pressed={sens === cle} onClick={() => { setSens(cle); setPage(1) }}>{nom}</button>)}
        </div>
      </div>
      {refus && <Avis ton="erreur">{refus}</Avis>}
      <p className="mvt-portee" role="status">{phrasePortee({ lus: lus !== null, lecture, panne, page, montrees: montrees.length, trouves: lignes.length, total, charges: mouvements.length, filtre: sens !== "tous" || recherche.trim() !== "" })}</p>
      {panne && <Avis ton="erreur"><p>{panne}</p><Bouton onClick={reessayer}>Réessayer</Bouton></Avis>}
      {(lignes.length > 0 || page > 1) && <>
        <div className="mvt-tableau" tabIndex={0} role="region" aria-label="Liste des mouvements">
          <table>
            <thead><tr><th>Date</th><th>Type</th><th>Article</th><th className="droite">Quantité</th><th className="droite">Stock</th><th>Pour quoi, ou motif</th><th>Références</th>{admin && <th><span className="mag-lecteur">Supprimer</span></th>}</tr></thead>
            <tbody>{montrees.map(m => <Ligne key={m.id} m={m} onSupprimer={admin ? supprimer : null}/>)}</tbody>
          </table>
        </div>
        <div className="mvt-pages">
          <button type="button" className="mag-second" disabled={page === 1} onClick={() => setPage(page - 1)}>Précédent</button>
          <span>Page {page} sur {pages}</span>
          <button type="button" className="mag-second" disabled={page >= pages || manque} onClick={() => setPage(page + 1)}>Suivant</button>
        </div>
      </>}
    </section>
  )
}
