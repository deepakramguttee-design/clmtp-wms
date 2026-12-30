// ── ACCUEIL DU TÉLÉPHONE : CALCULS ───────────────────────────────────────────
// Un OR n'est rattaché à personne de façon sûre : la base ne garde qu'un nom en texte libre (technicien,
// technicien2), sans identifiant de compte. L'accueil montre donc tous les OR en cours du site, pas « Mes OR ».

const STATUTS_FINIS = ["termine", "annule"]

/** OR du site ni terminés ni annulés, dans l'ordre chargé (le plus récent d'abord). */
export const ordresEnCours = (ordres, siteId = null) =>
  ordres.filter(o => !STATUTS_FINIS.includes(o.statut) && (!siteId || !o.site_id || o.site_id === siteId))

/** OR à montrer en premier, tous sites confondus : ceux en cours, puis les plus récents. ordres : du plus récent au plus ancien. */
export const derniersOrdres = (ordres, nombre) =>
  [...ordresEnCours(ordres), ...ordres.filter(o => STATUTS_FINIS.includes(o.statut))].slice(0, nombre)

/** Pièces déjà sorties du stock pour un OR : { sorties, total, part en % }, ou null si aucune pièce n'est inscrite. */
export function piecesSorties(ordre) {
  const pieces = (Array.isArray(ordre.pieces) ? ordre.pieces : []).filter(Boolean)
  if (pieces.length === 0) return null
  const sorties = pieces.filter(p => p.sortie).length
  return { sorties, total: pieces.length, part: Math.round((sorties / pieces.length) * 100) }
}
