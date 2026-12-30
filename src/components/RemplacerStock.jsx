import { useMemo, useState } from "react"
import { ALL_PRODUCTS } from "../products.js"
import { SITE_STATIQUE } from "../catalogueSite.js"
import { lireDemande, oublierDemande } from "../envoiStock.js"
import { lireFichierStock } from "../fichierStock.js"
import { preparerDepart, preparerLignes } from "../remplacerStock.js"
import { Avis, Bouton } from "./ReceptionScanVues.jsx"
import OperationStock from "./OperationStock.jsx"
import SauvegardesStock from "./SauvegardesStock.jsx"
import { ChoixFichier, dateHeure } from "./RemplacerStockVues.jsx"

const FICHIER_MAX = 100
const reprendre = demande => ({ type: demande.type, titre: "Nouvel aperçu", lignes: demande.lignes, fichier: demande.fichier, motif: demande.motif, sauvegardeId: demande.sauvegardeId, demande })
const estIncomplete = d => d?.type === "remplacement" && !d.lignes

/**
 * Remplacer tout le stock d'un site par un fichier, ou restaurer une sauvegarde. Administrateur seulement (la base le vérifie).
 * onRemplace() recharge les données de l'application et rend true si tout a été relu.
 */
export default function RemplacerStock({ site, utilisateur, onRemplace, onModele, onFermer }) {
  const [enAttente, setEnAttente] = useState(() => lireDemande(utilisateur, site.id))
  const [operation, setOperation] = useState(() => (enAttente && !estIncomplete(enAttente) ? reprendre(enAttente) : null))
  const [vue, setVue] = useState("remplacer")
  const [analyse, setAnalyse] = useState(null)
  const [fichierLu, setFichierLu] = useState(null)   // gardé pour relire un autre onglet du même fichier
  const [erreur, setErreur] = useState("")
  const [lecture, setLecture] = useState(false)
  const [occupe, setOccupe] = useState(false)
  // Le serveur lit l'état avant dans la base ; pour clmtp_sable, il lui faut aussi le catalogue statique de l'application.
  const depart = useMemo(() => (site.id === SITE_STATIQUE ? preparerDepart(ALL_PRODUCTS) : []), [site.id])
  const demandeACompleter = !operation && estIncomplete(enAttente) ? enAttente : null

  // Une demande restée sans réponse passe avant un nouveau remplacement.
  const allerA = v => {
    const d = lireDemande(utilisateur, site.id)
    setEnAttente(d)
    setVue(v); setAnalyse(null); setErreur("")
    setOperation(v === "remplacer" && d && !estIncomplete(d) ? reprendre(d) : null)
  }

  const choisir = async (fichier, onglet = null) => {
    setErreur(""); setAnalyse(null); setFichierLu(fichier); setLecture(true)
    try {
      const lue = await lireFichierStock(fichier, { onglet })
      setAnalyse(lue)
      if (!lue.valide) return
      const lignes = preparerLignes(lue)
      setOperation(demandeACompleter
        ? reprendre({ ...demandeACompleter, lignes })
        : { type: "remplacement", titre: "Aperçu du remplacement", lignes, analyse: lue, fichier: lue.fichier, motif: `fichier ${lue.fichier.slice(0, FICHIER_MAX)}` })
    } catch (e) { setErreur(e.message) } finally { setLecture(false) }
  }

  return (
    <div className="rst">
      <div className="rst-tete">
        <h1>Remplacer le stock, {site.label}</h1>
        <Bouton onClick={onFermer} disabled={occupe}>Retour au catalogue</Bouton>
      </div>
      <div className="rec-mode">
        <button type="button" aria-pressed={vue === "remplacer"} disabled={occupe} onClick={() => allerA("remplacer")}>Remplacer</button>
        <button type="button" aria-pressed={vue === "sauvegardes"} disabled={occupe} onClick={() => allerA("sauvegardes")}>Sauvegardes</button>
      </div>
      {operation && <OperationStock key={`${operation.type} ${operation.sauvegardeId ?? ""}`} operation={operation} site={site} depart={depart} utilisateur={utilisateur}
        onOccupe={setOccupe} onFait={() => { setEnAttente(null); return onRemplace() }} onTerminer={onFermer}
        onAnnuler={() => allerA(vue)} onAbandonner={() => allerA("sauvegardes")}/>}
      {!operation && vue === "sauvegardes" && <SauvegardesStock site={site}
        onChoisir={s => setOperation({ type: "restauration", titre: `Restaurer la sauvegarde du ${dateHeure(s.cree_le)}`, sauvegardeId: s.id })}/>}
      {!operation && vue === "remplacer" && (
        <ChoixFichier analyse={analyse} erreur={erreur} lecture={lecture} onFichier={f => choisir(f)} onOnglet={nom => choisir(fichierLu, nom)} onModele={onModele}>
          {demandeACompleter && (
            <Avis ton="attention" titre="Un remplacement est resté sans réponse">
              <p>Demande du {dateHeure(demandeACompleter.date)}. Choisissez de nouveau le même fichier, « {demandeACompleter.fichier} », pour vérifier s'il est fait.</p>
              <Bouton onClick={() => { oublierDemande(demandeACompleter); allerA("sauvegardes") }}>Abandonner et voir les sauvegardes</Bouton>
            </Avis>
          )}
        </ChoixFichier>
      )}
    </div>
  )
}
