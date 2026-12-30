// Liste de reception par scan : regles de saisie, validation, gel pendant l'envoi. Fonctions pures.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as R from '../../src/receptionScan.js'

const art = (id, name = `Article ${id}`) => ({ id, sku: id, name, fournisseur: 'ACME', stock: 7, image: 'x' })
const CATALOGUE = [art('A1', 'Filtre'), art('B2', 'Courroie'), art('FLEX-100'), art('FLEX-200'),
  { ...art('X1'), sku: 'DOUBLE' }, { ...art('X2'), sku: 'DOUBLE' }]
const T0 = 1_000_000
const geler = o => { if (o && typeof o === 'object') { Object.values(o).forEach(geler); Object.freeze(o) } return o }
/** Applique une operation sur une liste gelee : toute mutation leverait. */
const ok = r => { assert.equal(r.erreur, null); return geler(r.liste) }
const vide = () => geler(R.nouvelleListe())
const scanner = (liste, ...codes) => codes.reduce((l, c) => ok(R.ajouterScan(l, c, CATALOGUE)), liste)
const prete = () => ok(R.modifierEntete(scanner(vide(), 'A1', 'A1', 'B2'), { numBl: ' BL-9\r', numBdc: ' 77 ' }))
const resume = l => l.lignes.map(x => [x.article.id, x.quantite])

test('scan : nouvelle ligne, puis +1 ; le +1 respecte une quantite decimale saisie', () => {
  let l = scanner(vide(), 'A1', 'b2', 'A1')
  assert.deepEqual(resume(l), [['A1', '2'], ['B2', '1']])
  l = ok(R.modifierLigne(l, l.lignes[1].id, { quantite: '2,5' }))
  assert.deepEqual(resume(scanner(l, 'B2')), [['A1', '2'], ['B2', '3,5']])
  l = ok(R.modifierLigne(l, l.lignes[1].id, { quantite: '' }))
  assert.equal(scanner(l, 'B2').lignes[1].quantite, '1')
})

test('scan sur une quantite illisible : refuse et nomme l\'article, rien n\'est ecrase', () => {
  const l = scanner(vide(), 'A1')
  const abime = ok(R.modifierLigne(l, l.lignes[0].id, { quantite: '1.234' }))
  const r = R.ajouterScan(abime, 'A1', CATALOGUE)
  assert.match(r.erreur, /Filtre.*ambigu/)
  assert.equal(r.liste, abime)
})

test('separation : total et prix conserves, la nouvelle ligne suit l\'ancienne et recoit le +1', () => {
  let l = scanner(vide(), 'A1', 'A1', 'A1', 'B2')
  l = ok(R.modifierLigne(l, l.lignes[0].id, { prix: '12,5' }))
  l = ok(R.separerLigne(l, l.lignes[0].id, '1'))
  assert.deepEqual(resume(l), [['A1', '2'], ['A1', '1'], ['B2', '1']])
  assert.deepEqual(l.lignes.map(x => x.prix), ['12,5', '12,5', ''])
  assert.deepEqual(resume(scanner(l, 'A1')), [['A1', '2'], ['A1', '2'], ['B2', '1']])
  // On re-separe la PREMIERE ligne : c'est la derniere creee, pas la derniere affichee, qui recoit le +1.
  const l2 = ok(R.separerLigne(l, l.lignes[0].id, '0,5'))
  assert.deepEqual(resume(scanner(l2, 'A1')), [['A1', '1,5'], ['A1', '1,5'], ['A1', '1'], ['B2', '1']])
  // Ligne la plus recente supprimee : le +1 revient sur celle qui reste.
  assert.deepEqual(resume(scanner(ok(R.supprimerLigne(l, l.lignes[1].id)), 'A1')), [['A1', '3'], ['B2', '1']])
})

test('separation refusee : zero, tout, plus que la ligne, illisible, ligne absente', () => {
  const l = scanner(vide(), 'A1', 'A1')
  for (const q of ['0', '2', '3', 'x', '']) assert.ok(R.separerLigne(l, l.lignes[0].id, q).erreur, q)
  for (const r of [R.separerLigne(l, 99, '1'), R.modifierLigne(l, 99, { quantite: '1' }), R.supprimerLigne(l, 99)]) {
    assert.match(r.erreur, /introuvable/)
  }
})

test('code inconnu, choix, proposition : a traiter, jamais ajoutes seuls, validation bloquee', () => {
  let l = scanner(prete(), 'ZZZZ', 'zzzz ', 'DOUBLE', 'FLEX')
  assert.equal(l.lignes.length, 2)
  assert.deepEqual(l.aTraiter.map(a => [a.code, a.statut, a.nombre]), [['ZZZZ', 'inconnu', 2], ['DOUBLE', 'choix', 1], ['FLEX', 'propositions', 1]])
  assert.match(R.commencerEnvoi(l, 'stmf', T0).erreur, /à traiter.*ZZZZ/)
  l = ok(R.resoudreATraiter(l, l.aTraiter[0].id, CATALOGUE[0]))
  assert.equal(l.lignes[0].quantite, '4') // 2 + les deux passages
  l = ok(R.resoudreATraiter(l, l.aTraiter[0].id, CATALOGUE[4]))
  l = ok(R.supprimerATraiter(l, l.aTraiter[0].id))
  assert.deepEqual(resume(l), [['A1', '4'], ['B2', '1'], ['X1', '1']])
  assert.equal(R.commencerEnvoi(l, 'stmf', T0).erreur, null)
  assert.ok(R.ajouterScan(l, ' \r', CATALOGUE).erreur)
})

test('validation : BL, lignes, quantites et prix ; le message nomme la ligne fautive', () => {
  const l = prete()
  const [a, b] = l.lignes
  const refus = liste => R.commencerEnvoi(geler(liste), 'stmf', T0)
  assert.match(refus(ok(R.modifierEntete(l, { numBl: ' \u00a0' }))).erreur, /BL.*obligatoire/)
  assert.match(refus(ok(R.modifierEntete(l, { numBl: 'x'.repeat(101) }))).erreur, /100/)
  assert.match(refus(ok(R.modifierEntete(vide(), { numBl: 'BL' }))).erreur, /au moins/)
  for (const quantite of ['', '0', '-1', 'abc', '1,2345']) {
    const r = refus(ok(R.modifierLigne(l, b.id, { quantite })))
    assert.match(r.erreur, /^Ligne 2 \(Courroie\) : quantité/, quantite)
    assert.equal(r.liste.etat, 'saisie')
  }
  for (const prix of ['abc', '-1', '1.234', '100000001']) {
    assert.match(refus(ok(R.modifierLigne(l, a.id, { prix }))).erreur, /^Ligne 1 \(Filtre\) : prix/, prix)
  }
  assert.match(refus(l.lignes && { ...l, lignes: Array.from({ length: 501 }, (_, i) => ({ ...a, id: i + 1 })) }).erreur, /500/)
})

test('parametres d\'appliquerMouvements : nombres, prix a virgule exact, prix absent = null', () => {
  let l = prete()
  l = ok(R.modifierLigne(l, l.lignes[0].id, { quantite: '2,5', prix: '12,5' }))
  assert.deepEqual(ok(R.commencerEnvoi(l, 'stmf', T0)).envoi, {
    siteId: 'stmf', date: T0,
    lignes: [
      { articleId: 'A1', articleName: 'Filtre', fournisseur: 'ACME', quantite: 2.5, stockInitial: 7, prixUnitaire: 12.5 },
      { articleId: 'B2', articleName: 'Courroie', fournisseur: 'ACME', quantite: 1, stockInitial: 7, prixUnitaire: null },
    ],
    communs: { type: 'entree', motif: '', reference: '', numBdc: '77', numBl: 'BL-9' },
  })
})

const NET = Object.assign(new Error('Stock'), { name: 'ErreurBase', resultatInconnu: false })
const DOUTE = Object.assign(new Error('Coupure'), { name: 'ErreurBase', resultatInconnu: true })

test('envoi et resultat inconnu : toute modification est refusee', () => {
  const envoi = ok(R.commencerEnvoi(prete(), 'stmf', T0))
  for (const l of [envoi, geler(R.conclureEnvoi(envoi, DOUTE))]) {
    const id = l.lignes[0].id
    for (const r of [R.ajouterScan(l, 'A1', CATALOGUE), R.modifierLigne(l, id, { quantite: '9' }), R.supprimerLigne(l, id),
      R.separerLigne(l, id, '1'), R.modifierEntete(l, { numBl: 'Z' }), R.resoudreATraiter(l, 1, CATALOGUE[0]), R.supprimerATraiter(l, 1)]) {
      assert.match(r.erreur, /figée/)
      assert.equal(r.liste, l)
    }
  }
  assert.match(R.commencerEnvoi(envoi, 'stmf', T0).erreur, /en cours/)
})

test('resultat inconnu : renvoi a l\'identique, date du premier envoi, bloque quand la cle a expire', () => {
  const premier = ok(R.commencerEnvoi(prete(), 'stmf', T0))
  const doute = geler(R.conclureEnvoi(premier, DOUTE))
  assert.equal(doute.etat, 'inconnu')
  const second = ok(R.commencerEnvoi(doute, 'stmf', T0 + 5000))
  assert.deepEqual(second.envoi, premier.envoi)
  const jours = n => n * 24 * 3600 * 1000
  assert.match(R.commencerEnvoi(doute, 'stmf', T0 + jours(7)).erreur, /historique/)
  assert.match(R.commencerEnvoi(doute, 'autre', T0).erreur, /site/)
})

test('fin d\'envoi : succes = liste vide, refus net = saisie rendue intacte, erreur imprevue = doute', () => {
  const avant = prete()
  const envoi = ok(R.commencerEnvoi(avant, 'stmf', T0))
  const { cle, ...apres } = R.conclureEnvoi(envoi, null)
  const { cle: _autre, ...neuve } = R.nouvelleListe()
  assert.deepEqual(apres, neuve)
  assert.notEqual(cle, avant.cle) // nouvelle cle apres un succes, et seulement la
  assert.deepEqual(R.conclureEnvoi(envoi, NET), avant)
  assert.equal(R.conclureEnvoi(envoi, new TypeError('bug')).etat, 'inconnu')
  assert.throws(() => R.conclureEnvoi(avant, null), /aucun envoi/i)
})

test('cle : portee par la liste, inchangee par la saisie, l\'envoi, le doute et le refus', () => {
  const debut = vide()
  assert.match(debut.cle, /^[0-9a-f-]{36}$/)
  const l = ok(R.modifierEntete(scanner(debut, 'A1', 'ZZZZ'), { numBl: 'BL' }))
  const envoi = ok(R.commencerEnvoi(ok(R.supprimerATraiter(l, l.aTraiter[0].id)), 'stmf', T0))
  for (const x of [l, envoi, R.conclureEnvoi(envoi, DOUTE), R.conclureEnvoi(envoi, NET)]) assert.equal(x.cle, debut.cle)
})

test('cle deja utilisee avec un autre contenu : liste gelee, message clair, seul l\'effacement reste', () => {
  const envoi = ok(R.commencerEnvoi(prete(), 'stmf', T0))
  const refusCle = Object.assign(new Error('x'), { name: 'ErreurBase', resultatInconnu: false, hint: 'CLE_REUTILISEE' })
  const l = geler(R.conclureEnvoi(envoi, refusCle))
  assert.equal(l.etat, 'dejaServie')
  for (const r of [R.ajouterScan(l, 'A1', CATALOGUE), R.commencerEnvoi(l, 'stmf', T0)]) {
    assert.match(r.erreur, /peut-être déjà enregistré.*historique/)
    assert.equal(r.liste, l)
  }
  assert.equal(R.estSansIssue(l, T0), true)
  const doute = R.conclureEnvoi(envoi, DOUTE)
  assert.equal(R.estSansIssue(doute, T0), false)
  assert.equal(R.estSansIssue(doute, T0 + 7 * 24 * 3600 * 1000), true)
  assert.equal(R.estSansIssue(prete(), T0), false)
})
