// ── CLES ANTI DOUBLE ENVOI ────────────────────────────────────────────────────
// Une cle (uuid) par validation, transmise au serveur (p_cle). Si la reponse se perd (coupure
// reseau, page rechargee), la meme saisie repart avec la MEME cle : le serveur rend alors le
// resultat du premier envoi au lieu d'enregistrer une seconde fois. La cle est donc ecrite dans le
// navigateur AVANT l'envoi et n'est liberee qu'apres une reponse claire (succes ou refus).

const CLE_STOCKAGE = 'clmtp:operations-en-attente'
// Doit rester inferieure a la conservation du serveur (30 jours, wms_reserver_cle).
export const CONSERVATION_MS = 7 * 24 * 60 * 60 * 1000
// Valeurs de catalogue jointes par l'ecran, jamais saisies : elles peuvent changer entre deux envois.
const CHAMPS_IGNORES = ['p_stock_initial', 'stock_initial']

let operateur = ''
let memoire = {} // secours quand le stockage du navigateur est bloque ou plein

// Une cle appartient au compte qui a valide : sur un poste partage, un collegue ne la reprend pas.
export function definirOperateur(id) { operateur = id == null ? '' : String(id) }

function lireStockage() {
  try {
    const lu = JSON.parse(globalThis.localStorage.getItem(CLE_STOCKAGE) || '{}')
    return lu && typeof lu === 'object' && !Array.isArray(lu) ? lu : {}
  } catch (e) {
    console.warn('[cles] stockage du navigateur illisible, cles gardees en memoire :', e)
    return {}
  }
}

function lireEnAttente() {
  const limite = Date.now() - CONSERVATION_MS
  return Object.fromEntries(Object.entries({ ...lireStockage(), ...memoire })
    .filter(([, o]) => o && typeof o.cle === 'string' && o.date > limite))
}

function ecrire(enAttente) {
  try {
    globalThis.localStorage.setItem(CLE_STOCKAGE, JSON.stringify(enAttente))
    memoire = {} // le stockage fait foi : une cle liberee dans un autre onglet ne doit pas revenir
  } catch (e) {
    memoire = enAttente
    console.warn('[cles] stockage du navigateur indisponible, cles gardees en memoire :', e)
  }
}

// crypto.randomUUID n'existe qu'en https ou sur localhost : repli pour un poste ouvert en http.
export function nouvelUuid() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const o = crypto.getRandomValues(new Uint8Array(16))
  o[6] = (o[6] & 0x0f) | 0x40
  o[8] = (o[8] & 0x3f) | 0x80
  const hex = Array.from(o, x => x.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

// Renvoie { saisie, cle, reprise, destination } ; reprise = cette saisie a deja ete envoyee sans reponse claire.
// La destination ne fait pas partie de la saisie : apres une coupure, en changer creerait une autre cle et sortirait
// la piece deux fois. Elle est gardee avec la cle, et c'est celle de depart qui est renvoyee.
export function prendreCle(fonction, parametres, destination) {
  const saisie = JSON.stringify([operateur, fonction, parametres],
    (champ, valeur) => (CHAMPS_IGNORES.includes(champ) ? undefined : valeur))
  const enAttente = lireEnAttente()
  if (Object.hasOwn(enAttente, saisie)) return { saisie, cle: enAttente[saisie].cle, reprise: true, destination: enAttente[saisie].destination }
  const cle = nouvelUuid()
  ecrire({ ...enAttente, [saisie]: { cle, date: Date.now(), destination } })
  return { saisie, cle, reprise: false, destination }
}

export function libererCle(saisie) {
  const { [saisie]: _liberee, ...reste } = lireEnAttente()
  ecrire(reste)
}
