// Migration 20261227220000 : prix unitaires à 6 décimales, réimport sans changement annoncé, totaux au centime.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { demarrerBase } from './harness.mjs'

const lire = chemin => readFile(new URL(`../../${chemin}`, import.meta.url), 'utf8')
const NOM = '20261227220000_precision_prix'
const SITE = 'claisse_rail'
const article = (id, stock, prix) => ({ id, nom: `Article ${id}`, stock, prix, lots: [{ type: 'ouverture', date: null, quantite: stock, prix }] })
const FICHIER = [article('RG6', 1000, 0.006), article('JOINT', 10, 0.0049), article('CALC', 3, 0.7041666666666667), article('CENT', 4, 12.34)]
const COLONNES = { 'catalogues.prix_ht': 'numeric(15,6)', 'historique_prix.prix': 'numeric(15,6)', 'lots_achat.prix_unitaire': 'numeric(15,6)',
  'mouvements.cout_fifo': 'numeric(22,4)', 'mouvements.prix_unitaire': 'numeric(15,6)', 'prix_fournisseurs.prix': 'numeric(15,6)' }
const EN_LIGNE = { 'catalogues.prix_ht': 'numeric(10,2)', 'historique_prix.prix': 'numeric(10,2)', 'lots_achat.prix_unitaire': 'numeric(10,4)',
  'mouvements.cout_fifo': 'numeric(10,4)', 'mouvements.prix_unitaire': 'numeric(10,4)', 'prix_fournisseurs.prix': 'numeric(10,2)' }

/** Base avec les deux tables de prix hors baseline, telles qu'en ligne. */
async function preparer(options = {}) {
  const base = await demarrerBase({ migration: false, ...options })
  await base.sql(`CREATE TABLE public.prix_fournisseurs (id bigserial PRIMARY KEY, article_id text, prix numeric(10,2));
                  CREATE TABLE public.historique_prix (id bigserial PRIMARY KEY, article_id text, prix numeric(10,2))`)
  await base.appliquerMigrations()
  const admin = await base.creerUtilisateur({ role: 'admin', site: SITE })
  const rpc = (nom, args) => base.commeUtilisateur(admin, async c => {
    const cles = Object.keys(args)
    return (await c.query(`SELECT public.${nom}(${cles.map((k, i) => `${k} => $${i + 1}`)}) AS r`, Object.values(args))).rows[0].r
  })
  const apercu = lignes => rpc('apercu_remplacement_stock', { p_site: SITE, p_lignes: JSON.stringify(lignes) })
  const importer = async lignes => rpc('remplacer_stock', {
    p_site: SITE, p_lignes: JSON.stringify(lignes), p_depart: '[]', p_empreinte: (await apercu(lignes)).empreinte, p_cle: randomUUID() })
  const sortir = async (id, quantite) => {
    await rpc('appliquer_mouvement', { p_site: SITE, p_article_id: id, p_article_name: id, p_type: 'sortie', p_quantite: quantite })
    return (await base.sql(`SELECT cout_fifo FROM public.mouvements WHERE article_id = $1 AND type = 'sortie' ORDER BY id DESC LIMIT 1`, [id]))[0].cout_fifo
  }
  /** { article: [prix catalogue, prix du lot ouvert] } */
  const prix = async () => Object.fromEntries((await base.sql(
    `SELECT c.article_id, c.prix_ht, l.prix_unitaire FROM public.catalogues c JOIN public.lots_achat l USING (article_id, site_id)
      WHERE c.site_id = $1 AND NOT l.clos`, [SITE])).map(l => [l.article_id, [l.prix_ht, l.prix_unitaire]]))
  const types = async () => Object.fromEntries((await base.sql(
    `SELECT a.attrelid::regclass::text || '.' || a.attname AS nom, format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a
      WHERE a.attrelid::regclass::text || '.' || a.attname = ANY($1)`, [Object.keys(COLONNES)])).map(l => [l.nom, l.type]))
  return { base, apercu, importer, sortir, prix, types }
}

describe('39 — precision des prix', { timeout: 180_000 }, () => {
  let b
  before(async () => { b = await preparer(); await b.importer(FICHIER) })
  after(() => b?.base.arreter())

  test('le defaut existe sans la migration : prix arrondi, prix perdu, changements annonces', async () => {
    const sans = await preparer({ sauf: [`${NOM}.sql`] })
    try {
      assert.deepEqual(await sans.types(), EN_LIGNE)
      await sans.importer(FICHIER)
      const prix = await sans.prix()
      assert.equal(prix.RG6[0], 0.01)
      assert.equal(prix.JOINT[0], 0)
      assert.equal((await sans.apercu(FICHIER)).prix_changes, 3)
    } finally { await sans.base.arreter() }
  })

  test('colonnes elargies ; 0,006 garde tel quel au catalogue et dans le lot ; prix calcule arrondi a 6 decimales', async () => {
    assert.deepEqual(await b.types(), COLONNES)
    assert.deepEqual(await b.prix(), { RG6: [0.006, 0.006], JOINT: [0.0049, 0.0049], CALC: [0.704167, 0.704167], CENT: [12.34, 12.34] })
  })

  test('meme fichier reimporte : aucun changement de prix annonce, y compris apres un second import', async () => {
    assert.equal((await b.apercu(FICHIER)).prix_changes, 0)
    await b.importer(FICHIER)
    assert.equal((await b.apercu(FICHIER)).prix_changes, 0)
    assert.deepEqual((await b.prix()).CALC, [0.704167, 0.704167])
    assert.equal((await b.apercu([article('RG6', 1000, 0.007)])).prix_changes, 1, 'un vrai changement reste vu')
  })

  test('totaux au centime : valeur du stock et cout des sorties', async () => {
    const { lots } = await b.apercu(FICHIER)
    assert.equal(lots.valeur_totale, 57.52)   // 6 + 0,049 + 2,112501 + 49,36 = 57,521501
    assert.equal(await b.sortir('RG6', 100), 0.6)
    assert.equal(await b.sortir('RG6', 3), 0.02)
    assert.equal(await b.sortir('CALC', 3), 2.11)
  })

  test('prix au plafond et cout au-dela de l\'ancienne limite acceptes ; prix positif qui tomberait a 0 refuse', async () => {
    await b.importer([...FICHIER, article('CHER', 3, 100000000)])
    assert.deepEqual((await b.prix()).CHER, [100000000, 100000000])
    assert.equal(await b.sortir('CHER', 2), 200000000)
    await assert.rejects(b.apercu([article('MINI', 1, 0.0000001)]), e => e.code === '22023' && e.hint === 'LIGNE_INVALIDE')
    assert.equal((await b.apercu([article('ZERO', 1, 0)])).lots.lots_prix_zero, 1, 'un 0 ecrit reste accepte')
  })

  test('retour arriere refuse des qu\'un prix serait arrondi ou trop grand, colonne par colonne, sans rien changer', async () => {
    const retour = await lire(`supabase/rollback/${NOM}.down.sql`)
    const avant = await b.prix()
    await assert.rejects(b.base.sql(retour), e => {
      assert.equal(e.code, 'WMS09')
      for (const motif of [/catalogues\.prix_ht : \d+ valeur/, /lots_achat\.prix_unitaire : \d+ valeur/, /mouvements\.cout_fifo : 1 valeur/]) assert.match(e.message, motif)
      return true
    })
    await b.base.sql('ROLLBACK').catch(() => {})
    assert.deepEqual(await b.types(), COLONNES)
    assert.deepEqual(await b.prix(), avant)
    assert.equal((await b.apercu([article('CALC', 3, 0.7041666666666667)])).prix_changes, 0, 'la lecture arrondie reste en place')
  })

  test('retour arriere exact quand rien ne se perd, rejouable, puis re-application', async () => {
    const [migration, retour] = [await lire(`supabase/migrations/${NOM}.sql`), await lire(`supabase/rollback/${NOM}.down.sql`)]
    const sans = await preparer({ sauf: [`${NOM}.sql`] })
    const fonctions = () => sans.base.sql(`SELECT p.oid::regprocedure::text AS f, md5(p.prosrc) AS h, p.prosecdef, p.proacl::text AS acl,
      p.proconfig::text AS conf, p.provolatile::text AS v FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace ORDER BY 1`)
    try {
      await sans.importer([article('CENT', 4, 12.34)])
      const [fAvant, pAvant] = [await fonctions(), await sans.prix()]
      await sans.base.sql(migration); await sans.base.sql(migration)
      assert.deepEqual(await sans.types(), COLONNES)
      const noms = new Set(fAvant.map(x => x.f))
      const nouvelles = (await fonctions()).filter(x => !noms.has(x.f))
      assert.deepEqual(nouvelles.map(x => x.f), ['wms_prix_fichier(text)'])
      assert.doesNotMatch(nouvelles[0].acl, /authenticated|anon/)
      await sans.base.sql(retour); await sans.base.sql(retour)
      assert.deepEqual(await sans.types(), EN_LIGNE)
      assert.deepEqual(await fonctions(), fAvant)
      assert.deepEqual(await sans.prix(), pAvant)
      await sans.base.sql(migration)
      assert.deepEqual(await sans.types(), COLONNES)
    } finally { await sans.base.arreter() }
  })
})
