// ── LIENS VERS WEBFLEET ET MILWAUKEE ONE-KEY ─────────────────────────────────
// Ouvre le site dans un nouvel onglet et copie le numéro, à coller dans la recherche du site.
// ONE-KEY n'a pas d'adresse par outil ; Webfleet en a une, mais avec un identifiant interne
// que l'application ne connaît pas encore.

export const SITES_EXTERNES = {
  webfleet: { nom: 'Webfleet', url: 'https://live-wf.webfleet.com/web/vehicles/list' },
  onekey: { nom: 'ONE-KEY', url: 'https://onekey.milwaukeetool.eu/#/inventory' },
}

// Le parc contient aussi l'outillage Milwaukee, suivi dans ONE-KEY et non dans Webfleet.
export function siteDuParc(vehicule) {
  return /milwaukee/i.test(vehicule?.marque || '') ? 'onekey' : 'webfleet'
}

/** Copie le numéro → true si la copie a réussi. Ne lève jamais : le site s'ouvre quand même. */
export async function copierNumero(numero, pressePapiers = globalThis.navigator?.clipboard) {
  const texte = String(numero ?? '').trim()
  if (!texte || !pressePapiers) return false
  try {
    await pressePapiers.writeText(texte)
    return true
  } catch (e) {
    console.warn('[liens] numéro non copié :', e)
    return false
  }
}
