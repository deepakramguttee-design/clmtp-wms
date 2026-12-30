// Lecture d'une feuille Excel/CSV par colonnes reconnues, avec le vrai numéro de ligne.
// Les en-têtes ne servent jamais de clé d'objet (pas de pollution de prototype possible).

export const normaliserEntete = t =>
  String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')

const estClasseur = o => (o[0] === 0x50 && o[1] === 0x4b) || (o[0] === 0xd0 && o[1] === 0xcf)

/** CSV lu en texte brut : sinon SheetJS lit « 12,50 » comme 1250 et perd les zéros de tête. */
export function ouvrirClasseur(XLSX, tampon) {
  const octets = new Uint8Array(tampon)
  if (estClasseur(octets)) return XLSX.read(octets, { type: 'array' })
  let texte
  try { texte = new TextDecoder('utf-8', { fatal: true }).decode(octets) }
  catch { texte = new TextDecoder('windows-1252').decode(octets) }
  return XLSX.read(texte, { type: 'string', raw: true })
}

const estVide = c => !c || c.v == null || (typeof c.v === 'string' && c.v.trim() === '')

/** Texte d'une cellule. Un code numérique affiché 00123 dans Excel reste « 00123 ». */
export function texteCellule(c) {
  if (estVide(c)) return ''
  if (c.t === 'n' && /^\d+$/.test(c.w || '')) return c.w
  return String(c.v).trim()
}

/** colonnes : { champ: [en-têtes normalisés, par priorité] }. Première ligne non vide = en-têtes. */
export function lireFeuille(XLSX, feuille, colonnes) {
  const parLigne = new Map()
  for (const adresse of Object.keys(feuille || {})) {
    if (adresse[0] === '!' || estVide(feuille[adresse])) continue
    const { r, c } = XLSX.utils.decode_cell(adresse)
    if (!parLigne.has(r)) parLigne.set(r, new Map())
    parLigne.get(r).set(c, feuille[adresse])
  }
  const [premiere, ...suite] = [...parLigne].sort((a, b) => a[0] - b[0])
  const entetes = premiere ? [...premiere[1]].map(([c, cell]) => ({ c, nom: texteCellule(cell), cle: normaliserEntete(texteCellule(cell)) })) : []
  const choix = {}
  const repetees = []
  for (const [champ, noms] of Object.entries(colonnes)) {
    const cle = noms.find(n => entetes.some(e => e.cle === n))
    if (!cle) continue
    const trouvees = entetes.filter(e => e.cle === cle)
    if (trouvees.length > 1) repetees.push(trouvees[0].nom)
    choix[champ] = trouvees[0]
  }
  const lues = new Set(Object.values(choix).map(e => e.c))
  const lignes = suite.map(([r, cellules]) => ({
    numero: r + 1,
    cellules: Object.fromEntries(Object.entries(choix).map(([champ, e]) => [champ, cellules.get(e.c)])),
  }))
  return {
    lignes, repetees,
    colonnes: Object.fromEntries(Object.entries(choix).map(([champ, e]) => [champ, e.nom])),
    ignorees: entetes.filter(e => !lues.has(e.c)).map(e => e.nom),
  }
}

/** Noms des champs dont la cellule contient une erreur Excel (#N/A, #REF!…). */
export const cellulesEnErreur = cellules => Object.keys(cellules).filter(k => cellules[k]?.t === 'e')
