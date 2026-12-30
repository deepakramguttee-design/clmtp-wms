import { useMemo, useState } from "react"
import { articlesACommander, derniersMouvements, jauge, totauxSemaine } from "../accueilMagasin.js"
import { commencerReception, receptionLaissee } from "../debutReception.js"
import { NUM_BL_MAX, nommerBl } from "../numeroBl.js"
import { formatQuantite } from "../quantites.js"
import { CodeBarres } from "./CodeBarres.jsx"

const ARTICLES_MONTRES = 6
const MOUVEMENTS_MONTRES = 5

function DebutReception({ utilisateur, siteId, onOuvrir }) {
  const [numBl, setNumBl] = useState("")
  const [erreur, setErreur] = useState(null)
  const laissee = receptionLaissee(utilisateur, siteId)
  if (laissee.enCours) return (
    <div>
      <h1>Réception en cours</h1>
      <p>{laissee.numBl ? nommerBl(laissee.numBl) : "N° de BL à saisir"}, {laissee.nbLignes} ligne{laissee.nbLignes > 1 ? "s" : ""}.</p>
      <button type="button" className="mag-fort" onClick={onOuvrir}>Reprendre la réception</button>
    </div>
  )
  const commencer = e => {
    e.preventDefault()
    const refus = commencerReception(utilisateur, siteId, numBl)
    setErreur(refus)
    if (!refus) onOuvrir()
  }
  return (
    <form onSubmit={commencer} noValidate>
      <h1>Une livraison ?</h1>
      <p>Saisissez le n° de BL, puis scannez les articles à la suite.</p>
      {laissee.erreur && <p role="alert" className="mag-refus">{laissee.erreur}</p>}
      <div className="mag-ligne">
        <input value={numBl} onChange={e => { setNumBl(e.target.value); setErreur(null) }} maxLength={NUM_BL_MAX} autoComplete="off"
          aria-label="N° de BL" placeholder="N° de BL" aria-invalid={erreur ? true : undefined} aria-describedby={erreur ? "accueil-refus" : undefined}/>
        <button type="submit" className="mag-fort">Commencer la réception</button>
      </div>
      {erreur && <p role="alert" id="accueil-refus" className="mag-refus">{erreur}</p>}
    </form>
  )
}

function Article({ article, rang, onCommander }) {
  const { remplissage, niveau } = jauge(article.stock, article.minimum)
  const stock = formatQuantite(article.stock)
  const minimum = formatQuantite(article.minimum)
  return (
    <li className={`mag-article ${niveau}`} style={{ "--w": `${remplissage}%`, "--rang": rang }}>
      <div className="mag-nom"><b>{article.nom}</b><span>{[article.id, article.fournisseur].filter(Boolean).join(", ")}</span></div>
      <div className="mag-jauge" role="img" aria-label={`${stock} en stock, minimum ${minimum}`} title={`Minimum : ${minimum}`}><i/></div>
      <div className="mag-qte">{stock}</div>
      {onCommander && <button type="button" className="mag-second" aria-label={`Commander ${article.nom}`} onClick={() => onCommander(article.id)}>Commander</button>}
    </li>
  )
}

function ACommander({ articles, avecMinimum, onCommander, onToutVoir }) {
  return (
    <section className="mag-bloc" aria-labelledby="accueil-commander">
      <h2 id="accueil-commander">À commander {articles.length > 0 && <small>le trait marque le minimum</small>}</h2>
      {articles.length === 0 && <p className="mag-vide">{avecMinimum > 0 ? "Rien à commander : aucun article n'est sous son minimum." : "Aucun minimum n'est défini pour ce site : l'application ne peut pas dire quoi commander."}</p>}
      {articles.length > 0 && <ul className={onCommander ? "mag-articles" : "mag-articles sans-bouton"}>
        {articles.slice(0, ARTICLES_MONTRES).map((a, i) => <Article key={`${a.id} ${i}`} article={a} rang={i} onCommander={onCommander}/>)}
      </ul>}
      {articles.length > ARTICLES_MONTRES && (onToutVoir
        ? <button type="button" className="mag-second mag-tout" onClick={onToutVoir}>Voir les {articles.length} articles</button>
        : <p className="mag-vide">{articles.length} articles sous leur minimum au total.</p>)}
    </section>
  )
}

function Semaine({ semaine }) {
  const { jours, entrees, sorties, incomplet } = semaine
  const plafond = Math.max(...jours.flatMap(j => [j.entrees, j.sorties]))
  return (
    <section className="mag-bloc" aria-labelledby="accueil-semaine">
      <h2 id="accueil-semaine">Cette semaine <small>nombre de mouvements</small></h2>
      {plafond === 0 && <p className="mag-vide">Aucun mouvement depuis lundi.</p>}
      {plafond > 0 && <ul className="mag-graphe" style={{ "--jours": jours.length }}>
        {jours.map((j, i) => (
          <li key={j.nom} style={{ "--rang": i }}>
            <span className="mag-lecteur">{j.nom} : {j.entrees} entrées, {j.sorties} sorties</span>
            {[j.entrees, j.sorties].map((n, k) => <i key={k} aria-hidden="true" style={{ "--h": n / plafond }} className={k ? "sortie" : "entree"}>{n > 0 && <em>{n}</em>}</i>)}
            <span aria-hidden="true" className="mag-jour">{j.nom}</span>
          </li>
        ))}
      </ul>}
      {plafond > 0 && <p className="mag-legende"><span className="entree">Entrées : {entrees}</span><span className="sortie">Sorties : {sorties}</span></p>}
      {incomplet && <p className="mag-vide">Début de semaine incomplet : seuls les 500 derniers mouvements sont chargés.</p>}
    </section>
  )
}

function Derniers({ mouvements }) {
  return (
    <section className="mag-bloc" aria-labelledby="accueil-mouvements">
      <h2 id="accueil-mouvements">Derniers mouvements</h2>
      {mouvements.length === 0 && <p className="mag-vide">Aucun mouvement enregistré sur ce site.</p>}
      {mouvements.length > 0 && <ul className="mag-mouvements">
        {mouvements.map(m => (
          <li key={m.id}>
            <span>{m.quand}</span>
            <div><b>{m.nom}</b><em>{m.origine}</em></div>
            <strong className={m.entree ? "plus" : "moins"}>{m.entree ? "+" : "−"}{formatQuantite(m.quantite)}</strong>
          </li>
        ))}
      </ul>}
    </section>
  )
}

/**
 * Accueil du magasin (ordinateur). droits : { reception, commander, mouvements }, pages que le compte peut ouvrir.
 * onCommander(idArticle | null) mène au parcours « À commander ».
 */
export default function AccueilMagasin({ products, stockOverrides, seuilsOverrides, equivalences, mouvements, utilisateur, siteId, droits, onReception, onCommander }) {
  const aCommander = useMemo(() => articlesACommander(products, { stockOverrides, seuilsOverrides, equivalences }), [products, stockOverrides, seuilsOverrides, equivalences])
  const maintenant = new Date()
  return (
    <div className="mag-accueil">
      <div className="mag-hero">
        {droits.reception
          ? <DebutReception key={siteId} utilisateur={utilisateur} siteId={siteId} onOuvrir={onReception}/>
          : <div><h1>Magasin</h1><p>Le stock à surveiller et l'activité de la semaine.</p></div>}
        <CodeBarres/>
      </div>
      <div className="mag-corps">
        <ACommander {...aCommander} onCommander={droits.commander ? onCommander : null} onToutVoir={droits.commander ? () => onCommander(null) : null}/>
        <div className="mag-colonne">
          <Semaine semaine={totauxSemaine(mouvements, maintenant)}/>
          {droits.mouvements && <Derniers mouvements={derniersMouvements(mouvements, maintenant, MOUVEMENTS_MONTRES)}/>}
        </div>
      </div>
    </div>
  )
}
