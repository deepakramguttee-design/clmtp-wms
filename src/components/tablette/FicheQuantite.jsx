import { useState } from "react"
import { ajouterQuantite, avisQuantite, formatQuantite, lireQuantite, retirerQuantite } from "../../quantites.js"
import { FicheArticle } from "../ScannerVues.jsx"

/** Fiche d'un article et quantité à sortir, ou à inscrire sur un OR (inscription). onConfirmer(quantite) ; refus : dernier refus de la base. */
export default function FicheQuantite({ article, stock, envoi, refus = "", inscription = false, choix, manque, onConfirmer, onAnnuler }) {
  const [quantite, setQuantite] = useState("1")
  const [illisible, setIllisible] = useState("")
  const poser = valeur => { setIllisible(""); setQuantite(valeur) }
  const texte = illisible || refus
  const confirmer = () => {
    const avis = avisQuantite(quantite, { positif: true }) || (quantite.trim() === "" ? "quantité obligatoire" : "")
    if (avis) setIllisible(`Quantité : ${avis}.`)
    else onConfirmer(lireQuantite(quantite))
  }
  const etat = stock <= 0 ? "rupture" : article.min > 0 && stock < article.min ? "warning" : "ok"
  return <FicheArticle article={article} stock={stock} etat={etat} rupture="Article en rupture : voyez avec le magasin." saisie={{
    mode: inscription ? "inscription" : "sortie", quantite, onQuantite: poser, envoi, choix, manque,
    onMoins: () => poser(formatQuantite(Math.max(1, retirerQuantite(lireQuantite(quantite), 1)))),
    onPlus: () => poser(formatQuantite(ajouterQuantite(lireQuantite(quantite), 1))),
    refus: texte, erreur: texte && <p role="alert" className="tab-refus">{texte}</p>,
    onAnnuler, onConfirmer: confirmer,
  }}/>
}
