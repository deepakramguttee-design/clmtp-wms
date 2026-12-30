// Exports PDF et Excel : fichiers réellement produits puis relus. Aucun accès réseau.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import * as XLSX from 'xlsx'
import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import { creerPdf, ecrireBloc, textePdf } from '../../src/exportPdf.js'
import { blocCout, classeurListe, pdfListe } from '../../src/exportListeOrdres.js'
import { classeurFiche, mainDoeuvre, pdfFiche, totauxFiche } from '../../src/exportFicheOrdre.js'
import { pdfBonCommande } from '../../src/exportBonCommande.js'
import { classeurStatistiques, coutStat } from '../../src/exportStatistiques.js'
import { echapperHtml } from '../../src/exportEtiquettes.js'
import { ligneRelue, montantLigne, nouvelleLigne, prixPropose, totauxCommande } from '../../src/lignesCommande.js'
import { valeurPieces } from '../../src/valeurStock.js'

const outils = { jsPDF, autoTable }
const charger = async url => new Response(await readFile(new URL(`../../public${url}`, import.meta.url)))
const relire = wb => XLSX.read(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }), { type: 'array', cellFormula: true })
const cellules = ws => Object.entries(ws).filter(([a]) => a[0] !== '!').map(([a, c]) => ({ a, ...c }))
const piece = (prix, qte = 1, plus = {}) => ({ id: 'TEST-01', name: 'Article essai', fournisseur: '', qte, prix, ...plus })
const ordre = (plus = {}) => ({ numero: 'OR-2026-0001', machine: 'Engin essai', statut: 'en_cours', priorite: 'normale', dateOuverture: '2026-12-01T08:00:00Z', pieces: [], ...plus })
const temps = (technicien, duree_heures) => ({ technicien, duree_heures, statut: 'termine', date: '2026-12-01' })
/** Note chaque texte écrit avec sa position et sa largeur. */
function espionner() {
  const ecrits = []
  class Espion extends jsPDF {
    constructor(o) { super(o); const f = this.text.bind(this); this.text = (t, x, y, opt, ...r) => { for (const s of [t].flat()) { const l = this.getTextWidth(s), al = opt?.align ?? opt?.halign; ecrits.push({ s, y, g: al === 'right' ? x - l : al === 'center' ? x - l / 2 : x, d: al === 'right' ? x : al === 'center' ? x + l / 2 : x + l }) } return f(t, x, y, opt, ...r) } }
  }
  return { ecrits, outils: { jsPDF: Espion, autoTable } }
}
const texte = ecrits => ecrits.map(e => e.s).join('\n')
const INTERDITS = /NaN|null|undefined|Invalid Date/

test('textePdf : rien hors du jeu de la police, les accents et € restent', () => {
  assert.equal(textePdf((123456).toLocaleString('fr-FR') + ' km'), '123 456 km')
  assert.equal(textePdf('œuvre, été, 10 €, l’eau'), 'œuvre, été, 10 €, l’eau')
  assert.equal(textePdf('5 ≤ 10 → ok 🔧'), '5 <= 10 -> ok ?')
  assert.equal(textePdf('e\u0301te\u0301'), 'été')
  assert.equal(textePdf(null), '')
})

test('ecrireBloc : un texte plus long que la page continue sur la suivante', () => {
  const doc = creerPdf(jsPDF)
  const y = ecrireBloc(doc, 'Notes', 'ligne\n'.repeat(100), { y: 200 })
  assert.equal(doc.getNumberOfPages(), 3)
  assert.ok(y < 290)
})

test('le total des pièces est la somme des lignes arrondies au centime', () => {
  assert.equal(valeurPieces([piece(3.35, 1.5), piece(3.35, 1.5)]).total, 10.06)
  assert.equal(valeurPieces([piece(10, 2), piece(3.35, 1.5), piece(null)]).total, 25.03)
})

test('liste : la mention des pièces sans prix va dans le libellé, jamais 0 € sans pièce', () => {
  assert.deepEqual(blocCout([]), { l: 'Coût total', v: '—' })
  assert.deepEqual(blocCout([ordre({ pieces: [piece(null)] })]), { l: 'Coût total', v: 'Sans prix' })
  assert.deepEqual(blocCout([ordre({ pieces: [piece(10), piece(null)] })]), { l: 'Coût (hors 1 pièce sans prix)', v: '10,00 €' })
})

test('liste PDF : aucun texte hors de la page', async () => {
  const e = espionner(), pieces = [piece(1234567.89, 12), ...Array(12).fill(piece(null))]
  await pdfListe(e.outils, { ordres: [ordre({ pieces })], siteId: 'stmf', filtre: 'tous', recherche: 'mot '.repeat(80) }, charger)
  assert.deepEqual(e.ecrits.filter(t => t.g < 5 || t.d > 292), [])
  assert.doesNotMatch(texte(e.ecrits), INTERDITS)
})

test('main d\'œuvre : un technicien sans taux est compté à part, pas à 0 €', () => {
  const mo = mainDoeuvre([temps('A', 1.6667), temps('B', 0.5)], { A: 45 })
  assert.deepEqual([mo.total, mo.sansTaux, mo.lignes[1].cout], [78.75, 1, null])
  const t = totauxFiche(ordre({ pieces: [piece(null)] }), [temps('B', 1)], {})
  assert.equal(t.rien, true)
  assert.equal(t.noteTotal, 'hors 1 pièce sans prix, hors 1 temps sans taux')
})

for (const [siteId, nom] of [['clmtp_sable', 'CLMTP SABLÉ'], ['claisse_rail', 'CLAISSE RAIL'], ['stmf', 'STMF']]) {
  test(`fiche PDF ${siteId} : textes longs dans la page, bonne société`, async () => {
    const e = espionner(), long = 'Désignation très longue '.repeat(12)
    const o = ordre({ machine: long, typePanne: long, description: long, notes: long.repeat(20), kilometrage: 123456, technicien: 'Jean-Christophe Exemple-Longpatronyme', technicien2: 'Marie-Antoinette Exemple-Deuxiemenom', technicien3: 'Maximilien-Alexandre Exemple-Troisième', pieces: Array.from({ length: 40 }, (_, i) => piece(i % 2 ? null : 3.35, 1.5, { name: long })) })
    await pdfFiche(e.outils, { ordre: o, temps: [temps('A', 1), temps('B', 1)], tarifs: { A: 45 }, siteId }, charger)
    assert.deepEqual(e.ecrits.filter(t => t.g < 10 || t.d > 200 || t.y > 293), [])
    assert.doesNotMatch(texte(e.ecrits), INTERDITS)
    assert.match(texte(e.ecrits), new RegExp(nom))
    assert.match(texte(e.ecrits), /123 456 km/)
  })
}

test('fiche Excel : nombres en nombres, aucune formule, libellés non coupés', () => {
  const o = ordre({ machine: '=1+1', technicien: '@essai', description: '-2+3', pieces: [piece(3.35, 1.5, { name: '=SOMME(A1)', id: '+33' }), piece(null)] })
  const ws = relire(classeurFiche(XLSX, { ordre: o, temps: [temps('A', 0.5)], tarifs: {}, siteId: 'stmf' })).Sheets['OR OR-2026-0001']
  const c = cellules(ws)
  assert.equal(c.some(x => x.f), false)
  assert.ok(c.some(x => x.t === 'n' && x.v === 1.5) && c.some(x => x.t === 'n' && x.v === 5.03))
  assert.equal(c.find(x => x.v === '=SOMME(A1)').t, 's')
  const total = c.find(x => x.v === 'Total Pièces (€) (hors 1 pièce sans prix)')
  assert.equal(ws['B' + total.a.slice(1)], undefined)
  assert.equal(c.find(x => x.v === 'Total MO (€) (hors 1 temps sans taux)') && ws['F' + (Number(c.find(x => /^Total MO/.test(x.v)).a.slice(1)))].v, 'Taux non défini')
})

test('liste Excel : vide ou non, colonnes à la largeur du texte', () => {
  const vide = relire(classeurListe(XLSX, [], 'stmf'))
  assert.equal(vide.Sheets[vide.SheetNames[0]].A3.v, 'Numéro')
  const nom = 'Jean-Christophe Exemple-Longpatronyme', wb = classeurListe(XLSX, [ordre({ technicien: nom, description: 'x'.repeat(90), pieces: [piece(null)] })], 'stmf')
  const ws = wb.Sheets[wb.SheetNames[0]]
  assert.ok(ws['!cols'][4].wch > nom.length && ws['!cols'][11].wch > 90)
  assert.equal(ws.H4.v, 'Sans prix')
})

test('statistiques : coût 0 avec des sorties = sans prix ; sans donnée, un classeur quand même', () => {
  assert.deepEqual([coutStat(0, 2), coutStat(null, 2), coutStat('12.5', 2), coutStat(0, 0)], ['Sans prix', 'Sans prix', 12.5, 0])
  const rien = { topProduits: [], conso: [], orTech: [], orMensuel: [], sortiesMensuel: [], parSite: [], kpi: null }
  const wb = relire(classeurStatistiques(XLSX, rien, { dimension: 'machine', nomSite: s => s }))
  assert.equal(wb.Sheets.Statistiques.A1.v, 'Aucune donnée sur la période')
})

test('demande de devis : prix inconnu = case vide, jamais 0', () => {
  assert.equal(nouvelleLigne('libre').prix_unitaire, '')
  assert.equal(ligneRelue({ prix_unitaire: 0 }).prix_unitaire, '')
  assert.equal(ligneRelue({ prix_unitaire: 9.5 }).prix_unitaire, 9.5)
  assert.equal(montantLigne({ quantite: 2, prix_unitaire: '' }), null)
  assert.deepEqual(totauxCommande([{ quantite: 1.5, prix_unitaire: '3.35' }, { quantite: 1, prix_unitaire: '' }]), { ht: 5.03, tva: 1.01, ttc: 6.04, manquants: 1, connu: true })
})

test('demande de devis : changer pour un article sans prix efface le prix du précédent, pas une saisie', () => {
  assert.equal(prixPropose({ _badge: 'catalogue', prix_unitaire: 10 }, null), '')
  assert.equal(prixPropose({ prix_unitaire: '12' }, 0), null)
  assert.equal(prixPropose({ prix_unitaire: '' }, 8), 8)
})

test('demande de devis PDF : fournisseurs et notes longs dans la page, quantité à virgule', async () => {
  const e = espionner()
  await pdfBonCommande(e.outils, { numero: 'DDV-2026-0001', site: 'stmf', creePar: 'Compte Essai', fournisseurs: 'FOURNISSEUR AU NOM TRÈS LONG, '.repeat(9), lignes: [{ reference: 'TEST', designation: 'Câble', quantite: '1.5' }], notes: 'Remarque longue '.repeat(400) }, charger)
  assert.deepEqual(e.ecrits.filter(t => t.g < 10 || t.d > 200 || t.y > 291), [])
  assert.ok(e.ecrits.some(t => t.s === '1,5'))
  assert.doesNotMatch(texte(e.ecrits), INTERDITS)
})

test('étiquettes : le texte du catalogue est échappé', () => {
  assert.equal(echapperHtml('Joint <5 & "bague"'), 'Joint &lt;5 &amp; &quot;bague&quot;')
})
