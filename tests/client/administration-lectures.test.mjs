// Page Administration : une lecture ratée ne devient jamais un chiffre.
import { test, mock, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

let reponse = { data: [], error: null }
const appels = []
mock.module('../../src/supabase.js', { namedExports: { supabase: { from: () => {
  const chaine = new Proxy({}, { get: (_, m) => (m === 'then' ? (ok, ko) => Promise.resolve(reponse).then(ok, ko) : (...a) => { appels.push([m, ...a]); return chaine }) })
  return chaine
} } } })
mock.method(console, 'error', () => {}); mock.method(console, 'warn', () => {})
globalThis.window = new EventTarget()
const db = await import('../../src/db.js')
const { resumerSites } = await import('../../src/resumeSites.js')
beforeEach(() => { appels.length = 0; reponse = { data: [], error: null } })

const article = (id, stock) => ({ id, name: id, sku: id, category: 'X', stock, min: 2, prix: 10, unit: 'pcs', actif: true })
const LU = { catalogues: { stmf: [article('A', 5), article('B', 9)] }, stocks: { stmf: { B: 0 } }, seuils: { stmf: {} }, lots: { stmf: [] }, equivalences: {} }
const site = plus => resumerSites(['stmf'], { ...LU, ...plus })[0]

test('lecture ratée : null si on le demande, objet vide sinon comme avant', async () => {
  reponse = { data: null, error: { code: '57014', message: 'délai' } }
  for (const lire of [v => db.getStockOverridesSite('stmf', ...v), v => db.getSeuilsOverridesSite('stmf', ...v), v => db.getEquivalences(...v)]) {
    assert.equal(await lire([null]), null)
    assert.deepEqual(await lire([]), {})
  }
})
test('site lu : références, en stock, à zéro, à commander', () => {
  const s = site()
  assert.deepEqual([s.lu, s.references, s.enStock, s.aCommander.map(a => a.id)], [true, 2, 1, ['B']])
})
test('stock non lu : aucun chiffre', () => {
  const s = site({ stocks: { stmf: null } })
  assert.deepEqual([s.lu, s.enStock, s.aCommander, s.valeur], [false, null, null, null])
})
test('seuils ou équivalences non lus : la liste à commander est inconnue, pas vide', () => {
  for (const plus of [{ seuils: { stmf: null } }, { equivalences: null }]) {
    const s = site(plus)
    assert.deepEqual([s.lu, s.enStock, s.aCommander], [true, 1, null])
  }
})
test('première sortie : les anciennes lignes sans site comptent pour Sablé seulement', async () => {
  await db.getPremiereSortie('clmtp_sable')
  assert.ok(appels.some(a => a[0] === 'or' && a[1] === 'site_id.eq.clmtp_sable,site_id.is.null'))
  appels.length = 0
  await db.getPremiereSortie('stmf')
  assert.ok(appels.some(a => a[0] === 'eq' && a[2] === 'stmf')); assert.ok(!appels.some(a => a[0] === 'or' && a[1].includes('site_id')))
})
test('première sortie : un inventaire n est pas de l historique', async () => {
  for (const s of ['clmtp_sable', 'stmf']) {
    appels.length = 0
    await db.getPremiereSortie(s)
    assert.ok(appels.some(a => a[0] === 'or' && a[1] === 'reference.is.null,reference.not.in.(INVENTAIRE,REPRISE)'))
  }
})
test('mouvements lus par numéro croissant : une saisie pendant la lecture ne décale pas les pages', async () => {
  await db.getMouvementsDepuis(new Date())
  assert.deepEqual(appels.filter(a => a[0] === 'order'), [['order', 'id']])
})
