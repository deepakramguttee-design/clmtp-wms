// ── QUANTITES DE STOCK ───────────────────────────────────────────────────────
// Metres, litres, kilos : 3 decimales au plus (numeric(14,3) en base). Jamais d'arrondi silencieux :
// une saisie douteuse est refusee. Les calculs passent par des milliemes entiers (0,1 + 0,2 = 0,3).

export const QUANTITE_MAX = 2147483647   // meme plafond que wms_quantite (serveur)
const MILLE = 1000
const BRUIT = 1e-6                       // en milliemes : 0.1 + 0.2 lu dans Excel vaut 0,3, mais 0.0005 est refuse
const ESPACES = /[\u0020\u00a0\u202f\u2009]/g

const ok = valeur => ({ valeur, erreur: null })
const refus = erreur => ({ valeur: null, erreur })

function depuisNombre(n) {
  if (!Number.isFinite(n)) return refus('nombre invalide')
  if (Math.abs(n) > QUANTITE_MAX) return refus(`trop grand (${QUANTITE_MAX} au maximum)`)
  const milliemes = Math.round(n * MILLE)
  // Marge relative : au-dela de 2^31, un double garde encore 6 decimales.
  if (Math.abs(n * MILLE - milliemes) > BRUIT + Math.abs(n) * MILLE * Number.EPSILON) return refus('3 décimales au maximum')
  return ok(milliemes === 0 ? 0 : milliemes / MILLE)
}

function texteVersMachine(texte) {
  if (!/^\d/.test(texte)) return refus('nombre invalide')
  const compact = texte.replace(ESPACES, '')
  if (!/^[\d.,]+$/.test(compact)) return refus('nombre invalide')
  if (compact !== texte && !/^\d{1,3}( \d{3})+([.,]\d+)?$/.test(texte.replace(ESPACES, ' '))) return refus('espaces mal placés')
  if ((compact.match(/[.,]/g) || []).length > 1) return refus('un seul séparateur : écrivez 1234,5')
  // « 1.234 » : mille deux cent trente-quatre, ou un virgule deux ? Le point est ambigu, la virgule non.
  if (compact === texte && /^[1-9]\d{0,2}\.\d{3}$/.test(compact)) {
    return refus(`ambigu : écrivez ${compact.replace('.', ',')} ou ${compact.replace('.', '')}`)
  }
  const [entier, decimales] = compact.split(/[.,]/)
  if (decimales === '') return refus('nombre invalide')
  if ((decimales || '').replace(/0+$/, '').length > 3) return refus('3 décimales au maximum')
  return ok(`${entier}.${decimales || 0}`)
}

/** Saisie (texte francais ou nombre) → { valeur, erreur }. Negatif refuse ; zero refuse si positif = true. */
export function analyserQuantite(saisie, { positif = false } = {}) {
  let lu
  if (typeof saisie === 'number') lu = depuisNombre(saisie)
  else {
    const texte = typeof saisie === 'string' ? saisie.trim() : ''
    if (texte === '') return refus('quantité obligatoire')
    if (/^[-\u2212]/.test(texte)) return refus('quantité négative')
    const machine = texteVersMachine(texte)
    lu = machine.erreur ? machine : depuisNombre(Number(machine.valeur))
  }
  if (lu.erreur) return lu
  if (lu.valeur < 0) return refus('quantité négative')
  if (positif && lu.valeur === 0) return refus('quantité supérieure à zéro attendue')
  return lu
}

/** Comme analyserQuantite, mais une case vide vaut zero (stock ou minimum non renseigne). */
export const analyserQuantiteOuZero = saisie =>
  (saisie == null || (typeof saisie === 'string' && saisie.trim() === '') ? ok(0) : analyserQuantite(saisie))

/** Seuil d'un article acheté une seule fois : aucun réapprovisionnement prévu, donc aucune alerte, même à zéro. */
export const SEUIL_ACHAT_UNIQUE = -1

/** Seuil minimum saisi : une quantité, zéro, ou -1 pour un achat unique. */
export const analyserSeuil = saisie =>
  (/^\s*[-−–]\s*1\s*$/.test(String(saisie ?? '')) ? ok(SEUIL_ACHAT_UNIQUE) : analyserQuantiteOuZero(saisie))

/** Valeur lue en base : nombre JSON (PostgREST) ou texte machine « 2.000 ». Absente ou illisible : null. */
export function quantiteDeBase(valeur) {
  if (valeur == null || valeur === '' || typeof valeur === 'boolean') return null
  const n = Number(valeur)
  return Number.isFinite(n) ? n : null
}

const milliemes = v => Math.round((quantiteDeBase(v) ?? 0) * MILLE)
export const sommeQuantites = valeurs => valeurs.reduce((total, v) => total + milliemes(v), 0) / MILLE
export const ajouterQuantite = (a, b) => (milliemes(a) + milliemes(b)) / MILLE
export const retirerQuantite = (a, b) => (milliemes(a) - milliemes(b)) / MILLE

/** 1279.75 → « 1 279,75 » (espace insécable) ; 2 → « 2 ». Relisible par analyserQuantite. Absente : « ». */
export function formatQuantite(valeur) {
  const n = quantiteDeBase(valeur)
  return n === null ? '' : String(milliemes(n) / MILLE).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))(?<!,\d*)/g, '\u00a0')
}

/** Pour l'affichage en cours de frappe : la quantite, ou 0 tant que la saisie n'est pas valide. */
export const lireQuantite = saisie => analyserQuantite(saisie).valeur ?? 0

/** Message a montrer sous un champ : « » si la saisie est vide ou valide. */
export const avisQuantite = (saisie, options) =>
  (saisie == null || String(saisie).trim() === '' ? '' : analyserQuantite(saisie, options).erreur || '')

export const stockApres = (type, stock, saisie) =>
  (type === 'entree' ? ajouterQuantite : retirerQuantite)(stock, lireQuantite(saisie))
