// ── LOTS OUVERTS D'UN SITE, POUR LA VALEUR DU STOCK ───────────────────────────
// PostgREST tronque sans erreur (1 000 lignes par défaut). On lit donc par numéro croissant jusqu'à une page VIDE :
// une page courte ne prouve rien si le plafond du serveur est plus bas que le nôtre.
// null si une seule page échoue : un total sur une liste incomplète serait faux sans que rien ne le montre.
import { lireLignes } from './db.js'
import { supabase } from './supabase.js'

const PAGE = 1000

export async function lireLotsOuverts(siteId) {
  const lots = []
  try {
    for (let dernier = 0; ;) {
      const { data, error } = await supabase.from('lots_achat').select('id,article_id,qty_restante,prix_unitaire,date_achat,clos')
        .eq('site_id', siteId).gt('qty_restante', 0).gt('id', dernier).order('id', { ascending: true }).limit(PAGE)
      if (error || !Array.isArray(data)) throw error ?? new Error('réponse illisible')
      if (data.length === 0) return lireLignes(lots)
      lots.push(...data)
      dernier = data.at(-1).id
    }
  } catch (panne) {
    console.warn('[valeur du stock] lots non lus :', panne)
    return null
  }
}
