// Prix inconnu : jamais 0 ni NaN, et les totaux disent ce qui manque.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatPrix, noteSansPrix, prixArticle, prixLot, valoriser } from '../../src/valeurStock.js'
import { coutMouvement, dateLot, estimerFifo, formatTotal, valeurPieces } from '../../src/valeurStock.js'

test('formatPrix : « Sans prix » si inconnu, 0 écrit reste 0', () => {
  for (const v of [null, undefined, '', 'abc', NaN]) assert.equal(formatPrix(v), 'Sans prix')
  assert.equal(formatPrix('2.5', 4), '2,5000 €')
  assert.equal(formatPrix(0), '0,00 €')
})
test('prix de catalogue : 0 veut dire sans prix ; prix de lot : 0 est un prix', () => {
  assert.deepEqual([prixArticle(0), prixArticle(null), prixArticle('3.5')], [null, null, 3.5])
  assert.deepEqual([prixLot(0), prixLot(null), prixLot('3.5')], [0, null, 3.5])
})
test('valoriser : total des prix connus, nombre et quantité manquants', () => {
  assert.deepEqual(valoriser([[2, 5], [3, null], [0, null], [1, 0]]), { total: 10, manquants: 1, quantiteConnue: 3 })
  assert.equal(noteSansPrix(0), '')
  assert.equal(noteSansPrix(1), 'hors 1 article sans prix')
  assert.equal(noteSansPrix(2, 'lot'), 'hors 2 lots sans prix')
})
test('estimerFifo : un lot sans prix rend le coût inconnu', () => {
  const lots = [{ qty_restante: 2, prix_unitaire: 5 }, { qty_restante: 4, prix_unitaire: null }]
  assert.equal(estimerFifo(lots, 2).totalCout, 10)
  const e = estimerFifo(lots, 7)
  assert.deepEqual([e.totalCout, e.qtyManquante, e.detail.map(d => d.prix)], [null, 1, [5, null]])
})
test('valeurPieces et coutMouvement : ce qui est sans prix est compté, pas mis à 0', () => {
  const v = valeurPieces([{ qte: 2, prix: 10 }, { qte: 1, prix: 0 }, { qte: 3, prix: null }, { prix: 4 }])
  assert.deepEqual([v.total, v.manquants], [24, 2])
  assert.equal(formatTotal(v, 'pièce'), '24,00 € (hors 2 pièces sans prix)')
  assert.equal(formatTotal(valeurPieces([{ qte: 1, prix: null }]), 'pièce'), 'Sans prix')
  assert.equal(formatTotal(valeurPieces([]), 'pièce'), '0,00 €')
  assert.deepEqual([{ cout_fifo: '12.5' }, { cout_fifo: null, prix_unitaire: 3, quantite: 2 }, { cout_fifo: null, quantite: 2 }].map(coutMouvement), [12.5, 6, null])
})
test('dateLot : la date technique d\'un lot sans date n\'est jamais montrée', () => {
  assert.equal(dateLot({ date_achat: '2026-07-08', date_inconnue: true }), 'Date inconnue')
  assert.equal(dateLot({ date_achat: null }), 'Date inconnue')
  assert.equal(dateLot({ date_achat: '2026-07-08', date_inconnue: false }), '08/07/2026')
  assert.equal(estimerFifo([{ qty_restante: 1, prix_unitaire: 2, date_achat: '2026-07-08', date_inconnue: true }], 1).detail[0].date, 'Date inconnue')
})
