import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rechercherArticle } from '../../src/rechercheArticle.js'

const art = (id, sku = id) => ({ id, sku, name: `Article ${id}` })
const LISTE = [art('D1.0'), art('D10'), art('28400-Z3V-003'), art('28400Z3V003'), art('00123'), art('123'), art('FIL-7788', 'ABC55'), art('ABC55-X')]
const ids = r => r.articles.map(a => a.id)

test('exact sur id ou sku, espaces de bord et casse ignores', () => {
  for (const [code, id] of [['D1.0', 'D1.0'], ['  d10\r\n', 'D10'], ['28400-z3v-003', '28400-Z3V-003'], ['28400Z3V003', '28400Z3V003'], ['abc55', 'FIL-7788']]) {
    const r = rechercherArticle(code, LISTE)
    assert.equal(r.statut, 'exact', code)
    assert.equal(r.article.id, id)
    assert.deepEqual(ids(r), [id])
  }
})

test('jamais de conversion en nombre : zeros de tete conserves', () => {
  assert.equal(rechercherArticle('00123', LISTE).article.id, '00123')
  assert.equal(rechercherArticle('123', LISTE).article.id, '123')
  assert.equal(rechercherArticle('0123', [art('123')]).statut, 'inconnu')
  assert.equal(rechercherArticle('D1.0', [art('D10')]).statut, 'inconnu')
  assert.equal(rechercherArticle('28400Z3V003', [art('28400-Z3V-003')]).statut, 'inconnu')
})

test('plusieurs articles exacts : a choisir, aucun article impose', () => {
  const r = rechercherArticle('X1', [art('X1'), art('B', 'x1'), art('X1-LONG')])
  assert.deepEqual([r.statut, r.article, ids(r)], ['choix', null, ['X1', 'B']])
})

test('meme id en double dans la liste : un seul article, le premier', () => {
  const premier = art('WD40')
  const r = rechercherArticle('WD40', [premier, { ...art('WD40'), name: 'Autre' }])
  assert.equal(r.statut, 'exact')
  assert.equal(r.article, premier)
})

test('partiel : propose sans valider, meme s il n y en a qu un', () => {
  const r = rechercherArticle('7788', LISTE)
  assert.deepEqual([r.statut, r.article, ids(r)], ['propositions', null, ['FIL-7788']])
  assert.deepEqual(ids(rechercherArticle('REF9', [art('A', 'zref99')])), ['A'])
  assert.equal(rechercherArticle('778', LISTE).statut, 'inconnu') // moins de 4 caracteres
})

test('vide, inconnu et donnees incompletes', () => {
  for (const code of ['', '   ', null, undefined]) assert.equal(rechercherArticle(code, LISTE).statut, 'vide')
  assert.deepEqual(rechercherArticle('ZZZZ', LISTE), { statut: 'inconnu', article: null, articles: [] })
  assert.equal(rechercherArticle('ZZZZ', undefined).statut, 'inconnu')
  assert.equal(rechercherArticle('SEUL', [{ id: 'SEUL' }, { id: 'B', sku: null }]).article.id, 'SEUL')
})
