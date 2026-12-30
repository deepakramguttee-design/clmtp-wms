// ── MONTANTS À LA FRANÇAISE ── « 1 234,50 € »
// Espace insécable simple partout : l'espace fine d'Intl n'existe pas dans les polices de base des PDF.
const lisible = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

export function formatDecimal(valeur, decimales = 2) {
  const n = lisible(valeur)
  if (n === null) return ''
  return n.toLocaleString('fr-FR', { minimumFractionDigits: decimales, maximumFractionDigits: decimales }).replace(/\u202f/g, '\u00a0')
}

export function formatMontant(valeur, decimales = 2) {
  const texte = formatDecimal(valeur, decimales)
  return texte && `${texte}\u00a0€`
}

/** Prix à l'unité : 2 décimales, 4 seulement s'il en a besoin. */
export const formatPrixUnitaire = prix => formatMontant(prix, Number(Number(prix).toFixed(2)) === Number(prix) ? 2 : 4)
