import { useCallback, useEffect, useRef, useState } from "react"

/** Sorties qu'on peut rendre : { liste, erreur, relire }. lister : fonction stable. La dernière demande seule compte. */
export default function useSortiesRendables(lister) {
  const [etat, setEtat] = useState({ liste: null, erreur: "" })
  const demande = useRef(0)
  const relire = useCallback(async () => {
    const n = ++demande.current
    setEtat({ liste: null, erreur: "" })
    try {
      const liste = await lister()
      if (n === demande.current) setEtat({ liste, erreur: "" })
    } catch (e) { if (n === demande.current) setEtat({ liste: null, erreur: e.message }) }
  }, [lister])
  useEffect(() => { relire(); return () => { demande.current++ } }, [relire])
  return { ...etat, relire }
}
