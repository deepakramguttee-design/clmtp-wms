// Qui voit la reception par scan : l'ordinateur du magasin, ou une reception deja commencee.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { receptionAffichee } from '../../src/posteReception.js'

test('reception : ordinateur oui, tablette meme large et petit ecran non', () => {
  assert.equal(receptionAffichee({ tactile: false, etroit: false, commencee: false }), true)
  assert.equal(receptionAffichee({ tactile: true, etroit: false, commencee: false }), false)
  assert.equal(receptionAffichee({ tactile: false, etroit: true, commencee: false }), false)
})

test('reception commencee : jamais masquee', () => {
  for (const tactile of [true, false]) for (const etroit of [true, false]) {
    assert.equal(receptionAffichee({ tactile, etroit, commencee: true }), true)
  }
})

test('administrateur : reception affichee aussi sur telephone et tablette, pas pour les autres roles', () => {
  const surTelephone = role => receptionAffichee({ tactile: true, etroit: true, commencee: false, role })
  assert.equal(surTelephone('admin'), true)
  assert.equal(receptionAffichee({ tactile: true, etroit: false, commencee: false, role: 'admin' }), true)
  for (const role of ['magasinier', 'technicien', 'lecteur', undefined]) assert.equal(surTelephone(role), false)
})

test('responsables : sorties seulement, sur tous les ecrans', () => {
  for (const role of ['responsable_atelier', 'responsable_materiel']) assert.equal(receptionAffichee({ tactile: false, etroit: false, commencee: true, role }), false)
})
