import { useState } from "react"
import { addEquivalence, removeEquivalence } from "../db.js"
import { delierEquivalents, lierEquivalents, proposerEquivalents } from "../equivalences.js"
import { formatQuantite } from "../quantites.js"

/** Équivalents d'un article, dans sa fiche. Chaque ajout ou retrait est enregistré tout de suite, pour les 3 sites. */
export default function EquivalentsArticle({ article, products, equivalences, setEquivalences, getStock, modifiable }) {
  const [recherche, setRecherche] = useState("")
  const [envoi, setEnvoi] = useState(false)
  const [erreur, setErreur] = useState("")
  const equivalents = equivalences[article.id] ?? []
  const propositions = proposerEquivalents(products, equivalences, article.id, recherche)

  const enregistrer = async (envoyer, appliquer, id) => {
    if (envoi) return
    setEnvoi(true); setErreur("")
    try { await envoyer(article.id, id); setEquivalences(prev => appliquer(prev, article.id, id)); setRecherche("") }
    catch (e) { setErreur(`Équivalence ${id} non enregistrée : ${e.message}`) }
    finally { setEnvoi(false) }
  }

  return (
    <div className="eqa">
      <label htmlFor="eqa-recherche">Équivalents</label>
      {equivalents.length === 0 && <p>Aucun équivalent.</p>}
      {equivalents.length > 0 && <ul>{equivalents.map(id => {
        const p = products.find(x => x.id === id)
        return <li key={id}><b>{id}</b><span>{p ? p.name : "Absent du catalogue de ce site"}</span>{p && <em>{formatQuantite(getStock(p))} en stock</em>}
          {modifiable && <button type="button" disabled={envoi} aria-label={`Retirer l'équivalent ${id}`} onClick={() => enregistrer(removeEquivalence, delierEquivalents, id)}>Retirer</button>}</li>
      })}</ul>}
      {modifiable && <input id="eqa-recherche" type="search" autoComplete="off" placeholder="Référence de l'équivalent, par exemple S0613" value={recherche} onChange={e => setRecherche(e.target.value)}/>}
      {propositions.length > 0 && <ul className="eqa-choix">{propositions.map(p => <li key={p.id}><button type="button" disabled={envoi} onClick={() => enregistrer(addEquivalence, lierEquivalents, p.id)}><b>{p.id}</b><span>{p.name}</span><em>Ajouter</em></button></li>)}</ul>}
      {recherche.trim().length > 1 && propositions.length === 0 && <p>Aucun autre article ne correspond.</p>}
      {erreur && <p role="alert" className="eqa-erreur">{erreur}</p>}
    </div>
  )
}
