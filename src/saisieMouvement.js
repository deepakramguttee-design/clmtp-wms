// ── ENTRÉES / SORTIES : LOGIQUE DU FORMULAIRE ─────────────
import { lirePrix } from './prix.js'
import { avisQuantite, lireQuantite } from './quantites.js'
import { REFERENCE_RETOUR } from './retours.js'

const RECHERCHE_MIN = 2
const PROPOSITIONS_MAX = 8
export const INFOS_VIDES = { motif: '', reference: '', numBdc: '', numBl: '' }
/** [valeur envoyée, libellé]. Vide : la base écrit « Réception fournisseur ». */
export const MOTIFS_ENTREE = [['', 'Réception fournisseur'], ...['Retour client', 'Correction inventaire', 'Transfert interne', 'Autre'].map(m => [m, m])]

const plat = v => String(v ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
let prochaine = 0
export const nouvelleLigne = () => ({ cle: ++prochaine, article: null, recherche: '', quantite: '', prix: '' })

export function chercherArticles(products, texte) {
  const cherche = plat(texte).trim()
  if (cherche.length < RECHERCHE_MIN) return []
  return products.filter(p => [p.name, p.id, p.fournisseur].some(v => plat(v).includes(cherche))).slice(0, PROPOSITIONS_MAX)
}

const estVide = l => !l.article && !l.recherche.trim() && !l.quantite.trim() && !l.prix.trim()
function avisLigne(l, type) {
  if (!l.article) return l.recherche.trim() ? `« ${l.recherche.trim()} » : choisissez l'article dans la liste.` : "Une ligne n'a pas d'article : choisissez-le ou retirez la ligne."
  const quantite = l.quantite.trim() ? avisQuantite(l.quantite, { positif: true }) : 'quantité obligatoire'
  if (quantite) return `${l.article.name} : ${quantite}.`
  const prix = type === 'entree' ? lirePrix(l.prix).erreur : null
  return prix ? `${l.article.name} : ${prix}.` : ''
}

/** → { valides, avis }. avis : ce qui bloque l'envoi. Ignorer une ligne fautive enregistrerait un bon incomplet sans le dire. */
export function analyserLignes(lignes, type) {
  const utiles = lignes.filter(l => !estVide(l))
  if (utiles.length === 0) return { valides: [], avis: 'Choisissez un article.' }
  const avis = utiles.map(l => avisLigne(l, type)).find(Boolean) ?? ''
  return { valides: utiles.filter(l => !avisLigne(l, type)), avis }
}

/** « RETOUR » est réservé à la base : elle refuserait l'entrée. */
export const avisInfos = (type, { reference }) => (type === 'entree' && reference.trim().toUpperCase() === REFERENCE_RETOUR
  ? "La référence « RETOUR » est réservée aux pièces rendues. Pour rendre une pièce, ouvrez « Scanner articles », puis « Rendre une pièce ». Sinon, écrivez une autre référence." : '')

/** Paramètres d'appliquerMouvement(s). Une sortie n'a ni prix (le lot le donne), ni motif, ni n° de bon : sa destination dit tout. */
export function demandeMouvement(type, valides, infos, destination) {
  const entree = type === 'entree'
  return {
    communs: { type, ...(entree ? infos : INFOS_VIDES), destination: entree ? null : destination },
    lignes: valides.map(({ article, quantite, prix }) => ({
      articleId: article.id, articleName: article.name, fournisseur: article.fournisseur || '',
      quantite: lireQuantite(quantite), stockInitial: article.stock ?? 0, prixUnitaire: entree ? lirePrix(prix).valeur : null,
    })),
  }
}

/** Reprise d'un envoi interrompu : la ligne peut déjà être à l'écran (page rechargée entre-temps). */
export const ajouterEnTete = (nouveaux, liste) => {
  const ids = new Set(nouveaux.map(x => String(x.id)))
  return [...nouveaux, ...liste.filter(x => !ids.has(String(x.id)))]
}
export const AVIS_REPRISE = "Cette validation reprenait un envoi resté sans réponse : elle n'est comptée qu'une fois. Pour un second mouvement identique, saisissez-le de nouveau."
