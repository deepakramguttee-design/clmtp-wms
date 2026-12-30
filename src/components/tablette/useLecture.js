import { useCallback, useEffect, useRef, useState } from "react"

/** Lecture avec le jeton : { donnees, panne, relire }. lire doit être stable (useCallback). surErreur : fin de session. */
export function useLecture(lire, surErreur) {
  const [etat, setEtat] = useState({ donnees: null, panne: "" })
  const demande = useRef(0)
  const relire = useCallback(async () => {
    const numero = ++demande.current
    try {
      const donnees = await lire()
      if (numero === demande.current) setEtat({ donnees, panne: "" })
    } catch (e) {
      if (numero === demande.current && !surErreur(e)) setEtat(avant => ({ ...avant, panne: e.message }))
    }
  }, [lire, surErreur])
  useEffect(() => { relire(); return () => { demande.current++ } }, [relire])
  return { ...etat, relire }
}

/** Heure courante, à la seconde, tant que actif. */
export function useMaintenant(actif) {
  const [maintenant, setMaintenant] = useState(() => new Date())
  useEffect(() => {
    if (!actif) return undefined
    setMaintenant(new Date())
    const id = setInterval(() => setMaintenant(new Date()), 1000)
    return () => clearInterval(id)
  }, [actif])
  return maintenant
}
