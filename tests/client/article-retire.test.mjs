// Refus ARTICLE_RETIRE : même message clair pour la réception, la sortie, le scanner et l'OR ; rien n'est compté.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { conclureEnvoi } from '../../src/receptionScan.js'

let refus; const appels = []
mock.module('../../src/supabase.js', { namedExports: { supabase: { rpc: async (f, p) => { appels.push(p); return { error: refus } } } } })
const memoire = {}
globalThis.localStorage = { getItem: c => memoire[c] ?? null, setItem: (c, v) => { memoire[c] = v } }
globalThis.window = new EventTarget(); let bandeaux = 0
window.addEventListener('clmtp:erreur-base', () => bandeaux++)
mock.method(console, 'warn', () => {}); mock.method(console, 'error', () => {})
const db = await import('../../src/db.js')
const base = { message: 'Article retiré du stock', code: 'WMS11', hint: 'ARTICLE_RETIRE' }
const m = { type: 'sortie', destination: { type: 'autre', texte: 'Essai' }, articleId: 'A-1', articleName: 'Filtre', quantite: 1 }

test("message : l'article est cité s'il est connu", async () => {
  for (const details of [{ article_id: 'A-1' }, '{"article_id":"A-1"}']) {
    refus = { ...base, details }
    for (const envoi of [() => db.appliquerMouvement('stmf', m), () => db.appliquerMouvements('stmf', [m], { type: 'entree' }), () => db.sortirPieceOrdre(6, 'A-1')])
      await assert.rejects(envoi, e => /A-1 a été retiré du stock\. Rien n'a été enregistré/.test(e.message) && e.hint === 'ARTICLE_RETIRE' && !e.resultatInconnu)
  }
  refus = base
  await assert.rejects(db.appliquerMouvement('stmf', m), /^ErreurBase: Article retiré du stock\. Rien n'a été enregistré/)
  assert.equal(bandeaux, 0)
  assert.notEqual(appels.at(-1).p_cle, appels[0].p_cle)
})

test('réception par scan : la liste redevient modifiable, ses lignes sont gardées', async () => {
  const liste = { cle: 'c', etat: 'envoi', envoi: {}, lignes: [{ id: 1 }], aTraiter: [], numBl: 'BL1', numBdc: '', prochainId: 2 }
  refus = { ...base, details: { article_id: 'A-1' } }
  const echec = await db.appliquerMouvements('stmf', [m], { type: 'entree' }, { cle: 'c', reprise: false }).catch(e => e)
  const suite = conclureEnvoi(liste, echec)
  assert.equal(suite.etat, 'saisie'); assert.deepEqual(suite.lignes, liste.lignes)
})
