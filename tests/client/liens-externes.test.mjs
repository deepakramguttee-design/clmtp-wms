import test from 'node:test'
import assert from 'node:assert/strict'
import { SITES_EXTERNES, copierNumero, siteDuParc } from '../../src/liensExternes.js'

test('un outil Milwaukee du parc ouvre ONE-KEY, le reste ouvre Webfleet', () => {
  assert.equal(siteDuParc({ marque: 'MILWAUKEE' }), 'onekey')
  assert.equal(siteDuParc({ marque: 'Renault' }), 'webfleet')
  assert.equal(siteDuParc({ marque: null }), 'webfleet')
})
test('les adresses sont en https', () => {
  for (const s of Object.values(SITES_EXTERNES)) assert.equal(new URL(s.url).protocol, 'https:')
})
test('le numéro est copié sans espaces de bord', async () => {
  const copies = []
  assert.equal(await copierNumero(' AV 01 ', { writeText: async t => { copies.push(t) } }), true)
  assert.deepEqual(copies, ['AV 01'])
})
test('sans numéro, sans presse-papiers ou copie refusée : false, sans erreur', async () => {
  assert.equal(await copierNumero('', { writeText: async () => {} }), false)
  assert.equal(await copierNumero('VU105', null), false)
  assert.equal(await copierNumero('VU105', { writeText: async () => { throw new Error('refus') } }), false)
})
