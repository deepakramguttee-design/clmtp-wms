
// Outils communs aux PDF. Les polices standard de jsPDF n'écrivent que le jeu Windows-1252 :
// un seul autre caractère (espace fine de « 123 456 », ≤, →) rend toute la ligne illisible.
const HORS_LATIN1 = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'
const REMPLACEMENTS = { '≤': '<=', '≥': '>=', '→': '->', '←': '<-', '−': '-', '‑': '-', '×': 'x', 'μ': 'µ', '″': '"', '′': "'", '⌀': 'Ø', '∅': 'Ø', '≈': '~', '≠': '<>', '\t': '  ' }
const lisible = c => (c >= ' ' && c <= '~') || (c >= '\u00a1' && c <= 'ÿ') || c === '\n' || HORS_LATIN1.includes(c)

export function textePdf(texte) {
  return Array.from(String(texte ?? '').normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\u00a0\u2000-\u200a\u202f]/g, ' ').replace(/[\u200b-\u200f\ufe0e\ufe0f\ufeff]/g, ''))
    .map(c => {
      if (lisible(c)) return c
      if (REMPLACEMENTS[c]) return REMPLACEMENTS[c]
      const base = c.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      return base && Array.from(base).every(lisible) ? base : '?'
    }).join('')
}

const nettoyer = t => (Array.isArray(t) ? t.map(textePdf) : textePdf(t))

/** Document jsPDF dont tout texte écrit ou mesuré, tableaux compris, passe par textePdf. */
export function creerPdf(jsPDF, options) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', ...options })
  const ecrire = doc.text.bind(doc), couper = doc.splitTextToSize.bind(doc)
  doc.text = (t, ...reste) => ecrire(nettoyer(t), ...reste)
  doc.splitTextToSize = (t, ...reste) => couper(nettoyer(t), ...reste)
  return doc
}

const HAUT = 20, BAS = 280
/** y, ou le haut d'une nouvelle page s'il ne reste pas `hauteur` mm (portrait). */
export function garderPlace(doc, y, hauteur) {
  if (y + hauteur <= BAS) return y
  doc.addPage()
  return HAUT
}

/** Titre puis texte replié sur la largeur, réparti sur plusieurs pages si besoin. Renvoie le y suivant. */
export function ecrireBloc(doc, titre, texte, { x = 14, y, largeur = 180, taille = 9, pas = 5 }) {
  y = garderPlace(doc, y, 5 + 2 * pas)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(17, 24, 39)
  doc.text(titre, x, y)
  y += 5
  const police = () => { doc.setFont('helvetica', 'normal'); doc.setFontSize(taille); doc.setTextColor(75, 85, 99) }
  police()
  for (const ligne of doc.splitTextToSize(texte, largeur)) {
    y = garderPlace(doc, y, pas)
    doc.text(ligne, x, y)
    y += pas
  }
  return y + 4
}

/** Pied de chaque page : numéro et libellé. */
export function numeroterPages(doc, libelle, x, y) {
  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(156, 163, 175)
    doc.text(`Page ${i}/${pages} — ${libelle}`, x, y, { align: 'center' })
  }
}

export const STYLE_TABLEAU = {
  headStyles: { fillColor: [17, 24, 39], textColor: 255, fontStyle: 'bold', fontSize: 8 },
  alternateRowStyles: { fillColor: [249, 250, 251] },
}

export const dateFr = d => (d && !Number.isNaN(new Date(d).getTime()) ? new Date(d).toLocaleDateString('fr-FR') : '')

/** Largeurs de colonnes Excel : le texte le plus long de chaque colonne (255 au plus, limite d'Excel). */
export function largeursColonnes(lignes, mini = []) {
  const n = Math.max(mini.length, ...lignes.map(l => l.length))
  const long = v => Math.max(0, ...String(v ?? '').split('\n').map(t => t.length))
  return Array.from({ length: n }, (_, c) => ({ wch: Math.min(255, Math.max(mini[c] ?? 10, ...lignes.map(l => long(l[c]) + 2))) }))
}

export async function chargerJsPdf() {
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  return { jsPDF, autoTable }
}
