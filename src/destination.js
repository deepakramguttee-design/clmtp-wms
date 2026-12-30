// ── POUR QUOI UNE PIÈCE EST PRISE ─────────────────────────────────────────────
// choix (écran) : { type: 'or' | 'chantier' | 'autre', id?, libelle?, engin?, nom?, texte? } ou null.
const propre = v => String(v ?? '').trim()
const plat = v => propre(v).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** choix → p_destination, ou null tant qu'il est incomplet. */
export function versDestination(choix) {
  const { type, id } = choix ?? {}
  if (type === 'or') return id == null ? null : { type, id }
  if (type === 'chantier' && id != null) return { type, id }
  if (type === 'chantier') return propre(choix.nom) ? { type, nom: propre(choix.nom) } : null
  if (type === 'autre') return propre(choix.texte) ? { type, texte: propre(choix.texte) } : null
  return null
}

/** Ce qui manque avant de pouvoir confirmer ; « » si le choix est complet. */
export function avisDestination(choix) {
  if (versDestination(choix)) return ''
  if (choix?.type === 'or') return "Choisissez l'ordre de réparation."
  if (choix?.type === 'chantier') return choix.nom === undefined ? 'Choisissez le chantier.' : 'Écrivez le nom du chantier.'
  if (choix?.type === 'autre') return 'Précisez pour quoi la pièce est prise.'
  return 'Indiquez pour quoi la pièce est prise.'
}

/** Sorties qui ne sont pas une utilisation : choix rapides sous « Autre », enregistrés comme précision. */
export const MOTIFS_AUTRE = ['Perte / Casse', 'Correction inventaire']

const nommer = (type, libelle) => {
  if (type === 'or') return `OR n° ${libelle}`
  if (type === 'autre') return MOTIFS_AUTRE.includes(libelle) ? libelle : `Autre : ${libelle}`
  return /^chantier\b/i.test(libelle) ? libelle : `Chantier ${libelle}`
}
export const libelleChoix = choix => nommer(choix.type, propre(choix.libelle || choix.nom || choix.texte))

/** Historique : la destination ; pour les anciennes sorties, leur motif. */
export const libelleMouvement = m => (m?.destination_type ? nommer(m.destination_type, m.destination_libelle) : m?.motif || '')

export function phraseSortie(m) {
  if (!m?.destination_type) return ''
  return m.destination_type === 'or' ? `Ajoutée à l'OR n° ${m.destination_libelle}` : `Pour : ${libelleMouvement(m)}`
}

export function filtrerDestinations(liste, recherche) {
  const mots = plat(recherche).split(/\s+/).filter(Boolean)
  return liste.filter(d => { const t = plat(`${d.libelle} ${d.engin ?? ''}`); return mots.every(mot => t.includes(mot)) })
}

const REFUS = ['DESTINATION_REQUISE', 'DESTINATION_TEXTE_REQUIS', 'ORDRE_INTROUVABLE', 'CHANTIER_INTROUVABLE', 'CHANTIER_CLOS', 'ORDRE_CLOS']
export const estRefusDestination = erreur => REFUS.includes(erreur?.hint)
/** Réponse de lister_destinations et tablette_lister_destinations. */
export const estListeDestinations = d => Array.isArray(d?.ordres) && Array.isArray(d?.chantiers)
export const BASE_ANCIENNE = "La base n'est pas encore à jour pour noter la destination : rien n'a été enregistré. Prévenez un administrateur."

/** Sortie consommée par ce chantier. Les anciennes sorties, sans destination, portent son code dans num_bdc. */
export function estPourChantier(m, chantier) {
  if (m?.type !== 'sortie') return false
  if (m.destination_type) return m.destination_type === 'chantier' && m.destination_chantier_id === chantier.id
  return propre(chantier.code) !== '' && plat(m.num_bdc) === plat(chantier.code)
}
