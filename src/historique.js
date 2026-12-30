// ── HISTORIQUE LU DANS LA BASE ────────────────────────────────────────────────
// L'application ne charge que les 500 derniers mouvements. Ici : tout l'historique du site, lot par lot.
// Un lot commence juste après la dernière ligne lue (date puis numéro), pas à un rang : un mouvement qui arrive
// entre-temps ne décale rien, donc ni trou ni doublon.
import { ErreurBase, lireLignes } from './db.js'
import { supabase } from './supabase.js'
import { libelleMouvement } from './destination.js'
import { sensMouvement } from './retours.js'

export const LOT = 100
export const PAR_PAGE = 20
export const RECHERCHE_MAX = 40 // la recherche part dans l'adresse de la requête, refusée au-delà de quelques milliers de caractères
const SITE_D_ORIGINE = 'clmtp_sable' // ses plus anciennes lignes n'ont pas de site
const TEXTES = ['article_name', 'motif', 'destination_libelle', 'destination_texte'] // accents ignorés
const CODES = ['article_id', 'num_bl', 'num_bdc', 'reference']
// Mots affichés à l'écran mais absents des colonnes : « OR n° 12 », « Chantier Metz », « BL 4521 ».
const MOTS_ECRAN = {
  or: ['destination_type', 'or'], chantier: ['destination_type', 'chantier'], autre: ['destination_type', 'autre'],
  bl: ['num_bl', null], bdc: ['num_bdc', null],
}
const SENS = { tous: [], entree: ['type.eq.entree', 'retour_de.is.null'], sortie: ['type.eq.sortie'], retour: ['retour_de.not.is.null'] }

const plat = v => String(v ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const motsDe = recherche => plat(recherche.slice(0, RECHERCHE_MAX)).replace(/n°/g, ' ').split(/\s+/).filter(Boolean)

// ── Filtre envoyé à la base ──
/** Valeur entre guillemets : virgules, points et parenthèses y perdent leur sens de séparateurs. */
const entreGuillemets = v => `"${String(v).replace(/[\\"]/g, '\\$&')}"`
const ACCENTS = { a: 'aàâä', c: 'cç', e: 'eéèêë', i: 'iîï', o: 'oôö', u: 'uùûü' }
/** Mot → expression régulière où tout caractère spécial redevient ordinaire. */
const motif = mot => mot.replace(/[\\^$.|?*+()[\]{}]/g, '\\$&')
/** Une lettre trouve aussi ses formes accentuées. */
const avecAccents = texte => texte.replace(/[aceiou]/g, l => `[${ACCENTS[l]}]`)

function conditionMot(mot) {
  const [colonne, valeur] = MOTS_ECRAN[mot] ?? []
  const ecran = !colonne ? [] : [valeur ? `${colonne}.eq.${valeur}` : `${colonne}.not.is.null`]
  const chercher = (colonnes, texte) => colonnes.map(c => `${c}.imatch.${entreGuillemets(texte)}`)
  return `or(${[...chercher(TEXTES, avecAccents(motif(mot))), ...chercher(CODES, motif(mot)), ...ecran].join(',')})`
}

/** Même ordre que la base : date décroissante (sans date d'abord), puis numéro décroissant. */
function conditionSuite({ created_at: date, id }) {
  if (date == null) return `or(created_at.not.is.null,and(created_at.is.null,id.lt.${Number(id)}))`
  const d = entreGuillemets(date) // texte de la base, à la microseconde : une Date JavaScript l'arrondirait
  return `or(created_at.lt.${d},and(created_at.eq.${d},id.lt.${Number(id)}))`
}

export function filtreHistorique({ siteId, sens, recherche, curseur = null }) {
  const site = `site_id.eq.${entreGuillemets(siteId)}`
  const conditions = [siteId === SITE_D_ORIGINE ? `or(${site},site_id.is.null)` : site,
    ...SENS[sens], ...motsDe(recherche).map(conditionMot), ...(curseur ? [conditionSuite(curseur)] : [])]
  return `and(${conditions.join(',')})`
}

// ── Lecture ──
function lectureImpossible(cause) {
  console.warn('[historique] lecture impossible :', cause)
  const ancienne = cause?.code === '42703' // colonne absente
  return new ErreurBase(ancienne ? "La base n'est pas encore à jour pour cette recherche. Prévenez un administrateur."
    : "L'historique complet n'a pas pu être lu. Vérifiez le réseau, puis réessayez.", { code: cause?.code, cause })
}

async function repondre(requete) {
  let reponse
  try { reponse = await requete } catch (panne) { throw lectureImpossible(panne) }
  if (reponse?.error) throw lectureImpossible(reponse.error)
  return reponse ?? {}
}

/** Un lot : { lignes, total, fini }. total (null pour les lots suivants) compte tout ce qui correspond dans la base. */
export async function lireHistorique({ siteId, sens, recherche, curseur = null }) {
  const { data, count } = await repondre(supabase.from('mouvements').select('*', curseur ? undefined : { count: 'exact' })
    .or(filtreHistorique({ siteId, sens, recherche, curseur }))
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(LOT))
  if (!Array.isArray(data) || (!curseur && !Number.isInteger(count))) throw lectureImpossible(null)
  return { lignes: lireLignes(data), total: curseur ? null : count, fini: data.length < LOT }
}

/** Nombre de mouvements du site, tout l'historique compris. */
export async function compterSite(siteId) {
  const { count } = await repondre(supabase.from('mouvements').select('id', { count: 'exact', head: true })
    .or(filtreHistorique({ siteId, sens: 'tous', recherche: '' })))
  if (!Number.isInteger(count)) throw lectureImpossible(null)
  return count
}

// ── Côté écran ──
/** Même règle que la base, pour les lignes déjà dans l'application. */
export function correspondRecherche(m, recherche) {
  const textes = [...[...TEXTES, ...CODES].map(c => m[c]), libelleMouvement(m)].map(plat)
  return motsDe(recherche).every(mot => {
    const [colonne, valeur] = MOTS_ECRAN[mot] ?? []
    return textes.some(t => t.includes(mot)) || Boolean(colonne && (valeur ? m[colonne] === valeur : m[colonne] != null))
  })
}

const moment = m => (m.created_at == null ? Infinity : new Date(m.created_at).getTime())
function comparer(a, b) {
  const [x, y] = [moment(a), moment(b)]
  if (x !== y) return x > y ? -1 : 1
  const [s, t] = [String(a.created_at), String(b.created_at)] // même milliseconde : le texte porte les microsecondes
  return s === t ? Number(b.id) - Number(a.id) : s > t ? -1 : 1
}

/**
 * Lignes à montrer : celles lues dans la base, plus celles arrivées dans l'application depuis.
 * lus : null tant que rien n'est lu. connus : numéros que l'application avait déjà au moment de la lecture ;
 * s'ils manquent dans la partie lue, c'est qu'ils ont été supprimés ailleurs.
 */
export function assembler({ lus, locaux, connus, fini, sens, recherche }) {
  const retenus = locaux.filter(m => (sens === 'tous' || sensMouvement(m) === sens) && correspondRecherche(m, recherche))
  if (!lus) return retenus.sort(comparer)
  const vus = new Map(lus.map(m => [String(m.id), m]))
  const limite = lus.at(-1)
  const ajouts = retenus.filter(m => !vus.has(String(m.id)) && !connus.has(String(m.id)) && (fini || !limite || comparer(m, limite) < 0))
  return [...vus.values(), ...ajouts].sort(comparer)
}

export const pagesDe = ({ total, lignes, fini }) => Math.max(1, Math.ceil((fini ? lignes : Math.max(total, lignes + 1)) / PAR_PAGE))

const pluriel = (n, mot) => `${n.toLocaleString('fr-FR')} ${mot}${n > 1 ? 's' : ''}`

/** Ce que la liste montre, et sur quoi elle porte. Une liste limitée aux mouvements chargés n'est jamais donnée pour complète. */
export function phrasePortee({ lus, lecture, panne, page, montrees, trouves, total, charges, filtre }) {
  const debut = (page - 1) * PAR_PAGE + 1
  const rang = montrees ? `Lignes ${debut} à ${debut + montrees - 1}` : ''
  if (!lus) {
    const limite = `parmi les ${charges.toLocaleString('fr-FR')} derniers mouvements seulement`
    if (lecture) return `Lecture de tout l'historique…${trouves ? ` En attendant : ${pluriel(trouves, 'ligne')} ${limite}.` : ''}`
    return trouves ? `Liste incomplète : ${pluriel(trouves, 'ligne')} ${limite}.` : `Rien trouvé ${limite}.`
  }
  if (!montrees && lecture) return 'Lecture des mouvements plus anciens…'
  if (!montrees && panne) return "Les mouvements plus anciens n'ont pas pu être lus."
  if (!total) return filtre ? "Aucun mouvement ne correspond dans tout l'historique." : 'Aucun mouvement enregistré sur ce site.'
  return `${rang} sur ${pluriel(total, 'mouvement')}${filtre ? " trouvé" + (total > 1 ? 's' : '') + " dans tout l'historique" : ''}, du plus récent au plus ancien.`
}
