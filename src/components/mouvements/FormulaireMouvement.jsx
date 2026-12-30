import { useId } from "react"
import { NUM_BL_MAX } from "../../numeroBl.js"
import { MOTIFS_ENTREE } from "../../saisieMouvement.js"
import ChoixDestination from "../ChoixDestination.jsx"
import { Avis, Bouton } from "../ReceptionScanVues.jsx"
import LigneArticle from "./LigneArticle.jsx"

function Champ({ libelle, valeur, onValeur, ...reste }) {
  const id = useId()
  return <div><label htmlFor={id}>{libelle}</label><input id={id} type="text" autoComplete="off" value={valeur} onChange={e => onValeur(e.target.value)} {...reste}/></div>
}

/** Ce qui accompagne une entrée. Une sortie n'en a pas besoin : « Pour quoi ? » dit tout. */
function InfosEntree({ infos, onInfos }) {
  const id = useId()
  const poser = champ => valeur => onInfos({ ...infos, [champ]: valeur })
  return (
    <fieldset className="mvt-infos">
      <legend>Livraison</legend>
      <Champ libelle="N° de BL du fournisseur" valeur={infos.numBl} onValeur={poser("numBl")} maxLength={NUM_BL_MAX}/>
      <Champ libelle="N° de bon de commande" valeur={infos.numBdc} onValeur={poser("numBdc")} placeholder="Facultatif"/>
      <div><label htmlFor={id}>Motif</label>
        <select id={id} value={infos.motif} onChange={e => poser("motif")(e.target.value)}>{MOTIFS_ENTREE.map(([valeur, nom]) => <option key={nom} value={valeur}>{nom}</option>)}</select></div>
      <Champ libelle="Autre référence" valeur={infos.reference} onValeur={poser("reference")} placeholder="Facultatif"/>
    </fieldset>
  )
}

/** Saisie d'une entrée ou d'une sortie, d'un ou plusieurs articles. pour : useDestination ; manque : ce qui empêche de valider. */
export default function FormulaireMouvement({ type, lignes, infos, pour, products, siteId, stockDe, voitCout, bloque, manque, erreur, onLigne, onAjouter, onRetirer, onInfos, onCreer, onValider }) {
  const entree = type === "entree"
  return (
    <form className="mag-bloc mvt-form" aria-label={entree ? "Nouvelle entrée" : "Nouvelle sortie"} onSubmit={e => { e.preventDefault(); if (!manque && !bloque) onValider() }}>
      <div className="mvt-gauche">
        <h2>{entree ? "Nouvelle entrée" : "Nouvelle sortie"}</h2>
        <ul>
          {lignes.map((l, i) => <LigneArticle key={l.cle} ligne={l} rang={i + 1} seule={lignes.length === 1} type={type} products={products} siteId={siteId} stockDe={stockDe} voitCout={voitCout}
            onModifier={champs => onLigne(l.cle, champs)} onRetirer={() => onRetirer(l.cle)} onCreer={onCreer}/>)}
        </ul>
        <Bouton onClick={onAjouter}>Ajouter un autre article</Bouton>
      </div>
      <div className="mvt-droite">
        {entree ? <InfosEntree infos={infos} onInfos={onInfos}/> : <ChoixDestination {...pour.props} bloque={bloque}/>}
        {erreur && <Avis ton="erreur">{erreur}</Avis>}
        {manque && <p className="mvt-manque">{manque}</p>}
        <button type="submit" className="mag-fort mvt-valider" disabled={Boolean(manque) || bloque}>{entree ? "Valider l'entrée" : "Valider la sortie"}</button>
      </div>
    </form>
  )
}
