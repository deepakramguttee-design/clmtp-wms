import { useCallback, useEffect, useRef, useState } from "react"
import { assembler, lireHistorique } from "../../historique.js"

const ATTENTE_FRAPPE = 300 // ms : une lecture par recherche, pas une par lettre
const DEPART = { lus: null, total: 0, fini: false, lecture: true, panne: "" }

/** Historique du site, lu lot par lot. Seule la dernière demande compte : une réponse en retard est ignorée. */
export default function useHistorique({ siteId, locaux, sens, recherche }) {
  const [etat, setEtat] = useState(DEPART)
  const [essai, setEssai] = useState(0)
  const demande = useRef(0), occupe = useRef(false), connus = useRef(new Set()), dernierLu = useRef(null)
  const locauxActuels = useRef(locaux)
  locauxActuels.current = locaux
  const cherche = recherche.trim()

  const lire = useCallback(async numero => {
    occupe.current = true
    setEtat(e => ({ ...e, lecture: true, panne: "" }))
    try {
      const lot = await lireHistorique({ siteId, sens, recherche: cherche, curseur: dernierLu.current })
      if (numero !== demande.current) return
      dernierLu.current = lot.lignes.at(-1) ?? dernierLu.current
      setEtat(e => ({ lus: [...(e.lus ?? []), ...lot.lignes], total: lot.total ?? e.total, fini: lot.fini, lecture: false, panne: "" }))
    } catch (e) {
      if (numero !== demande.current) return
      setEtat(prev => ({ ...prev, lecture: false, panne: e.message }))
    }
    occupe.current = false
  }, [siteId, sens, cherche])

  useEffect(() => {
    const numero = ++demande.current
    occupe.current = true
    dernierLu.current = null
    setEtat(DEPART)
    const minuterie = setTimeout(() => {
      connus.current = new Set(locauxActuels.current.map(m => String(m.id)))
      lire(numero)
    }, cherche ? ATTENTE_FRAPPE : 0)
    return () => { clearTimeout(minuterie); demande.current++ }
  }, [lire, essai, cherche])

  const suite = useCallback(() => { if (!occupe.current) lire(demande.current) }, [lire])
  const reessayer = () => (etat.lus ? suite() : setEssai(n => n + 1))
  const retirer = id => setEtat(e => (e.lus?.some(m => String(m.id) === String(id))
    ? { ...e, lus: e.lus.filter(m => String(m.id) !== String(id)), total: e.total - 1 } : e))

  const lignes = assembler({ lus: etat.lus, locaux, connus: connus.current, fini: etat.fini, sens, recherche: cherche })
  return { ...etat, lignes, total: etat.fini ? lignes.length : etat.total + lignes.length - (etat.lus?.length ?? 0), suite, reessayer, retirer }
}
