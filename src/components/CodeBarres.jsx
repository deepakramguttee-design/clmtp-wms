import { useEffect, useRef } from "react"

/** Décor : code-barres balayé par un trait de lecture. Il clignote à chaque nouvelle valeur de signal. */
export function CodeBarres({ signal = null }) {
  const ref = useRef(null)
  useEffect(() => {
    if (signal === null) return
    const el = ref.current
    el.classList.remove("bip")
    void el.offsetWidth // relance l'animation
    el.classList.add("bip")
  }, [signal])
  return <div ref={ref} className="mag-codebarres" aria-hidden="true"/>
}
