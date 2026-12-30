// Équivalences : une paire dans les deux sens, et recherche par référence d'abord.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { delierEquivalents, equivalentsEnStock, lierEquivalents, proposerEquivalents } from '../../src/equivalences.js'

test('lier et delier valent dans les deux sens, sans doublon ni modification de l original', () => {
  const vide = {}
  const lie = lierEquivalents(lierEquivalents(vide, 'A3005', 'S0613'), 'A3005', 'S0613')
  assert.deepEqual(lie, { A3005: ['S0613'], S0613: ['A3005'] })
  assert.deepEqual(vide, {})
  assert.deepEqual(delierEquivalents(lie, 'S0613', 'A3005'), { A3005: [], S0613: [] })
})

test('propositions : reference exacte d abord, jamais l article ni ses equivalents', () => {
  const produits = [{ id: 'X1', name: 'Filtre S0613' }, { id: 'S0613B', name: 'b' }, { id: 'S0613', name: 'a' }, { id: 'S0613', name: 'doublon' }, { id: 'A3005', name: 's0613' }]
  assert.deepEqual(proposerEquivalents(produits, {}, 'A3005', 's0613').map(p => p.id), ['S0613', 'S0613B', 'X1'])
  assert.deepEqual(proposerEquivalents(produits, { A3005: ['S0613'] }, 'A3005', 's0613').map(p => p.id), ['S0613B', 'X1'])
  assert.deepEqual(proposerEquivalents(produits, {}, 'A3005', 's'), [])
})

test('piece a zero ou absente du catalogue : equivalents en stock proposes, sinon rien', () => {
  const produits = [{ id: 'A1407', name: 'FILTRE A AIR', stock: 2 }, { id: 'S0230', name: 'FILTRE S0230', stock: 0 }, { id: 'VIDE', name: 'x', stock: 0 }]
  const eq = { A1407: ['S0230', 'C30011'], S0230: ['A1407', 'C30011', 'VIDE'], C30011: ['A1407'], AUTRE: ['S0230'] }
  const lire = t => equivalentsEnStock(t, produits, eq, p => p.stock).map(e => [e.reference, e.article.id, e.stock])
  assert.deepEqual(lire('s0230'), [['S0230', 'A1407', 2]])
  assert.deepEqual(lire('C 30-011'), [['C30011', 'A1407', 2]], 'reference absente du catalogue, ecrite autrement')
  assert.deepEqual([lire('A1407'), lire('AUTRE'), lire('zz9'), lire('s0')], [[], [], [], []])
})
