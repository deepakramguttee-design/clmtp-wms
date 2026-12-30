// Corrections d'inventaire et reprises : visibles dans l'historique, absentes des compteurs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { estEntreeComptee, estSortieComptee } from '../../src/mouvementsComptes.js'
import { totauxSemaine, derniersMouvements } from '../../src/accueilMagasin.js'

const mvt = (type, reference) => ({ type, reference, created_at: '2026-12-22T09:00:00', quantite: 1 })
const liste = [mvt('entree', 'BL-1'), mvt('entree', 'REPRISE'), mvt('sortie', null), mvt('sortie', 'INVENTAIRE'), mvt('entree', 'INVENTAIRE')]

test('INVENTAIRE et REPRISE ne sont ni des entrees ni des sorties', () => {
  assert.equal(liste.filter(estEntreeComptee).length, 1)
  assert.equal(liste.filter(estSortieComptee).length, 1)
})

test("accueil : la semaine les ignore, les derniers mouvements les montrent", () => {
  const maintenant = new Date('2026-12-23T10:00:00')
  const { entrees, sorties } = totauxSemaine(liste, maintenant)
  assert.deepEqual([entrees, sorties], [1, 1])
  assert.equal(derniersMouvements(liste, maintenant, 10).length, 5)
})
