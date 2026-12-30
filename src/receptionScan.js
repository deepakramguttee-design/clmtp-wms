// ── LISTE DE RECEPTION PAR SCAN ──────────────────────────────────────────────
// Fonctions pures. La liste n'est jamais modifiee sur place : chaque operation rend { liste, erreur },
// et en cas d'erreur (texte francais a afficher) la liste recue, inchangee.
//
// Etats : 'saisie' (modifiable) | 'envoi' (demande partie) | 'inconnu' (aucune reponse claire)
//         | 'dejaServie' (le serveur a deja enregistre cette liste avec un autre contenu).
// liste.cle : cle anti double envoi (uuid), la meme du premier scan au succes. Deux onglets ou un vieux
// brouillon partagent donc la cle : le serveur n'enregistre qu'une fois. Un contenu modifie serait refuse,
// d'ou le gel : hors 'saisie', seul liste.envoi, garde tel quel, peut repartir.
import { rechercherArticle } from './rechercheArticle.js'
import { ajouterQuantite, analyserQuantite, formatQuantite, retirerQuantite } from './quantites.js'
import { NUM_BL_MAX, normaliserNumBl } from './numeroBl.js'
import { CONSERVATION_MS, nouvelUuid } from './clesOperation.js'

const LIGNES_MAX = 500          // meme plafond que appliquer_mouvements (serveur)
const PRIX_MAX = 100000000      // meme plafond que wms_mouvement (serveur)

export const DEJA_SERVIE = "Ce BL est peut-être déjà enregistré : cette liste a déjà été validée avec un contenu différent (autre onglet ?). Rien n'a été ajouté cette fois. Vérifiez l'historique des mouvements."

const succes = liste => ({ liste, erreur: null })
const refus = (liste, erreur) => ({ liste, erreur })

export const nouvelleListe = () => ({ cle: nouvelUuid(), etat: 'saisie', numBl: '', numBdc: '', lignes: [], aTraiter: [], prochainId: 1, envoi: null })
export const estFigee = liste => liste.etat !== 'saisie'
export const estCommencee = l => l.etat !== 'saisie' || l.lignes.length > 0 || l.aTraiter.length > 0
  || l.numBl.trim() !== '' || l.numBdc.trim() !== ''

/** Execute l'operation seulement si la liste est modifiable. */
const siModifiable = (liste, operation) => (estFigee(liste)
  ? refus(liste, liste.etat === 'dejaServie' ? DEJA_SERVIE : "Liste figée : l'envoi précédent n'a pas encore de réponse claire.")
  : operation())

const remplacer = (elements, id, suite) => elements.flatMap(e => (e.id === id ? suite(e) : [e]))
const garderArticle = a => ({ id: a.id, name: a.name || '', fournisseur: a.fournisseur || '', stock: a.stock ?? 0 })

// Sur quelle ligne tombe le scan quand l'article y est plusieurs fois : la derniere CREEE, donc, apres
// une separation, la part qui vient d'etre detachee.
const ligneDuScan = (liste, articleId) => liste.lignes
  .filter(l => l.article.id === articleId).reduce((a, b) => (!a || b.id > a.id ? b : a), null)

function ajouterArticle(liste, article, nombre) {
  const ligne = ligneDuScan(liste, article.id)
  if (!ligne) {
    const nouvelle = { id: liste.prochainId, article: garderArticle(article), quantite: String(nombre), prix: '' }
    return succes({ ...liste, lignes: [...liste.lignes, nouvelle], prochainId: liste.prochainId + 1 })
  }
  const actuelle = ligne.quantite.trim() === '' ? { valeur: 0 } : analyserQuantite(ligne.quantite)
  const total = actuelle.erreur ? actuelle : analyserQuantite(ajouterQuantite(actuelle.valeur, nombre))
  if (total.erreur) return refus(liste, `Scan non compté, ${ligne.article.name || ligne.article.id} : quantité à corriger (${total.erreur}).`)
  const quantite = formatQuantite(total.valeur)
  return succes({ ...liste, lignes: remplacer(liste.lignes, ligne.id, l => [{ ...l, quantite }]) })
}

/** Code trouve exactement : nouvelle ligne ou +1. Sinon : garde dans aTraiter { id, code, statut, nombre }. */
export function ajouterScan(liste, code, articles) {
  return siModifiable(liste, () => {
    const { statut, article } = rechercherArticle(code, articles)
    if (statut === 'vide') return refus(liste, 'Code vide.')
    if (statut === 'exact') return ajouterArticle(liste, article, 1)
    const net = String(code).trim()
    const connu = liste.aTraiter.find(a => a.code.toUpperCase() === net.toUpperCase())
    if (connu) return succes({ ...liste, aTraiter: remplacer(liste.aTraiter, connu.id, a => [{ ...a, nombre: a.nombre + 1 }]) })
    const element = { id: liste.prochainId, code: net, statut, nombre: 1 }
    return succes({ ...liste, aTraiter: [...liste.aTraiter, element], prochainId: liste.prochainId + 1 })
  })
}

/** L'utilisateur a choisi l'article d'un code a traiter : tous les passages du code sont comptes. */
export function resoudreATraiter(liste, id, article) {
  return siModifiable(liste, () => {
    const element = liste.aTraiter.find(a => a.id === id)
    if (!element) return refus(liste, 'Code à traiter introuvable.')
    const r = ajouterArticle(liste, article, element.nombre)
    return r.erreur ? r : succes({ ...r.liste, aTraiter: remplacer(r.liste.aTraiter, id, () => []) })
  })
}

export const supprimerATraiter = (liste, id) =>
  siModifiable(liste, () => succes({ ...liste, aTraiter: remplacer(liste.aTraiter, id, () => []) }))

/** champs : { numBl?, numBdc? } (textes saisis). */
export const modifierEntete = (liste, { numBl = liste.numBl, numBdc = liste.numBdc }) =>
  siModifiable(liste, () => succes({ ...liste, numBl: String(numBl ?? ''), numBdc: String(numBdc ?? '') }))

const surLigne = (liste, id, operation) => siModifiable(liste, () => {
  const ligne = liste.lignes.find(l => l.id === id)
  return ligne ? operation(ligne) : refus(liste, 'Ligne introuvable.')
})

/** champs : { quantite?, prix? }, gardes tels que saisis : ils ne sont juges qu'a la validation. */
export const modifierLigne = (liste, id, champs) => surLigne(liste, id, ligne => {
  const { quantite = ligne.quantite, prix = ligne.prix } = champs
  const suite = { ...ligne, quantite: String(quantite ?? ''), prix: String(prix ?? '') }
  return succes({ ...liste, lignes: remplacer(liste.lignes, id, () => [suite]) })
})

export const supprimerLigne = (liste, id) =>
  surLigne(liste, id, () => succes({ ...liste, lignes: remplacer(liste.lignes, id, () => []) }))

/** Detache quantite de la ligne vers une nouvelle, placee juste dessous, au meme prix. Total inchange. */
export const separerLigne = (liste, id, quantite) => surLigne(liste, id, ligne => {
  const total = analyserQuantite(ligne.quantite, { positif: true })
  const part = analyserQuantite(quantite, { positif: true })
  if (total.erreur || part.erreur) return refus(liste, `Séparation impossible : ${total.erreur || part.erreur}.`)
  if (part.valeur >= total.valeur) return refus(liste, `Séparation impossible : moins de ${formatQuantite(total.valeur)} attendu.`)
  const reste = { ...ligne, quantite: formatQuantite(retirerQuantite(total.valeur, part.valeur)) }
  const detachee = { ...ligne, id: liste.prochainId, quantite: formatQuantite(part.valeur) }
  return succes({ ...liste, lignes: remplacer(liste.lignes, id, () => [reste, detachee]), prochainId: liste.prochainId + 1 })
})

// Prix : memes regles d'ecriture que les quantites (virgule, 3 decimales, « 1.234 » ambigu refuse).
function analyserPrix(saisie) {
  if (saisie.trim() === '') return { valeur: null, erreur: null }
  const lu = analyserQuantite(saisie)
  return lu.valeur > PRIX_MAX ? { valeur: null, erreur: `trop grand (${PRIX_MAX} au maximum)` } : lu
}

function erreurLigne(ligne, rang) {
  const debut = `Ligne ${rang + 1} (${ligne.article.name || ligne.article.id}) : `
  if (ligne.quantite.trim() === '') return `${debut}quantité obligatoire.`
  const quantite = analyserQuantite(ligne.quantite, { positif: true })
  if (quantite.erreur) return `${debut}quantité « ${ligne.quantite} » refusée, ${quantite.erreur}.`
  const prix = analyserPrix(ligne.prix)
  return prix.erreur ? `${debut}prix « ${ligne.prix} » refusé, ${prix.erreur}.` : null
}

/** Premier motif de refus de la liste, ou null si elle peut partir. */
export function erreurValidation(liste) {
  const numBl = normaliserNumBl(liste.numBl)
  if (!numBl) return 'N° de BL obligatoire.'
  if (numBl.length > NUM_BL_MAX) return `N° de BL trop long (${NUM_BL_MAX} caractères au maximum).`
  if (liste.aTraiter.length) return `Codes à traiter avant de valider : ${liste.aTraiter.map(a => a.code).join(', ')}.`
  if (!liste.lignes.length) return 'Scannez au moins un article.'
  if (liste.lignes.length > LIGNES_MAX) return `Trop de lignes (${LIGNES_MAX} au maximum) : validez en plusieurs fois.`
  return liste.lignes.map(erreurLigne).find(Boolean) ?? null
}

const envoiPerime = (liste, maintenant) => liste.etat === 'inconnu' && maintenant - liste.envoi.date >= CONSERVATION_MS

/** Liste sans issue par un renvoi : l'utilisateur peut seulement l'effacer, apres controle de l'historique. */
export const estSansIssue = (liste, maintenant) => liste.etat === 'dejaServie' || envoiPerime(liste, maintenant)

const preparerEnvoi = (liste, siteId, maintenant) => ({
  siteId,
  date: maintenant,
  lignes: liste.lignes.map(({ article, quantite, prix }) => ({
    articleId: article.id, articleName: article.name, fournisseur: article.fournisseur,
    quantite: analyserQuantite(quantite).valeur, stockInitial: article.stock, prixUnitaire: analyserPrix(prix).valeur,
  })),
  communs: { type: 'entree', motif: '', reference: '', numBdc: liste.numBdc.trim(), numBl: normaliserNumBl(liste.numBl) },
})

/**
 * Premier envoi (apres validation) ou renvoi a l'identique. Ensuite, dans cet ordre : sauver le
 * brouillon, puis appliquerMouvements(envoi.siteId, envoi.lignes, envoi.communs, { cle: liste.cle, reprise }),
 * puis conclureEnvoi. reprise = la liste etait 'inconnu' avant l'appel.
 */
export function commencerEnvoi(liste, siteId, maintenant) {
  if (liste.etat === 'envoi') return refus(liste, 'Envoi déjà en cours.')
  if (liste.etat === 'dejaServie') return refus(liste, DEJA_SERVIE)
  if (liste.etat === 'inconnu') {
    if (liste.envoi.siteId !== siteId) return refus(liste, "Cette liste a été envoyée pour un autre site.")
    // Marge large avant l'oubli de la cle par le serveur (30 jours), qui compterait le renvoi en double.
    if (envoiPerime(liste, maintenant)) {
      return refus(liste, "Envoi trop ancien pour être renvoyé sans risque : vérifiez dans l'historique des mouvements si ce BL est enregistré.")
    }
    return succes({ ...liste, etat: 'envoi' })
  }
  const erreur = erreurValidation(liste)
  return erreur ? refus(liste, erreur) : succes({ ...liste, etat: 'envoi', envoi: preparerEnvoi(liste, siteId, maintenant) })
}

/**
 * Fin de l'envoi → liste suivante. erreur : null si reussi (liste vide), sinon ce qu'appliquerMouvements a
 * leve. Cle deja utilisee avec un autre contenu : 'dejaServie'. Seul un autre refus certain (ErreurBase avec resultatInconnu === false) rend la main ; tout autre cas est un doute.
 */
export function conclureEnvoi(liste, erreur) {
  if (liste.etat !== 'envoi') throw new Error('conclureEnvoi : aucun envoi en cours')
  if (!erreur) return nouvelleListe()
  if (erreur.hint === 'CLE_REUTILISEE') return { ...liste, etat: 'dejaServie' }
  const refusCertain = erreur.name === 'ErreurBase' && erreur.resultatInconnu === false
  return refusCertain ? { ...liste, etat: 'saisie', envoi: null } : { ...liste, etat: 'inconnu' }
}
