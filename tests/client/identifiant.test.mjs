import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emailDeConnexion, nomDeConnexion, refusConnexion, proposerIdentifiant, estIdentifiant, messageConnexion, COMPTE_DESACTIVE } from '../../src/identifiant.js'

test('un identifiant devient un email technique, un vrai email reste tel quel', () => {
  assert.equal(emailDeConnexion('  L.Roussel '), 'l.roussel@identifiant.invalid')
  assert.equal(emailDeConnexion('Magasin@CLMTP.fr '), 'magasin@clmtp.fr')
})
test('l\'email technique ne se montre jamais', () => {
  assert.equal(nomDeConnexion('l.roussel@identifiant.invalid'), 'l.roussel')
  assert.equal(nomDeConnexion('magasin@clmtp.fr'), 'magasin@clmtp.fr')
  assert.equal(estIdentifiant('x@pas-identifiant.invalid.fr'), false)
})
test('les saisies refusees disent pourquoi', () => {
  for (const ok of ['l.roussel', 'jean-paul', 'Hélène2', 'a@b.fr']) assert.equal(refusConnexion(ok), '', ok)
  for (const non of ['', 'ab', 'l roussel', '.roussel', 'l..r', 'l.r@', 'a'.repeat(31)]) assert.notEqual(refusConnexion(non), '', non)
})
test('identifiant propose depuis le prenom et le nom, sans accent ni espace', () => {
  assert.equal(proposerIdentifiant('Éric', 'Le Goff'), 'e.legoff')
  assert.equal(proposerIdentifiant('', 'Roussel'), '')
  assert.equal(refusConnexion(proposerIdentifiant('Élodie', "D'Arc")), '')
})
test('compte desactive, mauvais mot de passe et panne donnent trois messages differents', () => {
  assert.equal(messageConnexion({ status: 400, code: 'user_banned' }), COMPTE_DESACTIVE)
  assert.equal(messageConnexion({ status: 400, message: 'User is banned' }), COMPTE_DESACTIVE) // code illisible par le navigateur
  assert.match(messageConnexion({ status: 400, code: 'invalid_credentials' }), /incorrect/)
  assert.match(messageConnexion({ status: 0 }), /réseau/)
})
