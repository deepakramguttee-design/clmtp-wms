// Fichier de « Remplacer le stock » : onglet du stock choisi par son nom, onglet « Lots » joint aux articles.
import { normaliserEntete, ouvrirClasseur } from './feuilleExcel.js'
import { analyserCatalogue } from './importCatalogue.js'
import { analyserLots } from './lotsFichier.js'
import { tooLarge } from './xlsxSafe.js'

const estLots = nom => normaliserEntete(nom) === 'lots'

/** → { onglet, choix }. onglet null : l'utilisateur doit choisir parmi « choix ». Jamais deviné. */
export function choisirOnglet(noms, demande = null) {
  const choix = noms.filter(n => !estLots(n))
  if (demande !== null) {
    if (!choix.includes(demande)) throw new Error(`Onglet « ${demande} » introuvable`)
    return { onglet: demande, choix }
  }
  const stock = choix.filter(n => normaliserEntete(n) === 'stock')
  if (stock.length === 1) return { onglet: stock[0], choix }
  return { onglet: noms.length === 1 && choix.length === 1 ? choix[0] : null, choix }
}

/** Analyse du catalogue, plus { onglet, autres, ongletLots, lots }. lots : [[lots]] dans l'ordre des articles, ou null. */
export function analyserClasseur(XLSX, classeur, { onglet: demande = null } = {}) {
  const { onglet, choix } = choisirOnglet(classeur.SheetNames, demande)
  if (onglet === null) {
    if (!choix.length) throw new Error('aucun onglet de stock')
    return { valide: false, choix, onglet: null, erreurs: [], doublons: [] }
  }
  const lue = analyserCatalogue(XLSX, classeur.Sheets[onglet])
  const ongletLots = classeur.SheetNames.find(estLots) ?? null
  const analyse = {
    ...lue, onglet, ongletLots, lots: null, autres: choix.filter(n => n !== onglet),
    erreurs: lue.erreurs.map(e => ({ ...e, onglet })),
  }
  if (!lue.valide || !ongletLots) return analyse
  const articles = lue.articles.map((a, i) => ({ id: a.id, stock: a.stock, ligne: lue.lus[i].ligne }))
  const { parArticle, erreurs } = analyserLots(XLSX, classeur.Sheets[ongletLots], articles,
    { onglet: ongletLots, ongletStock: onglet, date1904: Boolean(classeur.Workbook?.WBProps?.date1904) })
  return { ...analyse, lots: parArticle, erreurs, valide: !erreurs.length }
}

/** Fichier choisi → analyse. Lève une erreur lisible s'il ne s'ouvre pas. */
export async function lireFichierStock(fichier, options) {
  if (tooLarge(fichier)) throw new Error('Fichier trop volumineux (max 8 Mo).')
  try {
    const XLSX = await import('xlsx')
    return { ...analyserClasseur(XLSX, ouvrirClasseur(XLSX, await fichier.arrayBuffer()), options), fichier: fichier.name }
  } catch (e) { throw new Error('Fichier illisible : ' + e.message) }
}
