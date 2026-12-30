import { useState } from "react"
import { avisDestination, estRefusDestination, versDestination } from "../destination.js"

/** État du choix « Pour quoi ? » d'un écran de sortie. auChoix : à chaque choix de la personne (efface le dernier refus). props : à passer à ChoixDestination. */
export default function useDestination(lister, auChoix) {
  const [choix, setChoix] = useState(null)
  const [precedente, setPrecedente] = useState(null)
  const [version, setVersion] = useState(0)
  return {
    destination: versDestination(choix),
    avis: avisDestination(choix),
    vider: () => setChoix(null),
    /** Sortie enregistrée : le choix se vide, il reste proposé pour la pièce suivante et la liste est relue. */
    reussie: () => { setPrecedente(choix); setChoix(null); setVersion(v => v + 1) },
    /** Destination refusée : la liste est relue et le choix à refaire ; un texte saisi est gardé. */
    refusee: erreur => {
      if (!estRefusDestination(erreur)) return
      setVersion(v => v + 1)
      if (choix?.id == null) return
      setPrecedente(p => (p?.type === choix.type && p.id === choix.id ? null : p))
      setChoix({ type: choix.type })
    },
    props: { choix, onChoix: c => { auChoix?.(); setChoix(c) }, lister, precedente, version },
  }
}
