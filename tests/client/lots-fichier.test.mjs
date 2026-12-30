// Fichier STOCK 2026 : choix de l'onglet, colonnes de stock ambiguës, lots joints aux articles.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { analyserCatalogue, texteErreurs } from '../../src/importCatalogue.js'
import { analyserClasseur, choisirOnglet } from '../../src/fichierStock.js'
import { bilanFichier, preparerLignes, resumerApercu, signalerRisques } from '../../src/remplacerStock.js'

const ST = ['Référence', 'Désignation', 'Stock', 'Prix HT']
const LT = ['Référence', 'Date', 'N° BL', 'Fournisseur', 'Quantité', 'Prix HT', 'Type de lot']
const classeur = onglets => ({ SheetNames: Object.keys(onglets), Sheets: Object.fromEntries(Object.entries(onglets).map(([n, l]) => [n, XLSX.utils.aoa_to_sheet(l)])) })
const lire = (stock, lots, options) => analyserClasseur(XLSX, classeur({ Stock: [ST, ...stock], Lots: [LT, ...lots] }), options)
const arrivage = (id, q, prix = 2, date = '05/01/2026') => [id, date, 'BL1', 'ACME', q, prix, 'Arrivage']
const refus = (stock, lots, motif) => {
  const a = lire(stock, lots)
  assert.equal(a.valide, false)
  assert.match(texteErreurs(a).join('\n'), motif)
}

test('onglet « Stock » pris par son nom, sinon demandé, seul onglet accepté', () => {
  assert.equal(choisirOnglet(['Lisez-moi', ' STOCK ', 'Lots']).onglet, ' STOCK ')
  assert.deepEqual(choisirOnglet(['A', 'B', 'Lots']), { onglet: null, choix: ['A', 'B'] })
  assert.equal(choisirOnglet(['Feuil1']).onglet, 'Feuil1')
  assert.equal(choisirOnglet(['A', 'B'], 'B').onglet, 'B')
  assert.throws(() => choisirOnglet(['A', 'B'], 'C'), /introuvable/)
  const a = analyserClasseur(XLSX, classeur({ A: [ST], B: [ST, ['X', 'x', 1, 2]] }))
  assert.deepEqual([a.valide, a.choix], [false, ['A', 'B']])
})

test('plusieurs colonnes de stock : refus, dans les deux imports', () => {
  for (const paire of [['Stock initial', 'Stock final'], ['Stock', 'Quantité'], ['Stock', 'Stock 2026']]) {
    const a = analyserCatalogue(XLSX, XLSX.utils.aoa_to_sheet([['SKU', 'Nom', ...paire], ['A', 'x', 1, 2]]))
    assert.equal(a.valide, false)
    assert.match(a.erreurs[0].message, /plusieurs colonnes de stock/)
    assert.ok(paire.every(n => a.erreurs[0].message.includes(n)))
  }
  const seul = analyserCatalogue(XLSX, XLSX.utils.aoa_to_sheet([['SKU', 'Nom', 'Stock final', 'Stock minimum', 'Stockage'], ['A', 'x', 7, 2, 'z']]))
  assert.deepEqual([seul.valide, seul.articles[0].stock], [true, 7])
})

test('lots joints aux articles, au format de la base', () => {
  const a = lire([['A', 'x', 6.5, 3], ['B', 'y', 0, ''], ['C', 'z', 2, '']], [
    ['a', '', '', 'F', 4, 2.5, "Stock d'ouverture"], arrivage('A', 2.5, 3, 46211), ['C', '', '', '', 2, '', "Ajout d'inventaire"]])
  assert.deepEqual(texteErreurs(a), [])
  const l = preparerLignes(a)
  assert.deepEqual(l[0].lots, [
    { type: 'ouverture', date: null, num_bl: null, fournisseur: 'F', quantite: 4, prix: 2.5 },
    { type: 'arrivage', date: '2026-07-08', num_bl: 'BL1', fournisseur: 'ACME', quantite: 2.5, prix: 3 }])
  assert.deepEqual([l[1].lots, l[1].prix, l[1].prix_vide, 'prix_vide' in l[0]], [[], null, true, false])
  assert.deepEqual(l[2].lots[0], { type: 'inventaire', date: null, num_bl: null, fournisseur: null, quantite: 2, prix: null })
  assert.deepEqual(bilanFichier(l), { avecLots: true, lots: 3, lotsSansPrix: 1, valeur: 17.5, sansPrixAvecStock: 1, sansPrixSansStock: 1 })
})

test('erreurs de lots : onglet et ligne, tout est bloqué', () => {
  const A = [['A', 'x', 1, 2]]
  refus(A, [arrivage('A', 1), arrivage('ZZ', 1)], /Onglet « Lots », ligne 3 : référence « ZZ » absente/)
  for (const q of ['', 0, -1, 'abc', 1.0005]) refus(A, [arrivage('A', q)], /Lots », ligne 2 : quantité/)
  for (const p of [-1, 'abc', 2e8]) refus(A, [arrivage('A', 1, p)], /Lots », ligne 2 : prix/)
  for (const d of ['', '31/02/2026', '2026-13-01', 'hier', '05/01/1999', '01/01/2999', 12]) refus(A, [arrivage('A', 1, 2, d)], /Lots », ligne 2 : date/)
  refus(A, [['A', '05/01/2026', '', '', 1, 2, 'Prêt']], /type de lot « Prêt »/)
  refus(A, [['A', '', 'BL1', '', 1, 2, "Stock d'ouverture"]], /n° de BL/)
  refus([['A', 'x', 2, 2]], [['A', '', '', '', 1, 2, "Stock d'ouverture"], ['A', '', '', '', 1, 2, "Stock d'ouverture"]], /un seul stock d'ouverture/)
  refus([['B', 'y', 0, 1], ['A', 'x', 3, 2]], [arrivage('A', 1)], /Onglet « Stock », ligne 3 : A, la somme des lots \(1\) n'est pas égale au stock \(3\)/)
  refus(A, [], /somme des lots \(0\)/)
})

test('somme comparée à 3 décimales, colonne de lots manquante refusée', () => {
  assert.equal(lire([['A', 'x', 0.3, 2]], [arrivage('A', 0.1), arrivage('A', 0.2)]).valide, true)
  const a = analyserClasseur(XLSX, classeur({ Stock: [ST, ['A', 'x', 1, 2]], Lots: [['Référence', 'Date'], ['A', '05/01/2026']] }))
  assert.match(texteErreurs(a).join(), /Onglet « Lots » : colonne obligatoire manquante : Quantité/)
})

test('sans onglet « Lots » : accepté, avec un avertissement clair', () => {
  const a = analyserClasseur(XLSX, classeur({ Stock: [ST, ['A', 'x', 1, '']] }))
  assert.equal(a.valide, true)
  const l = preparerLignes(a)
  assert.deepEqual(['lots' in l[0], l[0].prix_vide, bilanFichier(l).avecLots], [false, true, false])
  assert.match(signalerRisques({}, a).join(), /Pas d'onglet « Lots ».*prix par arrivage ne seront pas repris/)
})

test('sans colonne prix : aucun article déclaré sans prix', () => {
  const a = analyserClasseur(XLSX, classeur({ Stock: [['SKU', 'Nom', 'Stock'], ['A', 'x', 1]] }))
  const l = preparerLignes(a)
  assert.equal('prix_vide' in l[0], false)
  assert.equal(bilanFichier(l).sansPrixAvecStock, 0)
})

test('aperçu : lots d\'inventaire sans date et arrivages sans BL signalés', () => {
  const { alertes } = resumerApercu({ empreinte: 'e', lots: { inventaire_sans_date: 225, arrivages_sans_bl: 1 } })
  assert.match(alertes.join('\n'), /225 ajouts d'inventaire sans date : « Date inconnue », sortis après le stock d'ouverture et avant les arrivages/)
  assert.match(alertes.join('\n'), /1 arrivage sans n° de BL/)
  assert.deepEqual(resumerApercu({ empreinte: 'e', lots: null }).alertes, [])
})
