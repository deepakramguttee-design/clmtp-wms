// ── ARTICLES D'UN SITE ────────────────────────────────────────────────────────
// Le catalogue vient de la base, après connexion. Ne jamais remettre d'articles, de prix ni de fournisseurs dans le
// code : tout ce qui est dans src/ est public.

/**
 * lignes : tout le catalogue en base, inactifs compris (getCatalogueComplet) → { produits, retires }.
 * Un article inactif n'est que dans retires : il n'est plus proposé nulle part, les mouvements et les OR gardent leur
 * propre copie du nom.
 */
export function articlesDuSite(lignes) {
  return { produits: lignes.filter(l => l.actif !== false), retires: lignes.filter(l => l.actif === false) }
}

/** Article retiré portant ce code, ou null. */
export function trouverRetire(code, retires) {
  const cle = String(code ?? '').trim().toUpperCase()
  return (cle && (retires || []).find(a => a.id.trim().toUpperCase() === cle)) || null
}
