import { useState } from "react"
import { ajouterQuantite, formatQuantite, lireQuantite, retirerQuantite } from "../quantites.js"
import { avisRetour, destinationRendue, estRefusRetour, filtrerSorties, nomArticle } from "../retours.js"
import useSortiesRendables from "./useSortiesRendables.js"

const AFFICHEES_MAX = 40
const LUES_MAX = 100 // limite de la base : au-delà, les plus anciennes ne sont pas envoyées
const PAS = 1
const quand = date => new Date(date).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })

function LigneSortie({ sortie, onChoisir }) {
  const { quantite_sortie: sortis, quantite_rendable: reste } = sortie
  return (
    <li><button type="button" className="ret-ligne" onClick={onChoisir}>
      <b>{nomArticle(sortie)}</b>
      <span>{sortie.article_id}</span>
      <span className="ret-pour">{destinationRendue(sortie)}</span>
      <span>{quand(sortie.date)}{sortie.nom ? `, ${sortie.nom}` : ""}</span>
      <strong>Sortis : {formatQuantite(sortis)}{reste !== sortis && `, encore à rendre : ${formatQuantite(reste)}`}</strong>
    </button></li>
  )
}

function Quantite({ sortie, envoi, refus, onRendre, onRetour }) {
  const reste = sortie.quantite_rendable
  const [quantite, setQuantite] = useState(formatQuantite(Math.min(PAS, reste)))
  const avis = avisRetour(quantite, reste)
  const poser = n => setQuantite(formatQuantite(Math.min(reste, Math.max(Math.min(PAS, reste), n))))
  return (
    <div className="scan-quantite">
      <h3>{nomArticle(sortie)}</h3>
      <p className="scan-t2">{sortie.article_id}. Sortie du {quand(sortie.date)}, {destinationRendue(sortie)}.</p>
      <label htmlFor="ret-qte">Quantité à rendre ({formatQuantite(reste)} au plus)</label>
      <div className="scan-pas">
        <button type="button" aria-label="Retirer 1" disabled={envoi} onClick={() => poser(retirerQuantite(lireQuantite(quantite), PAS))}>−</button>
        <input id="ret-qte" type="text" inputMode="decimal" autoComplete="off" disabled={envoi} value={quantite} onChange={e => setQuantite(e.target.value)}/>
        <button type="button" aria-label="Ajouter 1" disabled={envoi} onClick={() => poser(ajouterQuantite(lireQuantite(quantite), PAS))}>+</button>
      </div>
      {avis && <p role="alert" className="ret-avis">{avis}</p>}
      {refus && <p role="alert" className="ret-refus">{refus}</p>}
      <div className="scan-duo">
        <button type="button" className="mag-second" disabled={envoi} onClick={onRetour}>Autre sortie</button>
        <button type="button" className="mag-fort" disabled={envoi || Boolean(avis)} onClick={() => onRendre(lireQuantite(quantite))}>
          {envoi ? "Enregistrement…" : avis ? "Confirmer le retour" : `Confirmer : rendre ${formatQuantite(lireQuantite(quantite))}`}</button>
      </div>
    </div>
  )
}

/**
 * Rendre tout ou partie d'une sortie : la choisir, puis dire la quantité. lister : fonction stable → sorties rendables.
 * article : article scanné, ou null. onRendre(sortie, quantite) → l'erreur, ou null si c'est enregistré (l'écran appelant ferme alors).
 */
export default function RendrePiece({ lister, article, onToutVoir, envoi, onRendre, onFermer }) {
  const { liste, erreur, relire } = useSortiesRendables(lister)
  const [recherche, setRecherche] = useState("")
  const [choisie, setChoisie] = useState(null)
  const [refus, setRefus] = useState("")
  const trouvees = filtrerSorties(liste ?? [], { articleId: article?.id, recherche })

  const rendre = async quantite => {
    setRefus("")
    const e = await onRendre(choisie, quantite)
    if (!e) return
    setRefus(e.message)
    if (estRefusRetour(e)) { setChoisie(null); relire() } // la sortie a changé : liste relue, choix à refaire
  }

  // Un autre article a été scanné entre-temps : la sortie choisie n'est plus la bonne.
  if (choisie && (!article || article.id === choisie.article_id)) return (
    <section className="scan-fiche ret" aria-label="Rendre une pièce">
      <Quantite key={choisie.mouvement_id} sortie={choisie} envoi={envoi} refus={refus} onRendre={rendre} onRetour={() => { setChoisie(null); setRefus("") }}/>
    </section>
  )
  return (
    <section className="scan-fiche ret" aria-labelledby="ret-titre">
      <h2 id="ret-titre">Rendre une pièce</h2>
      <p>{article ? <>Sorties de <b>{article.name}</b>. Touchez celle que vous rendez.</> : "Touchez la sortie que vous rendez, ou scannez la pièce."}</p>
      {refus && <p role="alert" className="ret-refus">{refus}</p>}
      <input type="search" value={recherche} onChange={e => setRecherche(e.target.value)} autoComplete="off" aria-label="Rechercher une sortie" placeholder="Article, OR, chantier ou nom"/>
      {!liste && !erreur && <p role="status">Lecture des sorties…</p>}
      {erreur && <div role="alert" className="ret-refus"><p>{erreur}</p><button type="button" className="mag-second" onClick={relire}>Réessayer</button></div>}
      {liste && trouvees.length === 0 && <p role="status"><b>{recherche ? "Aucun résultat pour cette recherche." : article ? "Aucune sortie à rendre pour cet article." : "Aucune sortie à rendre."}</b></p>}
      {trouvees.length > 0 && <ul>{trouvees.slice(0, AFFICHEES_MAX).map(l => <LigneSortie key={l.mouvement_id} sortie={l} onChoisir={() => { setRefus(""); setChoisie(l) }}/>)}</ul>}
      {trouvees.length > AFFICHEES_MAX && <p>{AFFICHEES_MAX} affichées sur {trouvees.length} : précisez la recherche.</p>}
      {liste?.length >= LUES_MAX && <p>Seules les {LUES_MAX} sorties les plus récentes sont proposées.</p>}
      <div className="ret-pied">
        {article && <button type="button" className="mag-second" onClick={onToutVoir}>Voir toutes les sorties</button>}
        <button type="button" className="mag-second" onClick={onFermer}>Annuler</button>
      </div>
    </section>
  )
}
