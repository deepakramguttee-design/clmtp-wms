import { test, mock } from 'node:test'
import assert from 'node:assert/strict'

let rendu
const chaine = { update: () => chaine, eq: () => chaine, select: async () => rendu }
mock.module('../../src/supabase.js', { namedExports: { supabase: { from: () => chaine } } })
const { lireTaux, changerTaux } = await import('../../src/tauxHoraires.js')

test('taux : virgule ou point, refus du reste', () => {
  assert.deepEqual([lireTaux(' 62,50 '), lireTaux('80'), lireTaux('110.5')], [{ taux: 62.5 }, { taux: 80 }, { taux: 110.5 }])
  for (const non of ['', 'abc', '-5', '0', '1001', '1,234', '1e3', null]) assert.ok(lireTaux(non).refus, String(non))
})
test('un refus silencieux de la base devient une erreur', async () => {
  rendu = { data: [], error: null }
  await assert.rejects(changerTaux(1, 80), /pas été enregistré/)
  rendu = { data: [{ id: 1, technicien: 'A', taux_horaire: 80 }], error: null }
  assert.equal((await changerTaux(1, 80)).taux_horaire, 80)
})
