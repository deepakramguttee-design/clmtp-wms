// Appels de la tablette d'atelier et de son administration. Contrat : supabase/migrations/20261227120000_codes_atelier.sql,
// 20261227140000_chrono_tablette.sql, 20261227150000_technicien3.sql.
// Le code et le jeton passent par ici : la console ne reçoit que le nom de la fonction et le code d'erreur.
import { supabase } from './supabase.js'
import { ErreurBase, echecCertain, versOrdreClient } from './db.js'
import { BASE_ANCIENNE, estListeDestinations } from './destination.js'
import { formatQuantite, quantiteDeBase } from './quantites.js'
import { BASE_SANS_RETOUR, MESSAGES_RETOUR, lireSortiesRendables } from './retours.js'

const DELAI_REPONSE_MS = 20000 // au-delà, la réponse est tenue pour perdue
const DOUTE = "Pas de réponse de la base : l'enregistrement a peut-être eu lieu."

const MESSAGES = {
  SESSION_INVALIDE: 'Votre session est terminée. Touchez votre nom et retapez votre code.',
  ARTICLE_INCONNU: "Cet article n'est pas encore dans la base : faites la sortie sur le PC du magasin. Rien n'a été enregistré.",
  ORDRE_CLOS: "Cet ordre est terminé ou annulé : rouvrez-le d'abord.",
  CONFLIT_VERSION: "Cet ordre vient d'être modifié sur un autre poste.",
  CHRONO_DEJA_ACTIF: 'Votre chronomètre tourne déjà sur cet ordre.',
  CHRONO_DEJA_ARRETE: 'Ce chronomètre est déjà arrêté.',
  ...MESSAGES_RETOUR,
}
// Fonction absente de la base : rien n'a pu être exécuté.
const BASES_ANCIENNES = { tablette_sortir: BASE_ANCIENNE, tablette_rendre_piece: BASE_SANS_RETOUR, tablette_lister_sorties_rendables: BASE_SANS_RETOUR }

function lireDetails(details) {
  if (typeof details !== 'string') return details ?? null
  try { return JSON.parse(details) } catch { return null }
}

function texteRefus({ hint, message }, details) {
  if (hint === 'STOCK_INSUFFISANT' && details?.disponible != null) return `Stock insuffisant : ${formatQuantite(details.disponible)} en stock. Rien n'a été enregistré.`
  if (hint === 'ARTICLE_RETIRE') return "Cet article a été retiré du stock. Rien n'a été enregistré."
  return MESSAGES[hint] ?? (message || "La base a refusé l'opération.")
}

function versErreur(fonction, brute) {
  const code = brute?.code || '', hint = brute?.hint || ''
  console.warn(`[tablette] ${fonction} : ${hint || code || 'pas de réponse'}`)
  const ancienne = code === 'PGRST202' && BASES_ANCIENNES[fonction]
  const refusCertain = Boolean(ancienne) || echecCertain(brute)
  const details = refusCertain ? lireDetails(brute.details) : null
  const erreur = new ErreurBase(ancienne || (refusCertain ? texteRefus(brute, details) : DOUTE), { code, hint, details, resultatInconnu: !refusCertain })
  return Object.assign(erreur, { refusCertain })
}

async function appeler(fonction, parametres) {
  let minuteur, reponse
  const delai = new Promise((_, refuser) => { minuteur = setTimeout(() => refuser(new Error('délai dépassé')), DELAI_REPONSE_MS) })
  try {
    reponse = await Promise.race([supabase.rpc(fonction, parametres), delai])
  } catch { throw versErreur(fonction, null) } finally { clearTimeout(minuteur) }
  if (reponse?.error) throw versErreur(fonction, reponse.error)
  return reponse?.data
}

async function lire(fonction, parametres, lisible, message = 'Pas de réponse de la base. Vérifiez le réseau, puis réessayez.') {
  let donnees
  try { donnees = await appeler(fonction, parametres) } catch (e) {
    if (e.resultatInconnu) e.message = message
    throw e
  }
  if (!lisible(donnees)) { console.warn(`[tablette] ${fonction} : réponse illisible`); throw new ErreurBase(message, { resultatInconnu: true }) }
  return donnees
}

// ── Session ──
/** { site, nom } si le compte connecté est une tablette, sinon null (y compris si la base n'a pas encore ces fonctions). */
export async function etatTablette() {
  try {
    const etat = await lire('etat_tablette', {}, d => typeof d?.tablette === 'boolean')
    return etat.tablette ? { site: etat.site, nom: etat.nom } : null
  } catch (e) {
    if (e.code === 'PGRST202') return null
    throw e
  }
}
export const listerNoms = () => lire('lister_personnes_tablette', {}, Array.isArray)
/** { ok: true, jeton, personne } ou { ok: false, motif, attendre_s }. */
export const ouvrirSession = (personneId, code) => lire('ouvrir_session_tablette', { p_personne_id: personneId, p_code: code },
  d => d?.ok === false || Boolean(d?.ok && d.jeton && d.personne?.id != null), "Pas de réponse de la base : votre code n'a pas pu être vérifié. Réessayez.")
export const prolongerSession = jeton => lire('prolonger_session_tablette', { p_jeton: jeton }, d => d?.expire_dans_s != null)
export const fermerSession = jeton => lire('fermer_session_tablette', { p_jeton: jeton }, d => typeof d === 'boolean')

// ── Lectures avec le jeton ──
export const mesChronos = jeton => lire('tablette_chronos_en_cours', { p_jeton: jeton }, Array.isArray)
export const chronosDeLOrdre = (jeton, ordreId) => lire('tablette_chronos_ordre', { p_jeton: jeton, p_ordre_id: ordreId }, Array.isArray)
export const mesHeures = jeton => lire('tablette_mes_heures', { p_jeton: jeton }, Array.isArray)
export const destinationsTablette = jeton => lire('tablette_lister_destinations', { p_jeton: jeton }, estListeDestinations)
export const sortiesRendablesTablette = async jeton =>
  lireSortiesRendables(await lire('tablette_lister_sorties_rendables', { p_jeton: jeton }, d => lireSortiesRendables(d) !== null))

// ── Écritures ── Chacune ne rend un résultat que si la réponse est complète ; sinon l'issue est inconnue.
const ordre = d => (d?.id != null && d.numero && Number.isInteger(d.version) ? versOrdreClient(d) : null)
const stocks = d => Object.fromEntries(Object.entries(d).map(([id, stock]) => [id, quantiteDeBase(stock)]))
const LECTURES = {
  tablette_sortir: d => (d?.stocks && Array.isArray(d.mouvements) 
    ? { stocks: stocks(d.stocks), mouvement: d.mouvements[0], ordre: d.ordre ? ordre(d.ordre) : null } : null),
  tablette_sortir_piece: d => (ordre(d?.ordre) && d.mouvement ? { ordre: ordre(d.ordre), stock: quantiteDeBase(d.stock) } : null),
  tablette_rendre_piece: d => (d?.mouvement?.article_id && quantiteDeBase(d.stock) !== null
    ? { stocks: { [d.mouvement.article_id]: quantiteDeBase(d.stock) }, mouvement: d.mouvement, ordre: d.ordre ? ordre(d.ordre) : null } : null),
  tablette_creer_ordre: d => (ordre(d) ? { ordre: ordre(d) } : null),
  tablette_modifier_ordre: d => (ordre(d) ? { ordre: ordre(d), techniciensRetires: d.techniciens_retires ?? [] } : null),
  tablette_demarrer_chrono: d => (d?.chrono?.id != null ? d : null),
  tablette_arreter_chrono: d => (d?.chrono?.id != null ? d : null),
  tablette_saisir_heures: d => (d?.heures?.id != null ? d : null),
  tablette_corriger_heures: d => (d?.heures?.id != null ? d : null),
}

/** À passer par envoyerSaisie (tablette.js), qui porte la clé contre le double envoi. */
export async function ecrire(fonction, parametres) {
  if (!Object.hasOwn(LECTURES, fonction)) throw new Error(`Fonction refusée sur la tablette : ${fonction}`)
  const resultat = LECTURES[fonction](await appeler(fonction, parametres))
  if (!resultat) throw versErreur(fonction, null)
  return resultat
}

// ── Administration (admin seulement, contrôlé par la base) ──
export const etatCodes = siteId => lire('etat_codes_atelier', { p_site: siteId }, d => Array.isArray(d?.personnes) && Array.isArray(d?.tablettes))
const agir = (fonction, parametres) => lire(fonction, parametres, d => d != null, "Pas de réponse de la base : vérifiez l'état affiché avant de recommencer.")
export const definirCode = (personneId, code) => agir('definir_code_atelier', { p_personne_id: personneId, p_code: code })
export const debloquerPersonne = personneId => agir('debloquer_code_atelier', { p_personne_id: personneId })
export const debloquerTablette = compteId => agir('debloquer_tablette', { p_compte_id: compteId })
export const definirTablette = (compteId, active) => agir('definir_tablette', { p_compte_id: compteId, p_active: active })
