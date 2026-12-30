// Onglet « Lots » du fichier de stock : lecture et contrôle, sans écriture. Mêmes règles que wms_lots_controler (serveur).
import { cellulesEnErreur, lireFeuille, normaliserEntete, texteCellule } from './feuilleExcel.js'
import { lirePrix } from './prix.js'
import { analyserQuantite, formatQuantite, sommeQuantites } from './quantites.js'

const COLONNES = {
  id: ['reference', 'ref', 'sku', 'code', 'codearticle'],
  date: ['date', 'datearrivage', 'dateachat', 'datedachat'],
  bl: ['nbl', 'nobl', 'numbl', 'numerobl', 'numerodebl', 'bl'],
  fournisseur: ['fournisseur'],
  quantite: ['quantite', 'qte'],
  prix: ['prixht', 'prix', 'prixunitaire', 'prixunitaireht'],
  type: ['typedelot', 'type'],
}
const NOMS = { id: 'Référence', date: 'Date', bl: 'N° BL', fournisseur: 'Fournisseur', quantite: 'Quantité', prix: 'Prix HT', type: 'Type de lot' }
const OBLIGATOIRES = ['id', 'date', 'quantite', 'prix', 'type']
const TYPES = { stockdouverture: 'ouverture', ouverture: 'ouverture', lotdouverture: 'ouverture', arrivage: 'arrivage', ajoutdinventaire: 'inventaire', inventaire: 'inventaire' }
const PRIX_MAX = 100000000
const JOUR_MIN = '2000-01-01'
const DECALAGE_1904 = 1462

const cle = code => code.trim().toUpperCase()
const iso = (a, m, j) => `${String(a).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(j).padStart(2, '0')}`

/** Cellule date → { valeur: 'AAAA-MM-JJ' | null, erreur }. Vide : null sans erreur. */
function lireDate(XLSX, cellule, date1904) {
  const texte = texteCellule(cellule)
  if (!texte) return { valeur: null, erreur: null }
  const invalide = { valeur: null, erreur: `date « ${cellule.w || texte} » invalide (JJ/MM/AAAA, entre 2000 et aujourd'hui)` }
  let jour
  if (cellule.t === 'n') {
    const d = XLSX.SSF.parse_date_code(cellule.v + (date1904 ? DECALAGE_1904 : 0))
    if (!d) return invalide
    jour = iso(d.y, d.m, d.d)
  } else {
    const fr = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(texte)
    const machine = /^(\d{4})-(\d{2})-(\d{2})$/.exec(texte)
    if (!fr && !machine) return invalide
    jour = fr ? iso(fr[3], fr[2], fr[1]) : texte
  }
  const lue = new Date(`${jour}T00:00:00Z`)
  if (Number.isNaN(lue.getTime()) || lue.toISOString().slice(0, 10) !== jour) return invalide
  const aujourdhui = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' })
  return jour < JOUR_MIN || jour > aujourdhui ? invalide : { valeur: jour, erreur: null }
}

function lireLot(XLSX, { cellules }, codes, date1904) {
  const texte = champ => texteCellule(cellules[champ])
  const enErreur = cellulesEnErreur(cellules)
  if (enErreur.length) return { messages: enErreur.map(k => `${NOMS[k]} : cellule en erreur dans Excel`) }
  const code = texte('id')
  const type = TYPES[normaliserEntete(texte('type'))]
  const quantite = analyserQuantite(cellules.quantite?.v, { positif: true })
  const prix = lirePrix(cellules.prix?.v)
  const date = lireDate(XLSX, cellules.date, date1904)
  const messages = [
    !code && 'référence manquante',
    code && !codes.has(cle(code)) && `référence « ${code} » absente de l'onglet du stock`,
    !type && `type de lot « ${texte('type')} » inconnu (Stock d'ouverture, Arrivage ou Ajout d'inventaire)`,
    quantite.erreur && `quantité « ${texte('quantite')} » : ${quantite.erreur}`,
    prix.erreur && `prix « ${texte('prix')} » : ${prix.erreur}`,
    prix.valeur > PRIX_MAX && `prix « ${texte('prix')} » trop grand`,
    date.erreur,
    type === 'arrivage' && !texte('date') && 'date manquante',
    type && type !== 'arrivage' && texte('bl') && `n° de BL « ${texte('bl')} » : seul un arrivage en a un`,
    texte('bl').length > 100 && 'n° de BL trop long (100 caractères au plus)',
    texte('fournisseur').length > 200 && 'fournisseur trop long (200 caractères au plus)',
  ].filter(Boolean)
  return {
    messages, code,
    lot: { type, date: date.valeur, num_bl: texte('bl') || null, fournisseur: texte('fournisseur') || null, quantite: quantite.valeur, prix: prix.valeur },
  }
}

/**
 * articles : [{ id, stock, ligne }] de l'onglet du stock. → { parArticle: [[lots] dans l'ordre d'articles], erreurs }.
 * Une erreur : { onglet, ligne, message }. Les sommes ne sont vérifiées que si chaque lot est lisible.
 */
export function analyserLots(XLSX, feuille, articles, { onglet, ongletStock, date1904 = false }) {
  const { lignes, colonnes, repetees } = lireFeuille(XLSX, feuille, COLONNES)
  const erreursColonnes = [
    ...OBLIGATOIRES.filter(k => !colonnes[k]).map(k => `colonne obligatoire manquante : ${NOMS[k]}`),
    ...repetees.map(nom => `colonne « ${nom} » présente plusieurs fois`),
  ].map(message => ({ onglet, ligne: null, message }))
  if (erreursColonnes.length) return { parArticle: [], erreurs: erreursColonnes }

  const codes = new Set(articles.map(a => cle(a.id)))
  const parCode = new Map()
  const erreurs = []
  for (const ligne of lignes) {
    const { messages, code, lot } = lireLot(XLSX, ligne, codes, date1904)
    if (messages.length) { erreurs.push(...messages.map(message => ({ onglet, ligne: ligne.numero, message }))); continue }
    const lots = parCode.get(cle(code)) || []
    if (lot.type === 'ouverture' && lots.some(l => l.type === 'ouverture')) {
      erreurs.push({ onglet, ligne: ligne.numero, message: `${code} : un seul stock d'ouverture par article` })
    }
    parCode.set(cle(code), [...lots, lot])
  }
  const parArticle = articles.map(a => parCode.get(cle(a.id)) || [])
  if (erreurs.length) return { parArticle, erreurs }
  return {
    parArticle,
    erreurs: articles.flatMap((a, i) => {
      const somme = sommeQuantites(parArticle[i].map(l => l.quantite))
      return somme === a.stock ? [] : [{ onglet: ongletStock, ligne: a.ligne, message: `${a.id}, la somme des lots (${formatQuantite(somme)}) n'est pas égale au stock (${formatQuantite(a.stock)})` }]
    }),
  }
}
