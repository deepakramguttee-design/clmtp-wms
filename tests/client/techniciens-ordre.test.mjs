import { test } from 'node:test'
import assert from 'node:assert/strict'
import { avancerTechniciens, equipeEnDouble, texteEquipe, choisirTechnicien, nomsTechniciens, peutModifierOrdre, placeLibre } from '../../src/techniciensOrdre.js'
import { filtrerOrdres } from '../../src/listeOrdres.js'
import { scansAJour } from '../../src/rechercheArticle.js'

test('noms : comptes du site et noms des OR, sans doublon de casse ou d\'espaces', () => {
  const noms = nomsTechniciens([{ id: 1, nom: 'Bob Essai' }, { id: 2, nom: null }],
    [{ technicien: ' bob  ESSAI', technicien2: 'Ancien Nom' }, { technicien: '', technicien2: null }])
  assert.deepEqual(noms, ['Ancien Nom', 'Bob Essai'])
  assert.deepEqual(nomsTechniciens([], []), [])
})

test('la même personne est refusée deux fois, dans les deux sens', () => {
  const ordre = { technicien: 'Bob Essai', technicien2: 'Ana Test' }
  assert.match(choisirTechnicien(ordre, 'technicien2', ' BOB  essai ').refus, /déjà/)
  assert.match(choisirTechnicien(ordre, 'technicien', 'anatest').refus, /déjà/)
  assert.deepEqual(choisirTechnicien(ordre, 'technicien2', ' Luc  Neuf '), { nom: 'Luc Neuf' })
  assert.ok(choisirTechnicien(ordre, 'technicien2', '  ').refus)
})

test('place libre : la première vide, aucune si les trois sont prises', () => {
  assert.equal(placeLibre({ technicien: '', technicien2: '' }), 'technicien')
  assert.equal(placeLibre({ technicien: 'A', technicien2: null }), 'technicien2')
  assert.equal(placeLibre({ technicien: 'A', technicien2: 'B' }), 'technicien3')
  assert.equal(placeLibre({ technicien: 'A', technicien2: 'B', technicien3: 'C' }), null)
})

test('droits : le lecteur et le compte sans rôle ne modifient pas un OR', () => {
  assert.equal(peutModifierOrdre('lecteur'), false)
  assert.equal(peutModifierOrdre(undefined), false)
  for (const r of ['admin', 'technicien', 'magasinier', 'preparateur', 'magasinier_preparateur']) assert.equal(peutModifierOrdre(r), true)
})

test('derniers scans : le stock actuel remplace celui relevé au scan', () => {
  const scans = [{ id: 'A', stock: 18, time: '10:00' }, { id: 'DISPARU', stock: 3 }]
  assert.deepEqual(scansAJour(scans, [{ id: 'A', stock: 18 }], () => 16.5), [{ id: 'A', stock: 16.5, time: '10:00' }, { id: 'DISPARU', stock: 3 }])
  assert.equal(scans[0].stock, 18)
})

test('3e technicien : refuse un nom pris, avance si le 2e part, compte dans la liste et la recherche', () => {
  const ordre = { technicien: 'A', technicien2: 'B', technicien3: 'C' }
  assert.match(choisirTechnicien(ordre, 'technicien3', ' a').refus, /déjà/)
  assert.match(choisirTechnicien(ordre, 'technicien', 'c').refus, /déjà/)
  assert.deepEqual(avancerTechniciens({ ...ordre, technicien2: '' }), { technicien: 'A', technicien2: 'C', technicien3: '' })
  assert.equal(avancerTechniciens(ordre), ordre)
  assert.equal(texteEquipe(ordre), 'A, B, C')
  assert.equal(equipeEnDouble({ ...ordre, technicien3: ' a ' }), true)
  assert.equal(equipeEnDouble({ technicien: '', technicien2: '', technicien3: '' }), false)
  assert.equal(filtrerOrdres([{ statut: 'ouvert', technicien3: 'Zoé' }], 'tous', 'zoé').length, 1)
})

test('ordreVerrouille : 24 h apres la cloture, pour techniciens, magasiniers et tablette', async () => {
  const { ordreVerrouille } = await import('../../src/techniciensOrdre.js')
  const t = Date.parse('2027-01-10T12:00:00Z')
  const or = (dateCloture, statut = 'termine') => ({ statut, dateCloture, dateOuverture: '2027-01-01T00:00:00Z' })
  for (const role of ['technicien', 'magasinier', 'magasinier_preparateur', 'lecteur']) {
    assert.equal(ordreVerrouille(or('2027-01-09T12:00:00Z'), role, t), true)
    assert.equal(ordreVerrouille(or('2027-01-09T12:01:00Z'), role, t), false)
    assert.equal(ordreVerrouille(or(null), role, t), true)
    assert.equal(ordreVerrouille(or(null, 'en_cours'), role, t), false)
  }
  for (const role of ['admin', 'responsable_atelier', 'responsable_materiel', 'preparateur']) assert.equal(ordreVerrouille(or(null), role, t), false)
})
