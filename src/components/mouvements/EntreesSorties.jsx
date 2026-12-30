import { useCallback, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { appliquerMouvement, appliquerMouvements, listerDestinations } from "../../db.js"
import { estRefusDestination, libelleChoix, phraseSortie } from "../../destination.js"
import { estResponsable, voitLesCouts } from "../../navigation.js"
import { ECRAN_ETROIT, POINTEUR_TACTILE, receptionAffichee } from "../../posteReception.js"
import { AVIS_REPRISE, INFOS_VIDES, MOTIFS_ENTREE, ajouterEnTete, analyserLignes, avisInfos, demandeMouvement, nouvelleLigne } from "../../saisieMouvement.js"
import { useControleBl } from "../ControleBl.jsx"
import ReceptionScan, { receptionEnCours } from "../ReceptionScan.jsx"
import { Avis, Bouton } from "../ReceptionScanVues.jsx"
import useDestination from "../useDestination.js"
import { useMedia } from "../useMedia.js"
import ChoixSaisie from "./ChoixSaisie.jsx"
import ConfirmerMouvement from "./ConfirmerMouvement.jsx"
import FormulaireMouvement from "./FormulaireMouvement.jsx"
import HistoriqueMouvements from "./HistoriqueMouvements.jsx"
import Totaux from "./Totaux.jsx"

/** Ce que le récapitulatif montre sous les articles. */
const detailsDe = (type, infos, choix) => (type === "sortie" ? [["Pour", libelleChoix(choix)]] : [
  ["Motif", MOTIFS_ENTREE.find(([valeur]) => valeur === infos.motif)[1]], ["N° de BL", infos.numBl.trim()], ["N° de BDC", infos.numBdc.trim()], ["Référence", infos.reference.trim()],
].filter(([, valeur]) => valeur))

/** Page « Entrées / Sorties ». Une entrée de marchandise se saisit sur l'ordinateur du magasin, ou partout pour un administrateur. */
export default function EntreesSorties({ mouvements, setMouvements, stockOverrides, setStockOverrides, siteId, products, user, navigateTo, setAutoOpenNewArticle, setOrdres }) {
  const tactile = useMedia(POINTEUR_TACTILE), etroit = useMedia(ECRAN_ETROIT)
  const [choix, setChoix] = useState(() => (receptionEnCours(user.id, siteId) ? "scan" : tactile || etroit ? "sortie" : "entree")) // une réception laissée en cours se rouvre
  const [lignes, setLignes] = useState(() => [nouvelleLigne()])
  const [infos, setInfos] = useState(INFOS_VIDES)
  const [recap, setRecap] = useState(false)
  const [envoi, setEnvoi] = useState(false)
  const [erreur, setErreur] = useState("")
  const [fait, setFait] = useState(null) // { titre, texte, reprise }
  const envoiEnCours = useRef(false) // garde-fou synchrone : un double clic n'envoie qu'un mouvement
  const zoneAvis = useRef(null)
  const controleBl = useControleBl() // alerte « BL déjà saisi » avant une entrée
  const pour = useDestination(useCallback(() => listerDestinations(siteId), [siteId]), () => setErreur(""))

  // Une saisie commencée sur l'ordinateur garde son sens si la fenêtre est rétrécie.
  const commencee = choix === "scan" ? receptionEnCours(user.id, siteId) : lignes.some(l => l.article || l.quantite) || Object.values(infos).some(Boolean)
  const reception = receptionAffichee({ tactile, etroit, commencee: choix !== "sortie" && commencee, role: user.role })
  const actif = reception ? choix : "sortie"
  const type = actif === "entree" ? "entree" : "sortie"
  const stockDe = p => stockOverrides[p.id] ?? p.stock ?? 0
  const { valides, avis } = analyserLignes(lignes, type)
  const manque = avis || avisInfos(type, infos) || (type === "sortie" ? pour.avis : "")

  useEffect(() => { if (!reception) setChoix("sortie") }, [reception]) // sans quoi la saisie suivante deviendrait une entrée
  useEffect(() => { if (fait) zoneAvis.current?.scrollIntoView({ block: "nearest" }) }, [fait])

  const recevoir = r => { // réponse de la base : elle seule donne les stocks et les lignes affichés
    setMouvements(prev => ajouterEnTete([...r.mouvements].reverse(), prev))
    setStockOverrides(prev => ({ ...prev, ...r.stocks }))
    if (r.ordre) setOrdres(prev => prev.map(o => (o.id === r.ordre.id ? r.ordre : o)))
  }
  const envoyer = async () => {
    const d = demandeMouvement(type, valides, infos, pour.destination)
    if (d.lignes.length > 1) return appliquerMouvements(siteId, d.lignes, d.communs) // tout ou rien côté serveur
    const r = await appliquerMouvement(siteId, { ...d.communs, ...d.lignes[0] })
    return { ...r, mouvements: [r.mouvement], stocks: { [d.lignes[0].articleId]: r.stock } }
  }
  const confirmer = async () => {
    if (envoiEnCours.current) return
    envoiEnCours.current = true
    setEnvoi(true); setErreur(""); setFait(null)
    try {
      const articles = valides.map(({ article }) => ({ articleId: article.id, fournisseur: article.fournisseur }))
      if (!await controleBl.controler(siteId, type === "entree" ? infos.numBl : "", articles)) return
      const r = await envoyer()
      recevoir(r)
      setFait({ titre: type === "entree" ? "Entrée enregistrée." : "Sortie enregistrée.", texte: type === "sortie" ? phraseSortie(r.mouvements[0]) : "", reprise: r.reprise })
      if (type === "sortie") pour.reussie()
      setLignes([nouvelleLigne()]); setInfos(INFOS_VIDES); setRecap(false)
    } catch (e) {
      const reel = e.hint === "STOCK_INSUFFISANT" ? e.details : null // le refus porte le stock réel : l'écran le reprend
      if (reel?.article_id && reel.disponible != null) setStockOverrides(prev => ({ ...prev, [reel.article_id]: Number(reel.disponible) }))
      pour.refusee(e)
      if (estRefusDestination(e)) setRecap(false)
      setErreur(e.message)
    } finally {
      envoiEnCours.current = false
      setEnvoi(false)
    }
  }
  const creerArticle = texte => {
    const nom = texte.trim()
    setAutoOpenNewArticle({ name: nom, id: nom.toUpperCase().replace(/\s+/g, "_") })
    navigateTo("stock")
  }

  return (
    <div className="mvt">
      <header className="mvt-tete"><h1>{reception ? "Entrées et sorties" : "Sorties de stock"}</h1><Totaux mouvements={mouvements} siteId={siteId}/></header>
      {reception
        ? <ChoixSaisie choix={actif} onChoix={c => { setErreur(""); setFait(null); setChoix(c) }}/>
        : <p className="mvt-note">{estResponsable(user.role) ? "Les entrées de marchandises sont faites par le magasin." : "Les réceptions de marchandises se font sur l'ordinateur du magasin."}</p>}
      <div ref={zoneAvis} className="mvt-avis">
        {fait && <Avis ton={fait.reprise ? "attention" : "succes"} titre={fait.titre}><p>{[fait.texte, fait.reprise && AVIS_REPRISE].filter(Boolean).join(". ")}</p><Bouton onClick={() => setFait(null)}>Fermer</Bouton></Avis>}
      </div>
      {/* Prix : cette page les montre à tous ceux qui y ont accès */}
      {actif === "scan"
        ? <ReceptionScan role={user.role} key={`${user.id} ${siteId}`} products={products} siteId={siteId} utilisateur={user.id} voitPrix onEnregistre={recevoir}/>
        : <FormulaireMouvement type={type} voitCout={voitLesCouts(user.role)} lignes={lignes} infos={infos} pour={pour} products={products} siteId={siteId} stockDe={stockDe} bloque={envoi} manque={manque} erreur={recap ? "" : erreur}
          onLigne={(cle, champs) => setLignes(prev => prev.map(l => (l.cle === cle ? { ...l, ...champs } : l)))} onAjouter={() => setLignes(prev => [...prev, nouvelleLigne()])}
          onRetirer={cle => setLignes(prev => prev.filter(l => l.cle !== cle))} onInfos={setInfos} onCreer={creerArticle} onValider={() => { setErreur(""); setRecap(true) }}/>}
      <HistoriqueMouvements siteId={siteId} mouvements={mouvements} admin={user.role === "admin"} onSupprime={m => setMouvements(prev => prev.filter(x => String(x.id) !== String(m.id)))}/>
      {recap && <ConfirmerMouvement type={type} lignes={valides} details={detailsDe(type, infos, pour.props.choix)} stockDe={stockDe} envoi={envoi} erreur={erreur} enPause={Boolean(controleBl.fenetre)}
        onRetour={() => { setRecap(false); setErreur("") }} onConfirmer={confirmer}/>}
      {controleBl.fenetre && createPortal(controleBl.fenetre, document.body)}
    </div>
  )
}
