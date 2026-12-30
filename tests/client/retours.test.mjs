// « Rendre une pièce » : logique de src/retours.js, et place des retours dans les compteurs et l'historique.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { avisRetour, destinationRendue, estRefusRetour, filtrerSorties, lireSortiesRendables, sensMouvement, texteRetour } from '../../src/retours.js'
import { estEntreeComptee, estSortieComptee } from '../../src/mouvementsComptes.js'
import { derniersMouvements, totauxSemaine } from '../../src/accueilMagasin.js'

const ligne = (id, article_id, plus = {}) => ({ mouvement_id: id, date: '2026-12-26T09:00:00Z', article_id, article_nom: `Article ${article_id}`,
  quantite_sortie: '3.000', quantite_rendable: '2.500', destination: 'OR n° OR-2026-0003', nom: 'Compte Essai', ...plus })
const RETOUR = { id: 9, type: 'entree', reference: 'RETOUR', retour_de: 5, article_name: 'Filtre', quantite: 1, created_at: '2026-12-22T09:00:00' }

test('lireSortiesRendables : quantités en nombres, lignes épuisées absentes, réponse illisible = null', () => {
  const [l] = lireSortiesRendables([ligne(1, 'A1'), ligne(2, 'A2', { quantite_rendable: 0 })])
  assert.deepEqual([l.quantite_sortie, l.quantite_rendable], [3, 2.5])
  assert.equal(lireSortiesRendables([ligne(1, 'A1'), ligne(2, 'A2', { quantite_rendable: 0 })]).length, 1)
  for (const illisible of [null, {}, [{}], [ligne(null, 'A1')], [ligne(1, 'A1', { quantite_rendable: 'x' })]]) assert.equal(lireSortiesRendables(illisible), null)
})

test("filtrerSorties : article scanné, puis recherche sans accents sur l'article, la destination et le nom", () => {
  const liste = [ligne(1, 'A1'), ligne(2, 'A2', { destination: 'Chantier Évry' }), ligne(3, 'A1', { nom: 'Bruno Exemple' })]
  assert.deepEqual(filtrerSorties(liste, { articleId: 'A1' }).map(l => l.mouvement_id), [1, 3])
  assert.deepEqual(filtrerSorties(liste, { recherche: 'evry' }).map(l => l.mouvement_id), [2])
  assert.deepEqual(filtrerSorties(liste, { articleId: 'A1', recherche: 'bruno' }).map(l => l.mouvement_id), [3])
  assert.equal(filtrerSorties(liste, {}).length, 3)
})

test('avisRetour : vide, illisible, nulle ou trop grande', () => {
  assert.equal(avisRetour('2,5', 2.5), '')
  assert.match(avisRetour('', 2), /quantité/i)
  assert.match(avisRetour('0', 2), /quantité/i)
  assert.match(avisRetour('abc', 2), /quantité/i)
  assert.match(avisRetour('2,501', 2.5), /2,5/)
})

test('destinationRendue et texteRetour : ce qui est montré avant de confirmer', () => {
  assert.equal(destinationRendue(ligne(1, 'A1')), 'OR n° OR-2026-0003')
  assert.equal(destinationRendue(ligne(1, 'A1', { destination: null })), 'Destination non notée')
  assert.equal(texteRetour(ligne(1, 'A1'), 1.5), 'Retour de 1,5 × Article A1 (A1)')
})

test("sensMouvement : un retour n'est pas une entrée", () => {
  assert.equal(sensMouvement(RETOUR), 'retour')
  assert.equal(sensMouvement({ type: 'entree', reference: 'BL 4' }), 'entree')
  assert.equal(sensMouvement({ type: 'entree', reference: '', motif: 'Retour client' }), 'entree')
  assert.equal(sensMouvement({ type: 'sortie', reference: 'RETOUR' }), 'sortie')
})

test("compteurs : un retour n'est ni une entrée ni une sortie, mais reste dans l'historique", () => {
  assert.ok(!estEntreeComptee(RETOUR)); assert.ok(!estSortieComptee(RETOUR))
  const maintenant = new Date('2026-12-23T10:00:00')
  assert.deepEqual([totauxSemaine([RETOUR], maintenant).entrees, totauxSemaine([RETOUR], maintenant).sorties], [0, 0])
  const [vu] = derniersMouvements([RETOUR], maintenant, 5)
  assert.match(vu.origine, /^Retour/); assert.equal(vu.entree, true)
})

test('estRefusRetour : refus après lesquels la liste est relue', () => {
  for (const hint of ['RETOUR_TROP_GRAND', 'SORTIE_INTROUVABLE', 'ORDRE_CLOS', 'RETOUR_TROP_ANCIEN']) assert.ok(estRefusRetour({ hint }))
  assert.ok(!estRefusRetour({ hint: 'ROLE_INTERDIT' })); assert.ok(!estRefusRetour(null))
})

test('mouvementsNets : le retour se déduit de sa sortie, quantité et coût', async () => {
  const { mouvementsNets } = await import('../../src/retours.js')
  const sortie = (id, plus) => ({ id, type: 'sortie', quantite: 3, cout_fifo: '30.00', ...plus })
  const retour = (de, quantite, cout_fifo) => ({ id: 90 + de, type: 'entree', reference: 'RETOUR', retour_de: de, quantite, cout_fifo })
  const liste = [retour(1, 1, '10.00'), retour(2, 3, '30.00'), sortie(1), sortie(2), sortie(3), sortie(4, { cout_fifo: null }), retour(4, 1, null)]
  const avant = structuredClone(liste)
  const nettes = mouvementsNets(liste).filter(m => m.type === 'sortie')
  assert.deepEqual(nettes.map(m => [m.id, m.quantite, m.cout_fifo]), [[1, 2, 20], [3, 3, '30.00'], [4, 2, null]])
  assert.deepEqual(liste, avant)
})

const le = jour => `2026-12-${jour}T10:00:00`
const S = (id, jour, plus) => ({ id, type: 'sortie', quantite: 3, cout_fifo: 30, reference: '', created_at: le(jour), ...plus })
const R = (id, de, jour, quantite) => ({ id, type: 'entree', reference: 'RETOUR', retour_de: de, quantite, cout_fifo: quantite * 10, created_at: le(jour) })

test('un retour se reconnaît à retour_de : une ancienne entrée « RETOUR » saisie à la main reste une entrée', () => {
  const ancienne = { type: 'entree', reference: 'RETOUR', retour_de: null }
  assert.equal(sensMouvement(ancienne), 'entree')
  assert.ok(estEntreeComptee(ancienne))
})

test('semaine : sortie toute rendue non comptée, à la date de la sortie ; rendue en partie, comptée ; jamais une entrée', () => {
  const jeudi = new Date('2026-12-24T18:00:00')
  const semaine = totauxSemaine([S(1, 21), S(2, 22), R(3, 1, 23, 3), R(4, 2, 23, 1)], jeudi)
  assert.deepEqual(semaine.jours.map(j => [j.entrees, j.sorties]), [[0, 0], [0, 1], [0, 0], [0, 0], [0, 0]])
})

test('chantier : valeur nette ; un retour dont la sortie n\'est pas chargée ne change rien', async () => {
  const { mouvementsNets } = await import('../../src/retours.js')
  const { valeurMouvements } = await import('../../src/valeurStock.js')
  const { estPourChantier } = await import('../../src/destination.js')
  const c = { id: '3f0c1b52-7d4e-4a86-9c15-0e2b7a6d9f31', code: 'CH-1' }, pour = { destination_type: 'chantier', destination_chantier_id: '3f0c1b52-7d4e-4a86-9c15-0e2b7a6d9f31' }
  const nets = mouvementsNets([S(1, 21, pour), S(2, 22, pour), R(3, 1, 23, 1), R(4, 2, 23, 3), R(5, 999, 23, 3)]).filter(m => estPourChantier(m, c))
  assert.equal(valeurMouvements(nets).total, 20)
})

test('lot refait par un retour : jamais nommé « acheté »', async () => {
  const { estLotRendu } = await import('../../src/retours.js')
  assert.ok(estLotRendu({ reference_bon: 'RETOUR', notes: 'Pièce rendue (sortie n° 5)' }))
  assert.ok(!estLotRendu({ reference_bon: 'RETOUR', notes: '' }))
  assert.ok(!estLotRendu({ reference_bon: 'BC-1', notes: null }))
})
