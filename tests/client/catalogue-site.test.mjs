import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { articlesDuSite, trouverRetire } from '../../src/catalogueSite.js'

const ligne = (id, actif = true) => ({ id, name: id, actif })

test('le catalogue vient de la base ; un article retiré n\'est plus proposé', () => {
  const v = articlesDuSite([ligne('A'), ligne('B', false), { id: 'C' }])
  assert.deepEqual([v.produits.map(p => p.id), v.retires.map(p => p.id)], [['A', 'C'], ['B']])
  assert.deepEqual(articlesDuSite([]), { produits: [], retires: [] })
})

test('article retiré retrouvé par son code, sans tenir compte de la casse', () => {
  assert.equal(trouverRetire(' ab-1 ', [ligne('AB-1', false)]).id, 'AB-1')
  assert.equal(trouverRetire('', [ligne('AB-1', false)]), null); assert.equal(trouverRetire('X', undefined), null)
})

// Le code de src/ est servi à tous, sans connexion : aucune liste d'articles avec prix ne doit y revenir (2 forfaits pneu admis).
test('aucune liste de prix écrite dans le code', () => {
  const src = new URL('../../src/', import.meta.url)
  const fautifs = readdirSync(src, { recursive: true }).filter(f => /\.(jsx?|json)$/.test(f))
    .filter(f => /["']?\bprix(_ht|_unitaire)?["']?\s*:\s*(?!0(\.0*)?\b)\d/g[Symbol.match](readFileSync(new URL(f.replaceAll('\\', '/'), src), 'utf8'))?.length > 2)
  assert.deepEqual(fautifs, [])
})
