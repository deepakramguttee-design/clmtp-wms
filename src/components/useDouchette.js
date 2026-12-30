import { useEffect, useRef } from "react"
import { DOUCHETTE_VIDE, ECART_MAX, LONGUEUR_MIN, SANS_EFFET, lireTouche } from "../douchette.js"

const AUCUNE = Object.freeze({ nb: 0, derniere: 0, avant: "" })
const estChamp = el => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement

// Réécrit un champ comme si l'utilisateur l'avait fait : l'écran (React) garde ainsi la bonne valeur.
function ecrireChamp(champ, valeur) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(champ), "value").set.call(champ, valeur)
  champ.dispatchEvent(new Event("input", { bubbles: true }))
}

/**
 * Écoute toute la page : la douchette écrit là où se trouve le curseur, même dans une quantité ou sur un bouton.
 * surScan({ code, champ, restaurer }) : code null si le scan s'est mêlé à une frappe (à refaire) ;
 *   restaurer() remet dans le champ ce qu'il contenait avant le scan.
 * actif = false : rien n'est écouté.
 * surEntree(champ) → true si la touche Entrée, tapée à la main, a été traitée.
 */
export function useDouchette({ actif, surScan, surEntree }) {
  const rappels = useRef({})
  rappels.current = { surScan, surEntree }

  useEffect(() => {
    if (!actif) return undefined
    let etat = DOUCHETTE_VIDE
    let rafale = AUCUNE // touches rapprochées en cours, et contenu du champ avant la première
    let cible = null
    const oublier = () => { etat = DOUCHETTE_VIDE; rafale = AUCUNE }

    const finir = (e, champ, rapproche) => {
      const { resultat } = lireTouche(etat, "Enter", e.timeStamp)
      const { nb, avant } = rafale
      oublier()
      if (nb < LONGUEUR_MIN || !rapproche) {
        if (champ && rappels.current.surEntree(champ)) e.preventDefault()
        return
      }
      // Sans cela, l'Entrée de la douchette cliquerait sur le bouton qui a le curseur.
      e.preventDefault()
      e.stopPropagation()
      rappels.current.surScan({
        code: resultat?.type === "scan" ? resultat.code : null,
        champ,
        restaurer: () => { if (champ) ecrireChamp(champ, avant) },
      })
    }

    const surTouche = e => {
      if (e.repeat) { // touche maintenue : jamais une douchette
        oublier()
        if (e.key === "Enter") e.preventDefault()
        return
      }
      if (e.isComposing || ((e.ctrlKey || e.metaKey) && !e.altKey) || SANS_EFFET.includes(e.key)) return
      if (e.target !== cible) { oublier(); cible = e.target }
      const champ = estChamp(cible) ? cible : null
      const rapproche = rafale.nb > 0 && e.timeStamp - rafale.derniere <= ECART_MAX
      if (e.key === "Enter") { finir(e, champ, rapproche); return }
      etat = lireTouche(etat, e.key, e.timeStamp).etat
      if ([...e.key].length !== 1) { rafale = AUCUNE; return }
      if (e.key === " " && rapproche && !champ) e.preventDefault() // une espace du code appuierait sur le bouton
      rafale = {
        nb: rapproche ? rafale.nb + 1 : 1,
        derniere: e.timeStamp,
        avant: rapproche ? rafale.avant : champ?.value ?? "",
      }
    }
    window.addEventListener("keydown", surTouche, true)
    return () => window.removeEventListener("keydown", surTouche, true)
  }, [actif])
}
