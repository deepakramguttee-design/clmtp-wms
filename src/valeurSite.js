// ── VALEUR DU STOCK D'UN SITE, SELON LE RÔLE ──────────────────────────────────
// Admin et magasiniers lisent les lots : calcul de valoriserStock. Les autres reçoivent le total de la base, même calcul
// (supabase/migrations/20261227230000_valeur_stock.sql). La règle d'accès aux lots cache les lignes SANS erreur : sans
// cette distinction, un technicien verrait tout le stock au prix catalogue.
import { useEffect, useMemo, useState } from 'react'
import { lireLotsOuverts } from './lotsOuverts.js'
import { supabase } from './supabase.js'
import { noteValeurStock, valoriserStock } from './valeurStock.js'

/** Même règle que la politique lots_achat_select. */
export const litLesLots = (user, siteId) => user?.role === 'admin'
  || (['magasinier', 'magasinier_preparateur'].includes(user?.role) && user.site_id === siteId)

/** { total, auCatalogue, manquants }, ou null : refus, panne, fonction absente, ou articles que la base ne connaît pas. */
export async function lireValeurStock(siteId) {
  try {
    const { data, error } = await supabase.rpc('valeur_stock', { p_site: siteId })
    if (error) throw error
    if (data && [data.total, data.au_catalogue, data.sans_prix].every(Number.isFinite)) return { total: data.total, auCatalogue: data.au_catalogue, manquants: data.sans_prix }
    console.warn('[valeur du stock] pas de total pour ce site :', data)
  } catch (panne) { console.warn('[valeur du stock] non lue :', panne) }
  return null
}

/** { valeur, note } à afficher. valeur null : « — ». articles : stock réel compris. Relu quand « version » change. */
export function useValeurStock({ user, siteId, articles, version }) {
  const parLots = litLesLots(user, siteId)
  const cle = `${siteId} ${parLots}`
  const [lu, setLu] = useState({ cle: null, donnees: null })
  useEffect(() => {
    let actif = true
    const lecture = parLots ? lireLotsOuverts(siteId) : lireValeurStock(siteId)
    lecture.then(donnees => { if (actif) setLu({ cle, donnees }) })
    return () => { actif = false }
  }, [cle, siteId, parLots, version])

  return useMemo(() => {
    if (lu.cle !== cle) return { valeur: null, note: 'lecture…' }
    const valeur = parLots ? valoriserStock(articles, lu.donnees) : lu.donnees
    return { valeur, note: valeur || parLots ? noteValeurStock(valeur) : 'non lue' }
  }, [lu, cle, parLots, articles])
}
