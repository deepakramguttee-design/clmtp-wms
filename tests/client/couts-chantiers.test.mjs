import { test, mock } from 'node:test'
import assert from 'node:assert/strict'

let reponse
const appels = []
mock.module('../../src/supabase.js', { namedExports: { supabase: { rpc: async (f, p) => { appels.push([f, p]); if (reponse instanceof Error) throw reponse; return reponse } } } })
mock.method(console, 'error', () => {})
const { coutsCharges, chantierDe, partBudget, lireCoutsChantiers, repartirCouts, texteCout } = await import('../../src/coutsChantiers.js')
// En ligne, chantiers.id est un UUID. Même premier chiffre exprès : un id lu comme un nombre les confondrait.
const METZ = '3f0c1b52-7d4e-4a86-9c15-0e2b7a6d9f31', EVRY = '3a91e7c4-52b8-4f0d-8e63-b1c7d2045a9e', AUTRE = '3e10d6a7-0b3f-4c92-a5d8-6f7e81920b4c'
const CHANTIERS = [{ id: METZ, code: 'CH-1', nom: 'Gare de Metz' }, { id: EVRY, code: 'CH-2', nom: 'Évry' }]
const LIGNES = [{ chantier_id: METZ, nom: 'Gare de Metz', quantite: 12.5, cout: '120.50', sorties_sans_prix: 2 }, { chantier_id: null, nom: 'Dépôt Nord', quantite: 1, cout: null, sorties_sans_prix: 1 }]

test('base à jour : total complet, chantiers saisis à la main à part', async () => {
  reponse = { data: LIGNES, error: null }
  const r = await lireCoutsChantiers('stmf')
  assert.deepEqual(appels.at(-1), ['couts_chantiers', { p_site: 'stmf' }]); assert.equal(r.complet, true)
  const { parId, horsListe } = repartirCouts(r.couts, CHANTIERS)
  assert.deepEqual(parId.get(METZ), { chantierId: METZ, nom: 'Gare de Metz', quantite: 12.5, cout: 120.5, sansPrix: 2 })
  assert.equal(parId.get(EVRY), undefined)
  assert.deepEqual(horsListe.map(c => c.nom), ['Dépôt Nord'])
})

test('fonction absente, panne ou réponse illisible : jamais donné pour complet, la raison est dite', async () => {
  for (const [r, raison] of [[{ data: null, error: { code: 'PGRST202' } }, /pas encore à jour/], [{ data: null, error: { code: '', message: 'x' } }, /réseau/], [new TypeError('x'), /réseau/], [{ data: {}, error: null }, /réseau/], [{ data: [{ nom: 'X' }], error: null }, /réseau/]]) {
    reponse = r
    const lu = await lireCoutsChantiers('stmf')
    assert.equal(lu.complet, false); assert.equal(lu.couts, null); assert.match(lu.raison, raison)
  }
})

test('repli sur les mouvements chargés : retours déduits, même forme', () => {
  const s = (id, quantite, cout_fifo) => ({ id, type: 'sortie', quantite, cout_fifo, destination_type: 'chantier', destination_chantier_id: METZ })
  const couts = coutsCharges([s(1, 3, 30), s(2, 1, null), { id: 9, type: 'entree', retour_de: 1, quantite: 1, cout_fifo: 10 }], CHANTIERS)
  assert.deepEqual(couts, [{ chantierId: METZ, nom: 'Gare de Metz', quantite: 3, cout: 20, sansPrix: 1 }])
})

test('texte du coût : les sorties sans prix sont dites', () => {
  assert.match(texteCout({ cout: 120.5, sansPrix: 2 }), /^120[.,]50.*hors 2 sorties sans prix/)
  assert.match(texteCout({ cout: null, sansPrix: 1 }), /^Sans prix \(1 sortie\)$/)
  assert.ok(!/hors/.test(texteCout({ cout: 5, sansPrix: 0 })))
})

test('chantier écrit à la main : rattaché à un nom unique de la liste, sinon à part', () => {
  const s = (libelle, plus) => ({ id: 1, type: 'sortie', quantite: 1, cout_fifo: 5, destination_type: 'chantier', destination_libelle: libelle, ...plus })
  assert.equal(chantierDe(s(' EVRY '), CHANTIERS).id, EVRY)
  assert.equal(chantierDe(s('Évry'), [...CHANTIERS, { id: AUTRE, nom: 'evry' }]), null)
  assert.equal(chantierDe(s('Évry', { destination_chantier_id: AUTRE }), CHANTIERS), null) // chantier supprimé
  assert.equal(chantierDe({ type: 'sortie', num_bdc: 'ch-1' }, CHANTIERS).id, METZ)
  assert.deepEqual(coutsCharges([s('Dépôt'), s('DEPOT', { id: 2 })], CHANTIERS), [{ chantierId: null, nom: 'Dépôt', quantite: 2, cout: 10, sansPrix: 0 }])
})

test('part du budget : jamais sur un total partiel, « au moins » si des prix manquent', () => {
  assert.equal(partBudget({ cout: 50, sansPrix: 0 }, 100, false), null)
  assert.equal(partBudget({ cout: 50, sansPrix: 0 }, 100, true).texte, '50 % du budget')
  assert.equal(partBudget({ cout: 130, sansPrix: 1 }, 100, true).texte, 'Au moins 130 % du budget')
  assert.equal(partBudget(undefined, 100, true), null)
})

test('id UUID : gardé tel quel, et deux chantiers au même premier chiffre ne se mélangent pas', async () => {
  const ligne = (chantier_id, cout) => ({ chantier_id, nom: 'x', quantite: 1, cout, sorties_sans_prix: 0 })
  reponse = { data: [ligne(METZ, 10), ligne(EVRY, 20), ligne(AUTRE, 30)], error: null }
  const { parId, horsListe } = repartirCouts((await lireCoutsChantiers('stmf')).couts, CHANTIERS)
  assert.deepEqual([parId.get(METZ).cout, parId.get(EVRY).cout, horsListe.map(c => c.chantierId)], [10, 20, [AUTRE]])
  const sortie = (id, chantier) => ({ id, type: 'sortie', quantite: 1, cout_fifo: id, destination_type: 'chantier', destination_chantier_id: chantier })
  assert.deepEqual(coutsCharges([sortie(1, METZ), sortie(2, EVRY)], CHANTIERS).map(c => [c.chantierId, c.cout]), [[METZ, 1], [EVRY, 2]])
})
