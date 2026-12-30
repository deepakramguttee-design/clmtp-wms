// ── DOUBLON DE BL ─────────────────────────────────────────────────────────────
// Avant une entree : ce BL est-il deja saisi pour cet article ? C'est une ALERTE, l'utilisateur decide.
// Une verification en panne n'est jamais rendue comme « pas de doublon ».
import { supabase } from './supabase.js'
import { ErreurBase } from './db.js'
import { normaliserNumBl } from './numeroBl.js'

// Sans le bandeau « action peut-etre non enregistree » de db.js : rien n'est ecrit ici, il serait faux.
function verificationImpossible(cause) {
  console.warn('[doublons BL] vérification impossible :', cause)
  return new ErreurBase(`Vérification impossible (${cause?.message || cause?.code || 'réponse illisible'}).`,
    { code: cause?.code, hint: cause?.hint, cause })
}

// articles : [{ articleId, fournisseur? }]. Renvoie { total, doublons } (les plus recents d'abord,
// liste bornee par le serveur) ; doublon : { id, created_at, article_id, article_name, quantite,
// num_bl, fournisseur, auteur | null, fournisseur_inconnu }. Leve une ErreurBase en cas de panne.
export async function chercherDoublonsBl(siteId, numBl, articles) {
  let reponse
  try {
    reponse = await supabase.rpc('chercher_doublons_bl', {
      p_site: siteId,
      p_num_bl: numBl,
      p_articles: articles.map(a => ({ article_id: a.articleId, fournisseur: a.fournisseur || '' })),
    })
  } catch (panne) {
    throw verificationImpossible(panne)
  }
  if (reponse?.error) throw verificationImpossible(reponse.error)
  const { total, doublons } = reponse?.data || {}
  if (!Number.isInteger(total) || !Array.isArray(doublons) || (total > 0) !== (doublons.length > 0)) {
    throw verificationImpossible(null)
  }
  return { total, doublons }
}

// Renvoie true si l'entree peut etre enregistree. demander({ numBl, total, doublons, panne }) pose la
// question a l'utilisateur (doublon trouve, ou verification en panne) et renvoie son choix.
export async function controlerBl(siteId, saisie, articles, demander) {
  const numBl = normaliserNumBl(saisie)
  if (!numBl) return true
  let resultat
  try {
    resultat = await chercherDoublonsBl(siteId, numBl, articles)
  } catch (e) {
    return demander({ numBl, total: 0, doublons: [], panne: e.message })
  }
  return resultat.total === 0 ? true : demander({ numBl, ...resultat, panne: '' })
}
