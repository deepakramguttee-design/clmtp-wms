// Prix et valeurs : un prix inconnu (NULL) n'est jamais 0 ni NaN. Il s'affiche « Sans prix » et sort des totaux.
import { formatDecimal } from "./montants.js"
import { retirerQuantite } from './quantites.js'

export const SANS_PRIX = 'Sans prix'

/** Prix d'un lot : 0 est un vrai prix (écrit dans le fichier), null = inconnu. */
export function prixLot(valeur) {
  if (valeur == null || valeur === '') return null
  const n = Number(valeur)
  return Number.isFinite(n) ? n : null
}

/** Prix d'un article ou d'une pièce : 0 y a toujours voulu dire « pas de prix ». */
export const prixArticle = valeur => (prixLot(valeur) > 0 ? prixLot(valeur) : null)

export const formatPrix = (valeur, decimales = 2) => (prixLot(valeur) === null ? SANS_PRIX : `${formatDecimal(prixLot(valeur), decimales)} €`)

/** [[quantité, prix ou null]] → total des prix connus, nombre de lignes sans prix (quantité non nulle), quantité couverte. */
export function valoriser(lignes) {
  const utiles = lignes.map(([q, prix]) => [Number(q) || 0, prix]).filter(([q]) => q !== 0)
  const connues = utiles.filter(([, prix]) => prix !== null)
  return {
    total: connues.reduce((t, [q, prix]) => t + q * prix, 0),
    manquants: utiles.length - connues.length,
    quantiteConnue: connues.reduce((t, [q]) => t + q, 0),
  }
}

/** Arrondi au centime ; toFixed(4) efface l'écart binaire (1,005 × 100 = 100,4999…). */
export const arrondiCentimes = n => Math.round(Number((n * 100).toFixed(4))) / 100

/** Chaque ligne est arrondie au centime : le total est celui des lignes affichées. */
export function valeurPieces(pieces) {
  const lignes = pieces.map(p => [p.qte || 1, prixArticle(p.prix)])
  return { ...valoriser(lignes), total: arrondiCentimes(lignes.reduce((t, [q, prix]) => t + arrondiCentimes(q * (prix ?? 0)), 0)) }
}

/** Coût d'une sortie : coût FIFO de la base, sinon prix saisi × quantité, sinon inconnu (null). */
export const coutMouvement = m => prixArticle(m.cout_fifo) ?? (prixArticle(m.prix_unitaire) === null ? null : m.quantite * prixArticle(m.prix_unitaire))
export const valeurMouvements = liste => valoriser(liste.map(m => [1, coutMouvement(m)]))

export const noteSansPrix = (n, nom = 'article') => (n ? `hors ${n} ${nom}${n > 1 ? 's' : ''} sans prix` : '')

/** Total affichable : « 12.00 € », « 12.00 € (hors 2 articles sans prix) », ou « Sans prix » si rien n'est connu. */
export function formatTotal({ total, manquants, quantiteConnue }, nom) {
  if (manquants && !quantiteConnue) return SANS_PRIX
  return formatPrix(total) + (manquants ? ` (${noteSansPrix(manquants, nom)})` : '')
}

export const DATE_INCONNUE = 'Date inconnue'
/** Date à montrer. date_inconnue : la base a mis une date technique, qui ne sert qu'à l'ordre de sortie. */
export const dateLot = lot => (lot.date_inconnue || !lot.date_achat ? DATE_INCONNUE : new Date(lot.date_achat).toLocaleDateString('fr-FR'))

/** Coût FIFO estimé d'une sortie. totalCout : null dès qu'un lot entamé n'a pas de prix, comme en base. */
export function estimerFifo(lots, quantite) {
  let reste = quantite
  const detail = []
  for (const lot of lots) {
    if (reste <= 0) break
    const pris = Math.min(reste, lot.qty_restante)
    detail.push({ qty: pris, prix: prixLot(lot.prix_unitaire), date: dateLot(lot), fournisseur: lot.fournisseur })
    reste = retirerQuantite(reste, pris)
  }
  const inconnu = detail.some(d => d.prix === null)
  const totalCout = inconnu ? null : Math.round(detail.reduce((t, d) => t + d.qty * d.prix, 0) * 10000) / 10000
  return { totalCout, detail, qtyManquante: reste }
}

// ── Valeur du stock ──
const dateTri = lot => String(lot.date_achat ?? '')
const plusRecentDAbord = (a, b) => (dateTri(a) === dateTri(b) ? Number(b.id) - Number(a.id) : dateTri(a) < dateTri(b) ? 1 : -1)

/** Un article : ses lots, du plus récent au plus ancien, sans dépasser le stock (en FIFO les anciens sont partis) ; le reste au prix catalogue. */
function valoriserArticle(stock, prixCatalogue, lots) {
  let reste = Math.max(0, Number(stock) || 0), valeur = 0, horsLots = 0
  for (const lot of [...lots].sort(plusRecentDAbord)) {
    if (reste <= 0) break
    const pris = Math.min(reste, Number(lot.qty_restante)), prix = prixLot(lot.prix_unitaire)
    reste = retirerQuantite(reste, pris)
    if (prix === null) horsLots += pris
    else valeur += pris * prix
  }
  horsLots += reste
  if (horsLots <= 0) return { valeur, source: 'lots' }
  return prixCatalogue === null ? { valeur, source: 'sansPrix' } : { valeur: valeur + horsLots * prixCatalogue, source: 'catalogue' }
}

/**
 * SEUL calcul de la valeur d'un stock. articles : [{ id, stock, prix }], stock réel compris ; lots : ceux du même site.
 * → { total, auCatalogue, manquants } : nombre d'articles comptés en tout ou partie au prix catalogue, et sans prix (à 0 pour cette part).
 * null tant que les lots ne sont pas lus : un total au prix catalogue serait un autre chiffre, donné pour le bon.
 */
export function valoriserStock(articles, lots) {
  if (!lots) return null
  const parArticle = new Map()
  for (const lot of lots) {
    if (lot.clos || !(Number(lot.qty_restante) > 0)) continue
    if (!parArticle.has(lot.article_id)) parArticle.set(lot.article_id, [])
    parArticle.get(lot.article_id).push(lot)
  }
  const valeurs = articles.map(a => valoriserArticle(a.stock, prixArticle(a.prix), parArticle.get(a.id) ?? []))
  const nombre = source => valeurs.filter(v => v.source === source).length
  return { total: Number(valeurs.reduce((t, v) => t + v.valeur, 0).toFixed(4)), auCatalogue: nombre('catalogue'), manquants: nombre('sansPrix') }
}

/** Plusieurs sites ; null s'il en manque un. */
export const additionnerValeurs = valeurs => (valeurs.some(v => !v) ? null
  : valeurs.reduce((s, v) => ({ total: s.total + v.total, auCatalogue: s.auCatalogue + v.auCatalogue, manquants: s.manquants + v.manquants }), { total: 0, auCatalogue: 0, manquants: 0 }))

/** Réserves à écrire à côté de la valeur ; « » s'il n'y en a pas. */
export function noteValeurStock(valeur) {
  if (!valeur) return 'lots non lus'
  const { auCatalogue: n, manquants } = valeur
  return [n ? `${n} article${n > 1 ? 's' : ''} en partie ou en entier au prix catalogue` : '', noteSansPrix(manquants)].filter(Boolean).join(', ')
}
