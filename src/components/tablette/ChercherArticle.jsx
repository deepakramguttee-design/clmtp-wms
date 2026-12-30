import { useState } from "react"
import { trouverRetire } from "../../catalogueSite.js"
import { chercherArticle } from "../../tablette.js"
import { equivalentsEnStock } from "../../equivalences.js"
import EquivalentsProposes from "../EquivalentsProposes.jsx"
import { ArticleInconnu, ChoixArticle, SaisieCode, ZoneCamera } from "../ScannerVues.jsx"
import { useDouchette } from "../useDouchette.js"
import { useCamera } from "./useCamera.js"

/** Caméra, douchette ou saisie → onArticle(article). reduit : un article est déjà affiché dessous.
 * equivalents : propose les équivalents en stock d'une pièce introuvable ou à zéro (inutile pour un retour). */
export default function ChercherArticle({ s, site, reduit, bloque, equivalents, onArticle }) {
  const [code, setCode] = useState("")
  const [trouve, setTrouve] = useState(null)
  const [propositions, setPropositions] = useState([])

  const chercher = texte => {
    if (bloque) return
    s.signalerAction() // un scan par caméra ne touche pas l'écran
    const r = chercherArticle(texte, site.articles)
    if (r.statut === "vide") return
    setCode("")
    setPropositions(equivalents ? equivalentsEnStock(r.article?.id ?? texte, site.articles, site.equivalences, site.stockDe) : [])
    if (r.article) { setTrouve(null); onArticle(r.article) }
    else setTrouve({ ...r, retire: trouverRetire(texte, site.retires) })
  }
  const choisir = article => { setTrouve(null); setPropositions([]); onArticle(article) }
  const camera = useCamera(chercher)
  useDouchette({ actif: site.pret, surScan: ({ code: lu, restaurer }) => { restaurer(); if (lu) chercher(lu) }, surEntree: () => false })

  if (!site.pret) return <p role="status" className="tab-note">{site.panne ? "" : "Chargement du stock…"}</p>
  return <>
    <ZoneCamera actif={camera.actif} reduit={reduit} erreur={camera.erreur} onDemarrer={camera.demarrer} onArreter={camera.arreter}/>
    <SaisieCode code={code} onCode={setCode} onChercher={() => chercher(code)}/>
    <p className="tab-note">Vous pouvez aussi taper une partie du nom.</p>
    <EquivalentsProposes propositions={propositions} onChoisir={choisir}/>
    {trouve?.statut === "inconnu" && <ArticleInconnu retire={trouve.retire}/>}
    {trouve && trouve.statut !== "inconnu" && <ChoixArticle resultat={trouve} onChoisir={choisir}/>}
  </>
}
