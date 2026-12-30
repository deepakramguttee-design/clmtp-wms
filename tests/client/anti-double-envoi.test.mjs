// Anti double envoi cote client : la cle survit a une panne reseau et a un rechargement de page, et
// change apres un succes, un refus metier ou une modification des donnees. Aucun acces reseau.
import { test, mock, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const appels = []
let reponses = []
let stocksEnBase = []
const repondre = (...liste) => { reponses = liste }

const lecture = table => {
  const chaine = new Proxy({}, { get: (_, nom) => (nom === 'then'
    ? (ok, ko) => Promise.resolve({ data: table === 'stock_overrides' ? stocksEnBase : [], error: null }).then(ok, ko)
    : () => chaine) })
  return chaine
}
mock.module('../../src/supabase.js', { namedExports: { supabase: {
  rpc: async (fonction, parametres) => {
    appels.push({ fonction, parametres })
    const r = reponses.shift()
    if (r instanceof Error) throw r
    return r
  },
  from: lecture,
} } })

const memoire = new Map()
let stockageEnPanne = false
globalThis.localStorage = {
  getItem: c => { if (stockageEnPanne) throw new Error('bloque'); return memoire.get(c) ?? null },
  setItem: (c, v) => { if (stockageEnPanne) throw new Error('plein'); memoire.set(c, String(v)) },
  removeItem: c => { memoire.delete(c) },
}
globalThis.window = new EventTarget()
mock.method(console, 'error', () => {})
mock.method(console, 'warn', () => {})

let page = 0
/** Recharger la page = module neuf (memoire perdue), localStorage conserve. */
const ouvrirPage = async (operateur = 'u1') => {
  const db = await import(`../../src/db.js?page=${++page}`)
  db.definirOperateur(operateur)
  return db
}
const MOUVEMENT = { id: 41, type: 'sortie', article_id: 'A1', quantite: 2, stock_apres: 7 }
const OK = { data: { mouvement: MOUVEMENT, stock: 7 }, error: null }
const COUPURE = () => new TypeError('Failed to fetch')
const REFUS = { data: null, error: { code: 'WMS01', hint: 'STOCK_INSUFFISANT', message: 'Stock insuffisant' } }
const SORTIE = { type: 'sortie', destination: { type: 'autre', texte: 'Essai' }, articleId: 'A1', articleName: 'Filtre', quantite: 2, stockInitial: 9 }
const cles = () => appels.map(a => a.parametres.p_cle)

beforeEach(() => { appels.length = 0; reponses = []; memoire.clear(); stockageEnPanne = false; stocksEnBase = [] })

test('chaque fonction transmet un uuid, nouveau apres chaque succes', async () => {
  const db = await ouvrirPage()
  const ordre = { id: 7, numero: 'OR2026122601', version: 1, pieces: [] }
  repondre(OK, OK, { data: { mouvements: [MOUVEMENT], stocks: { A1: 7 } }, error: null }, { data: ordre, error: null },
    { data: { ordre, mouvement: MOUVEMENT, stock: 7 }, error: null })
  await db.appliquerMouvement('stmf', SORTIE)
  await db.appliquerMouvement('stmf', SORTIE)
  await db.appliquerMouvements('stmf', [{ articleId: 'A1', quantite: 2 }], { type: 'sortie', destination: { type: 'autre', texte: 'Essai' } })
  await db.creerOrdreReparation('stmf', { machine: 'PELLE' })
  await db.sortirPieceOrdre(7, 'A1')
  for (const c of cles()) assert.match(c, UUID)
  assert.equal(new Set(cles()).size, 5)
})

test('coupure reseau : meme cle au nouvel essai, reponse signalee comme reprise, puis cle neuve', async () => {
  const db = await ouvrirPage()
  repondre(COUPURE(), { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } }, OK, OK)
  await assert.rejects(db.appliquerMouvement('stmf', SORTIE), /ne sera comptée qu'une fois/)
  await assert.rejects(db.appliquerMouvement('stmf', SORTIE), /Base injoignable/)
  assert.equal((await db.appliquerMouvement('stmf', SORTIE)).reprise, true)
  assert.equal((await db.appliquerMouvement('stmf', SORTIE)).reprise, undefined)
  const [a, b, c, d] = cles()
  assert.deepEqual([b, c], [a, a])
  assert.notEqual(d, a)
})

test('rechargement de page apres une coupure : meme cle, meme si le stock catalogue a change', async () => {
  repondre(COUPURE(), OK)
  await assert.rejects((await ouvrirPage()).appliquerMouvement('stmf', SORTIE))
  await (await ouvrirPage()).appliquerMouvement('stmf', { ...SORTIE, stockInitial: 3 })
  assert.equal(cles()[1], cles()[0])
})

test('page fermee pendant l\'envoi (aucune reponse) : la cle etait deja conservee', async () => {
  const db = await ouvrirPage()
  repondre({ data: null, error: { message: 'jamais lue' } }, OK)
  const envoi = db.appliquerMouvement('stmf', SORTIE)
  await (await ouvrirPage()).appliquerMouvement('stmf', SORTIE).catch(() => {})
  await envoi.catch(() => {})
  assert.equal(cles()[1], cles()[0])
})

test('donnees modifiees apres une coupure : autre cle ; donnees d\'origine : cle d\'origine', async () => {
  const db = await ouvrirPage()
  repondre(COUPURE(), COUPURE(), COUPURE(), COUPURE())
  for (const m of [SORTIE, { ...SORTIE, quantite: 3 }, SORTIE]) await assert.rejects(db.appliquerMouvement('stmf', m))
  await assert.rejects(db.appliquerMouvement('claisse_rail', SORTIE))
  const [a, b, c, d] = cles()
  assert.equal(c, a)
  assert.equal(new Set([a, b, d]).size, 3)
})

test('refus metier : cle neuve au nouvel essai', async () => {
  const db = await ouvrirPage()
  repondre(REFUS, OK)
  await assert.rejects(db.appliquerMouvement('stmf', SORTIE), e => e.hint === 'STOCK_INSUFFISANT')
  await db.appliquerMouvement('stmf', SORTIE)
  assert.notEqual(cles()[1], cles()[0])
})

test('reponse ambigue (illisible, passerelle, connexion a la base perdue) : la cle est gardee', async () => {
  const db = await ouvrirPage()
  repondre({ data: { mouvement: MOUVEMENT }, error: null }, { data: null, error: { message: '<html>502</html>' } },
    { data: null, error: { code: '08006', message: 'connection failure' } }, { data: null, error: { code: 'PGRST001', message: 'x' } }, OK)
  for (let i = 0; i < 4; i++) await assert.rejects(db.appliquerMouvement('stmf', SORTIE))
  await db.appliquerMouvement('stmf', SORTIE)
  assert.equal(new Set(cles()).size, 1)
})

test('reprise : le stock rendu est celui de la base, pas celui (perime) du premier envoi', async () => {
  const db = await ouvrirPage()
  repondre(COUPURE(), OK)
  await assert.rejects(db.appliquerMouvement('stmf', SORTIE))
  stocksEnBase = [{ article_id: 'A1', stock: 4 }]
  assert.equal((await db.appliquerMouvement('stmf', SORTIE)).stock, 4)
})

test('changement d\'utilisateur sur le meme poste : la cle en attente n\'est ni reprise ni perdue', async () => {
  const db = await ouvrirPage('u1')
  repondre(COUPURE(), OK, OK)
  await assert.rejects(db.appliquerMouvement('stmf', SORTIE))
  db.definirOperateur('u2')
  await db.appliquerMouvement('stmf', SORTIE)
  db.definirOperateur('u1')
  await db.appliquerMouvement('stmf', SORTIE)
  assert.notEqual(cles()[1], cles()[0])
  assert.equal(cles()[2], cles()[0])
})

test('stockage du navigateur bloque ou illisible : l\'envoi fonctionne, cle gardee en memoire', async () => {
  const db = await ouvrirPage()
  stockageEnPanne = true
  repondre(COUPURE(), OK, OK)
  await assert.rejects(db.appliquerMouvement('stmf', SORTIE), /Base injoignable/)
  await db.appliquerMouvement('stmf', SORTIE)
  assert.equal(cles()[1], cles()[0])
  stockageEnPanne = false
  for (const c of [...memoire.keys(), 'clmtp:operations-en-attente']) memoire.set(c, '{pas du json')
  await db.appliquerMouvement('stmf', SORTIE)
  assert.match(cles()[2], UUID)
})

test('sans crypto.randomUUID (poste en http sur le reseau local) : uuid valide quand meme', async () => {
  const db = await ouvrirPage()
  const origine = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  const vraie = globalThis.crypto
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: t => vraie.getRandomValues(t) } })
  try {
    repondre(OK)
    await db.appliquerMouvement('stmf', SORTIE)
  } finally { Object.defineProperty(globalThis, 'crypto', origine) }
  assert.match(cles()[0], UUID)
})

// ── Destination d'une sortie ──
const VERS_OR = { ...SORTIE, destination: { type: 'or', id: 5 } }

test('destination changee apres une coupure : meme cle et destination de depart, meme page rechargee', async () => {
  repondre(COUPURE(), OK, OK)
  await assert.rejects((await ouvrirPage()).appliquerMouvement('stmf', VERS_OR), e => e.resultatInconnu)
  const db = await ouvrirPage()
  await db.appliquerMouvement('stmf', SORTIE)
  assert.equal(cles()[1], cles()[0])
  assert.deepEqual(appels[1].parametres.p_destination, { type: 'or', id: 5 })
  await db.appliquerMouvement('stmf', SORTIE)
  assert.notEqual(cles()[2], cles()[0])
  assert.deepEqual(appels[2].parametres.p_destination, SORTIE.destination)
})

test('sortie sans destination : refusee sans aucun appel ; entree : aucun parametre de destination', async () => {
  const db = await ouvrirPage()
  await assert.rejects(db.appliquerMouvement('stmf', { ...SORTIE, destination: undefined }), e => e.hint === 'DESTINATION_REQUISE')
  await assert.rejects(db.appliquerMouvements('stmf', [{ articleId: 'A1', quantite: 2 }], { type: 'sortie' }), e => e.hint === 'DESTINATION_REQUISE')
  assert.equal(appels.length, 0)
  repondre(OK)
  await db.appliquerMouvement('stmf', { ...SORTIE, type: 'entree' })
  assert.ok(!('p_destination' in appels[0].parametres))
})

test('base sans la migration : refus clair, un seul appel, jamais de repli sans destination', async () => {
  const db = await ouvrirPage()
  const ABSENTE = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }
  repondre(ABSENTE, ABSENTE)
  await assert.rejects(db.appliquerMouvement('stmf', VERS_OR), e => /pas encore à jour/.test(e.message) && !e.resultatInconnu)
  assert.equal(appels.length, 1)
  await assert.rejects(db.listerDestinations('stmf'), /pas encore à jour/)
})

test("sortie vers un OR : l'OR a jour est rendu ; ORDRE_CLOS libere la cle", async () => {
  const db = await ouvrirPage()
  const CLOS = { data: null, error: { code: 'WMS05', hint: 'ORDRE_CLOS', message: "L'ordre OR-5 est terminé" } }
  repondre(CLOS, { data: { ...OK.data, ordre: { id: 5, numero: 'OR-5', version: 2, pieces: [{ id: 'A1', sortie: true }] } }, error: null })
  await assert.rejects(db.appliquerMouvement('stmf', VERS_OR), e => e.hint === 'ORDRE_CLOS')
  const r = await db.appliquerMouvement('stmf', VERS_OR)
  assert.notEqual(cles()[1], cles()[0])
  assert.equal(r.ordre.pieces[0].id, 'A1')
})
