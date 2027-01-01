// ── STOCK DES 3 SITES, POUR LA PAGE ADMINISTRATION ───────────────────────────
import { articlesACommander } from "./accueilMagasin.js"
import { articlesDuSite } from "./catalogueSite.js"
import { valoriserStock } from "./valeurStock.js"

/** [{ site, lu, references, enStock, aCommander, valeur }]. lu: false si le catalogue ou les stocks manquent : aucun chiffre n'est donné.
 * aCommander: null si les seuils ou les équivalences manquent. */
export function resumerSites(sites, { catalogues, stocks, seuils, lots, equivalences }) {
  return sites.map(site => {
    const catalogue = catalogues?.[site], reels = stocks?.[site]
    if (!catalogue || !reels) return { site, lu: false, references: null, enStock: null, aCommander: null, valeur: null }
    const articles = articlesDuSite(catalogue).produits.map(p => ({ ...p, stock: reels[p.id] ?? p.stock ?? 0 }))
    const manquants = seuils?.[site] && equivalences ? articlesACommander(articles, { stockOverrides: {}, seuilsOverrides: seuils[site], equivalences }).articles : null
    return {
      site, lu: true, references: articles.length, enStock: articles.filter(a => a.stock > 0).length,
      aCommander: manquants?.map(a => ({ ...a, site })) ?? null, valeur: valoriserStock(articles, lots?.[site]),
    }
  })
}
