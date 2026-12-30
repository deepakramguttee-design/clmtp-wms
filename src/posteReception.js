// ── POSTE DE RECEPTION ───────────────────────────────────────────────────────
// La reception par scan se fait sur l'ordinateur du magasin ; un administrateur la fait aussi sur telephone et
// tablette. Choix d'affichage, pas une securite.
// Une tablette en paysage est aussi large qu'un PC : c'est le pointeur principal qui les distingue. Un PC a
// ecran tactile avec une souris garde un pointeur principal fin, donc la reception.

import { estResponsable } from './navigation.js'

export const LARGEUR_MIN = 769 // px : au-dessous, l'application passe en presentation telephone
export const POINTEUR_TACTILE = '(pointer: coarse)'
export const ECRAN_ETROIT = `(max-width: ${LARGEUR_MIN - 1}px)`

/** Une reception commencee reste toujours affichee, meme si la fenetre est retrecie. Un responsable ne fait que des sorties. */
export const receptionAffichee = ({ tactile, etroit, commencee, role }) =>
  !estResponsable(role) && (commencee || role === 'admin' || (!tactile && !etroit))
