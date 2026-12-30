// Accueil Magasin : jauge, articles à commander, semaine, derniers mouvements.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { REPERE_MINIMUM, articlesACommander, derniersMouvements, jauge, totauxSemaine } from '../../src/accueilMagasin.js'

test('jauge : le minimum tombe sur le trait, bornes respectees', () => {
  assert.deepEqual(jauge(4, 4), { remplissage: REPERE_MINIMUM, niveau: 'ok' })
  assert.deepEqual(jauge(2, 4), { remplissage: REPERE_MINIMUM / 2, niveau: 'bas' })
  assert.deepEqual(jauge(0, 4), { remplissage: 3, niveau: 'rupture' })
  assert.deepEqual(jauge(-2, 4), { remplissage: 3, niveau: 'rupture' })
  assert.deepEqual(jauge(400, 4), { remplissage: 100, niveau: 'ok' })
  assert.deepEqual(jauge(5, 0), { remplissage: 100, niveau: 'ok' })
})

const P = (id, stock, min) => ({ id, name: `Nom ${id}`, fournisseur: 'F', stock, min })
const VIDE = { stockOverrides: {}, seuilsOverrides: {}, equivalences: {} }

test('a commander : sous le minimum seulement, le plus urgent d abord', () => {
  const { articles, avecMinimum } = articlesACommander([P('A', 3, 4), P('B', 0, 2), P('C', 9, 2), P('D', 0, 0), P('E', 2, 2)], VIDE)
  assert.deepEqual(articles.map(a => a.id), ['B', 'A'])
  assert.equal(avecMinimum, 4)
})

test('a commander : le stock et le minimum de la base priment sur le catalogue', () => {
  const donnees = { ...VIDE, stockOverrides: { A: 1.5, B: 5 }, seuilsOverrides: { A: { seuil_min: 6 } } }
  const { articles } = articlesACommander([P('A', 50, 0), P('B', 0, 2)], donnees)
  assert.deepEqual(articles, [{ id: 'A', nom: 'Nom A', fournisseur: 'F', stock: 1.5, minimum: 6 }])
})

test('a commander : un equivalent couvre un stock bas, jamais une rupture', () => {
  const donnees = { stockOverrides: {}, equivalences: { A: ['Z'], B: ['Z'] }, seuilsOverrides: { A: { seuil_min: 4, seuil_min_equivalence: 1 }, B: { seuil_min: 4, seuil_min_equivalence: 1 } } }
  assert.deepEqual(articlesACommander([P('A', 2, 4), P('B', 0, 4)], donnees).articles.map(a => a.id), ['B'])
})

const JEUDI = new Date(2026, 11, 24, 15, 0)
const mvt = (jour, heure, type, plus = {}) => ({ id: `${jour}-${heure}-${type}`, created_at: new Date(2026, 11, jour, heure).toISOString(), type, quantite: 10, article_id: 'A', article_name: 'Filtre', ...plus })

test('semaine : compte les mouvements du lundi au vendredi, pas les quantites', () => {
  const s = totauxSemaine([mvt(20, 23, 'entree'), mvt(21, 0, 'entree'), mvt(21, 9, 'sortie'), mvt(24, 9, 'sortie'), mvt(24, 10, 'sortie'), mvt(28, 0, 'entree')], JEUDI)
  assert.deepEqual(s.jours.map(j => [j.nom, j.entrees, j.sorties]), [['Lun', 1, 1], ['Mar', 0, 0], ['Mer', 0, 0], ['Jeu', 0, 2], ['Ven', 0, 0]])
  assert.deepEqual([s.entrees, s.sorties, s.incomplet], [1, 3, false])
})

test('semaine : le dimanche appartient a la semaine qui finit, et ne s affiche que s il a servi', () => {
  const s = totauxSemaine([mvt(27, 10, 'entree')], new Date(2026, 11, 27, 18))
  assert.deepEqual(s.jours.map(j => j.nom), ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Dim'])
  assert.equal(s.entrees, 1)
})

test('semaine : signalee incomplete quand les 500 mouvements charges tiennent dans la semaine', () => {
  const beaucoup = Array.from({ length: 500 }, (_, i) => mvt(24, 9, 'sortie', { id: i }))
  assert.equal(totauxSemaine(beaucoup, JEUDI).incomplet, true)
  assert.equal(totauxSemaine([...beaucoup, mvt(18, 9, 'sortie')], JEUDI).incomplet, false)
  assert.equal(totauxSemaine([], JEUDI).incomplet, false)
})

test('derniers mouvements : du plus recent au plus ancien, origine reelle ou vide', () => {
  const liste = [mvt(23, 8, 'sortie', { reference: 'OR 12' }), mvt(24, 9, 'entree', { num_bl: 'BL-777', reference: 'x' }), mvt(22, 8, 'sortie', { article_name: '' })]
  const vus = derniersMouvements(liste, JEUDI, 3)
  assert.deepEqual(vus.map(v => [v.quand, v.nom, v.origine, v.entree]), [['09:00', 'Filtre', 'BL-777', true], ['23/12', 'Filtre', 'OR 12', false], ['22/12', 'A', '', false]])
  assert.equal(derniersMouvements(liste, JEUDI, 2).length, 2)
})
