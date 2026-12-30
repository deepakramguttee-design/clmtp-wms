import { useCallback, useState } from "react"
import { phraseSortie } from "../../destination.js"
import { formatQuantite } from "../../quantites.js"
import { destinationsTablette } from "../../tabletteDb.js"
import ChoixDestination from "../ChoixDestination.jsx"
import { MouvementFait } from "../ScannerVues.jsx"
import useDestination from "../useDestination.js"
import ChercherArticle from "./ChercherArticle.jsx"
import FicheQuantite from "./FicheQuantite.jsx"

/** Sortie de stock. Aucune entrée ici : les réceptions se font sur le PC du magasin. */
export default function SortieTablette({ s, site }) {
  const [article, setArticle] = useState(null)
  const [refus, setRefus] = useState("")
  const [fait, setFait] = useState(null)
  // État propre à cette ouverture de session : jamais proposé à la personne suivante.
  const pour = useDestination(useCallback(() => destinationsTablette(s.jeton), [s.jeton]), () => setRefus(""))
  const choisir = a => { pour.vider(); setArticle(a); setRefus(""); setFait(null) }

  const sortir = async quantite => {
    setRefus("")
    const ligne = { article_id: article.id, article_name: article.name, quantite, fournisseur: article.fournisseur || "", type: "sortie" }
    const { ok, resultat, erreur } = await s.envoyer({
      fonction: "tablette_sortir", parametres: { p_lignes: [ligne], p_motif: "Sortie sur tablette atelier", p_destination: pour.destination },
      libelle: `Sortie de ${formatQuantite(quantite)} × ${article.name} (${article.id})`,
    })
    if (ok) {
      site.poserStocks(resultat.stocks)
      setFait({ type: "sortie", qty: quantite, newStock: resultat.stocks[article.id], nom: article.name, pour: phraseSortie(resultat.mouvement) })
      if (resultat.ordre) site.poserOrdre(resultat.ordre)
      pour.reussie()
      setArticle(null)
    } else if (erreur) {
      if (erreur.hint === "STOCK_INSUFFISANT" && erreur.details?.disponible != null) site.poserStocks({ [article.id]: Number(erreur.details.disponible) })
      pour.refusee(erreur)
      setRefus(erreur.message)
    }
  }

  return (
    <div className="tel scan tab-scan">
      {fait && <div className="tab-fait"><h2>{fait.nom}</h2><MouvementFait fait={fait}/></div>}
      <ChercherArticle equivalents s={s} site={site} reduit={Boolean(article)} bloque={s.envoi} onArticle={choisir}/>
      {article && <FicheQuantite key={article.id} article={article} stock={site.stockDe(article)} envoi={s.envoi} refus={refus}
        choix={<ChoixDestination {...pour.props} bloque={s.envoi}/>} manque={pour.avis} onConfirmer={sortir} onAnnuler={() => setArticle(null)}/>}
    </div>
  )
}
