// Modifications d'articles gardées dans le navigateur : la base prime, rien n'est perdu.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { articleAffiche, ecrireEditions, lireEditions, resumeEdition, sansEdition, stockAffiche } from '../../src/editionsLocales.js'
import { clesUniques } from '../../src/clesListe.js'
import { ALL_PRODUCTS } from '../../src/products.js'

const memoire = {}
globalThis.localStorage = { getItem: c => memoire[c] ?? null, setItem: (c, v) => { memoire[c] = v } }
mock.method(console, 'warn', () => {})
const P = { id: 'A', stock: 5, min: 1, prix: 10, location: 'B1', fournisseur: 'X' }
const E = { A: { stock: 99, min: 7, prix: 3, location: 'Z9', fournisseur: 'Y' } }

test('la base fait foi : une ancienne saisie ne masque ni le stock ni la fiche', () => {
  assert.deepEqual(articleAffiche(P, E, true), P)
  assert.equal(stockAffiche(P, {}, E, true), 5)
  assert.equal(stockAffiche(P, { A: 2 }, E, true), 2)
})

test('catalogue statique : comportement inchangé', () => {
  assert.equal(articleAffiche(P, E, false).location, 'Z9')
  assert.equal(stockAffiche(P, {}, E, false), 99)
  assert.equal(stockAffiche(P, { A: 0 }, E, false), 0)
})

test('la saisie gardée reste lisible, sans son stock, jusqu\'à ce qu\'elle soit reprise ou oubliée', () => {
  ecrireEditions(E)
  assert.deepEqual(lireEditions(), E)
  const r = resumeEdition(P, E.A)
  assert.match(r, /Z9/); assert.match(r, /minimum 7/); assert.match(r, /Y/); assert.doesNotMatch(r, /99/)
  assert.equal(resumeEdition(P, { min: 1, prix: 10, location: 'B1', fournisseur: 'X', stock: 4 }), '')
  assert.equal(resumeEdition(P, undefined), '')
  assert.deepEqual(sansEdition({ ...E, B: {} }, 'A'), { B: {} })
})

test('stockage illisible : objet vide', () => {
  for (const v of ['{', '[]', 'null', '3']) { memoire.logiwms_stock_edits = v; assert.deepEqual(lireEditions(), {}) }
})

test('codes en double de products.js : une clé par ligne, stable', () => {
  assert.ok(new Set(ALL_PRODUCTS.map(p => p.id)).size < ALL_PRODUCTS.length)
  const cles = clesUniques(ALL_PRODUCTS)
  assert.equal(new Set(cles).size, ALL_PRODUCTS.length)
  assert.deepEqual(clesUniques([{ id: 'A' }, { id: 'B' }, { id: 'A' }]), ['A', 'B', 'A (2)'])
  assert.equal(new Set(clesUniques([{ id: 'A' }, { id: 'A' }, { id: 'A (2)' }])).size, 3)
})
