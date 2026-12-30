import { useEffect, useState } from "react"

/** true tant que la requête média est vraie. */
export function useMedia(requete) {
  const [vrai, setVrai] = useState(() => window.matchMedia(requete).matches)
  useEffect(() => {
    const media = window.matchMedia(requete)
    const suivre = () => setVrai(media.matches)
    suivre()
    media.addEventListener("change", suivre)
    return () => media.removeEventListener("change", suivre)
  }, [requete])
  return vrai
}
