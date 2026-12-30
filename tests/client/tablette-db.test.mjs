import { test, mock } from 'node:test'
import assert from 'node:assert/strict'

const envois = [], journal = []; let reponse = { data: null, error: null }
mock.module('../../src/supabase.js', { namedExports: { supabase: { rpc: async (f, p) => { envois.push({ f, p }); return typeof reponse === 'function' ? reponse() : reponse } } } })
for (const niveau of ['log', 'warn', 'error', 'info']) console[niveau] = (...a) => journal.push(JSON.stringify(a))
const db = await import('../../src/tabletteDb.js')
const rend = data => { reponse = { data, error: null } }, refuse = error => { reponse = { data: null, error } }

test('état : tablette, compte ordinaire, fonction absente de la base', async () => {
  rend({ tablette: false }); assert.equal(await db.etatTablette(), null)
  rend({ tablette: true, site: 'stmf', nom: 'Atelier', session: null }); assert.deepEqual(await db.etatTablette(), { site: 'stmf', nom: 'Atelier' })
  refuse({ code: 'PGRST202', message: 'x' }); assert.equal(await db.etatTablette(), null)
  refuse({ message: 'Failed to fetch' }); await assert.rejects(db.etatTablette())
  rend(null); await assert.rejects(db.etatTablette())
})

test('ouverture : le code et le jeton ne vont ni dans la console ni dans l\'erreur', async () => {
  rend({ ok: true, jeton: 'SECRET-J', personne: { id: 3, nom: 'A B' }, expire_dans_s: 120 })
  assert.equal((await db.ouvrirSession(3, '4817')).jeton, 'SECRET-J')
  assert.deepEqual(envois.at(-1), { f: 'ouvrir_session_tablette', p: { p_personne_id: 3, p_code: '4817' } })
  refuse({ message: 'Failed to fetch', details: 'corps 4817' })
  await assert.rejects(db.ouvrirSession(3, '4817'), e => !/4817/.test(JSON.stringify({ ...e, m: e.message })))
  rend({ ok: true }); await assert.rejects(db.ouvrirSession(3, '4817'))
  refuse({ code: 'WMS07', hint: 'SESSION_INVALIDE', message: 'x SECRET-J' }); await assert.rejects(db.mesChronos('SECRET-J'))
  assert.doesNotMatch(journal.join(), /4817|SECRET-J/)
})

test('erreurs : refus certain ou doute, messages utiles', async () => {
  const lever = async e => { refuse(e); return db.ecrire('tablette_sortir', {}).catch(x => x) }
  const stock = await lever({ code: 'WMS01', hint: 'STOCK_INSUFFISANT', message: 'm', details: '{"article_id":"A1","disponible":1.5,"demande":2}' })
  assert.equal(stock.refusCertain, true); assert.match(stock.message, /1,5/)
  assert.match((await lever({ code: 'WMS03', hint: 'ARTICLE_INCONNU', message: 'm' })).message, /magasin/)
  assert.equal((await lever({ code: '22023', hint: 'TECHNICIEN_INCONNU', message: 'Texte du serveur' })).message, 'Texte du serveur')
  const panne = await lever({ message: 'Failed to fetch' })
  assert.equal(panne.refusCertain, false); assert.equal(panne.resultatInconnu, true)
  assert.equal((await lever({ code: '08006', message: 'x' })).resultatInconnu, true)
  reponse = () => { throw new Error('coupure') }; assert.equal((await db.ecrire('tablette_sortir', {}).catch(x => x)).resultatInconnu, true)
})

test('écriture : réponse illisible = doute, réponse lisible convertie', async () => {
  rend({}); assert.equal((await db.ecrire('tablette_sortir', {}).catch(x => x)).resultatInconnu, true)
  rend({ mouvements: [{ id: 1 }], stocks: { A1: '2.500' } }); assert.deepEqual((await db.ecrire('tablette_sortir', {})).stocks, { A1: 2.5 })
  rend({ id: 5, numero: 'OR-1', version: 2, type_panne: 'Vidange', techniciens_retires: [{ nom: 'A' }] })
  const r = await db.ecrire('tablette_modifier_ordre', {}); assert.equal(r.ordre.typePanne, 'Vidange'); assert.equal(r.techniciensRetires.length, 1)
  await assert.rejects(db.ecrire('sortir_stock', {}), /fonction/i)
})
