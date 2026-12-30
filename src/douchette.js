// ── DOUCHETTE OU CLAVIER ─────────────────────────────────────────────────────
// Une douchette USB se presente comme un clavier : seul le rythme la distingue. Rafale rapide terminee
// par Entree = scan ; tout le reste = saisie. Au moindre doute (pause, touche speciale), c'est une saisie :
// mieux vaut faire relire un code que valider un code tronque.
// Limites : douchette lente ou en Bluetooth (regler ecartMax), douchette reglee sans suffixe Entree
// (jamais reconnue), clavier de la douchette different de celui du poste (caracteres faux, indetectables
// ici), poste fige plus de `abandon` ms en plein scan (seule la fin du code est lue).

export const ECART_MAX = 50       // ms entre deux touches d'une rafale, Entree comprise
const ABANDON = 1000       // ms de silence apres lesquels une frappe sans Entree est oubliee
export const LONGUEUR_MIN = 3     // « D10 » est un vrai code
export const SANS_EFFET = ['Shift', 'AltGraph', 'CapsLock', 'NumLock', 'Control', 'Alt']

export const DOUCHETTE_VIDE = Object.freeze({ code: '', rapide: true, derniere: null })

/**
 * Une touche (event.key) + l'instant en ms (event.timeStamp, plus fiable que l'heure de traitement)
 * → { etat, resultat }. resultat : null, ou { type: 'scan' | 'saisie', code } quand Entree arrive.
 */
export function lireTouche(etat, touche, maintenant, { ecartMax = ECART_MAX, abandon = ABANDON, longueurMin = LONGUEUR_MIN } = {}) {
  if (SANS_EFFET.includes(touche)) return { etat, resultat: null }
  const ecart = etat.derniere === null ? 0 : maintenant - etat.derniere
  if (touche === 'Enter') {
    const estScan = etat.rapide && ecart <= ecartMax && etat.code.length >= longueurMin
    return { etat: DOUCHETTE_VIDE, resultat: etat.code ? { type: estScan ? 'scan' : 'saisie', code: etat.code } : null }
  }
  const base = ecart > abandon ? DOUCHETTE_VIDE : etat
  const estCaractere = [...touche].length === 1
  const rapide = base.rapide && estCaractere && (base.derniere === null || ecart <= ecartMax)
  return { etat: { code: estCaractere ? base.code + touche : base.code, rapide, derniere: maintenant }, resultat: null }
}
