// La base dit si elle fait foi pour clmtp_sable (catalogue_en_base). Sans réponse, l'app ne devine pas.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'

const memoire = new Map(); let enPanne = false
globalThis.localStorage = {
  getItem: c => { if (enPanne) throw new Error('bloqué'); return memoire.get(c) ?? null },
  setItem: (c, v) => { if (enPanne) throw new Error('plein'); memoire.set(c, String(v)) }, removeItem: c => { memoire.delete(c) },
}
let reponse; const appels = []
mock.module('../../src/supabase.js', { namedExports: { supabase: { rpc: async (f, p) => { appels.push([f, p]); if (reponse instanceof Error) throw reponse; return reponse } } } })
mock.method(console, 'error', () => {}); mock.method(console, 'warn', () => {})
globalThis.window = new EventTarget()
let bandeaux = 0
window.addEventListener('clmtp:erreur-base', () => bandeaux++)
const { lireSignal, oublierSignal } = await import('../../src/signalCatalogue.js')
const SABLE = 'clmtp_sable', PANNE = new Error('Failed to fetch')
const ABSENTE = { error: { code: 'PGRST202', message: 'Could not find the function' } }
const lire = r => { reponse = r; return lireSignal(SABLE) }

test('réponse de la base : suivie telle quelle', async () => {
  assert.deepEqual(await lire({ data: true }), { enBase: true, etat: 'confirme' })
  assert.deepEqual(await lire({ data: false }), { enBase: false, etat: 'confirme' })
  assert.deepEqual(appels.at(-1), ['catalogue_en_base', { p_site: SABLE }])
})

test('panne : dernière réponse connue, sinon liste actuelle et avertissement', async () => {
  await lire({ data: true })
  assert.deepEqual(await lire(PANNE), { enBase: true, etat: 'memoire' })
  await lire({ data: false })
  assert.deepEqual(await lire(PANNE), { enBase: false, etat: 'memoire' })
  oublierSignal(SABLE)
  assert.deepEqual(await lire(PANNE), { enBase: false, etat: 'inconnu' })
})

test("réponse qui n'est pas un booléen, ou refus : traités comme une panne", async () => {
  oublierSignal(SABLE)
  for (const r of [{ data: null }, { data: 'true' }, { data: [] }, { error: { code: '42501', hint: 'COMPTE_INACTIF', message: 'x' } }])
    assert.equal((await lire(r)).etat, 'inconnu')
})

test('fonction absente : affichage actuel, sans avertissement, même après une ancienne réponse', async () => {
  await lire({ data: true })
  assert.deepEqual(await lire(ABSENTE), { enBase: false, etat: 'absente' })
})

test('stockage du navigateur bloqué : aucune erreur, et pas de réponse inventée', async () => {
  oublierSignal(SABLE); enPanne = true
  assert.deepEqual(await lire({ data: true }), { enBase: true, etat: 'confirme' })
  assert.equal((await lire(PANNE)).etat, 'inconnu')
  enPanne = false
})

test('autres sites : toujours la base, sans appel ; aucun bandeau « rechargez la page »', async () => {
  const n = appels.length
  assert.deepEqual(await lireSignal('stmf'), { enBase: true, etat: 'confirme' })
  assert.equal(appels.length, n); assert.equal(bandeaux, 0)
})
