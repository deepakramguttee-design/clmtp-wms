// ── RECHERCHE D'UN ARTICLE PAR CODE SCANNE ───────────────────────────────────
// Compare des textes, jamais des nombres : « 00123 » n'est pas « 123 », « D1.0 » n'est pas « D10 ».
// Seuls la casse et les espaces de bord sont ignores. Les etiquettes de l'application codent l'id.

const PARTIEL_MIN = 4 // en dessous, une recherche partielle ramene n'importe quoi

const normaliser = v => String(v ?? '').trim().toUpperCase()
const codesDe = article => [normaliser(article.id), normaliser(article.sku)]

// Le catalogue contient des id en double : meme id = meme stock, le premier est garde.
const sansDoublons = articles => [...new Map([...articles].reverse().map(a => [a.id, a])).values()].reverse()

/**
 * Code scanne ou saisi + articles → { statut, article, articles }.
 * statut : 'exact' (article renseigne) | 'choix' (plusieurs exacts) | 'propositions' (partiels, a confirmer)
 *          | 'inconnu' | 'vide'. article vaut null sauf si le statut est 'exact'.
 */
export function rechercherArticle(code, articles) {
  const c = normaliser(code)
  if (!c) return { statut: 'vide', article: null, articles: [] }
  const liste = articles || []
  const exacts = sansDoublons(liste.filter(a => codesDe(a).includes(c)))
  if (exacts.length === 1) return { statut: 'exact', article: exacts[0], articles: exacts }
  if (exacts.length > 1) return { statut: 'choix', article: null, articles: exacts }
  const partiels = c.length < PARTIEL_MIN ? [] : sansDoublons(liste.filter(a => codesDe(a).some(x => x.includes(c))))
  return { statut: partiels.length ? 'propositions' : 'inconnu', article: null, articles: partiels }
}

/** Derniers scans avec le stock actuel : le nombre relevé au moment du scan est faux dès la première sortie. */
export function scansAJour(scans, articles, getStock) {
  return scans.map(s => {
    const article = articles.find(a => a.id === s.id);
    return article ? { ...s, stock: getStock(article) } : s;
  });
}
