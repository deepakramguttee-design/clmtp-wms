// ── ENVOI D'UN REMPLACEMENT OU D'UNE RESTAURATION DU STOCK ────────────────────
// Une demande confirmée garde la même clé jusqu'à une réponse claire. Elle est écrite dans le navigateur AVANT l'envoi :
// après une coupure ou une page fermée, la renvoyer rend le résultat du premier envoi s'il est passé, sinon l'exécute.
import { echecCertain, remplacerStock, restaurerStock } from './db.js'
import { CONSERVATION_MS, nouvelUuid } from './clesOperation.js'

const PREFIXE = 'clmtp:remplacement-en-attente'
const cleStockage = (operateur, siteId) => `${PREFIXE}:${operateur}:${siteId}`

/** contenu : { type: 'remplacement' | 'restauration', siteId, empreinte, lignes?, motif?, fichier?, sauvegardeId? } */
export const nouvelleDemande = (operateur, contenu) =>
  ({ ...contenu, operateur: String(operateur), cle: nouvelUuid(), date: Date.now() })

/** Demande envoyée sans réponse claire, ou null. */
export function lireDemande(operateur, siteId) {
  try {
    const d = JSON.parse(globalThis.localStorage.getItem(cleStockage(operateur, siteId)) || 'null')
    return d && typeof d.cle === 'string' && d.date > Date.now() - CONSERVATION_MS ? d : null
  } catch (e) {
    console.warn('[remplacement] demande en attente illisible :', e)
    return null
  }
}

export function garderDemande(demande) {
  const ecrire = d => globalThis.localStorage.setItem(cleStockage(d.operateur, d.siteId), JSON.stringify(d))
  try { ecrire(demande) } catch {
    // Trop lourde pour le navigateur : sans ses lignes, la demande se vérifie en rechoisissant le même fichier.
    try { ecrire({ ...demande, lignes: null }) } catch (e) { console.warn('[remplacement] demande non gardée :', e) }
  }
}

export function oublierDemande({ operateur, siteId }) {
  try { globalThis.localStorage.removeItem(cleStockage(operateur, siteId)) } catch (e) { console.warn('[remplacement]', e) }
}

/**
 * 'perime' et 'occupe' sont prononcés après la lecture de la clé : ils prouvent, même au renvoi, que rien n'est écrit.
 * Au renvoi, tout autre refus ne dit rien du premier envoi : le résultat reste inconnu.
 */
export function classerEchec(erreur, reprise) {
  if (erreur?.hint === 'EMPREINTE_PERIMEE') return 'perime'
  if (erreur?.hint === 'STOCK_OCCUPE') return 'occupe'
  return !reprise && echecCertain(erreur) ? 'refus' : 'inconnu'
}

/** → { etat: 'fait', resultat } | { etat: 'perime' | 'occupe' | 'refus' | 'inconnu', message }. */
export async function envoyerDemande(demande, depart, reprise = false) {
  garderDemande(demande)
  try {
    const resultat = demande.type === 'restauration'
      ? await restaurerStock(demande, depart)
      : await remplacerStock(demande, depart)
    oublierDemande(demande)
    return { etat: 'fait', resultat }
  } catch (e) {
    const etat = classerEchec(e, reprise)
    if (etat !== 'inconnu') oublierDemande(demande)
    return { etat, message: e.message }
  }
}
