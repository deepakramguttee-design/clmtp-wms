// ── ÉQUIVALENCES : une paire vaut dans les deux sens ─────────────────────────

const sans = (liste, id) => (liste ?? []).filter(x => x !== id)

export const lierEquivalents = (equivalences, a, b) =>
  ({ ...equivalences, [a]: [...sans(equivalences[a], b), b], [b]: [...sans(equivalences[b], a), a] })

export const delierEquivalents = (equivalences, a, b) =>
  ({ ...equivalences, [a]: sans(equivalences[a], b), [b]: sans(equivalences[b], a) })

/** Articles proposés comme équivalents : référence d'abord, puis désignation. Rien avant 2 caractères. */
export function proposerEquivalents(products, equivalences, articleId, recherche, combien = 6) {
  const cherche = recherche.trim().toLowerCase()
  if (cherche.length < 2) return []
  const exclus = new Set([articleId, ...(equivalences[articleId] ?? [])])
  const rang = p => { const id = String(p.id ?? "").toLowerCase(); return id === cherche ? 0 : id.startsWith(cherche) ? 1 : id.includes(cherche) ? 2 : (p.name || "").toLowerCase().includes(cherche) ? 3 : 4 }
  const vus = new Set()
  return products.filter(p => p.id && !exclus.has(p.id) && !vus.has(p.id) && vus.add(p.id))
    .map(p => ({ p, r: rang(p) })).filter(x => x.r < 4).sort((x, y) => x.r - y.r).slice(0, combien).map(x => x.p)
}

const plat = v => String(v ?? "").trim().toUpperCase().replace(/[\s.\-_/]/g, "")
const TEXTE_MIN = 3

/**
 * Pièce cherchée introuvable ou à zéro : ses équivalents en stock, [{ reference, article, stock }].
 * reference : celle qui correspond à la recherche, même si elle n'est pas au catalogue du site. Une référence
 * encore en stock ne propose rien. Services et équivalents à zéro exclus par le stock.
 */
export function equivalentsEnStock(recherche, products, equivalences, getStock, combien = 6) {
  const code = plat(recherche)
  if (code.length < TEXTE_MIN) return []
  const parRef = new Map()
  for (const p of products) if (!parRef.has(p.id) || getStock(p) > getStock(parRef.get(p.id))) parRef.set(p.id, p)
  const texte = String(recherche).trim().toUpperCase()
  const cherchees = Object.keys(equivalences).filter(ref => plat(ref).includes(code) || String(parRef.get(ref)?.name ?? "").toUpperCase().includes(texte))
    .filter(ref => !(getStockOu0(parRef.get(ref), getStock) > 0))
    .sort((a, b) => (plat(b) === code) - (plat(a) === code) || a.localeCompare(b))
  const vus = new Set(), propositions = []
  for (const reference of cherchees) for (const id of equivalences[reference] ?? []) {
    const article = parRef.get(id), stock = getStockOu0(article, getStock)
    if (stock > 0 && !vus.has(id)) { vus.add(id); propositions.push({ reference, article, stock }) }
  }
  return propositions.slice(0, combien)
}
const getStockOu0 = (article, getStock) => (article ? getStock(article) : 0)
