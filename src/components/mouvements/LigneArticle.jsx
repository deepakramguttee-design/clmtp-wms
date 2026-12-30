import { useEffect, useId, useState } from "react"
import { getLotsArticle } from "../../db.js"
import { formatMontant, formatPrixUnitaire } from "../../montants.js"
import { lirePrix } from "../../prix.js"
import { avisQuantite, formatQuantite, lireQuantite, stockApres } from "../../quantites.js"
import { chercherArticles } from "../../saisieMouvement.js"
import { DATE_INCONNUE, SANS_PRIX, estimerFifo, prixArticle } from "../../valeurStock.js"

/** Lots ouverts de l'article, pour estimer le coût d'une sortie. null tant qu'ils ne sont pas lus. */
function useLots(articleId, siteId) {
  const [lots, setLots] = useState(null)
  useEffect(() => {
    setLots(null)
    if (!articleId) return undefined
    let utile = true
    getLotsArticle(articleId, siteId).then(lus => { if (utile) setLots(lus.filter(l => !l.clos && l.qty_restante > 0)) })
    return () => { utile = false }
  }, [articleId, siteId])
  return lots
}

function CoutSortie({ lots, quantite }) {
  if (!lots) return null
  if (lots.length === 0) return <p className="mvt-note">Aucun lot d'achat pour cet article : la sortie n'aura pas de coût.</p>
  if (!(quantite > 0)) return null
  const { detail, totalCout, qtyManquante } = estimerFifo(lots, quantite)
  return (
    <div className="mvt-cout">
      <p>Coût estimé d'après les lots : <b>{totalCout === null ? "inconnu, un lot est sans prix" : formatMontant(totalCout)}</b></p>
      <ul>{detail.map((d, i) => <li key={i}>{formatQuantite(d.qty)} × {d.prix === null ? SANS_PRIX.toLowerCase() : formatPrixUnitaire(d.prix)}, {d.date === DATE_INCONNUE ? "lot sans date" : `lot du ${d.date}`}{d.fournisseur ? `, ${d.fournisseur}` : ""}</li>)}</ul>
      {qtyManquante > 0 && <p className="mvt-alerte">{formatQuantite(qtyManquante)} sans lot d'achat.</p>}
    </div>
  )
}

function ChampArticle({ ligne, products, stockDe, onModifier, onCreer }) {
  const id = useId()
  const { article, recherche } = ligne
  const trouves = article ? [] : chercherArticles(products, recherche)
  const inconnu = !article && recherche.trim().length >= 2 && trouves.length === 0
  return (
    <div className="mvt-article">
      <label htmlFor={id}>Article</label>
      <input id={id} type="text" autoComplete="off" value={recherche} data-ok={article ? "" : undefined} placeholder="Nom, code ou fournisseur"
        onChange={e => onModifier({ recherche: e.target.value, article: null })}/>
      {trouves.length > 0 && <ul className="mvt-propositions">
        {trouves.map((p, i) => <li key={`${p.id} ${i}`}><button type="button" onClick={() => onModifier({ article: p, recherche: p.name })}>
          <b>{p.name}</b><span>{p.id}, stock {formatQuantite(stockDe(p))}</span></button></li>)}
      </ul>}
      {article && <p className="mvt-note">{article.id}{article.location ? `, emplacement ${article.location}` : ""}. En stock : <b>{formatQuantite(stockDe(article))}</b></p>}
      {inconnu && <div className="mvt-inconnu"><p>« {recherche.trim()} » n'est pas dans le catalogue.</p><button type="button" className="mag-second" onClick={() => onCreer(recherche)}>Créer l'article</button></div>}
    </div>
  )
}

function ChampPrix({ ligne, quantite, onModifier }) {
  const id = useId()
  const catalogue = prixArticle(ligne.article?.prix)
  const { valeur, erreur } = lirePrix(ligne.prix)
  return (
    <div>
      <label htmlFor={id}>Prix unitaire HT (€)</label>
      <input id={id} type="text" inputMode="decimal" autoComplete="off" value={ligne.prix} placeholder="Celui du BL" onChange={e => onModifier({ prix: e.target.value })}/>
      {erreur && <p className="mvt-alerte" role="alert">{erreur}</p>}
      {valeur > 0 && quantite > 0 && <p className="mvt-note">Total : <b>{formatMontant(valeur * quantite)}</b></p>}
      {catalogue !== null && ligne.prix.trim() === "" && <button type="button" className="mvt-lien" onClick={() => onModifier({ prix: String(catalogue).replace(".", ",") })}>Mettre le prix du catalogue : {formatPrixUnitaire(catalogue)}</button>}
    </div>
  )
}

/** Un article du mouvement. Le prix n'est demandé qu'à l'entrée : pour une sortie, ce sont les lots qui le donnent. */
export default function LigneArticle({ ligne, rang, seule, type, products, siteId, stockDe, voitCout = true, onModifier, onRetirer, onCreer }) {
  const id = useId()
  const entree = type === "entree"
  const lots = useLots(entree || !voitCout ? null : ligne.article?.id, siteId)
  const avis = avisQuantite(ligne.quantite, { positif: true })
  const quantite = avis ? 0 : lireQuantite(ligne.quantite)
  return (
    <li className="mvt-ligne" data-type={type}>
      {!seule && <div className="mvt-ligne-tete"><b>Article {rang}</b><button type="button" className="mvt-lien" onClick={onRetirer}>Retirer</button></div>}
      <ChampArticle ligne={ligne} products={products} stockDe={stockDe} onModifier={onModifier} onCreer={onCreer}/>
      <div>
        <label htmlFor={id}>Quantité</label>
        <input id={id} className="mvt-quantite" type="text" inputMode="decimal" autoComplete="off" value={ligne.quantite} placeholder="0" onChange={e => onModifier({ quantite: e.target.value })}/>
        {avis && <p className="mvt-alerte" role="alert">{avis}</p>}
        {ligne.article && quantite > 0 && <p className="mvt-note">Stock après : <b>{formatQuantite(stockApres(type, stockDe(ligne.article), ligne.quantite))}</b></p>}
      </div>
      {entree && <ChampPrix ligne={ligne} quantite={quantite} onModifier={onModifier}/>}
      {!entree && voitCout && ligne.article && <CoutSortie lots={lots} quantite={quantite}/>}
    </li>
  )
}
