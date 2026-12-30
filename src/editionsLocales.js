// Modifications d'articles gardées dans ce navigateur (écran Stocks), jamais envoyées à la base.
// Catalogue statique : elles s'affichent à la place des valeurs de products.js, seul endroit où elles existent.
// Catalogue en base (autres sites, ou clmtp_sable remplacé) : la base prime ; une ancienne saisie reste
// ici, signalée, jusqu'à ce qu'elle soit reprise ou oubliée.
import { formatQuantite } from './quantites.js'

const CLE = 'logiwms_stock_edits'

export function lireEditions() {
  try {
    const lu = JSON.parse(globalThis.localStorage.getItem(CLE) || '{}')
    return lu && typeof lu === 'object' && !Array.isArray(lu) ? lu : {}
  } catch (e) { console.warn('[stock] modifications locales illisibles :', e); return {} }
}
export const ecrireEditions = editions => globalThis.localStorage.setItem(CLE, JSON.stringify(editions))
export const sansEdition = (editions, id) => Object.fromEntries(Object.entries(editions).filter(([cle]) => cle !== id))

export const articleAffiche = (article, editions, baseFaitFoi) =>
  (baseFaitFoi ? article : { ...article, ...editions[article.id] })

export function stockAffiche(article, stocks, editions, baseFaitFoi) {
  if (stocks[article.id] !== undefined) return stocks[article.id]
  return (baseFaitFoi ? undefined : editions[article.id]?.stock) ?? article.stock
}

// Le stock n'en fait pas partie : il a toujours été envoyé à la base au moment de la saisie.
const CHAMPS = [
  ['fournisseur', v => `fournisseur ${v || 'vide'}`], ['location', v => `emplacement ${v || 'vide'}`],
  ['min', v => `minimum ${formatQuantite(v)}`], ['prix', v => Number(v) > 0 ? `prix ${Number(v).toLocaleString('fr-FR')} €` : 'sans prix'],
]
/** Ce que la saisie gardée changerait dans la fiche, en clair. "" : rien. */
export const resumeEdition = (article, edition) => CHAMPS
  .filter(([champ]) => edition?.[champ] !== undefined && String(edition[champ] || '') !== String(article[champ] || ''))
  .map(([champ, texte]) => texte(edition[champ])).join(', ')
