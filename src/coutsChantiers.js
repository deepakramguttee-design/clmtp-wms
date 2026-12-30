// ── STOCK CONSOMMÉ PAR CHANTIER ───────────────────────────────────────────────
// Contrat : supabase/migrations/20261227210000_couts_chantiers.sql. La base compte TOUS les mouvements du site.
// Sans elle, le calcul sur les mouvements chargés est PARTIEL, et l'écran doit le dire.
import { supabase } from './supabase.js'
import { estPourChantier } from './destination.js'
import { mouvementsNets } from './retours.js'
import { sommeQuantites } from './quantites.js'
import { SANS_PRIX, coutMouvement, formatPrix, noteSansPrix } from './valeurStock.js'

const PAS_A_JOUR = "La base n'est pas encore à jour pour ce calcul. Prévenez un administrateur."
const PANNE = "Le total n'a pas pu être lu dans la base. Vérifiez le réseau, puis rouvrez la page."
const plat = v => String(v ?? '').trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

const partiel = cause => {
  console.warn('[coûts chantiers] total de la base indisponible :', cause)
  return { complet: false, couts: null, raison: cause?.code === 'PGRST202' ? PAS_A_JOUR : PANNE }
}

const lisible = l => l != null && l.quantite != null && Number.isFinite(Number(l.quantite)) && Number.isInteger(l.sorties_sans_prix)
const lireCout = l => ({ chantierId: l.chantier_id ?? null, nom: l.nom || 'Chantier sans nom', quantite: Number(l.quantite), cout: l.cout == null ? null : Number(l.cout), sansPrix: l.sorties_sans_prix })

/** { complet, couts, raison }. couts : null si la base n'a pas répondu. */
export async function lireCoutsChantiers(siteId) {
  let reponse
  try { reponse = await supabase.rpc('couts_chantiers', { p_site: siteId }) } catch (panne) { return partiel(panne) }
  const { data, error } = reponse ?? {}
  if (error || !Array.isArray(data) || !data.every(lisible)) return partiel(error)
  return { complet: true, couts: data.map(lireCout), raison: '' }
}

/** Chantier d'une sortie, comme en base : son numéro, son code, ou un nom écrit à la main s'il est celui d'un seul chantier. */
export function chantierDe(m, chantiers) {
  const trouve = chantiers.find(c => estPourChantier(m, c))
  if (trouve || m?.type !== 'sortie' || m.destination_type !== 'chantier' || m.destination_chantier_id != null) return trouve ?? null
  const memeNom = chantiers.filter(c => plat(c.nom) === plat(m.destination_libelle))
  return memeNom.length === 1 ? memeNom[0] : null
}

/** Repli : mêmes lignes, calculées sur les seuls mouvements chargés. */
export function coutsCharges(mouvements, chantiers) {
  const groupes = new Map()
  for (const m of mouvementsNets(mouvements)) {
    const c = chantierDe(m, chantiers)
    if (!c && !(m.type === 'sortie' && m.destination_type === 'chantier')) continue
    const cle = c ? `id ${c.id}` : `nom ${plat(m.destination_libelle)}`
    const groupe = groupes.get(cle) ?? { chantierId: c?.id ?? null, nom: c?.nom || m.destination_libelle || 'Chantier sans nom', sorties: [] }
    groupes.set(cle, { ...groupe, sorties: [...groupe.sorties, m] })
  }
  return [...groupes.values()].map(({ sorties, ...groupe }) => {
    const connus = sorties.map(coutMouvement).filter(v => v !== null)
    return { ...groupe, quantite: sommeQuantites(sorties.map(m => m.quantite)), cout: connus.length ? connus.reduce((t, v) => t + v, 0) : null, sansPrix: sorties.length - connus.length }
  })
}

/** parId : par chantier de la liste. horsListe : noms écrits à la main, chantiers supprimés. */
export function repartirCouts(couts, chantiers) {
  const ids = new Set(chantiers.map(c => c.id))
  return { parId: new Map(couts.filter(c => ids.has(c.chantierId)).map(c => [c.chantierId, c])), horsListe: couts.filter(c => !ids.has(c.chantierId)) }
}

export function texteCout({ cout, sansPrix }) {
  if (cout === null) return `${SANS_PRIX} (${sansPrix} sortie${sansPrix > 1 ? 's' : ''})`
  return formatPrix(cout) + (sansPrix ? ` (${noteSansPrix(sansPrix, 'sortie')})` : '')
}

/** « 42 % du budget » : seulement sur un total complet ; « au moins » s'il manque des prix. null si rien à dire. */
export function partBudget(cout, budget, complet) {
  if (!complet || !(budget > 0) || !(cout?.cout > 0)) return null
  const pourcent = Math.round((cout.cout / budget) * 100)
  return { pourcent, texte: `${cout.sansPrix ? 'Au moins ' : ''}${pourcent} % du budget` }
}
