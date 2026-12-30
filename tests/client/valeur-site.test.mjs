// Rôles sans accès aux lots : la valeur du stock vient de la base (valeur_stock), sinon rien.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
let reponse; const appels = []
mock.module('../../src/supabase.js', { namedExports: { supabase: { rpc: async (f, p) => { appels.push([f, p]); if (reponse instanceof Error) throw reponse; return reponse } } } })
mock.method(console, 'warn', () => {})
const { lireValeurStock, litLesLots } = await import('../../src/valeurSite.js')

test('réponse de la base : mêmes noms que valoriserStock', async () => {
  reponse = { data: { total: 722753.18, au_catalogue: 3, sans_prix: 2 }, error: null }
  assert.deepEqual(await lireValeurStock('stmf'), { total: 722753.18, auCatalogue: 3, manquants: 2 })
  assert.deepEqual(appels.at(-1), ['valeur_stock', { p_site: 'stmf' }])
})
test('null, refus, fonction absente, panne ou réponse illisible : null, jamais 0', async () => {
  for (reponse of [{ data: null, error: null }, { data: null, error: { code: '42501' } }, { data: null, error: { code: 'PGRST202' } }, new TypeError('x'), { data: {}, error: null }, { data: { total: null, au_catalogue: 0, sans_prix: 0 }, error: null }])
    assert.equal(await lireValeurStock('stmf'), null)
})
test('lots lisibles : admin partout, magasiniers sur leur site, comme la règle de la base', () => {
  assert.ok(litLesLots({ role: 'admin', site_id: 'stmf' }, 'clmtp_sable'))
  for (const role of ['magasinier', 'magasinier_preparateur']) { assert.ok(litLesLots({ role, site_id: 'stmf' }, 'stmf')); assert.ok(!litLesLots({ role, site_id: 'stmf' }, 'claisse_rail')) }
  for (const role of ['technicien', 'preparateur', 'lecteur', undefined]) assert.ok(!litLesLots({ role, site_id: 'stmf' }, 'stmf'))
})
