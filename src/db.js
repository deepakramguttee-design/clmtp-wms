// ── BASE DE DONNÉES SUPABASE ──────────────────────────────────────────────────
// Toutes les fonctions pour lire/écrire les données partagées

import { BASE_ANCIENNE, estListeDestinations } from './destination.js'
import { BASE_SANS_RETOUR, MESSAGES_RETOUR, lireSortiesRendables } from './retours.js'
import { REFERENCES_CORRECTION } from './mouvementsComptes.js'
import { supabase } from './supabase.js'
import { prendreCle, libererCle } from './clesOperation.js'
import { analyserQuantiteOuZero, formatQuantite, quantiteDeBase } from './quantites.js'
import { lirePrix } from './prix.js'
import { prixArticle } from './valeurStock.js'
import { normaliserNumBl } from './numeroBl.js'

export { definirOperateur } from './clesOperation.js'

// ── SIGNALEMENT DES ERREURS ───────────────────────────────────────────────────
// Une erreur de base ne doit jamais rester dans la console : l'interface est
// prevenue (bandeau), et un chargement critique rate bloque la saisie.
export const EVENEMENT_ERREUR_BASE = 'clmtp:erreur-base'
const CODE_AUCUNE_LIGNE = 'PGRST116' // .single() sans resultat : pas une panne
const CODES_TABLE_ABSENTE = ['42P01', 'PGRST205'] // table inconnue de Postgres / du cache PostgREST
const chargementsRates = new Set()

function texteErreur(e) {
  if (!e) return ''
  if (typeof e === 'string') return e
  return e.message || e.error_description || e.code || ''
}

function signalerErreur(...args) {
  console.error(...args)
  const erreur = args.find(a => a && typeof a === 'object')
  if (erreur && erreur.code === CODE_AUCUNE_LIGNE) return
  const message = args.map(texteErreur).filter(Boolean).join(' ').trim() || 'Erreur inconnue'
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(EVENEMENT_ERREUR_BASE, { detail: { message } }))
  }
}

function chargementRate(quoi, erreur) {
  chargementsRates.add(quoi)
  signalerErreur(quoi + ' :', erreur)
}

export function reinitialiserChargementsRates() { chargementsRates.clear() }
export function listerChargementsRates() { return [...chargementsRates] }

// ── FONCTIONS SERVEUR (RPC) ───────────────────────────────────────────────────
// Contrat : supabase/migrations/20261226120000_fiabilite_stock.sql
// Stock, mouvements, seuils et ordres de reparation ne s'ecrivent plus que par ces
// fonctions, atomiques cote serveur. En cas d'echec elles LEVENT une ErreurBase
// (message francais lisible) : l'appelant l'affiche et ne touche pas a son etat.
//  - refus prevu par le contrat (stock insuffisant, conflit de version, role...) :
//    rien n'a ete ecrit et l'ecran l'explique, le bandeau reste eteint ;
//  - toute autre panne (reseau, erreur inconnue, reponse illisible) : le bandeau
//    est allume EN PLUS, car l'operation a pu passer sans que la reponse revienne.
export class ErreurBase extends Error {
  constructor(message, { code = '', hint = '', details = null, cause, resultatInconnu = false } = {}) {
    super(message)
    this.name = 'ErreurBase'
    this.code = code
    this.hint = hint
    this.details = details
    this.resultatInconnu = resultatInconnu // true : l'operation a peut-etre ete enregistree
    if (cause !== undefined) this.cause = cause
  }
}

const REFUS_METIER = {
  NON_AUTHENTIFIE: 'Session expirée : reconnectez-vous puis recommencez.',
  COMPTE_INACTIF: 'Compte inconnu ou désactivé : opération refusée.',
  ROLE_INTERDIT: "Votre rôle n'autorise pas cette opération.",
  SITE_INTERDIT: "Vous n'avez pas accès à ce site.",
  PARAMETRE_INVALIDE: 'Valeur refusée par la base.',
  DUREE_INVALIDE: 'La durée doit être supérieure à 0 et de 24 heures au plus.',
  DATE_INVALIDE: 'Date refusée par la base.',
  DATE_TROP_ANCIENNE: 'Date de plus de 31 jours : demandez à un magasinier ou à un administrateur.',
  JOUR_DEPASSE: 'Plus de 24 heures ce jour-là pour cette personne.',
  HEURES_INTROUVABLES: "Ces heures n'existent plus.",
  CHRONO_DEJA_ACTIF: 'Un chronomètre à ce nom tourne déjà sur cet ordre.',
  CHRONO_DEJA_ARRETE: 'Ce chronomètre est déjà arrêté.',
  CHRONO_INTROUVABLE: 'Chronomètre introuvable.',
  PERSONNE_INTROUVABLE: 'Personne introuvable sur ce site.',
  STOCK_INSUFFISANT: 'Stock insuffisant.',
  ARTICLE_RETIRE: 'Un article de cette saisie a été retiré du stock.',
  CONFLIT_VERSION: "Cet ordre de réparation a été modifié depuis un autre poste.",
  ORDRE_INTROUVABLE: "Cet ordre de réparation n'existe plus.",
  PIECE_INTROUVABLE: "Cette pièce ne figure plus sur l'ordre de réparation.",
  PIECE_DEJA_SORTIE: 'Cette pièce a déjà été sortie pour cet ordre de réparation.',
  STOCK_NEGATIF: "Le stock de cet article est négatif : corrigez-le par un inventaire avant de saisir un mouvement.",
  ORDRE_VERROUILLE: "Cet ordre est terminé depuis plus de 24 heures : demandez à un responsable ou à un administrateur.",
  ORDRE_CLOS: "Cet ordre de réparation est terminé ou annulé : rouvrez-le d'abord.",
  CLE_REUTILISEE: "Cette validation a déjà servi pour une opération différente : recommencez la saisie.",
  STOCK_OCCUPE: "Le stock est occupé par une autre opération : rien n'a été modifié.",
  EMPREINTE_PERIMEE: "Le stock a changé depuis l'aperçu : rien n'a été modifié.",
  FICHIER_VIDE: 'Le fichier ne contient aucun article.',
  CODE_EN_DOUBLE: 'Le fichier contient un code en double.',
  LIGNE_INVALIDE: 'Le fichier contient une ligne invalide.',
  SAUVEGARDE_INTROUVABLE: 'Sauvegarde introuvable.',
  DESTINATION_REQUISE: 'Indiquez pour quoi la pièce est prise.',
  DESTINATION_TEXTE_REQUIS: 'Précisez pour quoi la pièce est prise.',
  CHANTIER_INTROUVABLE: "Ce chantier n'existe plus : choisissez-en un autre.",
  CHANTIER_CLOS: "Ce chantier n'est plus en cours : choisissez-en un autre.",
  ...MESSAGES_RETOUR,
  LOT_PROTEGE: "Le reste d'un lot d'achat n'est modifié que par une sortie de stock.",
}

function lireDetails(details) {
  if (details && typeof details === 'object') return details
  if (typeof details !== 'string' || details === '') return null
  try {
    const valeur = JSON.parse(details)
    return valeur && typeof valeur === 'object' ? valeur : null
  } catch { return null }
}

function texteRefus(hint, details, messageBase) {
  if (hint === 'STOCK_INSUFFISANT' && details && details.disponible != null)
    return `Stock insuffisant pour ${details.article_id} : ${formatQuantite(details.disponible)} disponible(s), ${formatQuantite(details.demande)} demandé(s).`
  if (hint === 'ARTICLE_RETIRE') {
    const refus = details?.article_id ? `L'article ${details.article_id} a été retiré du stock.` : (messageBase || REFUS_METIER[hint])
    return `${refus.replace(/[.\s]*$/, '')}. Rien n'a été enregistré : choisissez un autre article, ou demandez à un administrateur de le remettre dans le stock.`
  }
  return messageBase || REFUS_METIER[hint]
}

// discret : l'ecran appelant explique lui-meme la panne et la suite, sans le bandeau « Rechargez la page ».
function versErreurBase(fonction, erreur, discret = false) {
  const code = erreur?.code || ''
  const hint = erreur?.hint || ''
  const details = lireDetails(erreur?.details)
  if (Object.hasOwn(REFUS_METIER, hint)) {
    console.warn(`[rpc] ${fonction} refusé (${hint}) :`, erreur)
    const message = texteRefus(hint, details, erreur.message)
    return new ErreurBase(message, { code, hint, details, cause: erreur })
  }
  if (discret || (code === 'PGRST202' && (fonction.startsWith('appliquer_mouvement') || Object.hasOwn(BASES_ANCIENNES, fonction)))) console.error(`[rpc] ${fonction} :`, erreur)
  else signalerErreur(`${fonction} :`, erreur)
  const brut = texteErreur(erreur)
  const message = code
    ? `La base a refusé l'opération : ${brut || code}`
    : `Base injoignable : l'opération n'a peut-être pas été enregistrée, vérifiez avant de recommencer.${brut ? ` (${brut})` : ''}`
  return new ErreurBase(message, { code, hint, details, cause: erreur })
}

async function appelerFonction(fonction, parametres, discret = false) {
  let reponse
  try {
    reponse = await supabase.rpc(fonction, parametres)
  } catch (panne) {
    throw versErreurBase(fonction, panne, discret)
  }
  if (reponse?.error) throw versErreurBase(fonction, reponse.error, discret)
  return reponse?.data
}

// Une fonction qui renvoie une ligne arrive en objet (ou en tableau d'un element).
function uneLigne(donnees) {
  return Array.isArray(donnees) ? donnees[0] : donnees
}

function exiger(fonction, condition, donnees) {
  if (condition) return
  signalerErreur(`${fonction} : réponse inattendue`, JSON.stringify(donnees ?? null))
  throw new ErreurBase("Réponse inattendue de la base : rechargez la page et vérifiez avant de continuer.")
}

// Refus certain : la transaction a ete annulee par le serveur, rien n'est ecrit. Tout le reste
// (reseau, passerelle, connexion a la base perdue, reponse illisible) laisse un doute.
const CODES_REFUS_CERTAIN = /^(22|23|42|P0|WM)[0-9A-Z]{3}$/
const estRefusCertain = e => Object.hasOwn(REFUS_METIER, e?.hint || '') || CODES_REFUS_CERTAIN.test(e?.code || '')

// Refus prononces AVANT la lecture de la cle (acces, droits, fonction absente). Lors d'une reprise, ils ne
// disent rien du premier envoi : liberer la cle ferait compter l'operation deux fois au renvoi suivant.
const REFUS_AVANT_CLE = ['NON_AUTHENTIFIE', 'COMPTE_INACTIF', 'ROLE_INTERDIT', 'SITE_INTERDIT']
const estRefusAvantCle = e => REFUS_AVANT_CLE.includes(e?.hint) || /^42/.test(e?.code || '')

// Fonctions recentes : absentes de la base, rien n'a pu etre execute.
const BASES_ANCIENNES = { rendre_piece: BASE_SANS_RETOUR }

// Appel protege contre le double envoi : la meme saisie garde sa cle (p_cle) tant que le serveur n'a
// pas repondu clairement. lire(donnees) controle et convertit la reponse (leve si elle est illisible).
// Renvoie { resultat, reprise } ; reprise = la saisie avait deja ete envoyee sans reponse claire :
// resultat peut alors etre celui, ancien, du premier envoi.
// clePropre : { cle, reprise } quand la saisie porte et conserve elle-meme sa cle (reception par scan).
// sortie : { destination } pour une sortie de stock ; une reprise renvoie la destination de depart.
async function appelerUneFois(fonction, parametres, lire, clePropre = null, sortie = null) {
  const { saisie, cle, reprise, destination } = clePropre ?? prendreCle(fonction, parametres, sortie?.destination)
  const complement = sortie ? { p_destination: (clePropre ? sortie.destination : destination) ?? null } : {}
  const liberer = () => { if (!clePropre) libererCle(saisie) }
  try {
    const resultat = lire(await appelerFonction(fonction, { ...parametres, ...complement, p_cle: cle }, Boolean(clePropre)))
    liberer()
    return { resultat, reprise }
  } catch (e) {
    // Base sans le parametre p_destination : rien n'a pu etre execute, et jamais de repli sans destination.
    const ancienne = sortie ? BASE_ANCIENNE : BASES_ANCIENNES[fonction]
    if (ancienne && e.code === 'PGRST202') {
      if (!reprise) liberer()
      throw new ErreurBase(ancienne, { code: e.code, cause: e })
    }
    if (estRefusCertain(e) && !(reprise && estRefusAvantCle(e))) { liberer(); throw e }
    throw new ErreurBase(`${e.message} Si vous validez de nouveau sans rien changer, l'opération ne sera comptée qu'une fois.`,
      { code: e.code, hint: e.hint, details: e.details, cause: e, resultatInconnu: true })
  }
}

// Apres une reprise, le stock du premier envoi peut etre depasse : on relit celui de la base.
// Lecture en echec : on garde les stocks recus (le mouvement, lui, est bien enregistre).
// ── Quantites a la frontiere ──
// Envoi : 2, « 2.0 » et « 2,000 » donnent le meme nombre, donc la meme cle anti double envoi. Seule une
// valeur illisible ou a plus de 3 decimales est refusee ici ; zero, negatif et bornes restent juges par le serveur.
function quantiteAEnvoyer(valeur, champ) {
  if (valeur == null || (typeof valeur === 'number' && Number.isInteger(valeur)) || Number(valeur) < 0) return valeur ?? null
  const { valeur: q, erreur } = analyserQuantiteOuZero(valeur)
  if (erreur) throw new ErreurBase(`${champ} : ${erreur}.`, { code: '22023', hint: 'PARAMETRE_INVALIDE' })
  return q
}
const piecesAEnvoyer = pieces => (Array.isArray(pieces)
  ? pieces.map(p => (p && p.qte != null ? { ...p, qte: quantiteAEnvoyer(p.qte, `Quantité de ${p.name || p.id}`) } : p))
  : pieces)
// Lecture : numeric arrive en nombre JSON (PostgREST) ; un texte « 2.000 » est accepte aussi.
const CHAMPS_QUANTITE = ['quantite', 'stock_avant', 'stock_apres', 'qty_initiale', 'qty_restante', 'total_qte', 'sorties_mois', 'ref_top_qte']
const lireLigne = ligne => (ligne && typeof ligne === 'object'
  ? { ...ligne, ...Object.fromEntries(CHAMPS_QUANTITE.filter(c => ligne[c] != null).map(c => [c, quantiteDeBase(ligne[c])])) }
  : ligne)
export const lireLignes = lignes => (lignes || []).map(lireLigne)
const estQuantite = valeur => quantiteDeBase(valeur) !== null

async function stocksActuels(siteId, stocks) {
  try {
    const { data, error } = await supabase.from('stock_overrides').select('article_id, stock')
      .eq('site_id', siteId).in('article_id', Object.keys(stocks))
    if (error) throw error
    return { ...stocks, ...Object.fromEntries((data || []).map(r => [r.article_id, quantiteDeBase(r.stock)])) }
  } catch (e) {
    console.warn('[reprise] stock non relu :', e)
    return stocks
  }
}

async function ordreActuel(ordre) {
  try {
    return (await rechargerOrdre(ordre.id)) || ordre
  } catch (e) {
    console.warn('[reprise] ordre non relu :', e)
    return ordre
  }
}

function sansIndefinis(objet) {
  return Object.fromEntries(Object.entries(objet).filter(([, valeur]) => valeur !== undefined))
}

// Une sortie sans destination n'est jamais envoyee.
function destinationExigee(type, destination) {
  if (type !== 'sortie') return null
  if (!destination) throw new ErreurBase(REFUS_METIER.DESTINATION_REQUISE, { code: '22023', hint: 'DESTINATION_REQUISE' })
  return { destination }
}
const ordreRecu = donnees => (donnees.ordre ? { ordre: versOrdreClient(donnees.ordre) } : {})

/** OR ouverts et chantiers en cours du site : { ordres: [{ id, libelle, engin }], chantiers: [{ id, libelle }] }. */
export async function listerDestinations(siteId) {
  try {
    const donnees = await appelerFonction('lister_destinations', { p_site: siteId }, true)
    if (estListeDestinations(donnees)) return donnees
  } catch (e) {
    if (e.code === 'PGRST202') throw new ErreurBase(BASE_ANCIENNE, { code: e.code, cause: e })
    if (e.hint) throw e
  }
  throw new ErreurBase("La liste n'a pas pu être lue. Vérifiez le réseau, puis réessayez.")
}

// Entree ou sortie atomique (stock + mouvement + lots FIFO dans la meme transaction).
// m : { type, articleId, articleName, quantite, stockInitial?, motif?, reference?,
//       numBdc?, numBl?, fournisseur?, prixUnitaire?, consommerFifo? }
// destination : p_destination (voir destination.js), obligatoire sur une sortie. Vers un OR, { ordre } est rendu a jour.
// numBl = n° de BL du fournisseur, entrees seulement (le serveur le refuse sur une sortie).
// stockInitial = stock du catalogue ; il ne sert que si la ligne de stock n'existe pas encore.
// Renvoie { mouvement, stock } tels qu'enregistres par le serveur, plus reprise: true si cette
// saisie avait deja ete envoyee sans reponse (voir appelerUneFois) ; idem pour appliquerMouvements.
export async function appliquerMouvement(siteId, m) {
  const sortie = destinationExigee(m.type, m.destination)
  const { resultat, reprise } = await appelerUneFois('appliquer_mouvement', {
    p_site: siteId,
    p_article_id: m.articleId,
    p_article_name: m.articleName || '',
    p_type: m.type,
    p_quantite: quantiteAEnvoyer(m.quantite, 'Quantité'),
    p_stock_initial: quantiteAEnvoyer(m.stockInitial, 'Stock initial'),
    p_motif: m.motif || '',
    p_reference: m.reference || '',
    p_num_bdc: m.numBdc || '',
    p_fournisseur: m.fournisseur || '',
    p_prix_unitaire: m.prixUnitaire ?? null,
    p_consommer_fifo: m.consommerFifo ?? true,
    p_num_bl: normaliserNumBl(m.numBl),
  }, donnees => {
    exiger('appliquer_mouvement', donnees && donnees.mouvement && estQuantite(donnees.stock), donnees)
    return { mouvement: lireLigne(donnees.mouvement), stock: quantiteDeBase(donnees.stock), ...ordreRecu(donnees) }
  }, null, sortie)
  if (!reprise) return resultat
  if (resultat.ordre) resultat.ordre = await ordreActuel(resultat.ordre)
  const stocks = await stocksActuels(siteId, { [m.articleId]: resultat.stock })
  return { ...resultat, stock: stocks[m.articleId], reprise: true }
}

// Lot de mouvements, tout ou rien. lignes : [{ articleId, articleName, quantite,
// stockInitial?, fournisseur?, prixUnitaire? }] ; communs : { type, motif?, reference?,
// numBdc?, numBl?, consommerFifo? }. Renvoie { mouvements (ordre des lignes), stocks {articleId: stock} }.
// clePropre : { cle, reprise }, voir appelerUneFois. Un autre onglet a pu envoyer la meme liste : le stock
// est alors toujours relu, le resultat pouvant etre celui, ancien, de cet autre envoi.
export async function appliquerMouvements(siteId, lignes, communs = {}, clePropre = null) {
  const sortie = destinationExigee(communs.type, communs.destination)
  const { resultat, reprise } = await appelerUneFois('appliquer_mouvements', {
    p_site: siteId,
    p_lignes: lignes.map(l => sansIndefinis({
      article_id: l.articleId,
      article_name: l.articleName || '',
      quantite: quantiteAEnvoyer(l.quantite, `Quantité de ${l.articleName || l.articleId}`),
      stock_initial: quantiteAEnvoyer(l.stockInitial, 'Stock initial'),
      fournisseur: l.fournisseur || '',
      prix_unitaire: l.prixUnitaire ?? null,
      type: l.type,
      motif: l.motif,
      reference: l.reference,
      num_bdc: l.numBdc,
      consommer_fifo: l.consommerFifo,
    })),
    p_type: communs.type ?? null,
    p_motif: communs.motif || '',
    p_reference: communs.reference || '',
    p_num_bdc: communs.numBdc || '',
    p_consommer_fifo: communs.consommerFifo ?? true,
    p_num_bl: normaliserNumBl(communs.numBl),
  }, donnees => {
    exiger('appliquer_mouvements',
      donnees && Array.isArray(donnees.mouvements) && donnees.stocks && typeof donnees.stocks === 'object', donnees)
    return {
      mouvements: lireLignes(donnees.mouvements),
      stocks: Object.fromEntries(Object.entries(donnees.stocks).map(([id, stock]) => [id, quantiteDeBase(stock)])),
      ...ordreRecu(donnees),
    }
  }, clePropre, sortie)
  if (!reprise && !clePropre) return resultat
  if (resultat.ordre) resultat.ordre = await ordreActuel(resultat.ordre)
  return { ...resultat, stocks: await stocksActuels(siteId, resultat.stocks), reprise }
}

/** Sorties qu'on peut encore rendre, voir retours.js. */
export async function listerSortiesRendables(siteId) {
  try {
    const lignes = lireSortiesRendables(await appelerFonction('lister_sorties_rendables', { p_site: siteId }, true))
    if (lignes) return lignes
  } catch (e) {
    if (e.code === 'PGRST202') throw new ErreurBase(BASE_SANS_RETOUR, { code: e.code, cause: e })
    if (e.hint) throw e
  }
  throw new ErreurBase("La liste n'a pas pu être lue. Vérifiez le réseau, puis réessayez.")
}

/** Rend tout ou partie d'une sortie. Renvoie { mouvement, stock, ordre?, reprise? }. */
export async function rendrePiece(siteId, { mouvementId, articleId, quantite }) {
  const { resultat, reprise } = await appelerUneFois('rendre_piece', {
    p_mouvement_id: mouvementId, p_quantite: quantiteAEnvoyer(quantite, 'Quantité'),
  }, donnees => {
    exiger('rendre_piece', donnees && donnees.mouvement && estQuantite(donnees.stock), donnees)
    return { mouvement: lireLigne(donnees.mouvement), stock: quantiteDeBase(donnees.stock), ...ordreRecu(donnees) }
  })
  if (!reprise) return resultat
  const [ordre, stocks] = await Promise.all([resultat.ordre && ordreActuel(resultat.ordre), stocksActuels(siteId, { [articleId]: resultat.stock })])
  return { ...resultat, ...(ordre && { ordre }), stock: stocks[articleId], reprise: true }
}

// Correction d'inventaire : le serveur calcule l'ecart et le trace. Renvoie
// { mouvement | null, stock } ; mouvement est null si le stock etait deja le bon.
export async function corrigerStock(siteId, articleId, nouveauStock, options = {}) {
  const donnees = await appelerFonction('corriger_stock', {
    p_site: siteId,
    p_article_id: articleId,
    p_nouveau_stock: quantiteAEnvoyer(nouveauStock, 'Nouveau stock'),
    p_motif: options.motif || '',
    p_article_name: options.articleName ?? null,
    p_stock_initial: quantiteAEnvoyer(options.stockInitial, 'Stock initial'),
  })
  exiger('corriger_stock', donnees && estQuantite(donnees.stock), donnees)
  return { mouvement: lireLigne(donnees.mouvement) ?? null, stock: quantiteDeBase(donnees.stock) }
}

// Supprime la ligne de stock (retour au stock du catalogue). Renvoie true si une ligne existait.
export async function supprimerStock(siteId, articleId) {
  const donnees = await appelerFonction('supprimer_stock', { p_site: siteId, p_article_id: articleId })
  return donnees === true
}

// Seuil d'alerte. null conserve la valeur en base ; a la creation de la ligne, null prend
// defauts.seuilMin / defauts.seuilMinEquivalence (valeur affichee), sinon 2 / 1. N'ecrit jamais le stock.
// Renvoie la ligne seuils_stock { article_id, site_id, seuil_min, seuil_min_equivalence, updated_at }.
export async function definirSeuil(articleId, siteId, seuilMin, seuilMinEquivalence, defauts = {}) {
  const ligne = uneLigne(await appelerFonction('definir_seuil', {
    p_article_id: articleId,
    p_site_id: siteId,
    p_seuil_min: quantiteAEnvoyer(seuilMin, 'Seuil'),
    p_seuil_min_equivalence: quantiteAEnvoyer(seuilMinEquivalence, 'Seuil des équivalences'),
    p_defaut_seuil_min: quantiteAEnvoyer(defauts.seuilMin, 'Seuil'),
    p_defaut_seuil_min_equivalence: quantiteAEnvoyer(defauts.seuilMinEquivalence, 'Seuil des équivalences'),
  }))
  exiger('definir_seuil', ligne && estQuantite(ligne.seuil_min) && estQuantite(ligne.seuil_min_equivalence), ligne)
  return ligne
}

// ── MOUVEMENTS ────────────────────────────────────────────────────────────────
export async function getMouvements() {
  const { data, error } = await supabase
    .from('mouvements')
    .select('*')
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(500)
  if (error) { signalerErreur(error); return []; }
  return lireLignes(data)
}

// ── STOCK OVERRIDES ───────────────────────────────────────────────────────────
// Lecture seule : l'ecriture passe par appliquerMouvement(s), corrigerStock, supprimerStock.
// Par site uniquement (getStockOverridesSite) : la cle est (article, site), une lecture sans
// filtre de site melangeait les stocks de tous les sites pour un administrateur.
// ── ÉQUIVALENCES ──────────────────────────────────────────────────────────────
// siEchec : valeur rendue si la lecture échoue. La page Administration passe null, pour ne pas afficher un faux chiffre.
export async function getEquivalences(siEchec = {}) {
  const { data, error } = await supabase
    .from('equivalences')
    .select('*')
  if (error) { signalerErreur(error); return siEchec; }
  const map = {}
  ;(data || []).forEach(r => {
    if (!map[r.article_id]) map[r.article_id] = []
    map[r.article_id].push(r.equivalent_id)
  })
  return map
}

export async function addEquivalence(articleId, equivalentId) {
  // Paire déjà posée par un autre poste : pas une erreur.
  const { error } = await supabase.from('equivalences').upsert([
    { article_id: articleId, equivalent_id: equivalentId },
    { article_id: equivalentId, equivalent_id: articleId },
  ], { onConflict: 'article_id,equivalent_id', ignoreDuplicates: true })
  if (error) throw error
}

export async function removeEquivalence(articleId, equivalentId) {
  // Deux suppressions simples : une référence avec virgule ou parenthèse casserait un filtre « or » écrit en texte.
  for (const [a, b] of [[articleId, equivalentId], [equivalentId, articleId]]) {
    const { error } = await supabase.from('equivalences').delete().eq('article_id', a).eq('equivalent_id', b)
    if (error) throw error
  }
}

// ── ORDRES DE RÉPARATION ──────────────────────────────────────────────────────
export async function getOrdres() {
  const { data, error } = await supabase
    .from('ordres_reparation')
    .select('*')
    .order('created_at', { ascending: false })
  if (error) { signalerErreur(error); return []; }
  return (data || []).map(r => ({
    id: r.id,
    numero: r.numero,
    dateOuverture: r.created_at,
    dateCloture: r.date_cloture,
    statut: r.statut,
    machine: r.machine,
    immat: r.immat,
    typePanne: r.type_panne,
    technicien: r.technicien,
    technicien2: r.technicien2 || '',
    technicien3: r.technicien3 || '',
    priorite: r.priorite,
    description: r.description,
    pieces: r.pieces || [],
    notes: r.notes || '',
    kilometrage: r.kilometrage ?? null,
    heures_moteur: r.heures_moteur ?? null,
    type_compteur: r.type_compteur || 'km',
  }))
}

// Ligne ordres_reparation -> objet utilise par l'interface (version = verrou optimiste).
export function versOrdreClient(r) {
  return {
    id: r.id, numero: r.numero, dateOuverture: r.created_at,
    dateCloture: r.date_cloture, statut: r.statut, machine: r.machine,
    immat: r.immat, typePanne: r.type_panne, technicien: r.technicien, technicien2: r.technicien2||'', technicien3: r.technicien3||'',
    priorite: r.priorite, description: r.description, pieces: r.pieces||[], notes: r.notes||'',
    kilometrage: r.kilometrage ?? null, heures_moteur: r.heures_moteur ?? null, type_compteur: r.type_compteur||'km',
    site_id: r.site_id, version: r.version,
  }
}

// Champs modifiables d'un OR : nom cote interface -> colonne attendue par maj_ordre_reparation.
const CHAMPS_ORDRE = {
  statut: 'statut', machine: 'machine', immat: 'immat', typePanne: 'type_panne',
  technicien: 'technicien', technicien2: 'technicien2', technicien3: 'technicien3', priorite: 'priorite',
  description: 'description', pieces: 'pieces', notes: 'notes', dateCloture: 'date_cloture',
  kilometrage: 'kilometrage', heures_moteur: 'heures_moteur', type_compteur: 'type_compteur',
}

// Ne garde que les champs reellement modifies entre deux etats d'un OR : c'est ce que
// maj_ordre_reparation attend (deux postes qui modifient deux champs differents ne s'ecrasent plus).
export function modifsOrdre(avant, apres) {
  const modifs = {}
  for (const [champ, colonne] of Object.entries(CHAMPS_ORDRE)) {
    const ancien = avant?.[champ] ?? null
    const nouveau = apres?.[champ] ?? null
    if (JSON.stringify(ancien) !== JSON.stringify(nouveau)) modifs[colonne] = nouveau
  }
  return modifs
}

function exigerOrdre(fonction, ligne) {
  exiger(fonction, ligne && ligne.id != null && ligne.numero && Number.isInteger(ligne.version), ligne)
  return versOrdreClient(ligne)
}

// Creation d'OR : le numero est attribue par le serveur (plus de collision entre postes).
export async function creerOrdreReparation(siteId, ordre) {
  const { resultat, reprise } = await appelerUneFois('creer_ordre_reparation', {
    p_site: siteId,
    p_donnees: sansIndefinis({
      machine: ordre.machine,
      immat: ordre.immat,
      type_panne: ordre.typePanne ?? ordre.type_panne,
      technicien: ordre.technicien,
      technicien2: ordre.technicien2,
      technicien3: ordre.technicien3 || undefined,
      priorite: ordre.priorite,
      description: ordre.description,
      pieces: Array.isArray(ordre.pieces) ? piecesAEnvoyer(ordre.pieces) : [],
      notes: ordre.notes,
      statut: ordre.statut,
      kilometrage: ordre.kilometrage,
      heures_moteur: ordre.heures_moteur,
      type_compteur: ordre.type_compteur,
    }),
  }, donnees => exigerOrdre('creer_ordre_reparation', uneLigne(donnees)))
  return reprise ? ordreActuel(resultat) : resultat
}

// Mise a jour sous verrou optimiste : modifs = resultat de modifsOrdre(). Leve une
// ErreurBase hint 'CONFLIT_VERSION' si un autre poste a modifie l'OR entre-temps.
export async function majOrdreReparation(id, versionAttendue, modifs) {
  const ligne = uneLigne(await appelerFonction('maj_ordre_reparation', {
    p_id: id,
    p_version_attendue: versionAttendue,
    p_modifs: modifs && modifs.pieces ? { ...modifs, pieces: piecesAEnvoyer(modifs.pieces) } : modifs,
  }).catch(e => {
    // Base sans la colonne technicien3 : elle refuse toute la modification en citant le champ.
    if (e.hint !== 'PARAMETRE_INVALIDE' || !modifs?.technicien3 || !/technicien3/.test(e.message)) throw e
    throw new ErreurBase("La base n'accepte pas encore de 3e technicien : rien n'a été enregistré.", { code: e.code, hint: e.hint, cause: e })
  }))
  return exigerOrdre('maj_ordre_reparation', ligne)
}

// Sortie d'une piece inscrite sur un OR : stock, mouvement et marquage de la piece dans la
// meme transaction ; la quantite est lue dans l'OR par le serveur.
// options : { stockInitial?, articleName?, fournisseur?, consommerFifo? }
// Renvoie { ordre, mouvement, stock }.
export async function sortirPieceOrdre(ordreId, articleId, options = {}) {
  const { resultat, reprise } = await appelerUneFois('sortir_piece_ordre', {
    p_ordre_id: ordreId,
    p_article_id: articleId,
    p_stock_initial: quantiteAEnvoyer(options.stockInitial, 'Stock initial'),
    p_article_name: options.articleName ?? null,
    p_fournisseur: options.fournisseur ?? null,
    p_consommer_fifo: options.consommerFifo ?? true,
  }, donnees => {
    exiger('sortir_piece_ordre', donnees && donnees.mouvement && estQuantite(donnees.stock), donnees)
    return {
      ordre: exigerOrdre('sortir_piece_ordre', donnees.ordre),
      mouvement: lireLigne(donnees.mouvement),
      stock: quantiteDeBase(donnees.stock),
    }
  })
  if (!reprise) return resultat
  const [ordre, stocks] = await Promise.all([
    ordreActuel(resultat.ordre),
    stocksActuels(resultat.mouvement.site_id, { [articleId]: resultat.stock }),
  ])
  return { ...resultat, ordre, stock: stocks[articleId] }
}

// Relit un OR (apres un conflit de version). Renvoie null s'il a ete supprime.
export async function rechargerOrdre(id) {
  const { data, error } = await supabase
    .from('ordres_reparation')
    .select('*')
    .eq('id', id)
    .limit(1)
  if (error) throw versErreurBase('rechargerOrdre', error)
  return data?.[0] ? versOrdreClient(data[0]) : null
}

export const deleteOrdre = id => ecrireUneLigne('Suppression de l\'OR', supabase.from('ordres_reparation').delete().eq('id', id))

// ── PRIX FOURNISSEURS ─────────────────────────────────────────────────────────
export async function getPrixFournisseurs() {
  const { data, error } = await supabase
    .from('prix_fournisseurs')
    .select('*')
    .order('created_at', { ascending: false })
  if (error) { signalerErreur(error); return []; }
  return data || []
}

export async function addPrixFournisseur(prix) {
  const { data, error } = await supabase
    .from('prix_fournisseurs')
    .insert([{
      article_id: prix.articleId,
      article_name: prix.articleName,
      fournisseur: prix.fournisseur,
      prix_ht: prix.prixHT,
      devise: prix.devise || 'EUR',
      delai_livraison: prix.delaiLivraison || 0,
      quantite_min: prix.quantiteMin || 1,
      notes: prix.notes || '',
      actif: true,
    }])
    .select()
  if (error) { signalerErreur(error); return null; }
  return data?.[0]
}

export const updatePrixFournisseur = (id, updates) =>
  ecrireUneLigne('Modification du prix', supabase.from('prix_fournisseurs').update(updates).eq('id', id))

export const deletePrixFournisseur = id => ecrireUneLigne('Suppression du prix', supabase.from('prix_fournisseurs').delete().eq('id', id))

export async function getHistoriquePrix() {
  const { data, error } = await supabase
    .from('historique_prix')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(1000)
  if (error) { signalerErreur(error); return []; }
  return data || []
}

export async function addHistoriquePrix(h) {
  const { error } = await supabase
    .from('historique_prix')
    .insert([{
      article_id: h.articleId,
      article_name: h.articleName,
      fournisseur: h.fournisseur,
      ancien_prix: h.ancienPrix,
      nouveau_prix: h.nouveauPrix,
      motif: h.motif || '',
    }])
  if (error) signalerErreur("Historique des prix :", error)
  return !error
}

// ── UTILISATEURS ──────────────────────────────────────────────────────────────
export async function getUtilisateurs() {
  const { data, error } = await supabase
    .from('utilisateurs')
    .select('id,nom,prenom,email,role,actif,created_at,derniere_connexion,site_id,permissions,auth_id')
    .order('created_at', { ascending: false })
  if (error) { signalerErreur(error); return []; }
  return data || []
}


export async function createUtilisateur(user) {
  const { data, error } = await supabase
    .from('utilisateurs')
    .insert([{
      nom: user.nom,
      prenom: user.prenom,
      email: user.email.toLowerCase().trim(),
      role: user.role,
      actif: true,
    }])
    .select()
  if (error) { signalerErreur(error); return null; }
  return data?.[0]
}

/** Écrit une seule ligne. false, avec le motif affiché, si la base a refusé ou si la ligne n'existe plus. */
async function ecrireUneLigne(quoi, requete) {
  const { data, error } = await requete.select('id')
  if (!error && data?.length === 1) return true
  signalerErreur(quoi + ' :', error || { message: "rien n'a été enregistré (droits insuffisants ou fiche déjà supprimée)" })
  return false
}

/** true si la base a enregistré. Une ligne refusée par les règles d'accès ne lève pas d'erreur : elle manque dans la réponse. */
async function ecrireUtilisateur(requete) {
  const { data, error } = await requete.select('id')
  if (error) signalerErreur(error)
  return !error && data?.length === 1
}

export const updateUtilisateur = (id, updates) =>
  ecrireUtilisateur(supabase.from('utilisateurs').update(updates).eq('id', id))

export const deleteUtilisateur = id =>
  ecrireUtilisateur(supabase.from('utilisateurs').delete().eq('id', id))

/** Raison donnée par une fonction serveur (create-auth-user, reset-user-password) : sur un refus, elle est dans la réponse jointe à l'erreur. */
export const detailErreurFonction = async (data, error) =>
  data?.error || (await error?.context?.json?.().catch(() => null))?.error || error?.message || ''

// ── LOTS ACHAT (FIFO) ─────────────────────────────────────────────────────────
// Les lots sont cloisonnes par site (un admin voit tous les sites : on filtre donc ici).
// Les entrees/sorties de stock creent et consomment les lots cote serveur (appliquerMouvement).
export async function getLotsArticle(articleId, siteId) {
  const { data, error } = await supabase
    .from('lots_achat')
    .select('*')
    .eq('article_id', articleId)
    .eq('site_id', siteId)
    .order('date_achat', { ascending: true })
    .order('id', { ascending: true })   // même ordre que la sortie FIFO en base
  if (error) { signalerErreur(error); return []; }
  return lireLignes(data)
}

// Tous les lots, lus par pages. L'id departage les lots crees ensemble : sans lui une page peut en sauter.
export async function getAllLots(siteId) {
  const { data, error } = await lireToutesLesPages(() => supabase
    .from('lots_achat')
    .select('*')
    .eq('site_id', siteId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: true }))
  if (error) { signalerErreur(error); return []; }
  return lireLignes(data)
}

export async function addLotAchat(lot) {
  const { data, error } = await supabase
    .from('lots_achat')
    .insert([{
      site_id:       lot.siteId,
      article_id:    lot.articleId,
      article_name:  lot.articleName,
      fournisseur:   lot.fournisseur || '',
      date_achat:    lot.dateAchat,
      qty_initiale:  quantiteAEnvoyer(lot.qty, 'Quantité du lot'),
      qty_restante:  quantiteAEnvoyer(lot.qty, 'Quantité du lot'),
      prix_unitaire: lot.prixUnitaire,
      devise:        lot.devise || 'EUR',
      reference_bon: lot.referenceBon || '',
      notes:         lot.notes || '',
      clos:          false,
    }])
    .select()
  if (error) { signalerErreur('addLotAchat error:', error); return null; }
  return lireLigne(data?.[0])
}

// La consommation manuelle de lots (sans mouvement de stock) n'existe plus : le reste d'un lot
// n'est modifie que par une sortie de stock, cote serveur (appliquerMouvement).
export async function updateLotAchat(id, updates) {
  const { error } = await supabase.from('lots_achat').update(updates).eq('id', id)
  if (error) signalerErreur(error)
}

export async function deleteLotAchat(id) {
  const { error } = await supabase.from('lots_achat').delete().eq('id', id)
  if (error) signalerErreur(error)
  return !error
}

// ── MULTI-SITES ───────────────────────────────────────────────────────────────

// Catalogue dynamique (CLAISSE RAIL, STMF)
// Ecriture directe dans la table : Postgres arrondirait une 4e decimale sans le dire, on refuse donc ici.
// Case vide = 0, sauf le prix : vide = inconnu (NULL), jamais 0. Leve une erreur lisible qui nomme l'article.
function chiffresCatalogue(id, article) {
  const lu = { stock: analyserQuantiteOuZero(article.stock), stock_min: analyserQuantiteOuZero(article.min), prix_ht: lirePrix(article.prix) }
  const erreurs = [['stock', lu.stock], ['minimum', lu.stock_min], ['prix', lu.prix_ht]].filter(([, q]) => q.erreur).map(([nom, q]) => `${nom} ${q.erreur}`)
  if (erreurs.length) throw new ErreurBase(`${id} : ${erreurs.join(', ')}`, { code: '22023', hint: 'PARAMETRE_INVALIDE' })
  return { stock: lu.stock.valeur, stock_min: lu.stock_min.valeur, prix_ht: lu.prix_ht.valeur }
}

export async function addCatalogueArticle(siteId, article) {
  let quantites
  try { quantites = chiffresCatalogue(article.id, article) } catch (e) { signalerErreur(e.message); return null }
  const { data, error } = await supabase
    .from('catalogues')
    .insert([{
      site_id: siteId,
      article_id: article.id,
      nom: article.name,
      sku: article.sku || '',
      categorie: article.category || '',
      fournisseur: article.fournisseur || '',
      ...quantites,
      location: article.location || '',
      unite: article.unit || 'pcs',
      actif: true,
    }])
    .select()
  if (error) { signalerErreur('addCatalogueArticle:', error); return null; }
  return data?.[0]
}

export async function updateCatalogueArticle(siteId, articleId, updates) {
  let quantites
  try { quantites = chiffresCatalogue(articleId, updates) } catch (e) { signalerErreur(e.message); return false }
  const { data, error } = await supabase
    .from('catalogues')
    .update({
      nom: updates.name,
      fournisseur: updates.fournisseur || '',
      ...quantites,
      location: updates.location || '',
      unite: updates.unit || 'pcs',
    })
    .eq('site_id', siteId)
    .eq('article_id', articleId)
    .select('article_id')
  if (error) signalerErreur('updateCatalogueArticle:', error)
  return !error && data?.length > 0 // refus par les droits : aucune erreur, mais aucune ligne modifiee
}

export async function deleteCatalogueArticle(siteId, articleId) {
  const { error } = await supabase
    .from('catalogues')
    .delete()
    .eq('site_id', siteId)
    .eq('article_id', articleId)
  if (error) signalerErreur('deleteCatalogueArticle:', error)
  return !error
}

// PostgREST tronque sans erreur au-dela de 1000 lignes ; apres un remplacement, chaque article d'un site a sa ligne.
// requete() cree une requete neuve a l'ordre stable. Renvoie { data, error }.
const PAGE_LECTURE = 1000
async function lireToutesLesPages(requete) {
  const lignes = []
  for (let debut = 0; ; debut += PAGE_LECTURE) {
    const { data, error } = await requete().range(debut, debut + PAGE_LECTURE - 1)
    if (error) return { data: null, error }
    lignes.push(...(data || []))
    if ((data || []).length < PAGE_LECTURE) return { data: lignes, error: null }
  }
}

/** Articles actifs seulement ([] si la lecture echoue). */
export async function getCatalogue(siteId) {
  return ((await getCatalogueComplet(siteId)) || []).filter(a => a.actif)
}

/** Tout le catalogue du site, articles retires compris (actif: false). null si la lecture echoue. */
export async function getCatalogueComplet(siteId) {
  const { data, error } = await lireToutesLesPages(() => supabase
    .from('catalogues').select('*').eq('site_id', siteId).order('nom').order('article_id'))
  if (error) { chargementRate("le catalogue", error); return null; }
  return data.map(l => ({ ...l, stock: quantiteDeBase(l.stock), stock_min: quantiteDeBase(l.stock_min) })).map(r => ({
    id: r.article_id,
    name: r.nom,
    sku: r.sku,
    category: r.categorie,
    fournisseur: r.fournisseur,
    stock: r.stock,
    min: r.stock_min,
    location: r.location,
    prix: prixArticle(r.prix_ht),   // null = sans prix
    unit: r.unite,
    actif: r.actif !== false,
    status: r.stock===0?'rupture':r.stock_min>0&&r.stock<r.stock_min*0.3?'critical':r.stock_min>0&&r.stock<r.stock_min?'warning':'ok',
  }))
}

export async function importCatalogue(siteId, articles) {
  if (!articles.length) { signalerErreur('Import refusé : aucun article à importer'); return false }
  // Une seule quantite illisible refuse tout l'import : rien n'est ecrit, rien n'est arrondi.
  const refus = []
  const quantites = articles.map(a => {
    try { return chiffresCatalogue(a.id, a) } catch (e) { refus.push(e.message); return null }
  })
  if (refus.length) {
    signalerErreur(`Import refusé, ${refus.length} quantité(s) ou prix illisible(s) : ${refus.slice(0, 5).join(' ; ')}${refus.length > 5 ? '…' : ''}`)
    return false
  }
  // Upsert en lot
  const rows = articles.map((a, i) => ({
    site_id: siteId,
    article_id: a.id,
    nom: a.name,
    sku: a.sku||'',
    categorie: a.category||'',
    fournisseur: a.fournisseur||'',
    ...quantites[i],
    location: a.location||'',
    unite: a.unit||'pcs',
    actif: true,
  }))
  const { error } = await supabase.from('catalogues').upsert(rows, { onConflict: 'site_id,article_id' })
  if (error) signalerErreur('importCatalogue error:', error)
  return !error
}

export async function getStockOverridesSite(siteId, siEchec = {}) {
  const { data, error } = await lireToutesLesPages(() => supabase
    .from('stock_overrides').select('*').eq('site_id', siteId).order('article_id'))
  if (error) { chargementRate("le stock", error); return siEchec; }
  const map = {}
  ;(data || []).forEach(r => { map[r.article_id] = quantiteDeBase(r.stock) })
  return map
}

// ── REMPLACER LE STOCK (admin) ────────────────────────────────────────────────
// Contrat : supabase/migrations/20261227170000_remplacer_stock.sql. L'ecran explique lui-meme les pannes.
const FONCTION_ABSENTE = 'PGRST202'
const DELAI_DEPASSE = '57014' // Postgres a annule la transaction
export const echecCertain = e => estRefusCertain(e) || [FONCTION_ABSENTE, DELAI_DEPASSE].includes(e?.code)

async function appelerStock(fonction, parametres, lisible) {
  let donnees
  try { donnees = await appelerFonction(fonction, parametres, true) } catch (e) {
    if (e.code !== FONCTION_ABSENTE) throw e
    throw new ErreurBase("La base n'a pas encore cette fonction : la mise à jour de la base doit d'abord être appliquée.", { code: e.code, cause: e })
  }
  if (!lisible(donnees)) throw new ErreurBase('Réponse illisible de la base.', { resultatInconnu: true })
  return donnees
}
const apercuLisible = d => Boolean(d?.empreinte && d.details)
const resultatLisible = d => d?.ok === true && d.sauvegarde_id != null

export const apercuRemplacement = (siteId, lignes) =>
  appelerStock('apercu_remplacement_stock', { p_site: siteId, p_lignes: lignes }, apercuLisible)
export const apercuRestauration = sauvegardeId =>
  appelerStock('apercu_restauration_stock', { p_sauvegarde_id: sauvegardeId }, apercuLisible)
export const listerSauvegardes = siteId =>
  appelerStock('lister_sauvegardes_stock', { p_site: siteId }, Array.isArray)
export const remplacerStock = ({ siteId, lignes, empreinte, cle, motif }) =>
  appelerStock('remplacer_stock', { p_site: siteId, p_lignes: lignes, p_empreinte: empreinte, p_cle: cle, p_motif: motif || '' }, resultatLisible)
export const restaurerStock = ({ sauvegardeId, empreinte, cle }) =>
  appelerStock('restaurer_stock', { p_sauvegarde_id: sauvegardeId, p_empreinte: empreinte, p_cle: cle }, resultatLisible)

// Seuils d'alerte : table seuils_stock (ecriture par definirSeuil). Les colonnes
// depreciees de stock_overrides ne sont plus lues.
export async function getSeuilsOverridesSite(siteId, siEchec = {}) {
  const { data, error } = await lireToutesLesPages(() => supabase
    .from('seuils_stock').select('article_id, seuil_min, seuil_min_equivalence').eq('site_id', siteId).order('article_id'))
  if (error && CODES_TABLE_ABSENTE.includes(error.code)) {
    // Base pas encore migree (nouveau client publie avant la migration) : la consultation reste
    // possible avec les seuils des colonnes heritees ; toute saisie sera refusee par le serveur.
    signalerErreur('Mise à jour de la base en cours : consultation seule, les saisies sont refusées pour le moment.')
    const repli = await supabase.from('stock_overrides').select('article_id, seuil_min, seuil_min_equivalence').eq('site_id', siteId)
    if (repli.error) { chargementRate("les seuils", repli.error); return siEchec; }
    const seuils = {}
    ;(repli.data || []).forEach(r => {
      if (r.seuil_min == null && r.seuil_min_equivalence == null) return
      seuils[r.article_id] = { seuil_min: quantiteDeBase(r.seuil_min) ?? 0, seuil_min_equivalence: quantiteDeBase(r.seuil_min_equivalence) ?? 0 }
    })
    return seuils
  }
  if (error) { chargementRate("les seuils", error); return siEchec; }
  const map = {}
  ;(data || []).forEach(r => {
    map[r.article_id] = { seuil_min: quantiteDeBase(r.seuil_min), seuil_min_equivalence: quantiteDeBase(r.seuil_min_equivalence) }
  })
  return map
}

export async function getMouvementsSite(siteId) {
  const { data, error } = await supabase
    .from('mouvements')
    .select('*')
    .eq('site_id', siteId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(500)
  if (error) { chargementRate("les mouvements", error); return []; }
  return lireLignes(data)
}

/** OR de tous les sites, pour la page des OR. Un OR ne se modifie que depuis son site. */
export async function getOrdresTousSites() {
  const { data, error } = await lireToutesLesPages(() => supabase
    .from('ordres_reparation').select('*').order('created_at', { ascending: false }).order('id', { ascending: false }))
  if (error) { chargementRate("les ordres de réparation", error); return []; }
  return data.map(versOrdreClient)
}

// ── Page Administration : 3 sites, listes entières. null si la lecture échoue, jamais une liste incomplète. ──
const lireEntier = async (nom, requete) => {
  const { data, error } = await lireToutesLesPages(requete)
  if (error) { chargementRate(nom, error); return null }
  return data
}
export async function getMouvementsDepuis(date) {
  const lignes = await lireEntier("les mouvements", () => supabase.from('mouvements').select('*')
    .gte('created_at', date.toISOString()).order('id')) // croissant : une saisie pendant la lecture ne décale pas les pages
  return lignes && lireLignes(lignes)
}
export const getResumeOrdres = () => lireEntier("les ordres de réparation", () => supabase.from('ordres_reparation')
  .select('id,statut,site_id,created_at,date_cloture').order('id'))
export const getPretsTousSites = () => lireEntier("les prêts", () => supabase.from('prets').select('*').order('id'))

/** Date de la première vraie sortie d'un site, hors inventaire (les anciennes lignes sans site sont à Sablé) ; null s'il n'y en a pas ou si elle n'est pas lue. */
export async function getPremiereSortie(siteId) {
  const sorties = supabase.from('mouvements').select('created_at').eq('type', 'sortie')
    .or(`reference.is.null,reference.not.in.(${REFERENCES_CORRECTION.join(',')})`)
  const { data, error } = await (siteId === 'clmtp_sable' ? sorties.or('site_id.eq.clmtp_sable,site_id.is.null') : sorties.eq('site_id', siteId))
    .order('created_at', { ascending: true }).limit(1)
  if (error) { chargementRate("les mouvements", error); return null }
  return data?.[0]?.created_at ?? null
}

// ── Chronomètres d'OR ──
// Personnes à choisir sur un OR : [{ id, nom, homonyme }].
export async function listerPersonnes(siteId) {
  const donnees = await appelerFonction('lister_personnes', { p_site: siteId }, true)
  exiger('lister_personnes', Array.isArray(donnees), donnees)
  return donnees
}

export async function chronosOrdre(ordreId) {
  const donnees = await appelerFonction('chronos_ordre', { p_ordre_id: ordreId }, true)
  exiger('chronos_ordre', Array.isArray(donnees), donnees)
  return donnees
}

const lireChrono = fonction => donnees => {
  exiger(fonction, donnees?.chrono?.id != null, donnees)
  return donnees
}

// personneId null : le compte connecté. Renvoie { resultat: { chrono, deja_en_cours }, reprise }.
export function demarrerChrono(ordreId, personneId = null) {
  return appelerUneFois('demarrer_chrono', { p_ordre_id: ordreId, p_personne_id: personneId }, lireChrono('demarrer_chrono'))
}

export function arreterChrono(chronoId) {
  return appelerUneFois('arreter_chrono', { p_chrono_id: chronoId }, lireChrono('arreter_chrono'))
}

// ── Heures d'OR ──
// Seul chemin d'écriture : la table or_temps_passe se lit, elle ne s'écrit plus. Renvoient { resultat, reprise }.
const lireHeures = (fonction, champ) => donnees => {
  exiger(fonction, donnees?.[champ]?.id != null, donnees)
  return donnees
}

// h : { date, duree, note, type, debut, fin, personneId } (personneId null : le compte connecté).
export function saisirHeures(ordreId, h) {
  return appelerUneFois('saisir_heures', {
    p_ordre_id: ordreId, p_date: h.date, p_duree_heures: h.duree, p_note: h.note, p_type: h.type,
    p_debut: h.debut, p_fin: h.fin, p_personne_id: h.personneId,
  }, lireHeures('saisir_heures', 'heures'))
}

// date et note null : inchangées.
export function corrigerHeures(id, { duree, date, note }) {
  return appelerUneFois('corriger_heures', { p_id: id, p_duree_heures: duree, p_date: date, p_note: note }, lireHeures('corriger_heures', 'heures'))
}

export function supprimerHeures(id) {
  return appelerUneFois('supprimer_heures', { p_id: id }, lireHeures('supprimer_heures', 'supprime'))
}

export async function getUtilisateursSite(siteId) {
  const { data, error } = await supabase
    .from('utilisateurs')
    .select('id,nom,prenom,email,role,actif,created_at,derniere_connexion,site_id,permissions,auth_id')
    .eq('site_id', siteId)
    .order('created_at', { ascending: false })
  if (error) { signalerErreur(error); return []; }
  return data || []
}

export async function createUtilisateurSite(user, siteId) {
  const { data, error } = await supabase
    .from('utilisateurs')
    .insert([{
      nom: user.nom, prenom: user.prenom,
      email: user.email.toLowerCase().trim(),
      role: user.role, actif: true, site_id: siteId,
    }])
    .select()
  if (error) { signalerErreur(error); return null; }
  return data?.[0]
}


// ── SUPPRESSIONS ──────────────────────────────────────────────────────────────
export async function deleteMouvement(id) {
  // Ignorer les IDs locaux (timestamp > 10^12)
  const numId = parseInt(id)
  if (!numId || isNaN(numId) || numId > 999999999999) {
    console.warn('deleteMouvement: ID local ignoré', id)
    return true // Retourne true pour que l'UI supprime quand même l'élément local
  }
  // .select('id') : une suppression refusee par la RLS ne renvoie aucune erreur, seulement zero ligne.
  const { data, error } = await supabase
    .from('mouvements')
    .delete()
    .eq('id', numId)
    .select('id')
  if (error?.hint === 'MOUVEMENT_RENDU') throw new ErreurBase(error.message, { code: error.code, hint: error.hint, cause: error })
  if (error || !data || data.length === 0) {
    signalerErreur('deleteMouvement error:', error || { message: 'aucune ligne supprimée (droits insuffisants ou mouvement déjà supprimé)' })
    return false
  }
  console.log('deleteMouvement: supprimé id=', numId)
  return true
}

/** Prête ou rend un outil. true si la base l'a enregistré. */
export const updateStatutEquipement = (id, statut, assigne_a) =>
  ecrireUneLigne("État de l'outil", supabase.from('equipements').update({ statut, assigne_a: assigne_a || null }).eq('id', id))

// ── LOCATIONS ─────────────────────────────────────────────────────────────────
export async function getLocations(siteId) {
  const { data, error } = await supabase.from('locations').select('*').eq('site_id', siteId).order('created_at', { ascending: false })
  if (error) { signalerErreur(error); return []; }
  return data || []
}
export async function addLocation(loc, siteId) {
  const { data, error } = await supabase.from('locations').insert([{ ...loc, site_id: siteId }]).select()
  if (error) { signalerErreur(error); return null; }
  return data?.[0]
}
export const updateLocation = (id, updates) => ecrireUneLigne('Modification de la location', supabase.from('locations').update(updates).eq('id', id))
export const deleteLocation = id => ecrireUneLigne('Suppression de la location', supabase.from('locations').delete().eq('id', id))

// ── PRÊTS ─────────────────────────────────────────────────────────────────────
export async function getPrets(siteId) {
  const { data, error } = await supabase.from('prets').select('*').eq('site_id', siteId).order('created_at', { ascending: false })
  if (error) { signalerErreur(error); return []; }
  return data || []
}
export async function addPret(pret, siteId) {
  const { data, error } = await supabase.from('prets').insert([{ ...pret, site_id: siteId }]).select()
  if (error) { signalerErreur(error); return null; }
  return data?.[0]
}
export const updatePret = (id, updates) => ecrireUneLigne('Modification du prêt', supabase.from('prets').update(updates).eq('id', id))
export const deletePret = id => ecrireUneLigne('Suppression du prêt', supabase.from('prets').delete().eq('id', id))

export async function getPermissions(userId) {
  const { data } = await supabase
    .from('user_permissions')
    .select('modules')
    .eq('user_id', userId)
    .limit(1)
  return data?.[0]?.modules || null
}

export async function getUserPermissions(id) {
  const { data } = await supabase
    .from('utilisateurs')
    .select('permissions')
    .eq('id', id)
    .limit(1)
  return data?.[0]?.permissions ?? null
}

// ── PERMISSIONS (table séparée) ───────────────────────────────────────────────
/** Enregistre en une fois : un refus laisse les droits d'avant. true si la base a enregistré. */
export async function savePermissions(userId, modules) {
  const { data, error } = await supabase
    .from('user_permissions')
    .upsert({ user_id: Number(userId), modules, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
    .select('user_id')
  if (error) signalerErreur("Droits de l'utilisateur :", error)
  return !error && data?.length === 1
}

export async function deletePermissions(userId) {
  const { error } = await supabase.from('user_permissions').delete().eq('user_id', userId)
  if (error) signalerErreur("Droits de l'utilisateur :", error)
  return !error
}

// ── VUES ÉCLATÉES ─────────────────────────────────────────────────────────────
export async function getVuesEclatees() {
  const { data, error } = await supabase
    .from('vues_eclatees')
    .select('*')
    .order('site_id')
    .order('ordre')
    .order('created_at')
  if (error) { signalerErreur(error); return []; }
  return data || [];
}

export async function addVueEclatee(payload) {
  const { data, error } = await supabase
    .from('vues_eclatees')
    .insert([{
      site_id: payload.site_id,
      nom_equipement: payload.nom_equipement,
      description: payload.description || null,
      image_url: payload.image_url || null,
      ordre: payload.ordre || 0,
    }])
    .select()
  if (error) { signalerErreur(error); return null; }
  return data?.[0];
}

export async function updateVueEclatee(id, payload) {
  const { error } = await supabase
    .from('vues_eclatees')
    .update({
      nom_equipement: payload.nom_equipement,
      description: payload.description || null,
      image_url: payload.image_url || null,
    })
    .eq('id', id)
  if (error) signalerErreur(error);
}

export async function deleteVueEclatee(id) {
  const { error } = await supabase
    .from('vues_eclatees')
    .delete()
    .eq('id', id)
  if (error) signalerErreur(error);
}

// ── FILTRATION VÉHICULES ──────────────────────────────────────────────────────
export async function getFiltrationVehicules() {
  const { data, error } = await supabase.from('filtration_vehicules').select('*').order('designation')
  if (error) { signalerErreur(error); return []; }
  return data || [];
}
export async function addFiltrationVehicule(payload) {
  const { data, error } = await supabase.from('filtration_vehicules').insert([payload]).select()
  if (error) { signalerErreur(error); return null; }
  return data?.[0];
}
export async function updateFiltrationVehicule(id, payload) {
  const { error } = await supabase.from('filtration_vehicules').update(payload).eq('id', id)
  if (error) signalerErreur(error);
}
export async function deleteFiltrationVehicule(id) {
  const { error } = await supabase.from('filtration_vehicules').delete().eq('id', id)
  if (error) signalerErreur(error);
}

// ── FILTRATION ENGINS ─────────────────────────────────────────────────────────
export async function getFiltrationEngins() {
  const { data, error } = await supabase.from('filtration_engins').select('*').order('categorie').order('engin')
  if (error) { signalerErreur(error); return []; }
  return data || [];
}
export async function addFiltrationEngin(payload) {
  const { data, error } = await supabase.from('filtration_engins').insert([payload]).select()
  if (error) { signalerErreur(error); return null; }
  return data?.[0];
}
export async function updateFiltrationEngin(id, payload) {
  const { error } = await supabase.from('filtration_engins').update(payload).eq('id', id)
  if (error) signalerErreur(error);
}
export async function deleteFiltrationEngin(id) {
  const { error } = await supabase.from('filtration_engins').delete().eq('id', id)
  if (error) signalerErreur(error);
}

// ── STATISTIQUES (RPC admin-only, agrégations côté serveur) ───────────────────
// Chaque RPC est SECURITY INVOKER + garde is_admin() ; le RLS existant s'applique.
// p_days: nombre de jours (null = tout) ; p_site: id site (null = tous les sites).
async function callRpc(fn, params) {
  const { data, error } = await supabase.rpc(fn, params)
  if (error) { signalerErreur(`[stats] ${fn}`, error); throw error; }
  return lireLignes(data);
}

export function statsTopProduits(pDays, pSite, pLimit = 20) {
  return callRpc('stats_top_produits', { p_days: pDays, p_site: pSite, p_limit: pLimit });
}
export function statsTopConsommateurs(pDays, pSite, pDim = 'machine', pLimit = 15) {
  return callRpc('stats_top_consommateurs', { p_days: pDays, p_site: pSite, p_dim: pDim, p_limit: pLimit });
}
export function statsOrParTechnicien(pDays, pSite, pLimit = 15) {
  return callRpc('stats_or_par_technicien', { p_days: pDays, p_site: pSite, p_limit: pLimit });
}
export function statsOrMensuel(pMonths, pSite) {
  return callRpc('stats_or_mensuel', { p_months: pMonths, p_site: pSite });
}
export function statsSortiesMensuel(pMonths, pSite) {
  return callRpc('stats_sorties_mensuel', { p_months: pMonths, p_site: pSite });
}
export function statsParSite(pDays) {
  return callRpc('stats_par_site', { p_days: pDays });
}
export async function statsKpi(pSite) {
  const rows = await callRpc('stats_kpi', { p_site: pSite });
  return rows[0] || null;
}

// ── PARC VÉHICULES / ENGINS ───────────────────────────────────────────────────
export async function getParcVehicules() {
  const all = []; let from = 0; const step = 1000;
  while (true) {
    const { data, error } = await supabase.from('parc_vehicules').select('*').order('num').range(from, from + step - 1);
    if (error) { signalerErreur(error); break; }
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < step) break;
    from += step;
  }
  return all;
}
/** Codes et numéros de série de l'inventaire outillage, null si la lecture échoue. */
export const getReperesOutillage = () => lireEntier("l'outillage", () => supabase.from('equipements').select('id,code,numero_serie').order('id'))
/** Tout l'outillage, par nom : une lecture simple s'arrête à 1 000 lignes. null si la lecture échoue. */
export const getOutillage = (colonnes = '*') => lireEntier("l'outillage", () => supabase.from('equipements').select(colonnes).order('nom').order('id'))
export async function createParcVehicule(v) {
  const { data, error } = await supabase.from('parc_vehicules').insert([v]).select().single()
  if (error) { signalerErreur(error); return null; }
  return data;
}
export async function updateParcVehicule(id, v) {
  // Une ecriture refusee par la RLS ne renvoie aucune erreur, seulement zero ligne.
  const { data, error } = await supabase.from('parc_vehicules').update(v).eq('id', id).select('id')
  if (error || !data?.length) { signalerErreur('updateParcVehicule:', error || { message: 'aucune ligne modifiée (droits insuffisants ou véhicule supprimé)' }); return false; }
  return true;
}
export async function deleteParcVehicule(id) {
  const { data, error } = await supabase.from('parc_vehicules').delete().eq('id', id).select('id')
  if (error || !data?.length) { signalerErreur('deleteParcVehicule:', error || { message: 'aucune ligne supprimée (droits insuffisants ou véhicule déjà supprimé)' }); return false; }
  return true;
}

// ── FOURNISSEURS ──────────────────────────────────────────────────────────────
export async function getFournisseurs() {
  const { data, error } = await supabase
    .from('fournisseurs').select('*').eq('actif', true).order('nom')
  if (error) { signalerErreur(error); return []; }
  return data || []
}

export async function getAllFournisseurs() {
  const { data, error } = await supabase
    .from('fournisseurs').select('*').order('nom')
  if (error) { signalerErreur(error); return []; }
  return data || []
}

export async function createFournisseur(f) {
  const { data, error } = await supabase
    .from('fournisseurs')
    .insert([{ nom: f.nom, email: f.email||'', telephone: f.telephone||'', adresse: f.adresse||'', notes: f.notes||'' }])
    .select()
  if (error) { signalerErreur(error); return null; }
  return data?.[0]
}

export async function updateFournisseur(id, updates) {
  const { error } = await supabase.from('fournisseurs').update(updates).eq('id', id)
  if (error) signalerErreur(error)
  return !error
}

export async function deleteFournisseur(id) {
  const { error } = await supabase.from('fournisseurs').delete().eq('id', id)
  if (error) signalerErreur(error)
  return !error
}

// ── DDV FOURNISSEURS ──────────────────────────────────────────────────────────
export async function getDDVFournisseurs(bcId) {
  const { data, error } = await supabase.from('ddv_fournisseurs').select('*').eq('bon_commande_id', bcId).order('created_at')
  if (error) { signalerErreur(error); return [] }
  return data || []
}

/** Fournisseurs du devis après enregistrement, ou null si la base a refusé. */
export async function syncDDVFournisseurs(bcId, fourns) {
  // fourns: [{ fournisseur_id, fournisseur_nom, email }]
  const refus = e => { signalerErreur('Fournisseurs du devis :', e); return null }
  const { data: existing, error: lecture } = await supabase.from('ddv_fournisseurs').select('*').eq('bon_commande_id', bcId)
  if (lecture) return refus(lecture)
  const existingMap = new Map((existing||[]).map(r => [String(r.fournisseur_id), r]))
  const newIds = new Set(fourns.map(f => String(f.fournisseur_id)))
  const toDelete = (existing||[]).filter(r => !newIds.has(String(r.fournisseur_id))).map(r => r.id)
  if (toDelete.length) {
    const { error } = await supabase.from('ddv_fournisseurs').delete().in('id', toDelete)
    if (error) return refus(error)
  }
  const toInsert = fourns.filter(f => !existingMap.has(String(f.fournisseur_id))).map(f => ({
    bon_commande_id: bcId, fournisseur_id: f.fournisseur_id, fournisseur_nom: f.fournisseur_nom, email: f.email,
  }))
  if (toInsert.length) {
    const { error } = await supabase.from('ddv_fournisseurs').insert(toInsert)
    if (error) return refus(error)
  }
  const { data, error } = await supabase.from('ddv_fournisseurs').select('*').eq('bon_commande_id', bcId).order('created_at')
  return error ? refus(error) : data || []
}

export async function updateDDVFournisseur(id, updates) {
  const { error } = await supabase.from('ddv_fournisseurs').update(updates).eq('id', id)
  if (error) signalerErreur(error)
  return !error
}

export async function deleteDDVFournisseur(id) {
  const { error } = await supabase.from('ddv_fournisseurs').delete().eq('id', id)
  if (error) signalerErreur(error)
  return !error
}

// ── BONS DE COMMANDE ──────────────────────────────────────────────────────────
export async function getBonsCommande(siteId) {
  const { data, error } = await supabase
    .from('bons_commande').select('*').eq('site', siteId)
    .order('created_at', { ascending: false })
  if (error) { signalerErreur(error); return []; }
  return data || []
}

export async function getNextBCNumero(siteId) {
  const year = new Date().getFullYear()
  const { data } = await supabase
    .from('bons_commande').select('numero').like('numero', `DDV-${year}-%`).eq('site', siteId)
  const seq = (data?.length || 0) + 1
  return `DDV-${year}-${String(seq).padStart(3, '0')}`
}

export async function createBonCommande(bc) {
  const { data, error } = await supabase
    .from('bons_commande')
    .insert([{
      numero: bc.numero,
      fournisseur_id: bc.fournisseur_id || null,
      fournisseur_nom: bc.fournisseur_nom || '',
      site: bc.site,
      statut: bc.statut || 'brouillon',
      created_by: bc.created_by || '',
      total_ht: bc.total_ht || 0,
      total_ttc: bc.total_ttc || 0,
      notes: bc.notes || '',
    }])
    .select()
  if (error) { signalerErreur(error); return null; }
  return data?.[0]
}

export const updateBonCommande = (id, updates) => ecrireUneLigne('Modification du devis', supabase.from('bons_commande').update(updates).eq('id', id))

export const deleteBonCommande = id => ecrireUneLigne('Suppression du devis', supabase.from('bons_commande').delete().eq('id', id))

export async function getBonCommandeLignes(bcId) {
  const { data, error } = await supabase
    .from('bons_commande_lignes').select('*').eq('bon_commande_id', bcId).order('ordre')
  if (error) { signalerErreur(error); return []; }
  return data || []
}

/** Remplace les lignes d'un devis : les nouvelles d'abord, puis les anciennes sont retirées. Un refus ne perd aucune ligne. */
export async function saveBonCommandeLignes(bcId, lignes) {
  const { data: avant, error: lecture } = await supabase.from('bons_commande_lignes').select('id').eq('bon_commande_id', bcId)
  if (lecture) { signalerErreur('Lignes du devis :', lecture); return false; }
  const rows = lignes.map((l, i) => ({
    bon_commande_id: bcId,
    reference: l.reference || '',
    designation: l.designation || '',
    quantite: parseFloat(l.quantite) || 1,
    prix_unitaire: parseFloat(l.prix_unitaire) || 0,
    montant_ligne: parseFloat(((parseFloat(l.quantite)||1) * (parseFloat(l.prix_unitaire)||0)).toFixed(2)),
    source: l.source || 'libre',
    ordre: i,
  }))
  if (rows.length) {
    const { error } = await supabase.from('bons_commande_lignes').insert(rows)
    if (error) { signalerErreur('Lignes du devis :', error); return false; }
  }
  if (avant?.length) {
    const { error } = await supabase.from('bons_commande_lignes').delete().in('id', avant.map(l => l.id))
    if (error) { signalerErreur('Anciennes lignes du devis :', error); return false; }
  }
  return true
}

// ── PARC CATÉGORIES ───────────────────────────────────────────────────────────
export async function getParcCategories() {
  const { data, error } = await supabase.from('parc_categories').select('*').order('ordre')
  if (error) { signalerErreur(error); return []; }
  return data || [];
}
export async function createParcCategorie(c) {
  const { data, error } = await supabase.from('parc_categories').insert([c]).select().single()
  if (error) { signalerErreur(error); return null; }
  return data;
}
export async function updateParcCategorie(id, c) {
  const { error } = await supabase.from('parc_categories').update(c).eq('id', id)
  if (error) { signalerErreur(error); return false; }
  return true;
}
export async function deleteParcCategorie(id) {
  const { error } = await supabase.from('parc_categories').delete().eq('id', id)
  if (error) signalerErreur(error);
}