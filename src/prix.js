// ── LECTURE D'UN PRIX ────────────────────────────────────────────────────────
// Nombre Excel ou texte français / anglais. Case vide = pas de prix (null, sans erreur).
// Un prix illisible, ambigu ou négatif est une ERREUR, jamais 0.
const ESPACES = /[\u0020\u00a0\u202f\u2009]/g
const refus = erreur => ({ valeur: null, erreur })
const accepter = n => {
  if (!Number.isFinite(n)) return refus('prix illisible')
  return n < 0 ? refus('prix négatif') : { valeur: n === 0 ? 0 : n, erreur: null }
}

// Milliers groupés par 3, un seul type de séparateur de milliers, l'autre signe pour les décimales.
const FORMES = [
  [/^\d+([.,]\d+)?$/, t => t.replace(',', '.')],                              // 1234,5  1234.5
  [/^\d{1,3}( \d{3})+([.,]\d+)?$/, t => t.replace(/ /g, '').replace(',', '.')], // 1 234,50
  [/^\d{1,3}(\.\d{3})+,\d+$|^\d{1,3}(\.\d{3}){2,}$/, t => t.replace(/\./g, '').replace(',', '.')], // 1.234,50
  [/^\d{1,3}(,\d{3})+\.\d+$|^\d{1,3}(,\d{3}){2,}$/, t => t.replace(/,/g, '')], // 1,234.50
]

/** Prix → { valeur, erreur }. Case vide : { valeur: null, erreur: null }. */
export function lirePrix(saisie) {
  if (saisie == null) return { valeur: null, erreur: null }
  if (typeof saisie === 'number') return accepter(saisie)
  if (typeof saisie !== 'string') return refus('prix illisible')
  const brut = saisie.replace(ESPACES, ' ').trim()
  if (brut === '') return { valeur: null, erreur: null }
  const texte = brut.replace(/^€ ?| ?(€|eur)$/i, '')
  if (/^[-\u2212(]\s*\d/.test(texte)) return refus('prix négatif')
  // « 1.234 » : 1234 ou 1,234 ? Même règle que les quantités : on refuse. La virgule, elle, est décimale.
  if (/^[1-9]\d{0,2}\.\d{3}$/.test(texte)) {
    return refus(`prix ambigu : écrivez ${texte.replace('.', ',')} ou ${texte.replace('.', '')}`)
  }
  const forme = FORMES.find(([motif]) => motif.test(texte))
  return forme ? accepter(Number(forme[1](texte))) : refus('prix illisible')
}
