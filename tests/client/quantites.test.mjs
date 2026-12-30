import { test, mock, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { analyserQuantite, analyserQuantiteOuZero, ajouterQuantite, formatQuantite, lireQuantite, quantiteDeBase, retirerQuantite, sommeQuantites, stockApres } from '../../src/quantites.js'

const appels = []
let reponses = []
mock.module('../../src/supabase.js', { namedExports: { supabase: {
  rpc: async (fonction, parametres) => { appels.push({ fonction, parametres }); const r = reponses.shift(); if (r instanceof Error) throw r; return r ?? { data: null, error: null } },
  from: table => ({
    upsert: async lignes => { appels.push({ table, lignes }); return { error: null } },
    select: () => ({ eq: async () => reponses.shift() }),
  }),
} } })
const db = await import('../../src/db.js')
beforeEach(() => { appels.length = 0; reponses = [] })
const reponse = stock => ({ data: { mouvement: { id: 1, quantite: '0.250', stock_avant: '3.000', stock_apres: stock }, stock }, error: null })

test('saisie francaise : virgule ou point, milliers separes par des espaces', () => {
  for (const [saisie, attendu] of [['279,75', 279.75], ['279.75', 279.75], ['2', 2], [' 2,000 ', 2], ['2.0', 2], ['0,125', 0.125], ['0.125', 0.125],
    ['1 234,5', 1234.5], ['1\u202f234,5', 1234.5], ['12\u00a0345\u00a0678', 12345678], ['1234.567', 1234.567], ['1,234', 1.234], ['1,5000', 1.5], [0, 0], [0.1 + 0.2, 0.3], [279.75, 279.75]]) {
    assert.deepEqual(analyserQuantite(saisie), { valeur: attendu, erreur: null }, `« ${saisie} »`)
  }
})

test('saisie ambigue ou fausse : refusee, jamais devinee ni arrondie', () => {
  for (const saisie of ['1.234,5', '1,234.5', '1.234', '999.999', '1.234.567', '1,2,3', '12 34', '1 2345', '1 234 5', '1,2345', '0.0001', '1e3', 'abc', '12kg', '', '   ',
    ',5', '5,', '.', '-1', '−1', '+1', '0x10', 'NaN', 'Infinity', NaN, Infinity, -1, 0.0005, 1.0001, 2147483647.001, '99999999999', null, undefined, true, {}, []]) {
    const { valeur, erreur } = analyserQuantite(saisie)
    assert.equal(valeur, null, `« ${String(saisie)} » → ${valeur}`)
    assert.ok(erreur)
  }
  assert.match(analyserQuantite('1.234').erreur, /1,234 ou 1234/)
  assert.match(analyserQuantite('0', { positif: true }).erreur, /supérieure à zéro/)
  assert.deepEqual([analyserQuantiteOuZero('').valeur, analyserQuantiteOuZero(null).valeur, analyserQuantiteOuZero('x').valeur], [0, 0, null])
})

test('format : virgule, sans zeros inutiles, et relisible sans changement', () => {
  assert.deepEqual([2, '2.000', 279.75, '279.750', 0, 0.1 + 0.2, 1234.5, null, undefined, 'x'].map(formatQuantite), ['2', '2', '279,75', '279,75', '0', '0,3', '1\u00a0234,5', '', '', ''])
  for (let m = 1; m < 5_000_000; m = m * 3 + 7) assert.equal(lireQuantite(formatQuantite(m / 1000)), m / 1000)
  assert.equal(quantiteDeBase('2.000'), 2)
})

test('calculs exacts a 3 decimales', () => {
  assert.deepEqual([ajouterQuantite(0.1, 0.2), retirerQuantite(0.3, 0.1), retirerQuantite(1, 0.999), sommeQuantites(Array(1000).fill(0.1)), stockApres('sortie', 279.75, '0,25'), stockApres('entree', 0.1, '0,2')],
    [0.3, 0.2, 0.001, 100, 279.5, 0.3])
})

test('import : 279,75 reste 279,75 ; une quantite douteuse refuse tout, sans ecriture', async () => {
  const article = (id, stock, min) => ({ id, name: id, stock, min })
  assert.equal(await db.importCatalogue('s', [article('A', '279,75', '2,5'), article('B', 279.75, ''), article('C', 3, 1)]), true)
  assert.deepEqual(appels[0].lignes.map(l => [l.stock, l.stock_min]), [[279.75, 2.5], [279.75, 0], [3, 1]])
  appels.length = 0
  const journal = mock.method(console, 'error', () => {})
  assert.equal(await db.importCatalogue('s', [article('A', 1, 0), article('B', '1.234', 0), article('C', 2, 1.0005)]), false)
  assert.equal(appels.length, 0)
  assert.match(journal.mock.calls[0].arguments[0], /2 quantité\(s\).*B : stock ambigu.*C : minimum 3 décimales/)
  journal.mock.restore()
})

test('double envoi : 2, « 2.0 » puis « 2,000 » apres une coupure reprennent la meme cle ; 2,001 en prend une autre', async () => {
  const journal = mock.method(console, 'error', () => {}), avis = mock.method(console, 'warn', () => {})
  for (const quantite of [2, '2.0', '2,000', '2,001']) {
    reponses = [new Error('coupure')]
    await assert.rejects(db.appliquerMouvement('s', { type: 'entree', articleId: 'A', quantite }))
  }
  journal.mock.restore(); avis.mock.restore()
  const cles = appels.map(a => a.parametres.p_cle)
  assert.deepEqual([appels[1].parametres.p_quantite, appels[2].parametres.p_quantite], [2, 2])
  assert.ok(cles[0] && cles[0] === cles[1] && cles[1] === cles[2] && cles[2] !== cles[3])
})

test('reponse du serveur en nombre ou en texte : des nombres pour l\'ecran ; 4 decimales refusees avant l\'envoi', async () => {
  for (const stock of [2.75, '2.750']) {
    reponses = [reponse(stock)]
    const r = await db.appliquerMouvement('s', { type: 'sortie', destination: { type: 'autre', texte: 'Essai' }, articleId: 'T', quantite: 0.25 })
    assert.deepEqual([r.stock, r.mouvement.quantite, r.mouvement.stock_avant, r.mouvement.stock_apres], [2.75, 0.25, 3, 2.75])
  }
  appels.length = 0
  await assert.rejects(db.appliquerMouvement('s', { type: 'sortie', destination: { type: 'autre', texte: 'Essai' }, articleId: 'T', quantite: 0.2505 }), e => e.hint === 'PARAMETRE_INVALIDE' && /3 décimales/.test(e.message))
  assert.equal(appels.length, 0)
})

test('import : prix francais lu, prix illisible ou liste vide refuses sans ecriture', async () => {
  const journal = mock.method(console, 'error', () => {})
  const article = prix => ({ id: 'A', name: 'A', stock: 1, min: 0, prix })
  appels.length = 0
  assert.equal(await db.importCatalogue('s', [article('1 234,50'), article(null)]), true)
  assert.deepEqual(appels[0].lignes.map(l => l.prix_ht), [1234.5, null])
  appels.length = 0
  assert.equal(await db.importCatalogue('s', [article('NC')]), false)
  assert.equal(await db.importCatalogue('s', []), false)
  assert.equal(appels.length, 0)
  journal.mock.restore()
})

test('seuil : -1 accepte pour un achat unique, tout autre negatif refuse', async () => {
  const { analyserSeuil, SEUIL_ACHAT_UNIQUE } = await import('../../src/quantites.js')
  for (const saisie of ['-1', ' -1 ', '- 1', -1]) assert.equal(analyserSeuil(saisie).valeur, SEUIL_ACHAT_UNIQUE)
  for (const saisie of ['-2', '-1,5', 'abc']) assert.ok(analyserSeuil(saisie).erreur, saisie)
  assert.equal(analyserSeuil('').valeur, 0)
  assert.equal(analyserSeuil('2,5').valeur, 2.5)
})
