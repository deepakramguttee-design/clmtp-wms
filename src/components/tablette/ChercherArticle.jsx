import { useState } from "react"
import { trouverRetire } from "../../catalogueSite.js"
import { chercherArticle } from "../../tablette.js"
import { ArticleInconnu, ChoixArticle, SaisieCode, ZoneCamera } from "../ScannerVues.jsx"
import { useDouchette } from "../useDouchette.js"
import { useCamera } from "./useCamera.js"

/** Caméra, douchette ou saisie → onArticle(article). reduit : un article est déjà affiché dessous. */
export default function ChercherArticle({ s, site, reduit, bloque, onArticle }) {
  const [code, setCode] = useState("")
  const [trouve, setTrouve] = useState(null)

  const chercher = texte => {
    if (bloque) return
    s.signalerAction() // un scan par caméra ne touche pas l'écran
    const r = chercherArticle(texte, site.articles)
    if (r.statut === "vide") return
    setCode("")
    if (r.article) choisir(r.article)
    else setTrouve({ ...r, retire: trouverRetire(texte, site.retires) })
  }
  const choisir = article => { setTrouve(null); onArticle(article) }
  const camera = useCamera(chercher)
  useDouchette({ actif: site.pret, surScan: ({ code: lu, restaurer }) => { restaurer(); if (lu) chercher(lu) }, surEntree: () => false })

  if (!site.pret) return <p role="status" className="tab-note">{site.panne ? "" : "Chargement du stock…"}</p>
  return <>
    <ZoneCamera actif={camera.actif} reduit={reduit} erreur={camera.erreur} onDemarrer={camera.demarrer} onArreter={camera.arreter}/>
    <SaisieCode code={code} onCode={setCode} onChercher={() => chercher(code)}/>
    <p className="tab-note">Vous pouvez aussi taper une partie du nom.</p>
    {trouve?.statut === "inconnu" && <ArticleInconnu retire={trouve.retire}/>}
    {trouve && trouve.statut !== "inconnu" && <ChoixArticle resultat={trouve} onChoisir={choisir}/>}
  </>
}
