import { useCallback, useEffect, useRef, useState } from "react"

const FORMATS = ["code_128", "code_39", "ean_13", "ean_8", "qr_code", "upc_a", "upc_e", "itf", "codabar", "data_matrix"]
const ABSENTE = "Lecture par caméra impossible sur ce navigateur : utilisez Chrome, ou saisissez le code."

/** Caméra de l'écran Scanner, branchée sur #scanner-video (ZoneCamera). surCode(code) reçoit le premier code lu, puis la caméra s'arrête. */
export function useCamera(surCode) {
  const [actif, setActif] = useState(false)
  const [erreur, setErreur] = useState("")
  const flux = useRef(null)
  const demande = useRef(0)
  const rappel = useRef(surCode)
  rappel.current = surCode

  const arreter = useCallback(() => {
    demande.current++
    flux.current?.getTracks().forEach(piste => piste.stop())
    flux.current = null
    setActif(false)
  }, [])
  useEffect(() => arreter, [arreter])

  const demarrer = async () => {
    arreter(); setErreur("")
    if (!("BarcodeDetector" in window)) { setErreur(ABSENTE); return }
    const numero = demande.current
    try {
      const recu = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } } })
      if (numero !== demande.current) { recu.getTracks().forEach(piste => piste.stop()); return } // écran quitté entre-temps
      flux.current = recu
      setActif(true)
    } catch { setErreur("Caméra refusée ou absente : autorisez-la, ou saisissez le code.") }
  }

  useEffect(() => {
    const video = actif && document.getElementById("scanner-video")
    if (!video) return undefined
    let image = 0, arrete = false
    const lire = async detecteur => {
      if (arrete) return
      const codes = await detecteur.detect(video).catch(() => []) // image pas encore prête
      if (arrete) return
      if (codes.length) { arreter(); rappel.current(codes[0].rawValue); return }
      image = requestAnimationFrame(() => lire(detecteur))
    }
    video.srcObject = flux.current
    video.play().then(() => lire(new window.BarcodeDetector({ formats: FORMATS }))).catch(() => { if (!arrete) { arreter(); setErreur(ABSENTE) } })
    return () => { arrete = true; cancelAnimationFrame(image) }
  }, [actif, arreter])

  return { actif, erreur, demarrer, arreter }
}
