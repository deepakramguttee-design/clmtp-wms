// Revenir sur l'onglet ne doit pas relire toute l'app.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { estCompteInconnu, garderSiIdentique, relireAuRetour } from '../../src/profilStable.js'

test('profil relu a l identique : meme objet ; role change : nouvel objet', () => {
  const profil = { id: 1, role: 'admin' }
  assert.equal(garderSiIdentique(profil, { id: 1, role: 'admin' }), profil)
  assert.deepEqual(garderSiIdentique(profil, { id: 1, role: 'lecteur' }), { id: 1, role: 'lecteur' })
  assert.equal(garderSiIdentique(profil, null), null)
})

test('compte inconnu et panne de reseau sont distingues', () => {
  assert.deepEqual([{ code: 'PGRST116' }, { message: 'Failed to fetch' }, null].map(estCompteInconnu), [true, false, false])
})

test('relecture au retour : seulement apres 5 minutes d absence', () => {
  assert.deepEqual([relireAuRetour(null, 9e9), relireAuRetour(0, 299999), relireAuRetour(0, 300000)], [false, false, true])
})
