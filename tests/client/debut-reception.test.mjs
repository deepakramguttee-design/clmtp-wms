// Début de réception depuis l'accueil : passe par le brouillon habituel, sans jamais en écraser un.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { chargerBrouillon, sauverBrouillon } from '../../src/brouillonReception.js'
import { commencerReception, receptionLaissee } from '../../src/debutReception.js'
import { ajouterScan, nouvelleListe } from '../../src/receptionScan.js'

const memoire = new Map()
let plein = false
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: c => memoire.get(c) ?? null,
  setItem: (c, v) => { if (plein) throw new Error('QuotaExceededError'); memoire.set(c, String(v)) },
  removeItem: c => { memoire.delete(c) },
} })
console.warn = () => {}
beforeEach(() => { memoire.clear(); plein = false })

test('le n° de BL est repris tel quel dans un brouillon vide, pour ce compte et ce site seulement', () => {
  assert.equal(commencerReception('u1', 'stmf', ' 45121 '), null)
  const { liste } = chargerBrouillon('u1', 'stmf')
  assert.deepEqual([liste.numBl, liste.lignes.length, liste.etat], ['45121', 0, 'saisie'])
  assert.equal(receptionLaissee('u1', 'stmf').enCours, true)
  assert.equal(receptionLaissee('u1', 'claisse_rail').enCours, false)
})

test('vide ou trop long : refuse, rien n est ecrit', () => {
  assert.match(commencerReception('u1', 'stmf', '  '), /n° de BL/)
  assert.match(commencerReception('u1', 'stmf', 'x'.repeat(101)), /trop long/)
  assert.equal(memoire.size, 0)
})

test('une reception commencee n est jamais remplacee', () => {
  const avant = ajouterScan(nouvelleListe(), 'A1', [{ id: 'A1', sku: 'A1', name: 'Filtre', fournisseur: '', stock: 1 }]).liste
  sauverBrouillon('u1', 'stmf', avant)
  assert.match(commencerReception('u1', 'stmf', '999'), /déjà en cours/)
  assert.deepEqual(chargerBrouillon('u1', 'stmf').liste, avant)
})

test('navigateur plein : le refus est dit', () => {
  plein = true
  assert.match(commencerReception('u1', 'stmf', '1'), /n'a pas gardé/)
})
