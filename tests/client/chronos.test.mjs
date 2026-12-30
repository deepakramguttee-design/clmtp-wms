// Chronomètres d'OR : dates, durées, personne à pointer, appels à la base (client simulé).
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { dateDuTemps, dureeAffichee, heuresTotales, homonymes, peutPointerAutrui, personneDuPremierDepart, secondesChrono } from '../../src/chronos.js'
import { nomsTechniciens } from '../../src/techniciensOrdre.js'

let reponse; const appels = []
mock.module('../../src/supabase.js', { namedExports: { supabase: { rpc: async (f, p) => { appels.push([f, p]); return reponse } } } })
const memoire = {}
globalThis.localStorage = { getItem: c => memoire[c] ?? null, setItem: (c, v) => { memoire[c] = v } }
const db = await import('../../src/db.js')

test('date : départ du chrono, sinon date saisie, sinon création', () => {
  assert.equal(dateDuTemps({ started_at: '2026-12-22T09:05:00', date: '2026-12-01' }), '22/12/2026 09:05')
  assert.equal(dateDuTemps({ started_at: null, date: '2026-12-01' }), '01/12/2026')
  assert.equal(dateDuTemps({ created_at: '2026-12-03T10:00:00' }), '03/12/2026')
  assert.equal(dateDuTemps({}), '—')
})

test('durée ouvrée : pause de midi exclue, départ vide sans calcul', () => {
  assert.equal(secondesChrono({ demarre_le: '2026-12-22T11:00:00' }, new Date('2026-12-22T14:00:00')), 7200)
  assert.equal(secondesChrono({ demarre_le: null }, new Date()), 0)
  assert.equal(dureeAffichee(3725), '01:02:05')
  assert.equal(heuresTotales([{ statut: 'pause', duree_heures: '1.5' }, { statut: 'en_cours', duree_heures: null }], [3600, 1800]), 3)
})

test('seuls magasinier et admin pointent pour un autre', () => {
  assert.deepEqual(['admin', 'magasinier', 'technicien', 'lecteur', undefined].map(peutPointerAutrui), [true, true, false, false, false])
})

test("passage En cours : le technicien pour lui, le magasinier pour le technicien de l'OR s'il est sans ambiguïté", () => {
  const personnes = [{ id: 1, nom: 'Ana Essai' }, { id: 2, nom: 'Bob Essai', homonyme: true }, { id: 3, nom: 'Bob Essai', homonyme: true }]
  assert.deepEqual(personneDuPremierDepart('technicien', { technicien: 'Bob Essai' }, personnes), { id: null })
  assert.deepEqual(personneDuPremierDepart('magasinier', { technicien: ' ana  ESSAI' }, personnes), { id: 1 })
  assert.ok(personneDuPremierDepart('magasinier', { technicien: 'Bob Essai' }, personnes).refus)
  assert.ok(personneDuPremierDepart('admin', { technicien: 'Ancien' }, personnes).refus)
  assert.equal(personneDuPremierDepart('lecteur', {}, personnes), null)
})

test('noms de lister_personnes, anciens noms gardés, homonymes signalés', () => {
  const personnes = [{ id: 2, nom: 'Bob Essai', homonyme: true }, { id: 3, nom: 'BOB essai', homonyme: true }, { id: 1, nom: 'Ana Essai', homonyme: false }]
  assert.deepEqual(nomsTechniciens(personnes, [{ technicien: 'Ancien Nom' }]), ['Ana Essai', 'Ancien Nom', 'Bob Essai'])
  const doubles = homonymes(personnes)
  assert.ok(doubles('bob  essai')); assert.ok(!doubles('Ana Essai'))
})

test('coupure : la même clé repart, puis elle est libérée', async () => {
  reponse = { error: { message: 'Failed to fetch', code: '' } }
  await assert.rejects(db.demarrerChrono(6, 2), e => e.resultatInconnu === true)
  reponse = { data: { chrono: { id: 9 }, deja_en_cours: false } }
  const { resultat, reprise } = await db.demarrerChrono(6, 2)
  assert.equal(resultat.chrono.id, 9); assert.equal(reprise, true)
  assert.equal(appels[0][1].p_cle, appels[1][1].p_cle)
  await db.demarrerChrono(6, 2)
  assert.notEqual(appels[1][1].p_cle, appels[2][1].p_cle)
  assert.deepEqual([appels[0][0], appels[0][1].p_ordre_id, appels[0][1].p_personne_id], ['demarrer_chrono', 6, 2])
})

test('refus et réponse vide : une erreur, jamais un succès', async () => {
  reponse = { error: { message: 'Ce chronomètre est déjà arrêté', code: 'WMS08', hint: 'CHRONO_DEJA_ARRETE' } }
  await assert.rejects(db.arreterChrono(9), { message: 'Ce chronomètre est déjà arrêté' })
  reponse = { data: null }
  await assert.rejects(db.arreterChrono(10))
  await assert.rejects(db.chronosOrdre(6))
  await assert.rejects(db.listerPersonnes('stmf'))
})
