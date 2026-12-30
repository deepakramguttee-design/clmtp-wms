// Appels « Rendre une pièce » du téléphone (db.js) et de la tablette (tabletteDb.js). Aucun accès réseau.
import { test, mock, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

const appels = [], memoire = new Map()
let reponses = [], suppression = null
const lecture = () => { const c = new Proxy({}, { get: (_, n) => (n === 'then' ? (ok, ko) => Promise.resolve(suppression ?? { data: [{ article_id: 'A1', stock: 6 }], error: null }).then(ok, ko) : () => c) }); return c }
mock.module('../../src/supabase.js', { namedExports: { supabase: { from: lecture, rpc: async (f, p) => {
  appels.push({ f, p }); const r = reponses.shift(); if (r instanceof Error) throw r; return r
} } } })
globalThis.localStorage = { getItem: c => memoire.get(c) ?? null, setItem: (c, v) => memoire.set(c, v), removeItem: c => memoire.delete(c) }
globalThis.window = new EventTarget()
mock.method(console, 'error', () => {}); mock.method(console, 'warn', () => {})
const db = await import('../../src/db.js'), tab = await import('../../src/tabletteDb.js')

const MVT = { id: 70, type: 'entree', reference: 'RETOUR', retour_de: 5, article_id: 'A1', quantite: '1.000', site_id: 'stmf' }
const OK = { data: { mouvement: MVT, stock: '8.000' }, error: null }
const ABSENTE = { data: null, error: { code: 'PGRST202', message: 'absente' } }
const LIGNE = { mouvement_id: 5, date: '2026-12-26T09:00:00Z', article_id: 'A1', article_nom: 'Filtre', quantite_sortie: 2, quantite_rendable: '2.000', destination: 'Metz', nom: 'X' }
const retour = { mouvementId: 5, articleId: 'A1', quantite: 1 }
beforeEach(() => { appels.length = 0; reponses = []; memoire.clear(); suppression = null })

test('rendrePiece : paramètres exacts, quantités en nombres', async () => {
  reponses = [OK]
  const r = await db.rendrePiece('stmf', retour)
  const { p_cle: cle, ...reste } = appels[0].p
  assert.equal(appels[0].f, 'rendre_piece'); assert.match(cle, /^[0-9a-f-]{36}$/)
  assert.deepEqual(reste, { p_mouvement_id: 5, p_quantite: 1 })
  assert.equal(r.stock, 8); assert.equal(r.mouvement.quantite, 1); assert.ok(!r.reprise)
})

test('coupure : jamais de succès, même clé au renvoi, stock relu', async () => {
  reponses = [new TypeError('Failed to fetch'), OK]
  await assert.rejects(db.rendrePiece('stmf', retour), e => e.resultatInconnu === true)
  const r = await db.rendrePiece('stmf', retour)
  assert.equal(appels[1].p.p_cle, appels[0].p.p_cle); assert.equal(r.reprise, true); assert.equal(r.stock, 6)
})

test('refus : clé libérée, message lisible', async () => {
  reponses = [{ data: null, error: { code: 'WMS12', hint: 'RETOUR_TROP_GRAND', message: '' } }, OK]
  await assert.rejects(db.rendrePiece('stmf', retour), e => e.hint === 'RETOUR_TROP_GRAND' && /reste à rendre/.test(e.message) && !e.resultatInconnu)
  await db.rendrePiece('stmf', retour)
  assert.notEqual(appels[1].p.p_cle, appels[0].p.p_cle)
})

test('réponse illisible : pas de succès', async () => {
  reponses = [{ data: {}, error: null }, { data: {}, error: null }]
  await assert.rejects(db.rendrePiece('stmf', retour))
  await assert.rejects(tab.ecrire('tablette_rendre_piece', {}), e => e.resultatInconnu === true)
})

test('fonction absente de la base : message clair, téléphone et tablette, liste et écriture', async () => {
  for (const essai of [() => db.rendrePiece('stmf', retour), () => db.listerSortiesRendables('stmf'), () => tab.sortiesRendablesTablette('j'), () => tab.ecrire('tablette_rendre_piece', {})]) {
    reponses = [ABSENTE]
    await assert.rejects(essai(), e => /pas encore à jour pour rendre/.test(e.message) && !e.resultatInconnu)
  }
  assert.equal((JSON.parse(memoire.get('clmtp:operations-en-attente') ?? '{}'), Object.keys(JSON.parse(memoire.get('clmtp:operations-en-attente') ?? '{}'))).length, 0)
})

test('listes : bonne fonction, quantités lues, panne ou réponse illisible annoncée', async () => {
  reponses = [{ data: [LIGNE], error: null }, { data: [LIGNE], error: null }, { data: {}, error: null }, new TypeError('x')]
  assert.equal((await db.listerSortiesRendables('stmf'))[0].quantite_rendable, 2)
  assert.equal((await tab.sortiesRendablesTablette('jeton'))[0].quantite_rendable, 2)
  assert.deepEqual(appels.map(a => [a.f, a.p]), [['lister_sorties_rendables', { p_site: 'stmf' }], ['tablette_lister_sorties_rendables', { p_jeton: 'jeton' }]])
  await assert.rejects(db.listerSortiesRendables('stmf'), /réseau/)
  await assert.rejects(tab.sortiesRendablesTablette('jeton'), /réseau/)
})

test('tablette : retour enregistré, stock et mouvement rendus', async () => {
  reponses = [OK]
  const r = await tab.ecrire('tablette_rendre_piece', { p_mouvement_id: 5, p_quantite: 1, p_cle: 'c', p_jeton: 'j' })
  assert.deepEqual(r.stocks, { A1: 8 }); assert.equal(r.ordre, null)
})

test('suppression : la base explique pourquoi une sortie rendue ne se supprime plus', async () => {
  suppression = { data: null, error: { code: 'WMS14', hint: 'MOUVEMENT_RENDU', message: 'Cette sortie a été rendue' } }
  await assert.rejects(db.deleteMouvement(5), /Cette sortie a été rendue/)
  suppression = { data: [], error: null }
  assert.equal(await db.deleteMouvement(5), false)
})
