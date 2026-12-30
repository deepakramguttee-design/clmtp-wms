// Liste des OR : recherche, filtres et nombres affichés dans les filtres.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TOUS, filtrerOrdres, filtresOrdres, nomAutreSite } from '../../src/listeOrdres.js'

const ORDRES = [
  { id: 1, numero: 'OR-2026-0001', statut: 'ouvert', machine: 'Pelle essai', immat: 'AA-000-AA', typePanne: 'Vidange', technicien: 'Compte Un', technicien2: 'Compte Deux' },
  { id: 2, numero: 'OR-2026-0002', statut: 'en_cours', machine: 'Fourgon essai', immat: null, typePanne: null, technicien: undefined },
  { id: 3, numero: 'OR-2026-0003', statut: 'en_cours', machine: null, typePanne: 'Freins' },
]
const ids = (statut, recherche) => filtrerOrdres(ORDRES, statut, recherche).map(o => o.id)

test('sans filtre ni recherche : tous les OR, ordre garde', () => {
  assert.deepEqual(ids(TOUS, ''), [1, 2, 3])
  assert.deepEqual(ids(TOUS, '   '), [1, 2, 3])
})

test('recherche sur chaque champ, sans tenir compte des majuscules ni des espaces autour', () => {
  for (const mot of ['0001', 'PELLE', ' pelle ', 'aa-000', 'vidange', 'compte un', 'compte deux']) assert.deepEqual(ids(TOUS, mot), [1], mot)
  assert.deepEqual(ids(TOUS, 'introuvable'), [])
})

test('un champ vide en base ne casse pas la recherche et ne correspond pas au mot null', () => {
  assert.deepEqual(ids(TOUS, 'freins'), [3])
  assert.deepEqual(ids(TOUS, 'null'), [])
  assert.deepEqual(ids(TOUS, 'undefined'), [])
})

test('statut et recherche se cumulent', () => {
  assert.deepEqual(ids('en_cours', ''), [2, 3])
  assert.deepEqual(ids('en_cours', 'fourgon'), [2])
  assert.deepEqual(ids('ouvert', 'fourgon'), [])
})

test('filtres : Tous puis chaque statut avec son nombre, zero compris', () => {
  const statuts = { ouvert: { label: 'Ouvert' }, en_cours: { label: 'En cours' }, annule: { label: 'Annulé' } }
  assert.deepEqual(filtresOrdres(ORDRES, statuts).map(f => `${f.label} ${f.nombre}`), ['Tous 3', 'Ouvert 1', 'En cours 2', 'Annulé 0'])
  assert.deepEqual(filtresOrdres([], statuts).map(f => f.nombre), [0, 0, 0, 0])
})

test("le site d'un OR est nommé seulement s'il n'est pas le site affiché", () => {
  assert.equal(nomAutreSite({ site_id: 'clmtp_sable' }, 'stmf'), 'CLMTP SABLÉ')
  assert.equal(nomAutreSite({ site_id: 'stmf' }, 'stmf'), '')
  assert.equal(nomAutreSite({ site_id: null }, 'stmf'), '')
  assert.equal(nomAutreSite({ site_id: 'nouveau' }, 'stmf'), 'nouveau')
})
