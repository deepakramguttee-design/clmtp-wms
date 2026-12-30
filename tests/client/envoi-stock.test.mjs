// Remplacement du stock : une seule clé par demande, jamais d'échec ni de succès annoncé sans preuve.
import { test, mock, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

const appels = []
let reponses = []
let pages = []
const lectures = []
const table = nom => {
  const q = { nom, args: [] }
  const chaine = new Proxy({}, { get: (_, m) => (m === 'then'
    ? (ok, ko) => { lectures.push(q); return Promise.resolve(pages.shift() ?? { data: [], error: null }).then(ok, ko) }
    : (...a) => { q.args.push([m, ...a]); return chaine }) })
  return chaine
}
mock.module('../../src/supabase.js', { namedExports: { supabase: {
  rpc: async (fonction, p) => { appels.push({ fonction, p }); const r = reponses.shift(); if (r instanceof Error) throw r; return r },
  from: table,
} } })
const memoire = new Map()
let quota = Infinity
globalThis.localStorage = {
  getItem: c => memoire.get(c) ?? null, removeItem: c => { memoire.delete(c) },
  setItem: (c, v) => { if (v.length > quota) throw new Error('QuotaExceededError'); memoire.set(c, v) },
}
const bandeau = []
globalThis.window = new EventTarget()
mock.method(console, 'error', () => {}); mock.method(console, 'warn', () => {})
const db = await import('../../src/db.js')
globalThis.window.addEventListener(db.EVENEMENT_ERREUR_BASE, e => bandeau.push(e.detail.message))
const envoi = await import('../../src/envoiStock.js')

const FAIT = { data: { ok: true, sauvegarde_id: 9, ajoutes: 1 }, error: null }
const refus = (code, hint = '') => ({ data: null, error: { code, hint, message: `refus ${code}` } })
const COUPURE = () => new TypeError('Failed to fetch')
const demande = () => envoi.nouvelleDemande('u1', { type: 'remplacement', siteId: 'stmf', empreinte: 'e'.repeat(64), lignes: [{ id: 'A' }], motif: 'fichier x', fichier: 'x.xlsx' })
beforeEach(() => { appels.length = lectures.length = bandeau.length = 0; reponses = []; pages = []; memoire.clear(); quota = Infinity })

test('succès : paramètres du contrat, demande oubliée', async () => {
  const d = demande(); reponses = [FAIT]
  const r = await envoi.envoyerDemande(d, [{ id: 'Z' }])
  assert.equal(r.etat, 'fait'); assert.equal(r.resultat.sauvegarde_id, 9)
  assert.deepEqual(appels[0], { fonction: 'remplacer_stock', p: { p_site: 'stmf', p_lignes: d.lignes, p_depart: [{ id: 'Z' }], p_empreinte: d.empreinte, p_cle: d.cle, p_motif: 'fichier x' } })
  assert.equal(envoi.lireDemande('u1', 'stmf'), null)
})

test('coupure : résultat inconnu, demande gardée après rechargement, renvoi identique', async () => {
  const d = demande(); reponses = [COUPURE(), FAIT]
  assert.equal((await envoi.envoyerDemande(d, [])).etat, 'inconnu')
  const relue = envoi.lireDemande('u1', 'stmf')
  assert.deepEqual(relue, d)
  assert.equal(envoi.lireDemande('u2', 'stmf'), null); assert.equal(envoi.lireDemande('u1', 'claisse_rail'), null)
  assert.equal((await envoi.envoyerDemande(relue, [], true)).etat, 'fait')
  assert.deepEqual(appels[0], appels[1]); assert.deepEqual(bandeau, [])
})

test('réponse illisible ou passerelle en panne : inconnu, jamais un succès ni un échec', async () => {
  for (const r of [{ data: null, error: null }, { data: { ok: true }, error: null }, refus('502'), refus('')]) {
    reponses = [r]; assert.equal((await envoi.envoyerDemande(demande(), [])).etat, 'inconnu')
  }
})

test('premier envoi refusé : rien écrit, demande oubliée', async () => {
  for (const [r, etat] of [[refus('WMS10', 'EMPREINTE_PERIMEE'), 'perime'], [refus('WMS08', 'STOCK_OCCUPE'), 'occupe'], [refus('42501', 'ROLE_INTERDIT'), 'refus'], [refus('57014'), 'refus'], [refus('PGRST202'), 'refus']]) {
    reponses = [r]; assert.equal((await envoi.envoyerDemande(demande(), [])).etat, etat); assert.equal(envoi.lireDemande('u1', 'stmf'), null)
  }
})

test('au renvoi, seuls « périmé » et « occupé » prouvent que rien n\'est passé', async () => {
  for (const [r, etat] of [[refus('WMS10', 'EMPREINTE_PERIMEE'), 'perime'], [refus('WMS08', 'STOCK_OCCUPE'), 'occupe'], [refus('42501', 'NON_AUTHENTIFIE'), 'inconnu'], [refus('57014'), 'inconnu'], [refus('WMS06', 'CLE_REUTILISEE'), 'inconnu']]) {
    reponses = [r]; assert.equal((await envoi.envoyerDemande(demande(), [], true)).etat, etat)
    assert.equal(Boolean(envoi.lireDemande('u1', 'stmf')), etat === 'inconnu'); memoire.clear()
  }
})

test('navigateur plein : la demande est gardée sans ses lignes ; trop ancienne : ignorée', () => {
  quota = 400
  const d = { ...demande(), lignes: Array.from({ length: 50 }, (_, i) => ({ id: `ART-${i}` })) }
  envoi.garderDemande(d)
  assert.deepEqual(envoi.lireDemande('u1', 'stmf'), { ...d, lignes: null })
  envoi.garderDemande({ ...d, lignes: null, date: Date.now() - 8 * 864e5 })
  assert.equal(envoi.lireDemande('u1', 'stmf'), null)
})

test('restauration : ses propres paramètres', async () => {
  const d = envoi.nouvelleDemande('u1', { type: 'restauration', siteId: 'stmf', empreinte: 'f'.repeat(64), sauvegardeId: 4 }); reponses = [FAIT]
  assert.equal((await envoi.envoyerDemande(d, [])).etat, 'fait')
  assert.deepEqual(appels[0], { fonction: 'restaurer_stock', p: { p_sauvegarde_id: 4, p_depart: [], p_empreinte: d.empreinte, p_cle: d.cle } })
})

test('aperçu : fonction absente de la base expliquée, réponse vide refusée', async () => {
  reponses = [refus('PGRST202'), { data: {}, error: null }]
  await assert.rejects(db.apercuRemplacement('stmf', [], []), /pas encore cette fonction/)
  await assert.rejects(db.apercuRemplacement('stmf', [], []), /illisible/)
})

test('catalogue, stock et seuils : lus au-delà de 1000 lignes, inactifs signalés', async () => {
  const lot = n => ({ data: Array.from({ length: n }, (_, i) => ({ article_id: `A${n}-${i}`, nom: 'x', stock: 1, stock_min: 0, seuil_min: 1, seuil_min_equivalence: 0, actif: i > 0 })), error: null })
  pages = [lot(1000), lot(3)]
  const tout = await db.getCatalogueComplet('stmf')
  assert.equal(tout.length, 1003); assert.equal(tout.filter(a => !a.actif).length, 2)
  assert.deepEqual(lectures.map(q => q.args.at(-1)), [['range', 0, 999], ['range', 1000, 1999]])
  pages = [lot(2)]; assert.equal((await db.getCatalogue('stmf')).length, 1)
  pages = [lot(1000), lot(5)]; assert.equal(Object.keys(await db.getStockOverridesSite('stmf')).length, 1005)
  pages = [lot(1000), lot(7)]; assert.equal(Object.keys(await db.getSeuilsOverridesSite('stmf')).length, 1007)
  pages = [lot(1000), { data: null, error: { code: '08006', message: 'coupure' } }]
  assert.equal(await db.getCatalogueComplet('stmf'), null)
})
