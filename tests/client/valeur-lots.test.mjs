// Valeur du stock : lots ouverts (FIFO), une seule fonction pour tous les écrans ; aucun lot oublié à la lecture.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

let lots = [], plafond = 1000, panne = null, lectures = 0
mock.module('../../src/supabase.js', { namedExports: { supabase: { from: () => {
  let apres = 0, limite = Infinity, site
  const q = { select: () => q, eq: (c, v) => { if (c === 'site_id') site = v; return q }, gt: (c, v) => { if (c === 'id') apres = v; return q }, order: () => q, limit: n => { limite = n; return q },
    then: (ok, ko) => { lectures++; const data = lots.filter(l => l.site_id === site && l.id > apres && l.qty_restante > 0).sort((a, b) => a.id - b.id).slice(0, Math.min(limite, plafond))
      return (panne instanceof Error ? Promise.reject(panne) : Promise.resolve(panne ? { data: null, error: panne } : { data, error: null })).then(ok, ko) } }
  return q
} } } })
mock.method(console, 'error', () => {}); mock.method(console, 'warn', () => {})
const { additionnerValeurs, valoriserStock, noteValeurStock } = await import('../../src/valeurStock.js')
const { lireLotsOuverts } = await import('../../src/lotsOuverts.js')
const lot = (id, article_id, qty_restante, prix_unitaire, date_achat = '2026-01-01', plus) => ({ id, article_id, qty_restante, prix_unitaire, date_achat, site_id: 'stmf', clos: false, ...plus })
const val = (stock, prix, l) => valoriserStock([{ id: 'A', stock, prix }], l)

test('lots exacts : quantité restante × prix du lot, le prix catalogue ne compte pas', () => {
  assert.deepEqual(val(5, 99, [lot(1, 'A', 2, 10), lot(2, 'A', 3, 20)]), { total: 80, auCatalogue: 0, manquants: 0 })
})
test('lots insuffisants : le reste au prix catalogue, et signalé', () => {
  assert.deepEqual(val(5, 7, [lot(1, 'A', 2, 10)]), { total: 41, auCatalogue: 1, manquants: 0 })
  assert.deepEqual(val(5, 7, []), { total: 35, auCatalogue: 1, manquants: 0 })
})
test('lots supérieurs au stock : jamais plus que le stock, les plus récents restent', () => {
  const l = [lot(3, 'A', 2, 30, '2026-03-01'), lot(1, 'A', 4, 10, '2026-01-01'), lot(2, 'A', 4, 20, '2026-03-01')]
  assert.equal(val(3, 99, l).total, 80) // même jour : le numéro le plus grand est le plus récent
  assert.equal(val(0, 99, l).total, 0); assert.equal(val(-2, 99, l).total, 0)
})
test('sans prix : compte 0 et reste signalé ; lot sans prix au prix catalogue ; un lot à 0 € est un vrai prix', () => {
  assert.deepEqual(val(5, null, []), { total: 0, auCatalogue: 0, manquants: 1 })
  assert.deepEqual(val(5, 0, [lot(1, 'A', 2, 10)]), { total: 20, auCatalogue: 0, manquants: 1 })
  assert.deepEqual(val(2, 7, [lot(1, 'A', 2, null)]), { total: 14, auCatalogue: 1, manquants: 0 })
  assert.deepEqual(val(2, 7, [lot(1, 'A', 2, 0)]), { total: 0, auCatalogue: 0, manquants: 0 })
  assert.deepEqual(val(0, null, []), { total: 0, auCatalogue: 0, manquants: 0 })
})
test('lots clos ou vides ignorés, quantités décimales et textes de la base', () => {
  assert.deepEqual(val('0.3', 5, [lot(1, 'A', 9, 1, '2026-01-01', { clos: true }), lot(2, 'A', '0.1', '10.0000'), lot(3, 'A', '0.2', '10.0000')]), { total: 3, auCatalogue: 0, manquants: 0 })
})
test('lots non lus : aucune valeur, jamais le prix catalogue à la place', () => {
  assert.equal(valoriserStock([{ id: 'A', stock: 5, prix: 7 }], null), null)
  assert.match(noteValeurStock(null), /lots non lus/)
  assert.equal(noteValeurStock({ total: 1, auCatalogue: 0, manquants: 0 }), '')
  assert.equal(noteValeurStock({ total: 1, auCatalogue: 1, manquants: 2 }), '1 article en partie ou en entier au prix catalogue, hors 2 articles sans prix')
})
test('plusieurs sites : additionnés, et rien si un site manque', () => {
  const v = { total: 10, auCatalogue: 1, manquants: 2 }
  assert.deepEqual(additionnerValeurs([v, v]), { total: 20, auCatalogue: 2, manquants: 4 }); assert.equal(additionnerValeurs([v, null]), null)
})
test('lecture : tous les lots, même si le serveur plafonne plus bas que prévu', async () => {
  lots = Array.from({ length: 2350 }, (_, i) => lot(i + 1, `A${i}`, 1, 2)); lots.push(lot(9999, 'X', 1, 1, '2026-01-01', { site_id: 'autre' }))
  for (plafond of [1000, 300]) { const lus = await lireLotsOuverts('stmf'); assert.equal(new Set(lus.map(l => l.id)).size, 2350); assert.equal(lus.length, 2350) }
})
test('lecture en panne : null, jamais une liste incomplète', async () => {
  for (panne of [{ message: 'x' }, new TypeError('x')]) assert.equal(await lireLotsOuverts('stmf'), null)
  panne = null
})
test("aucun écran ne recalcule la valeur du stock au prix catalogue", () => {
  for (const f of ['App.jsx', 'AdminDashboard.jsx']) assert.doesNotMatch(readFileSync(new URL(`../../src/${f}`, import.meta.url), 'utf8'), /valoriser\([^\n]*(getStock\(p\)|p\.stock)[^\n]*p\.prix/)
})
