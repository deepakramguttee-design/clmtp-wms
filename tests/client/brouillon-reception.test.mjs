// Brouillon de reception : rechargement, cloisonnement, stockage hostile, et bout en bout avec le vrai db.js
// (base simulee) pour prouver qu'un renvoi apres coupure garde la meme cle.
import { test, mock, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import * as R from '../../src/receptionScan.js'
import { chargerBrouillon, effacerBrouillon, sauverBrouillon, suivreBrouillon } from '../../src/brouillonReception.js'

const appels = []
let reponses = []
mock.module('../../src/supabase.js', { namedExports: { supabase: {
  rpc: async (_f, p) => { appels.push(p); const r = reponses.shift(); if (r instanceof Error) throw r; return r },
  from: () => ({ select: () => ({ eq: () => ({ in: async () => ({ data: [], error: null }) }) }) }),
} } })
globalThis.window = new EventTarget()
mock.method(console, 'error', () => {})
mock.method(console, 'warn', () => {})

const memoire = new Map()
let ecritureEnPanne = false
const stockage = {
  getItem: c => memoire.get(c) ?? null,
  setItem: (c, v) => { if (ecritureEnPanne) throw new Error('QuotaExceededError'); memoire.set(c, String(v)) },
  removeItem: c => { memoire.delete(c) },
}
const poser = valeur => Object.defineProperty(globalThis, 'localStorage', { configurable: true, ...valeur })
beforeEach(() => { poser({ value: stockage }); memoire.clear(); ecritureEnPanne = false; appels.length = 0; reponses = [] })

const A1 = { id: 'A1', sku: 'A1', name: 'Filtre', fournisseur: 'ACME', stock: 7 }
const saisie = () => R.modifierEntete(R.ajouterScan(R.ajouterScan(R.nouvelleListe(), 'A1', [A1]).liste, 'INCONNU', [A1]).liste, { numBl: 'BL1' }).liste
const prete = () => { const l = saisie(); return R.supprimerATraiter(l, l.aTraiter[0].id).liste }
const enEnvoi = () => R.commencerEnvoi(prete(), 'stmf', Date.now()).liste

test('aller-retour, cloisonne par utilisateur et par site, puis efface', () => {
  const l = saisie()
  assert.deepEqual(sauverBrouillon('u1', 'stmf', l), { conserve: true, erreur: null })
  assert.deepEqual(chargerBrouillon('u1', 'stmf'), { liste: l, erreur: null })
  for (const [u, s] of [['u2', 'stmf'], ['u1', 'rail'], ['', 'stmf']]) assert.equal(chargerBrouillon(u, s).liste, null)
  assert.equal(sauverBrouillon(null, 'stmf', l).conserve, false)
  assert.equal(effacerBrouillon('u1', 'stmf').erreur, null)
  assert.deepEqual(chargerBrouillon('u1', 'stmf'), { liste: null, erreur: null })
})

test('page fermee pendant l\'envoi : relu en resultat inconnu, contenu de l\'envoi intact', () => {
  const l = enEnvoi()
  sauverBrouillon('u1', 'stmf', l)
  assert.deepEqual(chargerBrouillon('u1', 'stmf').liste, { ...l, etat: 'inconnu' })
})

test('brouillon illisible, ancien ou incoherent : ignore, signale, sans planter', () => {
  sauverBrouillon('u1', 'stmf', enEnvoi())
  const [cle, bon] = [...memoire][0]
  const change = f => { const o = JSON.parse(bon); f(o); return JSON.stringify(o) }
  const mauvais = ['{', 'null', '[]', '3', change(o => { o.version = 0 }), change(o => { delete o.liste }),
    change(o => { delete o.liste.cle }), change(o => { o.liste.cle = 'x' }),
    change(o => { o.liste.etat = 'autre' }), change(o => { o.liste.lignes = {} }), change(o => { o.liste.lignes = [null] }),
    change(o => { o.liste.lignes[0].quantite = 1 }), change(o => { o.liste.lignes[0].article = {} }),
    change(o => { o.liste.envoi = null }), change(o => { o.liste.envoi.lignes = [] }), change(o => { o.liste.envoi.siteId = 'rail' }),
    change(o => { o.liste.etat = 'saisie' }), change(o => { o.liste.prochainId = 1 }), change(o => { o.liste.aTraiter = [{}] })]
  for (const texte of mauvais) {
    memoire.set(cle, texte)
    const r = chargerBrouillon('u1', 'stmf')
    assert.equal(r.liste, null, texte)
    assert.match(r.erreur, /ignoré/)
  }
})

test('stockage plein ou interdit : signale, jamais d\'exception', () => {
  sauverBrouillon('u1', 'stmf', prete())
  ecritureEnPanne = true
  assert.match(sauverBrouillon('u1', 'stmf', saisie()).erreur, /pas conservé/)
  assert.ok(chargerBrouillon('u1', 'stmf').liste) // en saisie, l'ancienne version reste utile
  // A l'envoi aussi : elle porte la meme cle, la garder est plus sur que de la perdre.
  assert.equal(sauverBrouillon('u1', 'stmf', enEnvoi()).conserve, false)
  assert.ok(chargerBrouillon('u1', 'stmf').liste.cle)
  poser({ get() { throw new Error('SecurityError') } })
  assert.equal(sauverBrouillon('u1', 'stmf', saisie()).conserve, false)
  assert.ok(chargerBrouillon('u1', 'stmf').erreur)
  assert.ok(effacerBrouillon('u1', 'stmf').erreur)
})

let page = 0
const ouvrirPage = async () => {
  const db = await import(`../../src/db.js?reception=${++page}`)
  db.definirOperateur('u1')
  return db
}
const envoyer = async (db, liste) => {
  const { liste: l, erreur } = R.commencerEnvoi(liste, 'stmf', Date.now())
  assert.equal(erreur, null)
  sauverBrouillon('u1', 'stmf', l)
  let echec = null
  const reprise = liste.etat === 'inconnu'
  try { await db.appliquerMouvements(l.envoi.siteId, l.envoi.lignes, l.envoi.communs, { cle: l.cle, reprise }) } catch (e) { echec = e }
  const suite = R.conclureEnvoi(l, echec)
  sauverBrouillon('u1', 'stmf', suite)
  return suite
}
const SUCCES = { data: { mouvements: [], stocks: { A1: 8 } }, error: null }
const refus = (code, hint) => ({ data: null, error: { code, hint, message: 'refus' } })
const cles = () => appels.map(p => p.p_cle)

test('bout en bout : coupure, rechargement, renvoi : meme cle et memes parametres', async () => {
  reponses = [new TypeError('Failed to fetch'), SUCCES]
  assert.equal((await envoyer(await ouvrirPage(), prete())).etat, 'inconnu')
  const relue = chargerBrouillon('u1', 'stmf').liste
  assert.equal((await envoyer(await ouvrirPage(), relue)).etat, 'saisie')
  assert.deepEqual(appels[1], appels[0])
})

test('bout en bout : refus net au premier envoi, la main est rendue, la cle reste jusqu\'au succes', async () => {
  const db = await ouvrirPage()
  reponses = [refus('22023', 'PARAMETRE_INVALIDE'), SUCCES]
  const l = await envoyer(db, prete())
  assert.equal(l.etat, 'saisie')
  assert.equal(l.lignes.length, 1)
  const suivante = await envoyer(db, l)
  assert.equal(cles()[1], cles()[0])
  assert.notEqual(suivante.cle, cles()[0])
})

test('coupure puis refus d\'acces au renvoi : le doute demeure et la cle est gardee', async () => {
  // Le serveur controle l'acces AVANT la cle : ce refus ne dit rien du premier envoi.
  const db = await ouvrirPage()
  reponses = [new TypeError('Failed to fetch'), refus('WMS02', 'NON_AUTHENTIFIE'), refus('42501', ''), SUCCES]
  let l = prete()
  for (let i = 0; i < 3; i++) { l = await envoyer(db, l); assert.equal(l.etat, 'inconnu') }
  await envoyer(db, l)
  assert.equal(new Set(cles()).size, 1)
})

test('coupure puis refus emis apres controle de la cle : rien n\'etait enregistre, la main est rendue', async () => {
  const db = await ouvrirPage()
  reponses = [new TypeError('Failed to fetch'), refus('WMS09', 'STOCK_NEGATIF')]
  assert.equal((await envoyer(db, await envoyer(db, prete()))).etat, 'saisie')
})

test('deux onglets sur le meme brouillon : meme cle ; cles locales perdues : meme cle', async () => {
  sauverBrouillon('u1', 'stmf', prete())
  const [a, b] = [chargerBrouillon('u1', 'stmf').liste, chargerBrouillon('u1', 'stmf').liste]
  reponses = [SUCCES, refus('WMS06', 'CLE_REUTILISEE')]
  await envoyer(await ouvrirPage(), a)
  memoire.delete('clmtp:operations-en-attente')
  const suite = await envoyer(await ouvrirPage(), R.modifierLigne(b, b.lignes[0].id, { quantite: '9' }).liste)
  assert.equal(cles()[1], cles()[0])
  assert.equal(suite.etat, 'dejaServie')
  assert.equal(chargerBrouillon('u1', 'stmf').liste.etat, 'dejaServie')
})

test('cle propre : rien dans les cles des autres ecrans, qui gardent leur fonctionnement', async () => {
  const db = await ouvrirPage()
  reponses = [new TypeError('Failed to fetch'), new TypeError('Failed to fetch'), SUCCES]
  let bandeaux = 0
  window.addEventListener(db.EVENEMENT_ERREUR_BASE, () => { bandeaux++ })
  await envoyer(db, prete())
  assert.equal(bandeaux, 0) // l'ecran de reception explique lui-meme la coupure
  assert.equal(memoire.has('clmtp:operations-en-attente'), false)
  const lot = () => db.appliquerMouvements('stmf', [{ articleId: 'A1', quantite: 1 }], { type: 'entree' })
  await assert.rejects(lot())
  assert.equal(bandeaux, 1)
  assert.equal((await lot()).reprise, true)
  assert.equal(cles()[2], cles()[1])
})

test('suivi : previent seulement pour ce brouillon, et s\'arrete', () => {
  sauverBrouillon('u1', 'stmf', prete())
  const [cle] = [...memoire.keys()]
  let n = 0
  const arreter = suivreBrouillon('u1', 'stmf', () => { n++ })
  const signaler = key => window.dispatchEvent(Object.assign(new Event('storage'), { key }))
  signaler('autre'); signaler(cle)
  arreter(); signaler(cle)
  assert.equal(n, 1)
})
