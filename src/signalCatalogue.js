// ── LA BASE FAIT-ELLE FOI POUR LE CATALOGUE DE CE SITE ? ──────────────────────
// clmtp_sable affiche products.js jusqu'au remplacement de son stock ; la base répond elle-même (catalogue_en_base).
// etat : 'confirme' (la base a répondu), 'memoire' (panne, dernière réponse connue sur cet appareil),
// 'inconnu' (panne, aucune réponse connue : à signaler), 'absente' (base pas à jour, donc aucun remplacement possible).
// Un remplacement n'est permis qu'à l'état 'confirme'.
import { catalogueEnBase } from './db.js'
import { SITE_STATIQUE } from './catalogueSite.js'

const cleDe = siteId => `clmtp:catalogue-en-base:${siteId}`

function lireMemoire(siteId) {
  try {
    const v = globalThis.localStorage.getItem(cleDe(siteId))
    return v === 'true' || v === 'false' ? v === 'true' : null
  } catch (e) { console.warn('[catalogue] dernière réponse illisible :', e); return null }
}
function garder(siteId, enBase) {
  try { globalThis.localStorage.setItem(cleDe(siteId), String(enBase)) } catch (e) { console.warn('[catalogue] réponse non gardée :', e) }
}
/** Après un remplacement ou une restauration, l'ancienne réponse peut être fausse. */
export function oublierSignal(siteId) {
  try { globalThis.localStorage.removeItem(cleDe(siteId)) } catch (e) { console.warn('[catalogue]', e) }
}

/** → { enBase, etat }. Ne lève jamais. */
export async function lireSignal(siteId) {
  if (siteId !== SITE_STATIQUE) return { enBase: true, etat: 'confirme' }
  try {
    const enBase = await catalogueEnBase(siteId)
    garder(siteId, enBase)
    return { enBase, etat: 'confirme' }
  } catch (e) {
    if (e.code === 'PGRST202') return { enBase: false, etat: 'absente' }
    const connue = lireMemoire(siteId)
    return connue === null ? { enBase: false, etat: 'inconnu' } : { enBase: connue, etat: 'memoire' }
  }
}
