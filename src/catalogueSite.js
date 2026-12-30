// ── ARTICLES D'UN SITE : BASE OU FICHIER STATIQUE ─────────────────────────────
// clmtp_sable affiche products.js tant que son stock n'a pas été remplacé ; ensuite la base fait foi.
// C'est la base qui le dit (signalCatalogue.js), jamais le contenu du catalogue.
export const SITE_STATIQUE = 'clmtp_sable'

/**
 * lignes : tout le catalogue en base, inactifs compris (getCatalogueComplet). enBase : réponse de lireSignal.
 * → { produits, perso, retires, remplace }. perso : articles ajoutés à products.js. Un article inactif n'est que dans
 * retires : il n'est plus proposé nulle part, les mouvements et les OR gardent leur propre copie du nom.
 */
export function articlesDuSite(siteId, lignes, statiques, enBase) {
  const actifs = lignes.filter(l => l.actif !== false)
  const retires = lignes.filter(l => l.actif === false)
  if (siteId !== SITE_STATIQUE) return { produits: actifs, perso: [], retires, remplace: false }
  if (enBase === true) return { produits: actifs, perso: [], retires, remplace: true }
  return { produits: statiques, perso: actifs, retires, remplace: false }
}

/** Article retiré portant ce code, ou null. */
export function trouverRetire(code, retires) {
  const cle = String(code ?? '').trim().toUpperCase()
  return (cle && (retires || []).find(a => a.id.trim().toUpperCase() === cle)) || null
}
