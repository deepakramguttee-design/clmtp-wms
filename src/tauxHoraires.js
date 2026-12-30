// ── TAUX HORAIRES ────────────────────────────────────────────────────────────
// Qui peut les changer : la base décide (règle tarifs_techniciens_responsables).
import { supabase } from './supabase.js'

export const TAUX_MAX = 1000 // €/h, comme dans la base

/** Texte saisi → { taux } arrondi au centime, ou { refus }. */
export function lireTaux(texte) {
  const propre = String(texte ?? '').trim().replace(',', '.')
  if (!/^\d+(\.\d{1,2})?$/.test(propre)) return { refus: 'Saisissez un montant, par exemple 80 ou 62,50.' }
  const taux = Number(propre)
  return taux > 0 && taux <= TAUX_MAX ? { taux } : { refus: `Le taux doit être entre 0,01 et ${TAUX_MAX} €/h.` }
}

export async function lireTauxHoraires() {
  const { data, error } = await supabase.from('tarifs_techniciens').select('id, technicien, taux_horaire').order('technicien')
  if (error) throw error
  return data
}

/** La base ne signale pas un refus par une erreur : aucune ligne rendue = rien d'enregistré. */
export async function changerTaux(id, taux) {
  const { data, error } = await supabase.from('tarifs_techniciens').update({ taux_horaire: taux, updated_at: new Date().toISOString() }).eq('id', id).select('id, technicien, taux_horaire')
  if (error) throw error
  if (!data?.length) throw new Error("Le taux n'a pas été enregistré : votre compte n'en a pas le droit.")
  return data[0]
}
