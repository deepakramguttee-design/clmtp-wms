// ── RENDRE UNE PIÈCE ─────────────────────────────────────────────────────────
// Un retour annule tout ou partie d'une sortie. Contrat : supabase/migrations/20261227200000_rendre_piece.sql.
import { analyserQuantite, formatQuantite, quantiteDeBase } from './quantites.js'

const plat = v => String(v ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export const BASE_SANS_RETOUR = "La base n'est pas encore à jour pour rendre une pièce : rien n'a été enregistré. Prévenez un administrateur."

/** Référence que seule la base peut écrire. */
export const REFERENCE_RETOUR = 'RETOUR'
/** Mouvement écrit par rendre_piece (retour_de = sortie d'origine). Le stock remonte, mais ce n'est pas une entrée de marchandise. */
export const estRetour = m => m?.retour_de != null
/** Lot refait par un retour, quand son lot d'origine n'existe plus ou est inconnu : ce n'est pas un achat. */
export const estLotRendu = lot => lot.reference_bon === REFERENCE_RETOUR && /^Pièce rendue/.test(lot.notes ?? '')
/** Ce que l'historique montre : 'entree', 'sortie' ou 'retour'. */
export const sensMouvement = m => (estRetour(m) ? 'retour' : m?.type)

/** Réponse de lister_sorties_rendables → lignes où il reste à rendre, ou null si elle est illisible. */
export function lireSortiesRendables(donnees) {
  if (!Array.isArray(donnees)) return null
  const lignes = donnees.map(l => ({ ...l, quantite_sortie: quantiteDeBase(l?.quantite_sortie), quantite_rendable: quantiteDeBase(l?.quantite_rendable) }))
  if (lignes.some(l => l.mouvement_id == null || !l.article_id || l.quantite_rendable === null)) return null
  return lignes.filter(l => l.quantite_rendable > 0)
}

/** articleId : article scanné, s'il y en a un. */
export function filtrerSorties(liste, { articleId = null, recherche = '' }) {
  const mots = plat(recherche).split(/\s+/).filter(Boolean)
  return liste.filter(l => {
    if (articleId != null && l.article_id !== articleId) return false
    const texte = plat([l.article_nom, l.article_id, l.destination, l.nom].filter(Boolean).join(' '))
    return mots.every(m => texte.includes(m))
  })
}

/** Ce qui empêche de rendre cette quantité ; « » si elle est bonne. */
export function avisRetour(saisie, rendable) {
  const { valeur, erreur } = analyserQuantite(saisie, { positif: true })
  if (erreur) return `Quantité : ${erreur.replace(/^quantité /, '')}.`
  return valeur > rendable ? `Vous pouvez rendre ${formatQuantite(rendable)} au plus.` : ''
}

/**
 * Mouvements à compter : chaque sortie moins ce qui en a été rendu, à la date de la sortie, comme les statistiques de la
 * base. Une sortie toute rendue disparaît. Donner la liste entière : filtrer par date avant perdrait des retours.
 */
export function mouvementsNets(mouvements) {
  const rendus = new Map()
  for (const r of mouvements) if (estRetour(r)) rendus.set(r.retour_de, [...(rendus.get(r.retour_de) ?? []), r])
  return mouvements.map(m => {
    const retours = m.type === 'sortie' && rendus.get(m.id)
    if (!retours) return m
    const net = champ => quantiteDeBase(retours.reduce((reste, r) => reste - Number(r[champ] ?? 0), Number(m[champ])).toFixed(4))
    return { ...m, quantite: net('quantite'), cout_fifo: m.cout_fifo == null ? null : net('cout_fifo') }
  }).filter(m => !rendus.has(m.id) || m.quantite > 0)
}

export const nomArticle = l => l.article_nom || l.article_id
export const destinationRendue = l => l.destination || 'Destination non notée'
export const texteRetour = (l, quantite) => `Retour de ${formatQuantite(quantite)} × ${nomArticle(l)} (${l.article_id})`

const REFUS = ['RETOUR_TROP_GRAND', 'SORTIE_INTROUVABLE', 'ORDRE_CLOS', 'RETOUR_TROP_ANCIEN']
export const estRefusRetour = erreur => REFUS.includes(erreur?.hint)
export const MESSAGES_RETOUR = {
  RETOUR_TROP_GRAND: "Vous rendez plus que ce qui reste à rendre sur cette sortie. Rien n'a été enregistré.",
  SORTIE_INTROUVABLE: "Cette sortie n'existe plus. Rien n'a été enregistré.",
  RETOUR_TROP_ANCIEN: "Cette sortie est trop ancienne pour être rendue ici : voyez avec le magasin. Rien n'a été enregistré.",
}
