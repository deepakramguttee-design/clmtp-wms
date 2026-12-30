// Migration 20261227230000 : valeur_stock rend les mêmes chiffres que valoriserStock (src/valeurStock.js), sans montrer les lots.
import { test, describe, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { arrondiCentimes, valoriserStock } from '../../src/valeurStock.js'
import { demarrerBase } from './harness.mjs'

const lire = chemin => readFile(new URL(`../../${chemin}`, import.meta.url), 'utf8')
const NOM = '20261227230000_valeur_stock'
const SITE = 'stmf'
const lot = (id, article_id, qty_restante, prix_unitaire, date_achat = '2026-01-01', plus) => ({ id, article_id, qty_restante, prix_unitaire, date_achat, site_id: SITE, clos: false, ...plus })

describe('40 — valeur du stock', { timeout: 180_000 }, () => {
  let base
  const u = {}
  const valeur = (qui, site = SITE) => base.commeUtilisateur(qui, async c => (await c.query('SELECT public.valeur_stock(p_site => $1) AS r', [site])).rows[0].r)
  const refuse = (promesse, code, hint) => assert.rejects(promesse, e => { assert.deepEqual([e.code, e.hint], [code, hint]); return true })
  const vider = () => base.sql('TRUNCATE public.lots_achat, public.catalogues, public.stock_overrides')
  /** articles : { id, stock, prix, actif?, site? } ; stock dans stock_overrides, ou seulement au catalogue si « auCatalogue ». */
  const poser = async (articles, lots, { auCatalogue = false } = {}) => {
    await vider()
    const json = JSON.stringify(articles.map(a => ({ actif: true, site: SITE, ...a })))
    await base.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, stock, prix_ht, actif)
      SELECT site, id, id, CASE WHEN $2 THEN stock ELSE 777 END, prix, actif FROM jsonb_to_recordset($1::jsonb) x(site text, id text, stock numeric, prix numeric, actif boolean)`, [json, auCatalogue])
    if (!auCatalogue) await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock)
      SELECT id, site, stock FROM jsonb_to_recordset($1::jsonb) x(site text, id text, stock numeric)`, [json])
    await base.sql(`INSERT INTO public.lots_achat (id, article_id, article_name, qty_initiale, qty_restante, prix_unitaire, date_achat, site_id, clos)
      SELECT id, article_id, article_id, GREATEST(qty_restante, 1), qty_restante, prix_unitaire, date_achat, site_id, clos
        FROM jsonb_to_recordset($1::jsonb) x(id bigint, article_id text, qty_restante numeric, prix_unitaire numeric, date_achat date, site_id text, clos boolean)`, [JSON.stringify(lots)])
  }
  /** Le résultat de la base doit être celui de l'écran ; rendu pour les valeurs attendues. */
  const comparer = async (articles, lots, options) => {
    await poser(articles, lots, options)
    const js = valoriserStock(articles, lots), sql = await valeur(u.tech)
    assert.deepEqual(Object.keys(sql).sort(), ['au_catalogue', 'sans_prix', 'total'], 'seulement les totaux')
    assert.deepEqual([arrondiCentimes(sql.total), sql.au_catalogue, sql.sans_prix], [arrondiCentimes(js.total), js.auCatalogue, js.manquants])
    return [sql.total, sql.au_catalogue, sql.sans_prix]
  }
  const val = (stock, prix, lots, options) => comparer([{ id: 'A', stock, prix }], lots, options)

  before(async () => {
    base = await demarrerBase()
    for (const [cle, role, site] of [['admin', 'admin', 'claisse_rail'], ['mag', 'magasinier', SITE], ['tech', 'technicien', SITE], ['lecteur', 'lecteur', SITE], ['loin', 'technicien', 'claisse_rail'], ['sable', 'technicien', 'clmtp_sable']]) {
      u[cle] = await base.creerUtilisateur({ role, site })
    }
    u.inactif = await base.creerUtilisateur({ role: 'technicien', site: SITE, actif: false })
  })
  beforeEach(vider)
  after(() => base?.arreter())

  test('lots exacts, insuffisants, ou absents', async () => {
    assert.deepEqual(await val(5, 99, [lot(1, 'A', 2, 10), lot(2, 'A', 3, 20)]), [80, 0, 0])
    assert.deepEqual(await val(5, 7, [lot(1, 'A', 2, 10)]), [41, 1, 0])
    assert.deepEqual(await val(5, 7, []), [35, 1, 0])
  })

  test('lots superieurs au stock : jamais plus que le stock, les plus recents restent', async () => {
    const l = [lot(3, 'A', 2, 30, '2026-03-01'), lot(1, 'A', 4, 10, '2026-01-01'), lot(2, 'A', 4, 20, '2026-03-01')]
    assert.deepEqual(await val(3, 99, l), [80, 0, 0])
    assert.deepEqual(await val(0, 99, l), [0, 0, 0])
    assert.deepEqual(await val(3, 99, l, { auCatalogue: true }), [80, 0, 0], 'sans ligne de stock : celui du catalogue')
    assert.deepEqual(await val(-2, 99, l, { auCatalogue: true }), [0, 0, 0])
  })

  test('sans prix : compte 0 et reste signale ; lot sans prix au prix catalogue ; un lot a 0 est un vrai prix', async () => {
    assert.deepEqual(await val(5, null, []), [0, 0, 1])
    assert.deepEqual(await val(5, 0, [lot(1, 'A', 2, 10)]), [20, 0, 1])
    assert.deepEqual(await val(2, 7, [lot(1, 'A', 2, null)]), [14, 1, 0])
    assert.deepEqual(await val(2, 7, [lot(1, 'A', 2, 0)]), [0, 0, 0])
    assert.deepEqual(await val(0, null, []), [0, 0, 0])
    // Le lot sans prix, plus recent, prend sa part du stock : l'ancien lot n'en couvre que le reste.
    assert.deepEqual(await val(3, 7, [lot(1, 'A', 5, 10), lot(2, 'A', 2, null, '2026-02-01')]), [24, 1, 0])
  })

  test('lots clos ou vides ignores, quantites decimales, prix a 6 decimales', async () => {
    assert.deepEqual(await val('0.3', 5, [lot(1, 'A', 9, 1, '2026-01-01', { clos: true }), lot(2, 'A', '0.1', '10.0000'), lot(3, 'A', '0.2', '10.0000'), lot(4, 'A', 0, 50)]), [3, 0, 0])
    assert.deepEqual(await val(1000, 1, [lot(1, 'A', 1000, 0.006)]), [6, 0, 0])
  })

  test('article retire et autre site hors du total', async () => {
    await poser([{ id: 'A', stock: 2, prix: 5 }, { id: 'R', stock: 9, prix: 5, actif: false }, { id: 'A', stock: 9, prix: 5, site: 'claisse_rail' }],
      [lot(1, 'A', 9, 100, '2026-05-01', { site_id: 'claisse_rail' }), lot(2, 'R', 9, 100)])
    assert.deepEqual(await valeur(u.tech), { total: 10, au_catalogue: 1, sans_prix: 0 })
    assert.deepEqual(await valeur(u.admin, 'claisse_rail'), { total: 900, au_catalogue: 0, sans_prix: 0 })
  })

  test('droits : son site seulement ; lecteur, compte desactive et anonyme refuses ; aucun lot lisible autrement', async () => {
    await val(5, 7, [lot(1, 'A', 2, 10)])
    for (const qui of [u.mag, u.tech, u.admin]) assert.equal((await valeur(qui)).total, 41)
    await refuse(valeur(u.loin), '42501', 'SITE_INTERDIT')
    await refuse(valeur(u.admin, 'nulle_part'), '42501', 'SITE_INTERDIT')
    await refuse(valeur(u.tech, ' '), '22023', 'PARAMETRE_INVALIDE')
    await refuse(valeur(u.tech, null), '22023', 'PARAMETRE_INVALIDE')
    await refuse(valeur(u.lecteur), '42501', 'ROLE_INTERDIT')
    await refuse(valeur(u.inactif), '42501', 'COMPTE_INACTIF')
    await assert.rejects(base.commeAnonyme(c => c.query('SELECT public.valeur_stock($1)', [SITE])), e => e.code === '42501' && /permission denied/.test(e.message))
    assert.equal(await base.commeUtilisateur(u.tech, async c => (await c.query('SELECT * FROM public.lots_achat')).rows.length), 0)
  })

  test('clmtp_sable : null tant que son stock n\'a pas ete remplace', async () => {
    assert.equal(await valeur(u.sable, 'clmtp_sable'), null)
    const lignes = JSON.stringify([{ id: 'S', nom: 'S', stock: 2, prix: 3 }])
    await base.commeUtilisateur(u.admin, async c => {
      const { empreinte } = (await c.query(`SELECT public.apercu_remplacement_stock('clmtp_sable', $1) AS r`, [lignes])).rows[0].r
      await c.query(`SELECT public.remplacer_stock(p_site => 'clmtp_sable', p_lignes => $1, p_depart => '[]', p_empreinte => $2, p_cle => gen_random_uuid())`, [lignes, empreinte])
    })
    assert.equal((await valeur(u.sable, 'clmtp_sable')).total, 6)
  })

  test('5 225 articles et 3 752 lots : memes chiffres que l\'ecran, temps mesure', async t => {
    let graine = 7
    const alea = n => (graine = (graine * 48271) % 2147483647) % n
    const articles = Array.from({ length: 5225 }, (_, i) => ({ id: `A${i}`, stock: alea(4) === 0 ? 0 : alea(40000) / 1000, prix: [null, 0, alea(1e6) / 1000, alea(1e5) / 1e6, alea(5000)][alea(5)] }))
    const lots = Array.from({ length: 3752 }, (_, i) => lot(i + 1, `A${alea(2600)}`, alea(20000) / 1000, alea(12) === 0 ? null : alea(1e7) / 1e4,
      `2026-0${1 + alea(9)}-0${1 + alea(9)}`, { clos: alea(15) === 0 }))
    const [total, auCatalogue, sansPrix] = await comparer(articles, lots)
    assert.ok(total > 0 && auCatalogue > 500 && sansPrix > 500)
    const durees = []
    for (let i = 0; i < 10; i++) { const debut = performance.now(); await valeur(u.tech); durees.push(performance.now() - debut) }
    durees.sort((a, b) => a - b)
    t.diagnostic(`valeur_stock : median ${durees[5].toFixed(0)} ms, max ${durees[9].toFixed(0)} ms`)
    assert.ok(durees[5] < 500, `trop lent : ${durees}`)
  })

  test('rejouable, retour arriere rejouable, prerequis exige', async () => {
    const [migration, retour] = [await lire(`supabase/migrations/${NOM}.sql`), await lire(`supabase/rollback/${NOM}.down.sql`)]
    const etat = async () => (await base.sql(`SELECT p.provolatile::text AS v, p.prosecdef AS d, p.proconfig::text AS c,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') AS connecte, has_function_privilege('anon', p.oid, 'EXECUTE') AS anonyme FROM pg_proc p WHERE p.proname = 'valeur_stock'`))
    const attendu = [{ v: 's', d: true, c: '{"search_path=public, pg_temp",enable_nestloop=off}', connecte: true, anonyme: false }]
    await base.sql(migration); await base.sql(migration)
    assert.deepEqual(await etat(), attendu)
    await base.sql(retour); await base.sql(retour)
    assert.deepEqual(await etat(), [])
    await base.sql(migration)
    assert.deepEqual(await etat(), attendu)
    const nue = await demarrerBase({ migration: false })
    try { await assert.rejects(nue.sql(migration), e => e.code === 'WMS09') } finally { await nue.arreter() }
  })
})
