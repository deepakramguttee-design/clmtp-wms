// ── BROUILLON DE RECEPTION ───────────────────────────────────────────────────
// Garde la liste (receptionScan.js) dans le navigateur, par utilisateur et par site. Aucune fonction ne
// leve : erreur est un texte a afficher, la saisie continue.

const VERSION = 1
const PERDU = "Brouillon pas conservé (stockage du navigateur plein ou interdit) : ne rechargez pas la page avant d'avoir validé."

const cleDe = (utilisateur, site) => `clmtp:reception-brouillon:${JSON.stringify([String(utilisateur), String(site)])}`
const identifie = (utilisateur, site) => Boolean(utilisateur && site)

const estObjet = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const textes = (o, ...champs) => champs.every(c => typeof o[c] === 'string')
const ligneValide = l => estObjet(l) && textes(l, 'quantite', 'prix') && estObjet(l.article)
  && textes(l.article, 'id', 'name', 'fournisseur') && l.article.id !== ''
const aTraiterValide = a => estObjet(a) && textes(a, 'code', 'statut') && Number.isInteger(a.nombre) && a.nombre > 0
const envoiValide = (e, site) => estObjet(e) && e.siteId === site && Number.isFinite(e.date) && estObjet(e.communs)
  && Array.isArray(e.lignes) && e.lignes.length > 0
  && e.lignes.every(l => estObjet(l) && textes(l, 'articleId') && Number.isFinite(l.quantite))

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
function listeValide(l, site) {
  if (!estObjet(l) || !UUID.test(l.cle) || !['saisie', 'envoi', 'inconnu', 'dejaServie'].includes(l.etat) || !textes(l, 'numBl', 'numBdc')) return false
  if (!Array.isArray(l.lignes) || !l.lignes.every(ligneValide)) return false
  if (!Array.isArray(l.aTraiter) || !l.aTraiter.every(aTraiterValide)) return false
  const ids = [...l.lignes, ...l.aTraiter].map(x => x.id)
  if (!ids.every(id => Number.isInteger(id) && id < l.prochainId) || new Set(ids).size !== ids.length) return false
  return Number.isInteger(l.prochainId) && (l.etat === 'saisie' ? l.envoi === null : envoiValide(l.envoi, site))
}

/** Appelle suite quand un AUTRE onglet change ce brouillon. → fonction d'arret. */
export function suivreBrouillon(utilisateur, site, suite) {
  const surChangement = e => { if (e.key === cleDe(utilisateur, site)) suite() }
  globalThis.window.addEventListener('storage', surChangement)
  return () => globalThis.window.removeEventListener('storage', surChangement)
}

/** → { conserve, erreur }. A appeler apres chaque modification, et AVANT l'appel a la base. */
export function sauverBrouillon(utilisateur, site, liste) {
  if (!identifie(utilisateur, site)) return { conserve: false, erreur: PERDU }
  try {
    globalThis.localStorage.setItem(cleDe(utilisateur, site), JSON.stringify({ version: VERSION, liste }))
    return { conserve: true, erreur: null }
  } catch (e) {
    console.warn('[reception] brouillon non ecrit :', e)
    // La version precedente reste : elle porte la meme cle, le serveur ne la compterait pas deux fois.
    return { conserve: false, erreur: PERDU }
  }
}

/** → { liste | null, erreur }. Page fermee pendant l'envoi : la liste revient en 'inconnu'. */
export function chargerBrouillon(utilisateur, site) {
  if (!identifie(utilisateur, site)) return { liste: null, erreur: null }
  try {
    const texte = globalThis.localStorage.getItem(cleDe(utilisateur, site))
    if (texte === null) return { liste: null, erreur: null }
    const lu = JSON.parse(texte)
    if (lu?.version !== VERSION || !listeValide(lu.liste, site)) throw new Error('forme inattendue')
    return { liste: lu.liste.etat === 'envoi' ? { ...lu.liste, etat: 'inconnu' } : lu.liste, erreur: null }
  } catch (e) {
    console.warn('[reception] brouillon illisible :', e)
    return { liste: null, erreur: "Brouillon de réception illisible, ignoré : vérifiez l'historique des mouvements avant de ressaisir un BL." }
  }
}

/** → { erreur }. A appeler apres un envoi reussi. */
export function effacerBrouillon(utilisateur, site) {
  try {
    globalThis.localStorage.removeItem(cleDe(utilisateur, site))
    return { erreur: null }
  } catch (e) {
    console.warn('[reception] brouillon non efface :', e)
    return { erreur: "Brouillon non effacé : ne le validez pas une seconde fois après un rechargement." }
  }
}
