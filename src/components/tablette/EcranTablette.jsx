import { useCallback, useEffect, useState } from "react"
import { fermerSession, listerNoms } from "../../tabletteDb.js"
import NomsTablette from "./NomsTablette.jsx"
import PaveCode from "./PaveCode.jsx"
import SessionTablette from "./SessionTablette.jsx"
import { useSite } from "./useSite.js"

// Affiché sur l'écran des noms : jamais de nom ni de contenu de la session précédente.
const FINS = {
  terminee: "",
  inactivite: "Session fermée après 2 minutes sans action, ou une heure d'utilisation.",
  expiree: "Session terminée. Touchez votre nom et retapez votre code.",
  refusee: "Session terminée. La dernière action n'a pas été enregistrée : retapez votre code pour la refaire.",
  doute: "Session terminée sans réponse de la base pour une saisie. La personne qui l'a faite doit retaper son code pour la vérifier.",
}

/** Écran d'une tablette d'atelier : noms, code, puis session d'une seule personne. tablette : { site, nom } ; saisies : gardées par la porte. */
export default function EcranTablette({ tablette, saisies, onDeconnecter }) {
  const [noms, setNoms] = useState([])
  const [panneNoms, setPanneNoms] = useState("")
  const [personne, setPersonne] = useState(null) // nom touché, code pas encore tapé
  const [session, setSession] = useState(null) // { jeton, personne, ouverteLe } : en mémoire seulement
  const [avis, setAvis] = useState("")
  const site = useSite(tablette.site)

  const chargerNoms = useCallback(async () => {
    try { setNoms(await listerNoms()); setPanneNoms("") } catch (e) { setPanneNoms(e.message) }
  }, [])
  useEffect(() => { if (!session) chargerNoms() }, [session, chargerNoms])

  const ouvrir = ({ jeton, personne: qui }) => {
    setPersonne(null); setAvis("")
    setSession({ jeton, personne: qui, ouverteLe: Date.now() })
    site.charger()
  }
  const finir = useCallback((motif, jeton) => {
    setSession(null); setPersonne(null); setAvis(FINS[motif] ?? "")
    fermerSession(jeton).catch(() => {}) // déjà fermée, ou réseau absent : la base la ferme seule après 2 minutes
  }, [])

  // key : une nouvelle session repart d'un écran neuf, rien de la précédente ne reste.
  if (session) return <SessionTablette key={session.jeton} session={session} site={site} noms={noms} saisies={saisies} siteId={tablette.site} onFin={finir}/>
  if (personne) return <PaveCode key={personne.id} personne={personne} siteId={tablette.site} onOuverte={ouvrir} onRetour={() => { setPersonne(null); setAvis("") }}/>
  return <NomsTablette tablette={tablette} noms={noms} panne={panneNoms} avis={avis} onReessayer={chargerNoms}
    onChoisir={p => { setAvis(""); setPersonne(p) }} onDeconnecter={onDeconnecter}/>
}
