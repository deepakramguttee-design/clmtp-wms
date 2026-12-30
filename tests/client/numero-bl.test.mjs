// N° de BL cote client : normalisation, transmission, cle anti double envoi, alerte de doublon et panne de
// la verification (jamais confondue avec « pas de doublon »). Client Supabase SIMULE : aucun acces reseau.
import { test, mock, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

const appels = []
let reponses = []
const repondre = (...liste) => { reponses = liste }
mock.module('../../src/supabase.js', { namedExports: { supabase: {
  rpc: async (fonction, parametres) => {
    appels.push({ fonction, parametres })
    const r = reponses.shift()
    if (r instanceof Error) throw r
    return r
  },
} } })
globalThis.window = new EventTarget()
mock.method(console, 'error', () => {})
mock.method(console, 'warn', () => {})

const { normaliserNumBl, NUM_BL_MAX } = await import('../../src/numeroBl.js')
const { chercherDoublonsBl, controlerBl } = await import('../../src/doublonsBl.js')
const db = await import('../../src/db.js')
const bandeau = []
globalThis.window.addEventListener(db.EVENEMENT_ERREUR_BASE, e => bandeau.push(e.detail.message))

beforeEach(() => { appels.length = 0; reponses = []; bandeau.length = 0 })

const DOUBLON = { id: 9, created_at: '2026-12-20T09:15:00Z', article_id: 'A1', article_name: 'Filtre', quantite: 600,
  num_bl: 'BL-7', fournisseur: 'KRAMP', auteur: 'Camille Durand', fournisseur_inconnu: false }
const ARTICLES = [{ articleId: 'A1', fournisseur: 'KRAMP' }]
const ENTREE = { type: 'entree', articleId: 'A1', articleName: 'Filtre', quantite: 600, numBl: 'BL-7' }
const COUPURE = () => new TypeError('Failed to fetch')

test('normaliserNumBl : blancs de bord retires, vide = null', () => {
  assert.equal(normaliserNumBl(' \u00a0Bl 7\r\n'), 'Bl 7')
  for (const vide of ['', '  \n', null, undefined]) assert.equal(normaliserNumBl(vide), null)
  assert.equal(NUM_BL_MAX, 100)
})

test('le BL est transmis normalise, seul ou en lot', async () => {
  repondre({ data: { mouvement: { id: 1 }, stock: 5 }, error: null }, { data: { mouvements: [], stocks: {} }, error: null })
  await db.appliquerMouvement('stmf', { ...ENTREE, numBl: ' BL-7 ' })
  await db.appliquerMouvements('stmf', [{ articleId: 'A1', quantite: 1 }], { type: 'entree', numBl: ' BL-7 ' })
  assert.deepEqual(appels.map(a => a.parametres.p_num_bl), ['BL-7', 'BL-7'])
})

test('apres une coupure : meme BL = meme cle, autre BL = autre cle (seul ou en lot)', async () => {
  repondre(...Array.from({ length: 6 }, COUPURE))
  for (const numBl of ['BL-7', 'BL-8', ' BL-7 ']) await assert.rejects(db.appliquerMouvement('stmf', { ...ENTREE, numBl }))
  for (const numBl of ['BL-7', 'BL-8', ' BL-7 ']) await assert.rejects(db.appliquerMouvements('stmf', [{ articleId: 'A1', quantite: 1 }], { type: 'entree', numBl }))
  const cles = appels.map(a => a.parametres.p_cle)
  for (const [a, b, c] of [cles.slice(0, 3), cles.slice(3)]) {
    assert.notEqual(b, a)
    assert.equal(c, a)
  }
})

test('chercherDoublonsBl : parametres du contrat, reponse du serveur', async () => {
  repondre({ data: { total: 1, doublons: [DOUBLON] }, error: null })
  assert.deepEqual(await chercherDoublonsBl('stmf', 'BL-7', [...ARTICLES, { articleId: 'B2' }]), { total: 1, doublons: [DOUBLON] })
  assert.deepEqual(appels, [{ fonction: 'chercher_doublons_bl', parametres: {
    p_site: 'stmf', p_num_bl: 'BL-7', p_articles: [{ article_id: 'A1', fournisseur: 'KRAMP' }, { article_id: 'B2', fournisseur: '' }] } }])
})

test('chercherDoublonsBl : panne, refus ou reponse illisible -> erreur explicite, sans le bandeau « action non enregistree »', async () => {
  const cas = [COUPURE(), { data: null, error: { code: 'PGRST202', message: 'fonction absente' } }, { data: null, error: null },
    { data: {}, error: null }, { data: { total: 0 }, error: null }, { data: { total: 2, doublons: [] }, error: null }, undefined]
  for (const reponse of cas) {
    repondre(reponse)
    await assert.rejects(chercherDoublonsBl('stmf', 'BL-7', ARTICLES), e => e instanceof db.ErreurBase && /vérifi/i.test(e.message))
  }
  assert.deepEqual(bandeau, [])
})

test('controlerBl : sans BL aucune recherche ; sans doublon aucune question', async () => {
  const demander = mock.fn(async () => false)
  assert.equal(await controlerBl('stmf', '  ', ARTICLES, demander), true)
  assert.equal(appels.length, 0)
  repondre({ data: { total: 0, doublons: [] }, error: null })
  assert.equal(await controlerBl('stmf', ' BL-7 ', ARTICLES, demander), true)
  assert.equal(appels[0].parametres.p_num_bl, 'BL-7')
  assert.equal(demander.mock.callCount(), 0)
})

test('controlerBl : doublon -> la reponse de l\'utilisateur decide', async () => {
  for (const choix of [true, false]) {
    const demander = mock.fn(async () => choix)
    repondre({ data: { total: 1, doublons: [DOUBLON] }, error: null })
    assert.equal(await controlerBl('stmf', 'BL-7', ARTICLES, demander), choix)
    assert.deepEqual(demander.mock.calls[0].arguments, [{ numBl: 'BL-7', total: 1, doublons: [DOUBLON], panne: '' }])
  }
})

test('controlerBl : panne -> l\'utilisateur est prevenu et decide, jamais un « pas de doublon » silencieux', async () => {
  for (const choix of [true, false]) {
    const demander = mock.fn(async () => choix)
    repondre(COUPURE())
    assert.equal(await controlerBl('stmf', 'BL-7', ARTICLES, demander), choix)
    const [question] = demander.mock.calls[0].arguments
    assert.match(question.panne, /Failed to fetch/)
    assert.equal(question.total, 0)
  }
})

// Rendu reel du composant (JSX compile par Vite, sans la configuration du projet ni serveur a l'ecoute).
let vite, rendre
before(async () => {
  const { createServer } = await import('vite')
  vite = await createServer({ configFile: false, logLevel: 'error', appType: 'custom', optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, esbuild: { jsx: 'automatic' } })
  const { FenetreControleBl } = await vite.ssrLoadModule('/src/components/ControleBl.jsx')
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  rendre = question => renderToStaticMarkup(createElement(FenetreControleBl, { question, onReponse: () => {} }))
})
after(() => vite?.close())

test('fenetre : date, quantite, auteur, fournisseur inconnu et les deux choix', () => {
  const html = rendre({ numBl: 'BL-7', total: 3, panne: '', doublons: [DOUBLON, { ...DOUBLON, id: 8, auteur: null, fournisseur_inconnu: true }] })
  for (const attendu of ['BL-7', '20/12/2026', '600', 'Camille Durand', 'auteur non enregistré', 'Fournisseur inconnu', '1 autre', 'Enregistrer quand même', 'Annuler']) {
    assert.ok(html.includes(attendu), `${attendu} absent de ${html}`)
  }
  assert.equal(html.match(/Fournisseur inconnu/g).length, 1)
})

test('fenetre : en panne, dit que la verification n\'a pas eu lieu et n\'annonce aucun doublon', () => {
  const html = rendre({ numBl: 'BL-7', total: 0, doublons: [], panne: 'Failed to fetch' })
  assert.match(html, /non vérifié/i)
  assert.match(html, /Failed to fetch/)
  assert.doesNotMatch(html, /déjà (été )?saisi/i)
  assert.ok(html.includes('Enregistrer quand même') && html.includes('Annuler'))
})
