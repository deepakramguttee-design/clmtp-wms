// Page Parc : le petit matériel déjà dans l'outillage est masqué, jamais un engin.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { separerOutillage } from '../../src/parcOutillage.js'

const CATEGORIES = [{ id: 9, nom: 'PM - Petit Matériel' }, { id: 3, nom: 'PRR et Équipements PRR' }]
const nums = l => l.map(v => v.num)

test('masque le PM et les sans catégorie connus de l outillage, garde les engins de même code', () => {
  const parc = [{ num: 'TR-37', categorie_id: 9 }, { num: 'CC02', categorie_id: null }, { num: 'PR 01', categorie_id: 3 }, { num: 'GE 04', categorie_id: 9 }, { num: '', categorie_id: 9 }]
  const r = separerOutillage(parc, CATEGORIES, ['tr37', 'CC 02', 'PR01', '', null].map(code => ({ code })))
  assert.deepEqual(nums(r.engins), ['PR 01', 'GE 04', ''])
  assert.deepEqual(nums(r.outils), ['TR-37', 'CC02'])
})
test('outil renuméroté : reconnu par son numéro de série, jamais par un texte ou un numéro trop court', () => {
  const pm = (num, immat) => ({ num, immat, categorie_id: 9 })
  const outillage = [{ code: 'STMF-JT20', numero_serie: '48-01371' }, { code: 'STMF-JT19', numero_serie: 'numéro moteur : 1290485' }, { code: 'X1', numero_serie: 'pas de plaque' }, { code: 'X2', numero_serie: '12' }]
  const r = separerOutillage([pm('JT20', '48-01371'), pm('JT32', '1290485'), pm('A', 'pas de plaque'), pm('B', '12'), pm('C', null), { num: 'PR 01', immat: '48-01371', categorie_id: 3 }], CATEGORIES, outillage)
  assert.deepEqual(nums(r.outils), ['JT20', 'JT32'])
  assert.deepEqual(nums(r.engins), ['A', 'B', 'C', 'PR 01'])
})
test('outillage ou catégories non lus : rien n est masqué', () => {
  const parc = [{ num: 'TR37', categorie_id: 9 }, { num: 'CC02', categorie_id: null }]
  assert.equal(separerOutillage(parc, CATEGORIES, null).engins.length, 2)
  assert.equal(separerOutillage(parc, [], [{ code: 'TR37' }, { code: 'CC02' }]).engins.length, 2)
})
