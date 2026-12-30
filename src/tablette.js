// Tablette partagée de l'atelier : code, durée de session, saisies en doute. Sans affichage ni réseau.
// Rien n'est écrit dans le navigateur : jeton, code et saisies vivent en mémoire seulement.
import { nouvelUuid } from './clesOperation.js'
import { rechercherArticle } from './rechercheArticle.js'

// Mêmes durées que la base (wms_duree_session et plafond d'une heure). C'est elle qui tranche (WMS07).
export const INACTIVITE_MS = 120000
export const SESSION_MAX_MS = 3600000
const PROLONGER_MS = 30000
export const LONGUEUR_CODE = 4

export function taperTouche(code, touche) {
  if (touche === 'vider') return ''
  if (touche === 'effacer') return code.slice(0, -1)
  return /^\d$/.test(touche) && code.length < LONGUEUR_CODE ? code + touche : code
}

export function dureeAttente(secondes) {
  const minutes = Math.max(1, Math.ceil((Number(secondes) || 0) / 60))
  if (minutes < 60) return `${minutes} minute${minutes > 1 ? 's' : ''}`
  return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${String(minutes % 60).padStart(2, '0')}` : ''}`
}

/** Refus de ouvrir_session_tablette. La base ne distingue pas un code faux d'un code jamais défini : le message couvre les deux. */
export function messageOuverture(reponse) {
  if (reponse?.motif === 'TABLETTE_BLOQUEE') return 'Cette tablette est bloquée après trop de codes refusés. Demandez à un administrateur de la débloquer.'
  if (reponse?.motif === 'PERSONNE_BLOQUEE') return `Trop d'essais. Réessayez dans ${dureeAttente(reponse.attendre_s)}, ou demandez à un administrateur de vous débloquer.`
  return "Code refusé. Retapez-le. Si vous n'avez pas encore de code, demandez-le à un administrateur."
}

/** Secondes avant la fin : 2 minutes après la dernière action, une heure au plus après l'ouverture. */
export function secondesRestantes({ ouverteLe }, derniereAction, maintenant) {
  const fin = Math.min(derniereAction + INACTIVITE_MS, ouverteLe + SESSION_MAX_MS)
  return Math.max(0, Math.ceil((fin - maintenant) / 1000))
}

/** Attente avant de prévenir la base d'une activité (une fois toutes les 30 secondes au plus). */
export const delaiProlongation = (derniere, maintenant) => Math.max(0, derniere + PROLONGER_MS - maintenant)

// ── Saisies envoyées sans réponse claire ──
// Une saisie par personne au plus, avec sa clé et une copie figée de ses paramètres.
export function creerSaisies(nouvelleCle = nouvelUuid) {
  const parPersonne = new Map()
  const actuelle = entree => {
    const gardee = parPersonne.get(entree.personneId)
    return gardee?.cle === entree.cle ? gardee : null
  }
  return {
    aVerifier: personneId => parPersonne.get(personneId) ?? null,
    /** null si une saisie de cette personne attend encore sa réponse : rien d'autre ne part avant. */
    commencer(personneId, { fonction, parametres, libelle }) {
      if (parPersonne.has(personneId)) return null
      const entree = { personneId, cle: nouvelleCle(), fonction, parametres: structuredClone(parametres), libelle, essai: 1 }
      parPersonne.set(personneId, entree)
      return entree
    },
    /** Même saisie, même clé, essai suivant. */
    reprendre(personneId) {
      const gardee = parPersonne.get(personneId)
      if (!gardee) return null
      const entree = { ...gardee, essai: gardee.essai + 1 }
      parPersonne.set(personneId, entree)
      return entree
    },
    estDernierEssai: entree => actuelle(entree)?.essai === entree.essai,
    conclure(entree) { if (actuelle(entree)) parPersonne.delete(entree.personneId) },
    abandonner(personneId) { parPersonne.delete(personneId) },
  }
}

// Lors d'une reprise, ces refus ne disent rien du premier envoi : la saisie reste à vérifier.
const muetSurPremierEnvoi = e => /^(42|PGRST)/.test(e.code || '') || ['WMS07', '57014'].includes(e.code)

/** Envoie une saisie. Succès ou refus certain : elle est conclue. Réponse perdue : elle reste à vérifier par la même personne. */
export async function envoyerSaisie(saisies, entree, jeton, appeler) {
  let resultat
  try {
    resultat = await appeler(entree.fonction, { ...entree.parametres, p_cle: entree.cle, p_jeton: jeton })
  } catch (e) {
    const clair = e.refusCertain && !(entree.essai > 1 && muetSurPremierEnvoi(e))
    if (clair && saisies.estDernierEssai(entree)) saisies.conclure(entree)
    throw e
  }
  saisies.conclure(entree)
  return resultat
}

// ── Mise en forme ──
/** Ligne de tablette_mes_heures → forme attendue par heures.js. */
export const versSession = h => ({
  id: h.id, technicien: h.nom, started_at: h.demarre_le ?? null, ended_at: h.arrete_le ?? null, date: h.date,
  duree_heures: h.duree_heures, description: h.note ?? '', statut: h.statut,
})

/** Pièces d'un OR, avec leur état : « sortie », « a_sortir » ou « hors_stock » (référence libre, article retiré). */
export function piecesASortir(pieces, articles) {
  const connus = new Set(articles.map(a => a.id))
  return (Array.isArray(pieces) ? pieces : []).filter(Boolean)
    .map(p => ({ ...p, etat: p.sortie ? 'sortie' : connus.has(p.id) ? 'a_sortir' : 'hors_stock' }))
}

/** La base n'arrête rien quand un technicien quitte un OR : le dire. */
export function texteEquipeModifiee(retires) {
  return (retires ?? []).map(({ nom, chrono_en_cours: enCours, heures }) =>
    `${nom} n'est plus sur l'ordre.${enCours ? ' Son chronomètre tourne encore : il doit l\'arrêter.' : ''}${Number(heures) > 0 ? ' Ses heures sont conservées.' : ''}`).join(' ')
}

const NOM_MIN = 3 // en dessous, trop d'articles répondent

/** Comme rechercherArticle, puis par nom si aucun code ne ressemble : proposé, jamais choisi d'office. */
export function chercherArticle(texte, articles) {
  const parCode = rechercherArticle(texte, articles)
  const mots = sansAccents(texte).split(/\s+/).filter(Boolean)
  if (parCode.statut !== 'inconnu' || mots.join('').length < NOM_MIN) return parCode
  const parNom = articles.filter(a => { const nom = sansAccents(a.name); return mots.every(m => nom.includes(m)) })
  return parNom.length ? { statut: 'propositions', article: null, articles: parNom } : parCode
}
const sansAccents = t => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/**
 * Écran à l'ouverture : 'application', 'tablette', 'attente' ou 'panne'. reponse : { compte, tablette, panne }.
 * Sans réponse de la base, seul un compte déjà reconnu comme tablette sur cet appareil est retenu.
 */
export function ecranPorte({ compte, role, reponse, dejaTablette, delaiPasse }) {
  if (!compte) return 'application'
  const connue = reponse?.compte === compte ? reponse : null
  if (connue?.tablette) return 'tablette'
  if (role ? role !== 'lecteur' : !dejaTablette) return 'application'
  if (connue?.tablette === null) return 'application'
  if (!dejaTablette) return connue || delaiPasse ? 'application' : 'attente'
  return connue ? 'panne' : 'attente'
}

/** Une panne ne remplace pas ce que la base a déjà dit de ce compte. */
export const apresPanne = (reponse, compte, panne) =>
  reponse?.compte === compte && reponse.tablette !== undefined ? reponse : { compte, panne }
