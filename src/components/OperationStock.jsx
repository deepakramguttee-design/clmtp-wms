import { useEffect, useRef, useState } from "react"
import { apercuRemplacement, apercuRestauration } from "../db.js"
import { envoyerDemande, nouvelleDemande, oublierDemande } from "../envoiStock.js"
import { Avis, Bouton } from "./ReceptionScanVues.jsx"
import { Apercu, Confirmation, Resultat, ResultatInconnu, Titre } from "./RemplacerStockVues.jsx"

/**
 * Aperçu → confirmation → envoi → résultat, pour un remplacement ou une restauration.
 * operation : { type, titre, lignes?, analyse?, fichier?, motif?, sauvegardeId?, demande? }
 * demande : envoi précédent resté sans réponse, à vérifier avant tout.
 */
export default function OperationStock({ operation, site, depart, utilisateur, onOccupe, onFait, onAnnuler, onAbandonner, onTerminer }) {
  const restauration = operation.type === "restauration"
  const [apercu, setApercu] = useState(null)
  const [erreur, setErreur] = useState("")
  const [avis, setAvis] = useState("")
  const [saisie, setSaisie] = useState("")
  const [occupe, setOccupe] = useState(false)
  const [inconnu, setInconnu] = useState(operation.demande ? { message: "" } : null)
  const [resultat, setResultat] = useState(null)
  const [aJour, setAJour] = useState(null)
  const enCours = useRef(false) // garde-fou synchrone : un double appui n'envoie qu'une demande
  const demande = useRef(operation.demande ?? null)
  const monte = useRef(false)

  const chargerApercu = async () => {
    setApercu(null); setErreur("")
    try {
      const recu = restauration
        ? await apercuRestauration(operation.sauvegardeId, depart)
        : await apercuRemplacement(site.id, operation.lignes, depart)
      if (monte.current) setApercu(recu)
    } catch (e) { if (monte.current) setErreur(e.message) }
  }
  useEffect(() => {
    monte.current = true
    if (!operation.demande) chargerApercu()
    return () => { monte.current = false }
  }, [])

  const suites = {
    fait: async r => {
      setInconnu(null); setResultat(r.resultat)
      const relu = await onFait()
      if (monte.current) setAJour(relu)
    },
    // La base a bougé entre l'aperçu et la confirmation : rien n'est écrit, il faut relire les chiffres.
    perime: () => {
      demande.current = null
      setInconnu(null); setSaisie("")
      setAvis("Le stock a changé depuis l'aperçu : rien n'a été modifié. Voici le nouvel aperçu, relisez-le avant de confirmer.")
      return chargerApercu()
    },
    // La demande et sa clé sont gardées : réessayer renvoie exactement la même.
    occupe: () => {
      setInconnu(null)
      if (apercu) { setErreur("Le stock est utilisé par une autre opération : rien n'a été modifié. Attendez quelques secondes, puis réessayez."); return }
      // Vérification lancée page rechargée, donc sans aperçu à l'écran : on en montre un neuf.
      demande.current = null
      setAvis("Le stock était utilisé par une autre opération : rien n'a été modifié. Voici un nouvel aperçu.")
      return chargerApercu()
    },
    refus: r => { demande.current = null; setErreur(`Rien n'a été modifié. ${r.message}`) },
    inconnu: r => setInconnu({ message: r.message }),
  }

  const envoyer = async () => {
    if (enCours.current) return
    enCours.current = true
    setOccupe(true); onOccupe(true); setErreur(""); setAvis("")
    try {
      demande.current ??= nouvelleDemande(utilisateur, {
        type: operation.type, siteId: site.id, empreinte: apercu.empreinte, lignes: operation.lignes,
        motif: operation.motif, fichier: operation.fichier, sauvegardeId: operation.sauvegardeId,
      })
      const r = await envoyerDemande(demande.current, depart, Boolean(inconnu))
      await suites[r.etat](r)
    } finally {
      enCours.current = false
      setOccupe(false); onOccupe(false)
    }
  }

  if (resultat) return <Resultat resultat={resultat} restauration={restauration} nomSite={site.label} aJour={aJour} onTerminer={onTerminer}/>
  if (inconnu) return <ResultatInconnu demande={demande.current} message={inconnu.message} occupe={occupe} onVerifier={envoyer}
    onAbandonner={() => { oublierDemande(demande.current); onAbandonner() }}/>
  return (
    <section className="mag-bloc rst-pile">
      <Titre note={operation.fichier || site.label}>{operation.titre}</Titre>
      {avis && <Avis ton="attention">{avis}</Avis>}
      {!apercu && !erreur && <p role="status">Calcul de l'aperçu, rien n'est modifié…</p>}
      {apercu && <Apercu apercu={apercu} analyse={operation.analyse} lignes={operation.lignes} restauration={restauration}/>}
      {erreur && <Avis ton="erreur">{erreur}</Avis>}
      {apercu && <Confirmation nomSite={site.label} action={restauration ? "Restaurer le stock" : "Remplacer le stock"} saisie={saisie} onSaisie={setSaisie}
        occupe={occupe} onConfirmer={envoyer} onAnnuler={onAnnuler}/>}
      {!apercu && erreur && <div className="rec-pied"><Bouton ton="fort" onClick={chargerApercu}>Réessayer</Bouton><Bouton onClick={onAnnuler}>Annuler</Bouton></div>}
    </section>
  )
}
