import { useCallback, useEffect, useRef, useState } from "react"
import { useAuth } from "../../AuthContext.jsx"
import { apresPanne, creerSaisies, ecranPorte } from "../../tablette.js"
import { etatTablette } from "../../tabletteDb.js"
import EcranTablette from "./EcranTablette.jsx"
import LogoTablette from "./LogoTablette.jsx"

const ATTENTE_MS = 4000 // au-delà, un compte jamais reconnu comme tablette entre dans l'application
const REPRISE_MS = 30000
const CLE_APPAREIL = "clmtp_tablette_v1" // { compte, site } : aucun nom, code ni jeton

function lireAppareil() {
  try { return JSON.parse(localStorage.getItem(CLE_APPAREIL)) } catch { return null }
}
function noterAppareil(compte, tablette) {
  try {
    if (tablette) localStorage.setItem(CLE_APPAREIL, JSON.stringify({ compte, site: tablette.site }))
    else if (lireAppareil()?.compte === compte) localStorage.removeItem(CLE_APPAREIL)
  } catch { /* stockage refusé : la base reste interrogée à chaque ouverture */ }
}

/**
 * À l'ouverture : un compte déclaré comme tablette n'a que l'écran d'atelier, tous les autres ont l'application.
 * Seul un lecteur peut être une tablette (contrat de la base) : les autres rôles ne sont pas interrogés.
 */
export default function PorteTablette({ children }) {
  const { authUser, profil, signOut } = useAuth()
  const compte = authUser?.id ?? null
  const [reponse, setReponse] = useState(null)
  const [delaiPasse, setDelaiPasse] = useState(false)
  // Gardées ici : une saisie à vérifier survit à tout ce qui se démonte dessous.
  const saisies = useRef(null)
  saisies.current ??= creerSaisies()

  const appareil = lireAppareil()
  const dejaTablette = Boolean(compte) && appareil?.compte === compte
  const aVerifier = Boolean(compte) && (profil ? profil.role === "lecteur" : dejaTablette)
  const enPanne = reponse?.compte === compte && Boolean(reponse?.panne)

  const demander = useCallback(async () => {
    try {
      const tablette = await etatTablette()
      noterAppareil(compte, tablette)
      setReponse({ compte, tablette })
    } catch (e) { setReponse(r => apresPanne(r, compte, e.message)) }
  }, [compte])

  useEffect(() => {
    if (!aVerifier) return undefined
    setDelaiPasse(false)
    demander()
    const id = setTimeout(() => setDelaiPasse(true), ATTENTE_MS)
    window.addEventListener("online", demander)
    return () => { clearTimeout(id); window.removeEventListener("online", demander) }
  }, [aVerifier, demander])
  useEffect(() => {
    if (!aVerifier || !enPanne) return undefined
    const id = setInterval(demander, REPRISE_MS)
    return () => clearInterval(id)
  }, [aVerifier, enPanne, demander])

  const ecran = ecranPorte({ compte, role: profil?.role, reponse, dejaTablette, delaiPasse })
  if (ecran === "application") return children
  if (ecran === "tablette") return <EcranTablette tablette={reponse.tablette} saisies={saisies.current} onDeconnecter={signOut}/>
  return (
    <main className="tab tab-attente">
      {dejaTablette && <LogoTablette siteId={appareil.site} grand/>}
      {ecran === "panne" ? <>
        <p role="alert">{reponse.panne}</p>
        <button type="button" className="mag-fort" onClick={demander}>Réessayer</button>
      </> : <p role="status">Chargement…</p>}
    </main>
  )
}
