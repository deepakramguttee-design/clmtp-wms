import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { appliquerMouvements } from "../db.js"
import { rechercherArticle } from "../rechercheArticle.js"
import * as Reception from "../receptionScan.js"
import { chargerBrouillon, effacerBrouillon, sauverBrouillon, suivreBrouillon } from "../brouillonReception.js"
import { ECRAN_ETROIT, POINTEUR_TACTILE, receptionAffichee } from "../posteReception.js"
import { nommerBl } from "../numeroBl.js"
import { ChampNumBl, useControleBl } from "./ControleBl.jsx"
import { useDouchette } from "./useDouchette.js"
import { useMedia } from "./useMedia.js"
import { CodeBarres } from "./CodeBarres.jsx"
import { Avis, Bouton, BoutonConfirme, ChampTexte, CodeATraiter, Recapitulatif, TableauLignes, pluriel } from "./ReceptionScanVues.jsx"

const MARGE_BARRES = 90 // px : barres fixes d'une fenêtre rétrécie
const { estCommencee } = Reception

/** Une réception a-t-elle été laissée en cours dans ce navigateur ? */
export const receptionEnCours = (utilisateur, siteId) => {
  const { liste } = chargerBrouillon(utilisateur, siteId)
  return liste !== null && estCommencee(liste)
}

// ref = valeur immédiate : deux scans peuvent arriver avant le rendu suivant.
function useListeReception(utilisateur, siteId, enCours, surAutreOnglet) {
  const [depart] = useState(() => {
    const lu = chargerBrouillon(utilisateur, siteId)
    return { liste: lu.liste ?? Reception.nouvelleListe(), erreur: lu.erreur }
  })
  const [liste, setListe] = useState(depart.liste)
  const [alerte, setAlerte] = useState(depart.erreur)
  const ref = useRef(depart.liste)
  const montrer = suite => { ref.current = suite; setListe(suite) }
  const poser = suite => { montrer(suite); setAlerte(sauverBrouillon(utilisateur, siteId, suite).erreur) }
  const recommencer = () => { montrer(Reception.nouvelleListe()); setAlerte(effacerBrouillon(utilisateur, siteId).erreur) }
  useEffect(() => suivreBrouillon(utilisateur, siteId, () => {
    if (enCours.current) return
    montrer(chargerBrouillon(utilisateur, siteId).liste ?? Reception.nouvelleListe())
    surAutreOnglet()
  }), [utilisateur, siteId])
  return { liste, ref, poser, recommencer, alerte }
}

/**
 * Réception d'un BL par scan. À monter avec key = utilisateur + site.
 * onEnregistre({ mouvements, stocks }) : met à jour le stock et l'historique affichés.
 */
export default function ReceptionScan({ products, siteId, utilisateur, role, voitPrix, onEnregistre }) {
  const enCours = useRef(false) // garde-fou synchrone : un double clic n'envoie qu'une fois
  const [code, setCode] = useState("")
  const [message, setMessage] = useState(null) // { ton, texte, discret } ; discret = ne déplace pas la page
  const [recap, setRecap] = useState(false)
  const [envoi, setEnvoi] = useState(false)
  const champScan = useRef(null)
  const zoneAvis = useRef(null)
  const zoneMessage = useRef(null)
  const controleBl = useControleBl()
  const { liste, ref, poser, recommencer, alerte } = useListeReception(utilisateur, siteId, enCours, () => setRecap(false))
  const figee = envoi || Reception.estFigee(liste)
  const sansIssue = Reception.estSansIssue(liste, Date.now())

  const tactile = useMedia(POINTEUR_TACTILE)
  const etroit = useMedia(ECRAN_ETROIT)
  // Masqué, l'écran reste monté : rien n'est perdu si la fenêtre change de taille.
  const affichee = receptionAffichee({ tactile, etroit, commencee: envoi || code !== "" || estCommencee(liste), role })

  const dire = (ton, texte) => setMessage({ ton, texte })
  const allerAuScan = () => champScan.current?.focus()
  // Curseur prêt à l'ouverture, et au retour d'une fenêtre (récapitulatif, doublon) ou d'un envoi.
  useEffect(() => { if (affichee && !recap && !envoi) allerAuScan() }, [affichee, recap, envoi])

  // Le bouton de validation est en bas de la liste, les avis en haut : on les amène à l'écran.
  useEffect(() => { if (Reception.estFigee(liste)) zoneAvis.current?.scrollIntoView({ block: "nearest" }) }, [liste.etat])
  useEffect(() => { if (message && !message.discret) zoneMessage.current?.scrollIntoView({ block: "nearest" }) }, [message])

  // operation(liste) → { liste, erreur }. Renvoie true si elle a réussi.
  const modifier = operation => {
    if (enCours.current) { dire("erreur", "Enregistrement en cours : patientez."); return false }
    const r = operation(ref.current)
    if (r.erreur) { dire("erreur", r.erreur); return false }
    poser(r.liste)
    setMessage(null)
    return true
  }
  const effacer = () => { recommencer(); setMessage(null); setTimeout(allerAuScan) } // après le rendu : le champ était peut-être masqué

  const scanner = lu => {
    if (recap || enCours.current) { dire("erreur", `Scan « ${lu} » non compté : une validation était ouverte.`); return }
    if (!modifier(l => Reception.ajouterScan(l, lu, products))) return
    const { article } = rechercherArticle(lu, products)
    if (article) setMessage({ ton: "succes", texte: `+1 ${article.name || article.id}`, discret: true })
    else dire("attention", `Code « ${lu.trim()} » à traiter ci-dessous.`)
  }
  const validerSaisie = () => { if (code.trim()) scanner(code); setCode(""); allerAuScan() }

  useDouchette({
    actif: affichee,
    surScan: ({ code: lu, champ, restaurer }) => {
      if (champ && champ === champScan.current) { setCode(""); scanner(lu ?? champ.value); return }
      // Les n° de BL et de BDC ont souvent leur propre code-barres : seul un code d'article en est retiré.
      const estArticle = lu && rechercherArticle(lu, products).statut === "exact"
      if (champ?.closest("[data-scan-permis]") && !estArticle) { allerAuScan(); return }
      restaurer()
      if (!recap) allerAuScan()
      if (lu) scanner(lu)
      else dire("erreur", "Scan reçu pendant une frappe, non compté : scannez à nouveau.")
    },
    surEntree: champ => {
      if (champ === champScan.current) { validerSaisie(); return true }
      if (!champ.closest("[data-scan-permis]") && champ.dataset.retourScan === undefined) return false
      allerAuScan()
      return true
    },
  })

  const ouvrirRecap = () => {
    // Un brouillon peut dater d'avant un remplacement du stock.
    const retiree = ref.current.lignes.find(l => !products.some(p => p.id === l.article.id))
    const erreur = Reception.erreurValidation(ref.current)
      || (retiree ? `${retiree.article.name || retiree.article.id} n'est plus dans le stock : supprimez cette ligne.` : null)
    if (erreur) { dire("erreur", erreur); return }
    setMessage(null)
    setRecap(true)
  }

  // Le brouillon (avec sa clé) est écrit AVANT l'appel : une page fermée pendant l'envoi se retrouve au rechargement.
  const envoyer = async () => {
    const reprise = ref.current.etat === "inconnu"
    const depart = Reception.commencerEnvoi(ref.current, siteId, Date.now())
    if (depart.erreur) { dire("erreur", depart.erreur); return }
    poser(depart.liste)
    const { cle, envoi: contenu } = depart.liste
    let resultat = null
    let echec = null
    try {
      resultat = await appliquerMouvements(contenu.siteId, contenu.lignes, contenu.communs, { cle, reprise })
    } catch (e) { echec = e }
    if (echec) {
      const suite = Reception.conclureEnvoi(depart.liste, echec)
      poser(suite)
      if (suite.etat === "saisie") dire("erreur", `Rien n'a été enregistré. ${echec.message}`)
      else setMessage(null) // l'encadré « Résultat inconnu » ou « À vérifier » explique la suite
      return
    }
    recommencer() // liste vide, nouvelle clé, brouillon effacé
    onEnregistre(resultat)
    const n = contenu.lignes.length
    dire("succes", `Réception enregistrée : BL ${contenu.communs.numBl}, ${n} ligne${n > 1 ? "s" : ""}.`)
  }

  const valider = async () => {
    if (enCours.current) return
    enCours.current = true
    setEnvoi(true)
    try {
      // Au renvoi, pas de contrôle : le BL trouvé pourrait être justement celui-ci.
      if (ref.current.etat === "saisie") {
        const { numBl, lignes } = ref.current
        const articles = lignes.map(({ article }) => ({ articleId: article.id, fournisseur: article.fournisseur }))
        if (!await controleBl.controler(siteId, numBl, articles)) return
      }
      await envoyer()
    } finally {
      enCours.current = false
      setEnvoi(false)
      setRecap(false)
    }
  }

  const surRaccourci = e => {
    if (e.key !== "Enter" || !e.ctrlKey || e.repeat || recap || figee) return
    e.preventDefault()
    ouvrirRecap()
  }

  if (!affichee) return (
    <section aria-label="Réception par scan" className="rec rec-avis">
      {alerte && <Avis ton="attention">{alerte}</Avis>}
      {message && <Avis ton={message.ton}>{message.texte}</Avis>}
      <Avis ton="attention">La réception se fait sur l'ordinateur du magasin.</Avis>
    </section>
  )

  const numBl = liste.numBl.trim()
  return (
    <section aria-label="Réception par scan" onKeyDown={surRaccourci} className="rec">
      <div className="mag-hero rec-hero">
        <div>
          <h3>{numBl ? nommerBl(numBl) : "Une livraison ?"}</h3>
          <p>{figee ? "Cette liste ne peut plus être modifiée." : numBl ? "Scannez les articles à la suite." : "Saisissez le n° de BL, puis scannez les articles à la suite."}</p>
          {alerte && <div className="rec-avis"><Avis ton="attention">{alerte}</Avis></div>}

          <div ref={zoneAvis} className="rec-avis" style={{ scrollMargin: MARGE_BARRES }}>
            {sansIssue && (
              <Avis ton="erreur" titre="À vérifier dans l'historique">
                <p>{liste.etat === "dejaServie" ? Reception.DEJA_SERVIE : "Cet envoi est resté trop longtemps sans réponse pour être renvoyé sans risque. Vérifiez dans l'historique si ce BL est enregistré."}</p>
                <BoutonConfirme libelle="J'ai vérifié, effacer cette liste" question="Effacer définitivement cette liste ?" oui="Effacer" onOui={effacer}/>
              </Avis>
            )}
            {liste.etat === "inconnu" && !sansIssue && (
              <Avis ton="attention" titre="Résultat inconnu">
                <p>La réponse n'est pas arrivée : le BL {numBl} est peut-être déjà enregistré. Renvoyez-le tel quel : il ne sera compté qu'une seule fois.</p>
                <Bouton ton="fort" disabled={envoi} onClick={valider}>Renvoyer à l'identique</Bouton>
              </Avis>
            )}
            {liste.etat === "envoi" && <Avis ton="attention">Enregistrement du BL {numBl}…</Avis>}
          </div>

          <fieldset disabled={figee} className="rec-champs">
            <div data-scan-permis=""><ChampNumBl valeur={liste.numBl} onChange={numBl => modifier(l => Reception.modifierEntete(l, { numBl }))}/></div>
            <div data-scan-permis="">
              <ChampTexte libelle="N° BDC" note="(facultatif)" value={liste.numBdc} onChange={e => modifier(l => Reception.modifierEntete(l, { numBdc: e.target.value }))} style={{ fontFamily: "monospace" }}/>
            </div>
          </fieldset>

          {!figee && (
            <div className="rec-scan">
              <label>
                <span>Scanner ou taper un code article</span>
                <input ref={champScan} type="text" autoComplete="off" autoCapitalize="off" spellCheck={false} value={code} onChange={e => setCode(e.target.value)} placeholder="Code-barres, référence…"/>
              </label>
              <Bouton ton="fort" disabled={!code.trim()} onClick={validerSaisie}>Ajouter</Bouton>
            </div>
          )}
          <div ref={zoneMessage} className="rec-message" style={{ scrollMargin: MARGE_BARRES }}>
            {message && <Avis ton={message.ton}>{message.texte}</Avis>}
          </div>
        </div>
        <CodeBarres signal={message?.discret ? message : null}/>
      </div>

      <div className="rec-corps">
        {liste.aTraiter.length > 0 && (
          <div className="mag-bloc rec-atraiter">
            <h4>À traiter ({liste.aTraiter.length})</h4>
            <ul>
              {liste.aTraiter.map(a => (
                <CodeATraiter key={a.id} element={a} products={products} figee={figee}
                  onChoisir={article => { modifier(l => Reception.resoudreATraiter(l, a.id, article)); allerAuScan() }}
                  onIgnorer={() => { modifier(l => Reception.supprimerATraiter(l, a.id)); allerAuScan() }}/>
              ))}
            </ul>
          </div>
        )}

        <div className="mag-bloc">
          <h4>Articles reçus <small>{pluriel(liste.lignes.length, "ligne")}</small></h4>
          {liste.lignes.length === 0 && <p className="mag-vide">Aucun article scanné. Chaque scan du même article ajoute 1 à sa quantité.</p>}
          {liste.lignes.length > 0 && (
            <TableauLignes lignes={liste.lignes} figee={figee} voitPrix={voitPrix}
              onModifier={(id, champs) => modifier(l => Reception.modifierLigne(l, id, champs))}
              onSupprimer={id => { modifier(l => Reception.supprimerLigne(l, id)); allerAuScan() }}
              onSeparer={(id, quantite) => {
                const reussi = modifier(l => Reception.separerLigne(l, id, quantite))
                if (reussi) allerAuScan()
                return reussi
              }}/>
          )}
          {!Reception.estFigee(liste) && (
            <div className="rec-pied">
              <Bouton ton="fort" disabled={envoi} onClick={ouvrirRecap}>Valider la réception (Ctrl + Entrée)</Bouton>
              {estCommencee(liste) && <BoutonConfirme libelle="Vider la liste" question="Tout effacer ?" oui="Vider" disabled={envoi} onOui={effacer}/>}
            </div>
          )}
        </div>
      </div>
      {recap && <Recapitulatif liste={liste} voitPrix={voitPrix} envoi={envoi} onRetour={() => setRecap(false)} onEnregistrer={valider}/>}
      {controleBl.fenetre && createPortal(controleBl.fenetre, document.body)}
    </section>
  )
}
