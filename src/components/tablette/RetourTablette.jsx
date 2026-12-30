import { useCallback, useState } from "react"
import { destinationRendue, texteRetour } from "../../retours.js"
import { sortiesRendablesTablette } from "../../tabletteDb.js"
import RendrePiece from "../RendrePiece.jsx"
import { MouvementFait } from "../ScannerVues.jsx"
import ChercherArticle from "./ChercherArticle.jsx"

/** Rendre une pièce sortie : la retrouver dans la liste ou en la scannant, puis dire la quantité. */
export default function RetourTablette({ s, site, onAccueil }) {
  const { jeton, surErreur } = s
  const [article, setArticle] = useState(null)
  const [fait, setFait] = useState(null)
  const lister = useCallback(async () => {
    try { return await sortiesRendablesTablette(jeton) } catch (e) {
      if (surErreur(e)) return [] // session finie : l'écran des noms revient
      throw e
    }
  }, [jeton, surErreur])

  const rendre = async (sortie, quantite) => {
    const { ok, resultat, erreur } = await s.envoyer({
      fonction: "tablette_rendre_piece", parametres: { p_mouvement_id: sortie.mouvement_id, p_quantite: quantite }, libelle: texteRetour(sortie, quantite),
    })
    if (!ok) return erreur
    site.poserStocks(resultat.stocks)
    if (resultat.ordre) site.poserOrdre(resultat.ordre)
    setFait({ type: "retour", qty: quantite, newStock: resultat.stocks[sortie.article_id], nom: sortie.article_nom, pour: `Sortie d'origine : ${destinationRendue(sortie)}` })
    setArticle(null)
    return null
  }

  return (
    <div className="tel scan tab-scan">
      {fait && <MouvementFait fait={fait}/>}
      {fait
        ? <div className="scan-duo"><button type="button" className="mag-second" onClick={onAccueil}>Accueil</button><button type="button" className="mag-fort" onClick={() => setFait(null)}>Rendre une autre pièce</button></div>
        : <>
          <ChercherArticle s={s} site={site} reduit bloque={s.envoi} onArticle={setArticle}/>
          <RendrePiece lister={lister} article={article} envoi={s.envoi} onRendre={rendre} onToutVoir={() => setArticle(null)} onFermer={onAccueil}/>
        </>}
    </div>
  )
}
