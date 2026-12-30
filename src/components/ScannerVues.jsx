// Écran Scanner : présentation seule. La caméra, la recherche et l'enregistrement restent dans ScannerArticles (App.jsx).
import { formatMontant } from "../montants.js"
import { useEffect, useRef } from "react"
import { formatQuantite, stockApres } from "../quantites.js"

const PROPOSITIONS_MAX = 10

/** Bouton caméra, ou l'image en direct (la caméra se branche sur #scanner-video). reduit : une fiche est affichée dessous. */
export function ZoneCamera({ actif, reduit, erreur, onDemarrer, onArreter }) {
  return (
    <div className="tel-hero scan-hero">
      <h1>Scanner articles</h1>
      {!actif && <button type="button" className={reduit ? "tel-scanner scan-reduit" : "tel-scanner"} onClick={onDemarrer}>
        {!reduit && <span aria-hidden="true" className="tel-barres"/>}{reduit ? "Scanner un autre article" : "Scanner avec la caméra"}
      </button>}
      {actif && <div className="scan-camera">
        <video id="scanner-video" playsInline muted autoPlay/>
        <div className="scan-viseur" aria-hidden="true"><i/></div>
        <p role="status">Visez le code-barres</p>
        <button type="button" onClick={onArreter}>Arrêter</button>
      </div>}
      {erreur && <p role="alert" className="scan-erreur">{erreur}</p>}
    </div>
  )
}

export function SaisieCode({ code, onCode, onChercher }) {
  return (
    <form className="scan-saisie" onSubmit={e => { e.preventDefault(); onChercher() }}>
      <label htmlFor="scan-code">Ou saisissez le code</label>
      <input id="scan-code" value={code} onChange={e => onCode(e.target.value)} placeholder="Référence ou code-barres" autoComplete="off" autoCapitalize="off" spellCheck={false}/>
      <button type="submit" className="mag-second" disabled={!code}>Chercher</button>
    </form>
  )
}

/** retire : article portant ce code mais retiré du stock, s'il existe. */
export const ArticleInconnu = ({ retire }) => (
  <div role="alert" className="scan-avis" data-ton="refus">
    {retire ? <><b>Article retiré du stock</b>{retire.name} ({retire.id}) : ni entrée ni sortie possible.</>
      : <><b>Article non trouvé</b>Vérifiez le code ou recherchez manuellement dans Stocks</>}
  </div>
)

/** Plusieurs articles pour un même code, ou correspondances partielles : rien n'est ouvert sans confirmation. */
export function ChoixArticle({ resultat, onChoisir }) {
  const { statut, articles } = resultat
  return (
    <div className="scan-avis" data-ton="attention" role="status">
      <b>{statut === "choix" ? "Plusieurs articles portent ce code : choisissez" : "Aucun code exact. Articles proches, à vérifier avant de choisir"}</b>
      {articles.slice(0, PROPOSITIONS_MAX).map((a, i) => (
        <button key={`${a.id} ${i}`} type="button" className="scan-ligne" onClick={() => onChoisir(a)}>
          <span><b>{a.name}</b>{a.id}{a.sku && a.sku !== a.id ? `, ${a.sku}` : ""}</span>
        </button>
      ))}
      {articles.length > PROPOSITIONS_MAX && `${PROPOSITIONS_MAX} affichés sur ${articles.length} : précisez le code.`}
    </div>
  )
}

const FAITS = { entree: "Entrée enregistrée", sortie: "Sortie enregistrée", retour: "Retour enregistré" }
export const MouvementFait = ({ fait }) => (
  <div role="status" className="scan-avis" data-ton="ok">
    <b>{FAITS[fait.type]}{fait.type === "retour" && fait.nom ? ` : ${fait.nom}` : ""}</b>
    {formatQuantite(fait.qty)} unité{fait.qty > 1 ? "s" : ""}, nouveau stock : {formatQuantite(fait.newStock)}
    {fait.pour && <p><b>{fait.pour}</b></p>}
    {fait.avis && <p>{fait.avis}</p>}
  </div>
)

// « inscription » : pièce notée sur un OR depuis la tablette, le stock ne bouge pas encore.
const TEXTES_QUANTITE = {
  entree: ["Quantité à ajouter", "Confirmer l'entrée"],
  sortie: ["Quantité à retirer", "Confirmer la sortie"],
  inscription: ["Quantité pour l'ordre", "Inscrire sur l'ordre"],
}

// choix : « Pour quoi ? » d'une sortie ; manque : ce qui empêche encore de confirmer.
function Quantite({ choix, manque = "", mode, stock, quantite, onQuantite, onMoins, onPlus, refus, erreur, envoi, onAnnuler, onConfirmer }) {
  const zone = useRef(null)
  useEffect(() => { zone.current?.scrollIntoView({ block: "nearest" }) }, [refus])
  return (
    <div ref={zone} className="scan-quantite">
      <label htmlFor="scan-qte">{TEXTES_QUANTITE[mode][0]}</label>
      <div className="scan-pas">
        <button type="button" aria-label="Retirer 1" onClick={onMoins}>−</button>
        <input id="scan-qte" type="text" inputMode="decimal" value={quantite} onChange={e => onQuantite(e.target.value)}/>
        <button type="button" aria-label="Ajouter 1" onClick={onPlus}>+</button>
      </div>
      {mode !== "inscription" && <p className="scan-apres">Stock après : <b>{formatQuantite(stockApres(mode, stock, quantite))}</b></p>}
      {mode === "sortie" && choix}
      {erreur}
      {mode === "sortie" && manque && <p className="dest-manque">{manque}</p>}
      <div className="scan-duo">
        <button type="button" className="mag-second" onClick={onAnnuler}>Annuler</button>
        <button type="button" className="mag-fort" onClick={onConfirmer} disabled={envoi || (mode === "sortie" && Boolean(manque))}>{envoi ? "Enregistrement…" : TEXTES_QUANTITE[mode][1]}</button>
      </div>
    </div>
  )
}

/** Actions d'une fiche. reception : ce poste peut-il recevoir de la marchandise (ordinateur du magasin) ? */
function Actions({ reception, rupture, onMode, onRendre }) {
  return (
    <div className={reception ? "scan-duo scan-trio" : "scan-duo"}>
      {reception && <button type="button" className="mag-second" onClick={() => onMode("entree")}>Entrée</button>}
      <button type="button" className="mag-second ret-bouton" onClick={onRendre}>Rendre une pièce</button>
      <button type="button" className="mag-fort" onClick={() => onMode("sortie")} disabled={rupture}>Sortie</button>
    </div>
  )
}

/** Fiche de l'article trouvé. etat : "ok", "warning" ou "rupture". saisie : propriétés de Quantite, dont mode (null : pas encore choisi),
 * refus (texte du refus, ramène les boutons à l'écran) et erreur (son affichage). */
export function FicheArticle({ article, stock, etat, onMode, onRendre, reception = false, saisie, rupture = "Article en rupture : consultez les équivalences dans l'onglet Équivalences." }) {
  return (
    <section className="scan-fiche" data-etat={etat} aria-labelledby="scan-nom">
      <h2 id="scan-nom">{article.name}</h2>
      <p className="scan-t2">{[article.id, article.sku !== article.id && article.sku, article.location && `emplacement ${article.location}`, article.fournisseur].filter(Boolean).join(", ")}</p>
      <dl>
        <div className="scan-stock"><dt>En stock</dt><dd>{formatQuantite(stock)}</dd></div>
        <div><dt>Minimum</dt><dd>{formatQuantite(article.min || 0)}</dd></div>
        <div><dt>Prix HT</dt><dd>{article.prix > 0 ? formatMontant(article.prix) : "Sans prix"}</dd></div>
      </dl>
      {saisie.mode
        ? <Quantite {...saisie} stock={stock}/>
        : <Actions reception={reception} rupture={stock === 0} onMode={onMode} onRendre={onRendre}/>}
      {stock === 0 && <p className="scan-rupture">{rupture}</p>}
    </section>
  )
}

export function DerniersScans({ scans, onOuvrir, onEffacer }) {
  return (
    <section className="scan-derniers" aria-labelledby="scan-derniers">
      <h2 id="scan-derniers">Derniers scans</h2>
      <button type="button" className="mag-second" onClick={onEffacer}>Effacer</button>
      <ul>
        {scans.map(h => (
          <li key={h.id}><button type="button" className="scan-ligne" onClick={() => onOuvrir(h.id)}>
            <span><b>{h.name}</b>{h.id}, {h.time}</span><strong>{formatQuantite(h.stock)}</strong>
          </button></li>
        ))}
      </ul>
    </section>
  )
}
