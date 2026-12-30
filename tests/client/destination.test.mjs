// Destination d'une sortie : logique pure de src/destination.js et src/montants.js.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  versDestination, avisDestination, filtrerDestinations, libelleMouvement, phraseSortie, estRefusDestination, estPourChantier, MOTIFS_AUTRE,
} from '../../src/destination.js'
import { formatMontant } from '../../src/montants.js'

test("versDestination : forme exacte attendue par la base", () => {
  assert.deepEqual(versDestination({ type: 'or', id: 12, libelle: 'OR-2026-0012', engin: 'Pelle' }), { type: 'or', id: 12 })
  assert.deepEqual(versDestination({ type: 'chantier', id: '3f0c1b52-7d4e-4a86-9c15-0e2b7a6d9f31', libelle: 'Lyon' }), { type: 'chantier', id: '3f0c1b52-7d4e-4a86-9c15-0e2b7a6d9f31' })
  assert.deepEqual(versDestination({ type: 'chantier', nom: '  Gare de Metz ' }), { type: 'chantier', nom: 'Gare de Metz' })
  assert.deepEqual(versDestination({ type: 'autre', texte: ' Atelier ' }), { type: 'autre', texte: 'Atelier' })
})

test("versDestination : incomplète, elle vaut null et l'avis dit ce qui manque", () => {
  const cas = [[null, /pour quoi/], [{ type: 'or' }, /ordre/], [{ type: 'chantier' }, /chantier/], [{ type: 'chantier', nom: '  ' }, /nom du chantier/], [{ type: 'autre', texte: ' ' }, /[Pp]récisez/]]
  for (const [choix, attendu] of cas) {
    assert.equal(versDestination(choix), null)
    assert.match(avisDestination(choix), attendu)
  }
  assert.equal(avisDestination({ type: 'or', id: 1 }), '')
})

test("filtrerDestinations : numéro, engin, sans accents, mots dans le désordre", () => {
  const liste = [{ id: 1, libelle: 'OR-2026-0001', engin: 'Pelle Énergie' }, { id: 2, libelle: 'OR-2026-0002', engin: 'Grue' }]
  assert.deepEqual(filtrerDestinations(liste, 'energie 0001').map(x => x.id), [1])
  assert.equal(filtrerDestinations(liste, ' ').length, 2)
  assert.equal(filtrerDestinations(liste, 'zz').length, 0)
})

test("libelleMouvement : destination, sinon ancien motif", () => {
  assert.equal(libelleMouvement({ destination_type: 'or', destination_libelle: 'OR-7', motif: 'x' }), 'OR n° OR-7')
  assert.equal(libelleMouvement({ destination_type: 'chantier', destination_libelle: 'Metz' }), 'Chantier Metz')
  assert.equal(libelleMouvement({ destination_type: 'chantier', destination_libelle: 'Chantier 4' }), 'Chantier 4')
  assert.equal(libelleMouvement({ destination_type: 'autre', destination_libelle: 'Nettoyage' }), 'Autre : Nettoyage')
  assert.equal(libelleMouvement({ motif: 'Consommation' }), 'Consommation')
  assert.equal(libelleMouvement({}), '')
})

test("phraseSortie : ce que la base a enregistré", () => {
  assert.equal(phraseSortie({ destination_type: 'or', destination_libelle: 'OR-7' }), "Ajoutée à l'OR n° OR-7")
  assert.equal(phraseSortie({ destination_type: 'chantier', destination_libelle: 'Metz' }), 'Pour : Chantier Metz')
  assert.equal(phraseSortie({}), '')
})

test("estRefusDestination : refus après lesquels la liste est relue", () => {
  for (const hint of ['ORDRE_CLOS', 'ORDRE_INTROUVABLE', 'CHANTIER_INTROUVABLE', 'CHANTIER_CLOS', 'DESTINATION_REQUISE', 'DESTINATION_TEXTE_REQUIS']) assert.ok(estRefusDestination({ hint }))
  assert.ok(!estRefusDestination({ hint: 'STOCK_INSUFFISANT' }))
})

test("formatMontant : à la française, sans espace fine (illisible dans un PDF)", () => {
  assert.equal(formatMontant(1234.5), '1\u00a0234,50\u00a0€')
  assert.equal(formatMontant('12'), '12,00\u00a0€')
  assert.equal(formatMontant(0.12345, 4), '0,1235\u00a0€')
  assert.equal(formatMontant(-1234567.891), '-1\u00a0234\u00a0567,89\u00a0€')
  assert.equal(formatMontant(null), '')
  assert.equal(formatMontant('abc'), '')
})

test('formatQuantite : milliers groupés, décimales intactes, relisible telle quelle', async () => {
  const { formatQuantite, analyserQuantite } = await import('../../src/quantites.js')
  for (const [n, attendu] of [[1234567.125, '1\u00a0234\u00a0567,125'], [999, '999'], [0.125, '0,125'], [-1500, '-1\u00a0500']]) assert.equal(formatQuantite(n), attendu)
  assert.equal(analyserQuantite(formatQuantite(12345.5)).valeur, 12345.5)
})

test('estPourChantier : destination, sinon ancien n° de chantier ; jamais les deux', () => {
  const c = { id: '3f0c1b52-7d4e-4a86-9c15-0e2b7a6d9f31', code: 'CH-1' } // UUID en ligne
  assert.ok(estPourChantier({ type: 'sortie', destination_type: 'chantier', destination_chantier_id: c.id }, c))
  assert.ok(!estPourChantier({ type: 'sortie', destination_type: 'chantier', destination_chantier_id: '3a91e7c4-52b8-4f0d-8e63-b1c7d2045a9e' }, c)) // même premier chiffre
  assert.ok(estPourChantier({ type: 'sortie', num_bdc: 'ch-1' }, c))
  assert.ok(!estPourChantier({ type: 'sortie', destination_type: 'or', num_bdc: 'CH-1' }, c))
  assert.ok(!estPourChantier({ type: 'entree', num_bdc: 'CH-1' }, c))
  assert.ok(!estPourChantier({ type: 'sortie', num_bdc: '' }, { id: '3a91e7c4-52b8-4f0d-8e63-b1c7d2045a9e', code: '' }))
})

test('motifs rapides sous « Autre » : enregistrés comme destination, montrés sans « Autre : », sans « Consommation »', () => {
  assert.deepEqual(MOTIFS_AUTRE, ['Perte / Casse', 'Correction inventaire'])
  for (const texte of MOTIFS_AUTRE) {
    assert.deepEqual(versDestination({ type: 'autre', texte }), { type: 'autre', texte })
    assert.equal(libelleMouvement({ destination_type: 'autre', destination_libelle: texte, motif: 'Consommation' }), texte)
  }
  assert.equal(libelleMouvement({ motif: 'Perte / Casse' }), 'Perte / Casse')
})
