// N° de BL fournisseur : meme regle que le serveur (wms_num_bl, migration 20261226120000).
export const NUM_BL_MAX = 100

// Blancs de bord retires (espace insecable et retour de douchette compris) ; vide = null.
export function normaliserNumBl(saisie) {
  return (saisie ?? '').trim() || null
}

/** « 45121 » → « BL 45121 » ; « BL-1001 » reste tel quel. */
export const nommerBl = numBl => (/^BL/i.test(numBl) ? numBl : `BL ${numBl}`)
