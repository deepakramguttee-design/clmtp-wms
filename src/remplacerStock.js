// Remplacer le stock d'un site par un fichier : logique pure (aucun accès réseau, aucun écran).
// Prépare les paramètres des fonctions SQL apercu_remplacement_stock / remplacer_stock (migration 20261227170000)
// et résume l'aperçu en français. Le serveur revalide tout : ce module ne fait que refuser tôt et clairement.
import { formatQuantite } from './quantites.js'
import { valoriser } from './valeurStock.js'

const PLAFOND_LIGNES = 20000   // mêmes bornes que le serveur
const PLAFOND_LOTS = 50000

/** Lignes à envoyer depuis le résultat d'analyserCatalogue. Refuse un résultat absent ou non valide. */
export function preparerLignes(analyse) {
  if (!analyse || typeof analyse !== 'object') throw new Error('Aucun fichier analysé')
  if (!analyse.valide) throw new Error('Le fichier n\'est pas valide : corrigez-le avant de remplacer le stock')
  const articles = Array.isArray(analyse.articles) ? analyse.articles : []
  if (!articles.length) throw new Error('Le fichier ne contient aucun article')
  if (articles.length > PLAFOND_LIGNES) throw new Error(`Trop d'articles (${PLAFOND_LIGNES} au maximum)`)
  if (analyse.lots && analyse.lots.flat().length > PLAFOND_LOTS) throw new Error(`Trop de lots (${PLAFOND_LOTS} au maximum)`)
  const prixLu = Boolean(analyse.colonnes?.prix)
  // Colonne « Stock minimum » absente : null = garder l'ancien minimum (sinon l'analyse l'aurait mis à 0 pour tous).
  const minimumLu = Boolean(analyse.colonnes?.min)
  // Case vide ou colonne absente : null = garder l'ancienne valeur, jamais la valeur par défaut de l'import.
  return articles.map((a, i) => ({
    id: a.id, nom: a.name, sku: a.sku ?? a.id, categorie: analyse.lus[i].category || null, fournisseur: a.fournisseur || null,
    location: a.location || null, unite: analyse.lus[i].unit || null,
    stock: a.stock,
    minimum: minimumLu && analyse.lus[i].min !== '' ? (a.min ?? null) : null,
    prix: a.prix ?? null,
    // Case prix vide : l'article devient sans prix, l'ancien ne revient pas. Sans colonne prix, l'ancien est gardé.
    ...(prixLu && a.prix == null ? { prix_vide: true } : {}),
    ...(analyse.lots ? { lots: analyse.lots[i] } : {}),
  }))
}

/** Ce que les lignes préparées contiennent, pour l'aperçu. valeur : quantité × prix des lots au prix connu, au centime. */
export function bilanFichier(lignes) {
  const lots = lignes.flatMap(l => l.lots || [])
  const { total, manquants } = valoriser(lots.map(l => [l.quantite, l.prix]))
  const sansPrix = lignes.filter(l => l.prix_vide)
  return {
    avecLots: lignes.some(l => l.lots), lots: lots.length, lotsSansPrix: manquants, valeur: Math.round(total * 100) / 100,
    sansPrixAvecStock: sansPrix.filter(l => l.stock > 0).length, sansPrixSansStock: sansPrix.filter(l => !(l.stock > 0)).length,
  }
}

/**
 * Stock de départ (catalogue statique de products.js) à fournir au serveur : il sert à LIRE l'état avant
 * (aperçu, sauvegarde), jamais à écrire le nouveau stock. Les codes en double sont laissés tels quels : le serveur
 * garde la première ligne de chaque code et l'annonce dans l'aperçu (depart_doublons_ignores).
 */
export function preparerDepart(produits) {
  if (!Array.isArray(produits)) return []
  return produits.filter(p => p && typeof p.id === 'string' && p.id.trim() !== '').map(p => ({
    id: p.id, nom: p.name ?? p.id, sku: p.sku ?? p.id, fournisseur: p.fournisseur ?? '', location: p.location ?? '',
    // 26 articles de products.js ont un stock négatif : le serveur refuserait tout l'aperçu.
    stock: Math.max(0, p.stock ?? 0), minimum: p.min ?? null, prix: p.prix ?? null,
  }))
}

const nombre = valeur => (Number.isFinite(Number(valeur)) ? Number(valeur) : 0)
const pluriel = (n, un, plusieurs) => `${n} ${n > 1 ? plusieurs : un}`

const VIDES_GARDES = [
  ['fournisseurs_vides_gardes', 'fournisseur vide', 'fournisseurs vides', "l'ancien fournisseur est gardé"],
  ['emplacements_vides_gardes', 'emplacement vide', 'emplacements vides', "l'ancien emplacement est gardé"],
  ['categories_vides_gardes', 'catégorie vide', 'catégories vides', "l'ancienne catégorie est gardée"],
  ['unites_vides_gardes', 'unité vide', 'unités vides', "l'ancienne unité est gardée"],
]

/** Aperçu rendu par le serveur → { lignes: [texte], alertes: [texte], empreinte }. */
export function resumerApercu(apercu) {
  if (!apercu || typeof apercu !== 'object' || !apercu.empreinte) throw new Error('Aperçu illisible')
  const n = c => nombre(apercu[c])
  const lignes = [
    `${pluriel(n('nb_fichier'), 'article', 'articles')} dans le fichier.`,
    `${pluriel(n('ajoutes'), 'article ajouté', 'articles ajoutés')}, ${pluriel(n('retires'), 'article retiré', 'articles retirés')} (désactivés, jamais supprimés).`,
    `${pluriel(n('quantites_changees'), 'quantité modifiée', 'quantités modifiées')}, ${pluriel(n('prix_changes'), 'prix modifié', 'prix modifiés')}, ${pluriel(n('minimums_changes'), 'minimum modifié', 'minimums modifiés')}.`,
    `Stock total : ${formatQuantite(apercu.stock_total_avant)} avant, ${formatQuantite(apercu.stock_total_apres)} après.`,
  ]
  const alertes = []
  if (n('reactives')) alertes.push(`${pluriel(n('reactives'), 'article inactif redevient actif', 'articles inactifs redeviennent actifs')}.`)
  if (n('codes_casse_repris')) alertes.push(`${pluriel(n('codes_casse_repris'), 'code ne diffère', 'codes ne diffèrent')} d'un code existant que par la casse : le code existant est gardé.`)
  if (n('prix_vides_gardes')) alertes.push(`${pluriel(n('prix_vides_gardes'), 'prix non fourni', 'prix non fournis')} : l'ancien prix est gardé.`)
  const nl = c => nombre(apercu.lots?.[c])
  if (nl('inventaire_sans_date')) alertes.push(`${pluriel(nl('inventaire_sans_date'), "ajout d'inventaire", "ajouts d'inventaire")} sans date : « Date inconnue », sortis après le stock d'ouverture et avant les arrivages.`)
  if (nl('arrivages_sans_bl')) alertes.push(`${pluriel(nl('arrivages_sans_bl'), 'arrivage', 'arrivages')} sans n° de BL.`)
  if (n('minimums_vides_gardes')) alertes.push(`${pluriel(n('minimums_vides_gardes'), 'minimum non fourni', 'minimums non fournis')} : l'ancien minimum est gardé.`)
  for (const [champ, un, plusieurs, garde] of VIDES_GARDES) if (n(champ)) alertes.push(`${pluriel(n(champ), un, plusieurs)} dans le fichier : ${garde}.`)
  if (n('depart_doublons_ignores')) alertes.push(`${pluriel(n('depart_doublons_ignores'), 'ligne du stock de départ ignorée', 'lignes du stock de départ ignorées')} (code en double : la première ligne fait foi).`)
  if (n('retires') > 0 && n('retires') >= n('nb_fichier')) alertes.push('Attention : plus d\'articles retirés que dans le fichier. Vérifiez que c\'est le bon site et le bon fichier.')
  return { lignes, alertes, empreinte: apercu.empreinte }
}

// Seuils d'alerte de l'écran : ils signalent, ils ne bloquent pas (la confirmation reste un choix).
const PART_RETIRES_ALERTE = 0.2
const PART_STOCK_ALERTE = 0.5

/** Risques à lire avant de confirmer : [texte]. analyse : fichier lu (absente pour une restauration). */
export function signalerRisques(apercu, analyse = null) {
  const n = c => nombre(apercu[c])
  const actifsAvant = n('nb_fichier') - n('ajoutes') - n('reactives') + n('retires')
  const risques = []
  if (n('retires') > 0 && n('retires') >= actifsAvant * PART_RETIRES_ALERTE) {
    const part = actifsAvant > 0 ? ` sur ${actifsAvant} (${Math.round(n('retires') * 100 / actifsAvant)} %)` : ''
    risques.push(`${pluriel(n('retires'), 'article sera retiré', 'articles seront retirés')}${part}.${analyse ? ' Le fichier est peut-être incomplet, ou celui d\'un autre site.' : ''}`)
  }
  if (n('stock_total_avant') > 0 && n('stock_total_apres') < n('stock_total_avant') * PART_STOCK_ALERTE) {
    risques.push(`Le stock total passe de ${formatQuantite(apercu.stock_total_avant)} à ${formatQuantite(apercu.stock_total_apres)}.`)
  }
  if (!analyse) return risques
  if (analyse.lots === null) risques.push('Pas d\'onglet « Lots » dans le fichier : les prix par arrivage ne seront pas repris.')
  if (analyse.sansStock > 0) risques.push(`${pluriel(analyse.sansStock, 'case Stock vide', 'cases Stock vides')} dans le fichier : stock mis à 0.`)
  if (analyse.autres?.length) risques.push(`${analyse.ongletLots ? `Onglets lus : « ${analyse.onglet} » et « ${analyse.ongletLots} »` : `Seul l'onglet « ${analyse.onglet} » est lu`}. Non lus : ${analyse.autres.join(', ')}.`)
  return risques
}

const normaliserNom = t => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toUpperCase()

/** Nom du site recopié : casse, accents et espaces en trop acceptés. */
export const nomConfirme = (saisie, nom) => normaliserNom(nom) !== '' && normaliserNom(saisie) === normaliserNom(nom)
