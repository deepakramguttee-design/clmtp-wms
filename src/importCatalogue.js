// Import du catalogue : analyse pure, sans écriture. Une erreur ou un doublon bloque TOUT l'import.
import { cellulesEnErreur, lireFeuille, normaliserEntete, ouvrirClasseur, texteCellule } from './feuilleExcel.js'
import { lirePrix } from './prix.js'
import { analyserQuantiteOuZero } from './quantites.js'
import { tooLarge } from './xlsxSafe.js'

export const COLONNES_CATALOGUE = {
  id: ['sku', 'id', 'reference', 'ref', 'code', 'codearticle'],
  name: ['nom', 'nomdesignation', 'designation', 'article', 'name', 'libelle'],
  category: ['categorie', 'category'],
  fournisseur: ['fournisseur'],
  stock: ['stock', 'qte', 'quantite', 'stockinitial', 'stockactuel', 'stockfinal'],
  min: ['min', 'minimum', 'stockmin', 'stockminimum'],
  location: ['emplacement', 'location'],
  prix: ['prixht', 'prix', 'prixunitaire', 'prixunitaireht'],
  unit: ['unite', 'unit'],
}
// Sans colonne Stock, l'import mettrait tous les stocks à zéro : elle est donc obligatoire.
const OBLIGATOIRES = { id: 'SKU', name: 'Nom / Désignation', stock: 'Stock initial' }
// « Stock initial » et « Stock final » dans la même feuille : lequel est le bon ? L'application ne devine jamais.
const COLONNE_DE_STOCK = /^(stock|(qte|quantite)(enstock|stock)?)(initiale?|finale?|actuel(le)?|reel(le)?|theorique|physique|disponible|\d{2,8})?$/
const FACULTATIVES = { category: 'Catégorie', fournisseur: 'Fournisseur', min: 'Stock minimum', location: 'Emplacement', prix: 'Prix HT', unit: 'Unité' }

export const MODELE_CATALOGUE = [
  ['SKU', 'Nom / Désignation', 'Fournisseur', 'Stock initial', 'Stock minimum', 'Emplacement', 'Prix HT (€)', 'Catégorie', 'Unité'],
  ['FIL-001', 'Filtre à air', 'MANN', 10, 2, 'A1-01', 15.5, 'Filtration', 'pcs'],
  ['HUI-002', 'Huile moteur 5W30', 'TOTAL', 5, 1, 'B2-03', 12, 'Lubrifiants', 'L'],
  ['COU-003', 'Courroie distribution', 'GATES', 3, 1, 'C1-02', 45, 'Transmission', 'pcs'],
]

export function classeurModele(XLSX) {
  const feuille = XLSX.utils.aoa_to_sheet(MODELE_CATALOGUE)
  feuille['!cols'] = [12, 25, 15, 12, 12, 15, 12, 15, 8].map(wch => ({ wch }))
  const classeur = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(classeur, feuille, 'Catalogue')
  return classeur
}

function lireArticle({ numero, cellules }) {
  const texte = champ => texteCellule(cellules[champ])
  const enErreur = cellulesEnErreur(cellules)
  if (enErreur.length) {
    const noms = { ...OBLIGATOIRES, ...FACULTATIVES }
    return { erreurs: enErreur.map(k => ({ ligne: numero, message: `${noms[k]} : cellule en erreur dans Excel` })) }
  }
  const stock = analyserQuantiteOuZero(cellules.stock?.v)
  const min = analyserQuantiteOuZero(cellules.min?.v)
  const prix = lirePrix(cellules.prix?.v)
  const messages = [
    !texte('id') && 'code (SKU) manquant',
    !texte('name') && 'nom manquant',
    stock.erreur && `stock « ${texte('stock')} » : ${stock.erreur}`,
    min.erreur && `minimum « ${texte('min')} » : ${min.erreur}`,
    prix.erreur && `prix « ${texte('prix')} » : ${prix.erreur}`,
  ].filter(Boolean)
  if (messages.length) return { erreurs: messages.map(message => ({ ligne: numero, message })) }
  return {
    erreurs: [],
    lu: { ligne: numero, category: texte('category'), unit: texte('unit'), min: texte('min') },
    article: {
      id: texte('id'), name: texte('name'), sku: texte('id'),
      category: texte('category') || 'Général', fournisseur: texte('fournisseur'),
      stock: stock.valeur, min: min.valeur, location: texte('location'),
      prix: prix.valeur, unit: texte('unit') || 'pcs',
    },
  }
}

// Le code est comparé sans tenir compte des majuscules ; 00123 et 123 restent deux codes différents.
function trouverDoublons(lignes) {
  const parCode = new Map()
  for (const { numero, cellules } of lignes) {
    const code = texteCellule(cellules.id)
    if (!code) continue
    const cle = code.toUpperCase()
    parCode.set(cle, [...(parCode.get(cle) || []), { ligne: numero, code, nom: texteCellule(cellules.name) }])
  }
  return [...parCode.values()].filter(l => l.length > 1).map(l => ({ code: l[0].code, lignes: l }))
}

export function analyserCatalogue(XLSX, feuille) {
  const { lignes, colonnes, ignorees, repetees } = lireFeuille(XLSX, feuille, COLONNES_CATALOGUE)
  const base = { articles: [], erreurs: [], doublons: [], colonnes, ignorees, absentes: [], lus: [], sansStock: 0, sansPrix: 0 }
  const colonnesStock = [colonnes.stock, ...ignorees].filter(nom => nom && COLONNE_DE_STOCK.test(normaliserEntete(nom)))
  const stockAmbigu = new Set(colonnesStock.map(normaliserEntete)).size > 1
  const manquantes = Object.keys(OBLIGATOIRES).filter(k => !colonnes[k]).map(k => OBLIGATOIRES[k])
  const erreursColonnes = [
    ...(stockAmbigu ? [{ ligne: null, message: `plusieurs colonnes de stock : ${colonnesStock.map(n => `« ${n} »`).join(', ')}. Gardez seulement la bonne dans le fichier` }] : []),
    ...manquantes.map(nom => ({ ligne: null, message: `colonne obligatoire manquante : ${nom}` })),
    ...repetees.map(nom => ({ ligne: null, message: `colonne « ${nom} » présente plusieurs fois` })),
  ]
  if (erreursColonnes.length) return { ...base, erreurs: erreursColonnes, valide: false }
  const lus = lignes.map(lireArticle)
  const articles = lus.map(l => l.article).filter(Boolean)
  // Même ordre qu'articles, sans valeur par défaut : le remplacement du stock distingue une case vide de « Général ».
  const cellulesLues = lus.map(l => l.lu).filter(Boolean)
  const erreurs = lus.flatMap(l => l.erreurs)
  if (!lignes.length) erreurs.push({ ligne: null, message: 'aucun article dans le fichier' })
  const doublons = trouverDoublons(lignes)
  return {
    ...base, articles, erreurs, doublons, lus: cellulesLues,
    absentes: Object.keys(FACULTATIVES).filter(k => !colonnes[k]).map(k => FACULTATIVES[k]),
    sansStock: lignes.filter(l => !texteCellule(l.cellules.stock)).length,
    sansPrix: articles.filter(a => a.prix === null).length,
    valide: articles.length > 0 && !erreurs.length && !doublons.length,
  }
}

/** Fichier choisi → analyse, plus { fichier, onglet, autres }. Lève une erreur lisible s'il ne s'ouvre pas. */
export async function lireFichierCatalogue(fichier) {
  if (tooLarge(fichier)) throw new Error('Fichier trop volumineux (max 8 Mo).')
  try {
    const XLSX = await import('xlsx')
    const classeur = ouvrirClasseur(XLSX, await fichier.arrayBuffer())
    const [onglet, ...autres] = classeur.SheetNames
    return { ...analyserCatalogue(XLSX, classeur.Sheets[onglet]), fichier: fichier.name, onglet, autres }
  } catch (e) { throw new Error('Fichier illisible : ' + e.message) }
}

/** Erreurs et doublons d'une analyse, avec leur ligne, prêts à afficher. */
export const texteErreurs = a => a.erreurs.map(e => {
  const ou = [e.onglet && `onglet « ${e.onglet} »`, e.ligne && `ligne ${e.ligne}`].filter(Boolean).join(', ')
  return (ou ? `${ou[0].toUpperCase()}${ou.slice(1)} : ` : '') + e.message
})
export const texteDoublons = a => a.doublons.map(d => `${d.code} : ${d.lignes.map(l => `« ${l.nom || 'sans nom'} » (ligne ${l.ligne})`).join(' et ')}`)
