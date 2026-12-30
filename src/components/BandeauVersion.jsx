import { useEffect, useState } from "react"

const VERIFICATION_MS = 30 * 60 * 1000

/**
 * Annonce une nouvelle version déjà téléchargée. L'app ne se recharge jamais seule : une saisie en cours serait perdue.
 * Le service worker prend la main dès qu'il est prêt (skipWaiting) : « controllerchange » signale que cette page est périmée.
 */
export default function BandeauVersion() {
  const [prete, setPrete] = useState(false)
  const [reportee, setReportee] = useState(false)

  useEffect(() => {
    const sw = navigator.serviceWorker
    if (!sw) return undefined
    let dejaControlee = Boolean(sw.controller) // première visite : la prise de contrôle n'est pas une mise à jour
    const changer = () => { if (dejaControlee) { setPrete(true); setReportee(false) } dejaControlee = true }
    const verifier = () => {
      if (document.hidden) return
      setReportee(false)
      sw.getRegistration().then(r => r?.update()).catch(() => {}) // hors ligne : nouvel essai au prochain passage
    }
    sw.addEventListener("controllerchange", changer)
    document.addEventListener("visibilitychange", verifier)
    const minuterie = setInterval(verifier, VERIFICATION_MS)
    return () => { sw.removeEventListener("controllerchange", changer); document.removeEventListener("visibilitychange", verifier); clearInterval(minuterie) }
  }, [])

  if (!prete || reportee) return null
  return (
    <div className="bandeau-version" role="status">
      <p><b>Nouvelle version disponible.</b> Terminez votre saisie avant de mettre à jour.</p>
      <button type="button" className="fort" onClick={() => window.location.reload()}>Mettre à jour</button>
      <button type="button" onClick={() => setReportee(true)}>Plus tard</button>
    </div>
  )
}
