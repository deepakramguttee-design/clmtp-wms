import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALL_PRODUCTS } from '../../src/products.js'
import { articlesDuSite, trouverRetire } from '../../src/catalogueSite.js'

const ligne = (id, actif = true) => ({ id, name: id, actif })
const apres = (actifs = []) => { const s = new Set(actifs); return [...new Set(ALL_PRODUCTS.map(p => p.id))].map(id => ligne(id, s.has(id))) }

test('avant remplacement : products.js et articles personnalisés, comme aujourd\'hui', () => {
  for (const lignes of [[], [ligne('PERSO-1')], [ligne('PERSO-1'), ligne(ALL_PRODUCTS[0].id)], Array.from({ length: 1500 }, (_, i) => ligne(`P-${i}`))]) {
    const v = articlesDuSite('clmtp_sable', lignes, ALL_PRODUCTS, false)
    assert.equal(v.remplace, false); assert.equal(v.produits, ALL_PRODUCTS); assert.deepEqual(v.perso, lignes)
  }
})

test('un article personnalisé désactivé à la main ne fait pas basculer le site', () => {
  const v = articlesDuSite('clmtp_sable', [ligne('PERSO-1', false)], ALL_PRODUCTS, false)
  assert.equal(v.remplace, false); assert.deepEqual(v.perso, [])
})

test('après remplacement : la base seule, les retirés ne reviennent pas', () => {
  const garde = ALL_PRODUCTS[5].id
  const v = articlesDuSite('clmtp_sable', [...apres([garde]), ligne('NEUF')], ALL_PRODUCTS, true)
  assert.equal(v.remplace, true)
  assert.deepEqual(v.produits.map(p => p.id), [garde, 'NEUF']); assert.deepEqual(v.perso, [])
  assert.equal(v.retires.length, apres().length - 1)
})

test('seule la réponse de la base compte, pas le contenu du catalogue', () => {
  const tous = apres(ALL_PRODUCTS.map(p => p.id))
  assert.equal(articlesDuSite('clmtp_sable', tous, ALL_PRODUCTS, false).produits, ALL_PRODUCTS)
  assert.equal(articlesDuSite('clmtp_sable', [ligne('SEUL')], ALL_PRODUCTS, true).produits.length, 1)
  assert.equal(articlesDuSite('clmtp_sable', [], ALL_PRODUCTS, undefined).remplace, false)
})

test('autres sites : le catalogue en base, sans les inactifs', () => {
  const v = articlesDuSite('stmf', [ligne('A'), ligne('B', false)], ALL_PRODUCTS, true)
  assert.deepEqual([v.produits.map(p => p.id), v.retires.map(p => p.id), v.perso, v.remplace], [['A'], ['B'], [], false])
})

test('article retiré retrouvé par son code, sans tenir compte de la casse', () => {
  assert.equal(trouverRetire(' ab-1 ', [ligne('AB-1', false)]).id, 'AB-1')
  assert.equal(trouverRetire('', [ligne('AB-1', false)]), null); assert.equal(trouverRetire('X', undefined), null)
})
