import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { lirePrix } from '../../src/prix.js'
import { ouvrirClasseur } from '../../src/feuilleExcel.js'
import { analyserCatalogue, classeurModele, MODELE_CATALOGUE } from '../../src/importCatalogue.js'
import { analyserPrixFournisseurs } from '../../src/importPrixFournisseurs.js'

const feuille = lignes => XLSX.utils.aoa_to_sheet(lignes)
const analyser = lignes => analyserCatalogue(XLSX, feuille(lignes))
const relire = octets => { const c = ouvrirClasseur(XLSX, octets); return c.Sheets[c.SheetNames[0]] }
const csv = octets => analyserCatalogue(XLSX, relire(octets))

test('prix : nombres et textes français ou anglais', () => {
  for (const [saisie, attendu] of [
    [12.5, 12.5], [1.234, 1.234], [0, 0], ['12,50', 12.5], ['12.50', 12.5], ['1 234,50', 1234.5], ['1\u202f234,50 €', 1234.5],
    ['1\u00a0234', 1234], ['€12.5', 12.5], ['12 EUR', 12], ['1.234,50', 1234.5], ['1,234.50', 1234.5], ['1.234.567', 1234567],
    ['1,234', 1.234], ['0.125', 0.125], ['1234.567', 1234.567],
  ]) assert.deepEqual(lirePrix(saisie), { valeur: attendu, erreur: null }, String(saisie))
})

test('prix : case vide = pas de prix', () => {
  for (const v of [null, undefined, '', '  ']) assert.deepEqual(lirePrix(v), { valeur: null, erreur: null })
})

test('prix : illisible, négatif ou ambigu = erreur, jamais 0', () => {
  for (const v of ['abc', '12 50', '1,2,3', '12,', '€', '12 €/m', 'NC', '1e3', NaN, Infinity, true, -1, '-5', '\u22125,2', '1.234', '12.500 €']) {
    const r = lirePrix(v)
    assert.equal(r.valeur, null, String(v)); assert.ok(r.erreur, String(v))
  }
  assert.match(lirePrix('1.234').erreur, /1,234 ou 1234/)
  assert.match(lirePrix('-5').erreur, /négatif/)
})

test('le modèle téléchargé est relu en entier par l import', () => {
  const r = analyserCatalogue(XLSX, relire(XLSX.write(classeurModele(XLSX), { type: 'array', bookType: 'xlsx' })))
  assert.equal(r.valide, true)
  assert.deepEqual([r.ignorees, r.absentes], [[], []])
  assert.equal(r.articles.length, MODELE_CATALOGUE.length - 1)
  assert.deepEqual(r.articles[0], { id: 'FIL-001', name: 'Filtre à air', sku: 'FIL-001', category: 'Filtration', fournisseur: 'MANN', stock: 10, min: 2, location: 'A1-01', prix: 15.5, unit: 'pcs' })
})

test('en-têtes : casse, accents, espaces et anciennes variantes', () => {
  for (const entetes of [['SKU', 'Nom', 'Stock', 'Prix'], [' référence ', 'DESIGNATION', 'QTÉ', 'prix_unitaire'], ['REF', 'Article', 'Quantité', 'PRIX  HT']]) {
    const r = analyser([entetes, ['A1', 'Vis', '2,5', '1 234,50']])
    assert.equal(r.valide, true, entetes.join())
    assert.deepEqual([r.articles[0].stock, r.articles[0].prix], [2.5, 1234.5])
  }
})

test('codes gardés en texte, zéros de tête compris', () => {
  const f = feuille([['SKU', 'Nom', 'Stock'], ['00123', 'Vis', 1], [45, 'Écrou', 1], [3165140123456, 'EAN', 1]])
  f.A3.z = '00000'
  const r = analyserCatalogue(XLSX, relire(XLSX.write({ SheetNames: ['F'], Sheets: { F: f } }, { type: 'array', bookType: 'xlsx' })))
  assert.deepEqual(r.articles.map(a => a.id), ['00123', '00045', '3165140123456'])
})

test('CSV français : virgule décimale, zéros de tête, UTF-8 et Windows', () => {
  const texte = 'SKU;Désignation;Stock;Prix HT\n00123;Écrou;3;12,50\n'
  for (const octets of [Buffer.from(texte, 'utf8'), Buffer.from(texte, 'latin1')]) {
    const [a] = csv(octets).articles
    assert.deepEqual([a.id, a.name, a.stock, a.prix], ['00123', 'Écrou', 3, 12.5])
  }
})

test('erreurs avec le vrai numéro de ligne Excel, lignes vides comprises', () => {
  const r = analyser([['SKU', 'Nom', 'Stock', 'Prix'], ['A', 'Vis', 1, 'NC'], [], ['', 'Sans code', 1, 1], ['B', '', 1, 1], ['C', 'Clou', -2, 1]])
  assert.equal(r.valide, false)
  assert.deepEqual(r.erreurs.map(e => e.ligne), [2, 4, 5, 6])
  assert.match(r.erreurs[0].message, /NC/)
})

test('cellule #N/A : erreur, pas une valeur', () => {
  const f = feuille([['SKU', 'Nom', 'Stock'], ['A', 'Vis', 1]])
  f.C2 = { t: 'e', v: 42, w: '#N/A' }
  assert.equal(analyserCatalogue(XLSX, f).erreurs[0].ligne, 2)
})

test('doublons : bloquants, listés avec leurs deux noms et leurs lignes', () => {
  const r = analyser([['SKU', 'Nom', 'Stock'], ['a1', 'Vis', 1], ['B', 'Clou', 1], ['A1', 'Écrou', 1]])
  assert.equal(r.valide, false)
  assert.deepEqual(r.doublons, [{ code: 'a1', lignes: [{ ligne: 2, code: 'a1', nom: 'Vis' }, { ligne: 4, code: 'A1', nom: 'Écrou' }] }])
})

test('colonne obligatoire manquante, colonne répétée, fichier vide : jamais un succès', () => {
  assert.match(analyser([['SKU', 'Nom'], ['A', 'Vis']]).erreurs[0].message, /Stock/)
  assert.match(analyser([['SKU', 'Nom', 'Stock', 'stock'], ['A', 'Vis', 1, 2]]).erreurs[0].message, /plusieurs fois/)
  for (const vide of [[], [['SKU', 'Nom', 'Stock']]]) {
    const r = analyser(vide)
    assert.equal(r.valide, false); assert.ok(r.erreurs.length)
  }
})

test('cases vides comptées : stock à 0, prix absent', () => {
  const r = analyser([['SKU', 'Nom', 'Stock', 'Prix'], ['A', 'Vis', '', '']])
  assert.deepEqual([r.valide, r.sansStock, r.sansPrix, r.articles[0].prix], [true, 1, 1, null])
})

test('prix fournisseurs : tout est lu, ou chaque ligne fautive est nommée', () => {
  const produits = [{ id: '00123', name: 'Vis' }]
  const lire = lignes => analyserPrixFournisseurs(XLSX, feuille([['SKU', 'Fournisseur', 'Prix HT', 'Qté min'], ...lignes]), produits)
  const bon = lire([['00123', 'KRAMP', '1 234,50', '']])
  assert.deepEqual([bon.erreurs, bon.prix[0].prixHT, bon.prix[0].quantiteMin], [[], 1234.5, 1])
  const faux = lire([['X', 'KRAMP', 1, 1], ['00123', '', 1, 1], ['00123', 'KRAMP', 'NC', 1], ['00123', 'KRAMP', 1, 'x']])
  assert.deepEqual(faux.erreurs.map(e => e.slice(0, 7)), ['ligne 2', 'ligne 3', 'ligne 4', 'ligne 5'])
  assert.ok(lire([]).erreurs.length)
})
