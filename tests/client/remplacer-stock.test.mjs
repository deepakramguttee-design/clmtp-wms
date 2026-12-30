import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { analyserCatalogue } from '../../src/importCatalogue.js'
import { ALL_PRODUCTS } from '../../src/products.js'
import { nomConfirme, preparerDepart, preparerLignes, resumerApercu, signalerRisques } from '../../src/remplacerStock.js'

const analyser = lignes => analyserCatalogue(XLSX, XLSX.utils.aoa_to_sheet(lignes))
const COMPLET = [['SKU', 'Nom', 'Stock', 'Minimum', 'Prix HT'], ['A1', 'Filtre', 10, 2, 15.5], ['00123', 'Joint', '2,5', '', '']]

test('lignes : refuse un résultat absent, vide ou non valide', () => {
  assert.throws(() => preparerLignes(null), /Aucun fichier/)
  assert.throws(() => preparerLignes(analyser([['SKU', 'Nom', 'Stock']])), /pas valide/)
  assert.throws(() => preparerLignes(analyser([['SKU', 'Nom', 'Stock'], ['A', 'x', 1], ['a ', 'y', 2]])), /pas valide/)
  assert.throws(() => preparerLignes(analyser([['SKU', 'Nom', 'Stock'], ['A', 'x', -1]])), /pas valide/)
  assert.throws(() => preparerLignes({ valide: true, articles: [] }), /aucun article/)
})

test('lignes : champs du serveur, prix vide = null, codes à zéros conservés', () => {
  const l = preparerLignes(analyser(COMPLET))
  assert.deepEqual(l[0], { id: 'A1', nom: 'Filtre', sku: 'A1', categorie: null, fournisseur: null, location: null, unite: null, stock: 10, minimum: 2, prix: 15.5 })
  assert.equal(l[1].id, '00123'); assert.equal(l[1].stock, 2.5); assert.equal(l[1].prix, null)
})

test('lignes : cellule vide = null (ancienne valeur gardée), valeur écrite envoyée même si c\'est « Général » ou « pcs »', () => {
  const a = analyser([['SKU', 'Nom', 'Stock', 'Catégorie', 'Fournisseur', 'Emplacement', 'Unité'], ['A1', 'x', 1, '', ' ', '', ''], ['A2', 'y', 1, 'Général', 'MANN', 'B1', 'pcs']])
  const champs = l => [l.categorie, l.fournisseur, l.location, l.unite]
  assert.deepEqual(preparerLignes(a).map(champs), [[null, null, null, null], ['Général', 'MANN', 'B1', 'pcs']])
  // L'import habituel garde ses valeurs par défaut, sans champ en plus.
  assert.deepEqual(a.articles[0], { id: 'A1', name: 'x', sku: 'A1', category: 'Général', fournisseur: '', stock: 1, min: 0, location: '', prix: null, unit: 'pcs' })
})

test('aperçu : valeurs vides gardées annoncées, champ par champ', () => {
  const { alertes } = resumerApercu({ empreinte: 'e', fournisseurs_vides_gardes: 1, emplacements_vides_gardes: 2, categories_vides_gardes: 3, unites_vides_gardes: 1200 })
  assert.equal(alertes.length, 4)
  assert.match(alertes[0], /^1 fournisseur vide.*l'ancien fournisseur est gardé/); assert.match(alertes[1], /^2 emplacements vides.*l'ancien emplacement est gardé/)
  assert.match(alertes[2], /^3 catégories vides.*l'ancienne catégorie est gardée/); assert.match(alertes[3], /unités vides.*l'ancienne unité est gardée/)
})

test('lignes : colonne minimum absente = minimum null (ancien minimum gardé), pas 0', () => {
  const l = preparerLignes(analyser([['SKU', 'Nom', 'Stock'], ['A1', 'Filtre', 3]]))
  assert.equal(l[0].minimum, null); assert.equal(l[0].prix, null)
})

test('lignes : case minimum vide = null (ancien minimum gardé), 0 écrit = 0, import habituel inchangé', () => {
  const a = analyser([['SKU', 'Nom', 'Stock', 'Minimum'], ['A1', 'x', 1, ''], ['A2', 'y', 1, 0], ['A3', 'z', 1, ' '], ['A4', 'w', 1, '0'], ['A5', 'v', 1, 4]])
  assert.deepEqual(preparerLignes(a).map(l => l.minimum), [null, 0, null, 0, 4])
  assert.deepEqual(a.articles.map(x => x.min), [0, 0, 0, 0, 4])
})

test('départ : products.js complet, doublons laissés au serveur, entrées sans code ignorées', () => {
  const d = preparerDepart(ALL_PRODUCTS)
  assert.equal(d.length, 4299); assert.equal(new Set(d.map(x => x.id)).size, 4299 - 71)
  assert.deepEqual(Object.keys(d[0]).sort(), ['fournisseur', 'id', 'location', 'minimum', 'nom', 'prix', 'sku', 'stock'])
  assert.deepEqual(preparerDepart([null, { id: ' ' }, { id: 'X', name: 'x', stock: 2 }]).map(x => x.id), ['X'])
  assert.deepEqual(preparerDepart(undefined), [])
})

test('aperçu : résumé français, accords, alertes', () => {
  const r = resumerApercu({ empreinte: 'e'.repeat(64), nb_fichier: 1, ajoutes: 1, retires: 4, reactives: 2, quantites_changees: 3, prix_changes: 0,
    minimums_changes: 1, stock_total_avant: 21, stock_total_apres: 2.5, codes_casse_repris: 1, prix_vides_gardes: 2, minimums_vides_gardes: 1, depart_doublons_ignores: 70 })
  assert.match(r.lignes[0], /^1 article dans le fichier/); assert.match(r.lignes[1], /1 article ajouté, 4 articles retirés/)
  assert.match(r.lignes[3], /21 avant, 2,5 après/); assert.equal(r.alertes.length, 6); assert.match(r.alertes.at(-1), /Attention/)
  assert.equal(r.empreinte, 'e'.repeat(64))
  assert.throws(() => resumerApercu({}), /illisible/)
})

test('départ : aucun stock négatif, le serveur refuserait tout l\'aperçu', () => {
  assert.ok(ALL_PRODUCTS.some(p => p.stock < 0))
  assert.ok(preparerDepart(ALL_PRODUCTS).every(d => d.stock >= 0 && (d.minimum ?? 0) >= 0 && (d.prix ?? 0) >= 0))
})

test('risques : beaucoup de retirés, stock effondré, cases vides, onglets non lus', () => {
  const calme = { nb_fichier: 100, ajoutes: 5, reactives: 0, retires: 3, stock_total_avant: 50, stock_total_apres: 48 }
  assert.deepEqual(signalerRisques(calme, { absentes: ['Prix HT', 'Stock minimum'], autres: [], sansStock: 0 }), [])
  const r = signalerRisques({ ...calme, nb_fichier: 10, ajoutes: 0, retires: 90, stock_total_apres: 4 }, { absentes: ['Emplacement', 'Prix HT'], autres: ['Feuil2'], onglet: 'Stock', sansStock: 2 })
  assert.equal(r.length, 4)
  assert.match(r[0], /90 articles seront retirés sur 100 \(90 %\)\. Le fichier est peut-être incomplet/)
  assert.doesNotMatch(r.join(), /perdue|Emplacement/)   // colonne absente : la base garde l'ancienne valeur
  assert.doesNotMatch(signalerRisques({ ...calme, retires: 90 })[0], /fichier/)
})

test('confirmation : nom du site recopié, casse et accents acceptés, rien d\'autre', () => {
  for (const s of ['CLMTP SABLÉ', ' clmtp  sable ']) assert.equal(nomConfirme(s, 'CLMTP SABLÉ'), true)
  for (const s of ['', 'CLMTP', 'STMF', null]) assert.equal(nomConfirme(s, 'CLMTP SABLÉ'), false)
  assert.equal(nomConfirme('', ''), false)
})
