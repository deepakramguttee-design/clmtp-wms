// N° de BL fournisseur sur les entrees : enregistrement, normalisation, recherche de doublons (alerte, jamais
// un blocage), droits par role et par site, anti double envoi, rejeu de la migration et retour arriere.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { demarrerBase, listerMigrations } from './harness.mjs'

const SITE = 'claisse_rail'
const AUTRE_SITE = 'stmf'
const LONGUEUR_MAX = 100
const [MIGRATION] = listerMigrations()
const SQL_RETOUR_ARRIERE = fs.readFileSync(
  MIGRATION.replace(/migrations([\\/])/, 'rollback$1').replace(/\.sql$/, '.down.sql'), 'utf8')

/** Appel RPC en notation nommee, comme PostgREST. */
async function rpc(client, nom, args) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(
    `SELECT to_jsonb(r) AS r FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')}) r`, valeurs)
  return rows[0].r
}
const refuse = (promesse, code, hint) => assert.rejects(promesse, e => {
  assert.equal(e.code, code, e.message)
  if (hint !== undefined) assert.equal(e.hint, hint, e.message)
  return true
})

describe('24 — numero de BL', { timeout: 120_000 }, () => {
  let base, mag, admin
  const appel = (nom, args, qui = mag) => base.commeUtilisateur(qui, c => rpc(c, nom, args))
  const entree = (article, plus = {}, qui = mag) => appel('appliquer_mouvement', {
    p_site: SITE, p_article_id: article, p_article_name: `Nom ${article}`, p_type: 'entree', p_quantite: 600, p_fournisseur: 'KRAMP', ...plus }, qui)
  const chercher = (article, num, { fournisseur = 'KRAMP', site = SITE, qui = mag } = {}) => appel('chercher_doublons_bl', {
    p_site: site, p_num_bl: num, p_articles: [{ article_id: article, fournisseur }] }, qui)
  const mouvements = article => base.sql('SELECT * FROM public.mouvements WHERE article_id = $1 ORDER BY id', [article])

  before(async () => {
    base = await demarrerBase()
    mag = await base.creerUtilisateur({ role: 'magasinier', site: SITE, nom: 'Durand', prenom: 'Camille' })
    admin = await base.creerUtilisateur({ role: 'admin', site: 'clmtp_sable' })
  })
  after(() => base?.arreter())

  describe('enregistrement', () => {
    test('entree : BL enregistre sans les blancs de bord, interieur et casse conserves, auteur note par le serveur', async () => {
      const r = await entree('ENR-1', { p_num_bl: ' \t\u00a0Bl 2026/001\r\n' })
      assert.equal(r.mouvement.num_bl, 'Bl 2026/001')
      assert.equal(r.mouvement.auteur, 'Camille Durand')
      const [ligne] = await mouvements('ENR-1')
      assert.deepEqual([ligne.num_bl, ligne.auteur, ligne.fournisseur], ['Bl 2026/001', 'Camille Durand', 'KRAMP'])
    })

    test('BL absent, NULL, vide ou blanc : NULL en base', async () => {
      for (const plus of [{}, { p_num_bl: null }, { p_num_bl: '' }, { p_num_bl: ' \u00a0\n' }]) await entree('ENR-VIDE', plus)
      assert.deepEqual((await mouvements('ENR-VIDE')).map(m => m.num_bl), [null, null, null, null])
    })

    test(`longueur : ${LONGUEUR_MAX} caracteres acceptes (hors blancs de bord), un de plus refuse sans rien ecrire`, async () => {
      const max = 'B'.repeat(LONGUEUR_MAX)
      assert.equal((await entree('ENR-LONG', { p_num_bl: `  ${max}  ` })).mouvement.num_bl, max)
      await refuse(entree('ENR-LONG', { p_num_bl: `${max}B` }), '22023', 'PARAMETRE_INVALIDE')
      assert.equal((await mouvements('ENR-LONG')).length, 1)
    })

    test('sortie avec un BL : refus explicite, rien d\'ecrit ; BL vide accepte', async () => {
      await entree('ENR-SORTIE')
      const sortie = { p_type: 'sortie', p_quantite: 1 }
      await refuse(entree('ENR-SORTIE', { ...sortie, p_num_bl: 'BL-1' }), '22023', 'PARAMETRE_INVALIDE')
      assert.equal((await entree('ENR-SORTIE', { ...sortie, p_num_bl: ' ' })).mouvement.num_bl, null)
      assert.equal((await mouvements('ENR-SORTIE')).length, 2)
    })

    test('lot : BL commun, BL propre a une ligne prioritaire ; une sortie avec BL annule tout le lot', async () => {
      const ligne = (article_id, plus = {}) => ({ article_id, article_name: article_id, quantite: 2, ...plus })
      const r = await appel('appliquer_mouvements', { p_site: SITE, p_type: 'entree', p_num_bl: ' BL-LOT ',
        p_lignes: [ligne('LOT-A'), ligne('LOT-B', { num_bl: ' BL-B ' }), ligne('LOT-A')] })
      assert.deepEqual(r.mouvements.map(m => m.num_bl), ['BL-LOT', 'BL-B', 'BL-LOT'])
      await refuse(appel('appliquer_mouvements', { p_site: SITE, p_type: 'entree', p_num_bl: 'BL-LOT',
        p_lignes: [ligne('LOT-A'), ligne('LOT-B', { type: 'sortie' })] }), '22023', 'PARAMETRE_INVALIDE')
      assert.equal((await mouvements('LOT-A')).length, 2)
    })

    test('lot d\'achat cree par l\'entree : porte la reference saisie, a defaut le n° de BL', async () => {
      await entree('ENR-FIFO', { p_prix_unitaire: 2, p_num_bl: 'BL-F' })
      await entree('ENR-FIFO', { p_prix_unitaire: 2, p_num_bl: 'BL-F', p_reference: 'REF-9' })
      assert.deepEqual((await base.sql(`SELECT reference_bon FROM public.lots_achat WHERE article_id = 'ENR-FIFO' ORDER BY id`))
        .map(l => l.reference_bon), ['BL-F', 'REF-9'])
    })
  })

  describe('recherche de doublons', () => {
    test('trouve : date, quantite, auteur ; casse et espaces ignores ; l\'enregistrement reste possible', async () => {
      const { mouvement } = await entree('DBL-1', { p_num_bl: 'BL 2026-7' })
      const r = await chercher('DBL-1', ' bl2026\u00a0- 7 ', { fournisseur: ' Kr amp ' })
      assert.equal(r.total, 1)
      assert.deepEqual(r.doublons, [{ id: mouvement.id, created_at: mouvement.created_at, article_id: 'DBL-1', article_name: 'Nom DBL-1',
        quantite: 600, num_bl: 'BL 2026-7', fournisseur: 'KRAMP', auteur: 'Camille Durand', fournisseur_inconnu: false, source: 'mouvement' }])
      await entree('DBL-1', { p_num_bl: 'BL 2026-7' })
      assert.equal((await chercher('DBL-1', 'BL 2026-7')).total, 2)
    })

    test('pas de doublon : autre BL, autre article, autre fournisseur, sortie, entree sans BL', async () => {
      await entree('DBL-2', { p_num_bl: 'BL-2' })
      await entree('DBL-2')
      await base.sql(`INSERT INTO public.mouvements (type, article_id, article_name, fournisseur, quantite, stock_avant, stock_apres, site_id, num_bl)
        VALUES ('sortie', 'DBL-2', 'x', 'KRAMP', 1, 2, 1, $1, 'BL-S')`, [SITE])
      const rien = { total: 0, doublons: [] }
      assert.deepEqual(await chercher('DBL-2', 'BL-20'), rien)
      assert.deepEqual(await chercher('DBL-AUTRE', 'BL-2'), rien)
      assert.deepEqual(await chercher('DBL-2', 'BL-2', { fournisseur: 'ADPL' }), rien)
      assert.deepEqual(await chercher('DBL-2', 'BL-S'), rien)
    })

    test('fournisseur inconnu d\'un cote ou de l\'autre : alerte quand meme, en le precisant', async () => {
      await entree('DBL-3', { p_num_bl: 'BL-3' })
      await entree('DBL-4', { p_num_bl: 'BL-3', p_fournisseur: ' ' })
      for (const [article, fournisseur] of [['DBL-3', ''], ['DBL-3', null], ['DBL-4', 'KRAMP']]) {
        const r = await chercher(article, 'BL-3', { fournisseur })
        assert.deepEqual([r.total, r.doublons[0]?.fournisseur_inconnu], [1, true], `${article} / ${fournisseur}`)
      }
    })

    test('plusieurs articles : un article demande deux fois ne compte pas ses doublons deux fois, le plus recent d\'abord', async () => {
      for (const article of ['MUL-A', 'MUL-B', 'MUL-A']) await entree(article, { p_num_bl: 'BL-M' })
      const r = await appel('chercher_doublons_bl', { p_site: SITE, p_num_bl: 'BL-M', p_articles: [
        { article_id: 'MUL-A', fournisseur: 'KRAMP' }, { article_id: 'MUL-A' }, { article_id: 'MUL-B', fournisseur: 'KRAMP' }, { article_id: 'MUL-C' }] })
      assert.equal(r.total, 3)
      assert.deepEqual(r.doublons.map(d => [d.article_id, d.fournisseur_inconnu]), [['MUL-A', false], ['MUL-B', false], ['MUL-A', false]])
    })

    test('liste bornee a 20, total exact', async () => {
      await base.sql(`INSERT INTO public.mouvements (type, article_id, article_name, fournisseur, quantite, stock_avant, stock_apres, site_id, num_bl)
        SELECT 'entree', 'DBL-MASSE', 'x', '', 1, g, g + 1, $1, 'BL-X' FROM generate_series(1, 25) g`, [SITE])
      const r = await chercher('DBL-MASSE', 'BL-X')
      assert.deepEqual([r.total, r.doublons.length], [25, 20])
    })

    test('ligne ancienne sans site : rattachee a clmtp_sable ; auteur absent rendu NULL', async () => {
      await base.sql(`INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id, num_bl)
        VALUES ('entree', 'DBL-VIEUX', 'x', 1, 0, 1, NULL, 'BL-V')`)
      const r = await chercher('DBL-VIEUX', 'BL-V', { site: 'clmtp_sable', qui: admin })
      assert.deepEqual([r.total, r.doublons[0].auteur], [1, null])
    })

    test('parametres invalides : refus explicite, jamais « aucun doublon »', async () => {
      const cas = [{ p_num_bl: '  ' }, { p_num_bl: null }, { p_num_bl: 'B'.repeat(LONGUEUR_MAX + 1) }, { p_articles: null }, { p_articles: [] },
        { p_articles: {} }, { p_articles: [null] }, { p_articles: [{ fournisseur: 'x' }] }, { p_articles: [{ article_id: 7 }] },
        { p_articles: Array.from({ length: 501 }, () => ({ article_id: 'x' })) }]
      for (const plus of cas) {
        await refuse(appel('chercher_doublons_bl', { p_site: SITE, p_num_bl: 'BL', p_articles: [{ article_id: 'x' }], ...plus }), '22023', 'PARAMETRE_INVALIDE')
      }
    })
  })

  describe('droits', () => {
    before(() => entree('DROITS', { p_num_bl: 'BL-D' }))

    test('roles : tous ceux qui saisissent un mouvement peuvent verifier, le lecteur non', async () => {
      for (const role of ['admin', 'technicien', 'magasinier', 'preparateur', 'magasinier_preparateur']) {
        const qui = await base.creerUtilisateur({ role, site: SITE })
        assert.equal((await chercher('DROITS', 'BL-D', { qui })).total, 1, role)
      }
      await refuse(chercher('DROITS', 'BL-D', { qui: await base.creerUtilisateur({ role: 'lecteur', site: SITE }) }), '42501', 'ROLE_INTERDIT')
      await refuse(chercher('DROITS', 'BL-D', { qui: await base.creerUtilisateur({ role: 'magasinier', site: SITE, actif: false }) }), '42501', 'COMPTE_INACTIF')
    })

    test('sites : un autre site est refuse, le meme BL chez soi n\'y revele rien, l\'admin cherche site par site', async () => {
      const voisin = await base.creerUtilisateur({ role: 'magasinier', site: AUTRE_SITE })
      await refuse(chercher('DROITS', 'BL-D', { qui: voisin }), '42501', 'SITE_INTERDIT')
      assert.equal((await chercher('DROITS', 'BL-D', { qui: voisin, site: AUTRE_SITE })).total, 0)
      assert.equal((await chercher('DROITS', 'BL-D', { qui: admin })).total, 1)
      assert.equal((await chercher('DROITS', 'BL-D', { qui: admin, site: AUTRE_SITE })).total, 0)
    })

    test('anonyme refuse ; aucune ecriture directe du BL ni de l\'auteur', async () => {
      const args = { p_site: SITE, p_num_bl: 'BL-D', p_articles: [{ article_id: 'DROITS' }] }
      await refuse(base.commeAnonyme(c => rpc(c, 'chercher_doublons_bl', args)), '42501')
      for (const qui of [mag, admin]) {
        await refuse(base.commeUtilisateur(qui, c => c.query(`UPDATE public.mouvements SET num_bl = 'X', auteur = 'X' WHERE article_id = 'DROITS'`)), '42501')
      }
    })
  })

  describe('anti double envoi', () => {
    const lot = (article, plus) => ({ p_site: SITE, p_type: 'entree', p_lignes: [{ article_id: article, quantite: 1 }], ...plus })

    test('meme cle, meme BL : une seule entree, resultat d\'origine (blancs de bord indifferents)', async () => {
      const p_cle = randomUUID()
      const premier = await entree('CLE-1', { p_num_bl: 'BL-1', p_cle })
      assert.deepEqual(await entree('CLE-1', { p_num_bl: ' BL-1 ', p_cle }), premier)
      const cleLot = randomUUID()
      const premierLot = await appel('appliquer_mouvements', lot('CLE-1', { p_num_bl: 'BL-1', p_cle: cleLot }))
      assert.deepEqual(await appel('appliquer_mouvements', lot('CLE-1', { p_num_bl: 'BL-1', p_cle: cleLot })), premierLot)
      assert.equal((await mouvements('CLE-1')).length, 2)
    })

    test('meme cle, autre BL (ou BL retire) : refus CLE_REUTILISEE, rien d\'ecrit', async () => {
      const p_cle = randomUUID(), cleLot = randomUUID()
      await entree('CLE-2', { p_num_bl: 'BL-1', p_cle })
      await appel('appliquer_mouvements', lot('CLE-2', { p_num_bl: 'BL-1', p_cle: cleLot }))
      for (const p_num_bl of ['BL-2', null]) {
        await refuse(entree('CLE-2', { p_num_bl, p_cle }), 'WMS06', 'CLE_REUTILISEE')
        await refuse(appel('appliquer_mouvements', lot('CLE-2', { p_num_bl, p_cle: cleLot })), 'WMS06', 'CLE_REUTILISEE')
      }
      assert.equal((await mouvements('CLE-2')).length, 2)
    })
  })

  // En dernier : ces tests changent le schema de la base partagee.
  describe('migration et retour arriere', () => {
    test('migration rejouee, y compris par-dessus les signatures precedentes : une seule signature, BL conserves', async () => {
      const avant = await base.sql('SELECT * FROM public.mouvements ORDER BY id')
      await base.sql(`
        CREATE FUNCTION public.appliquer_mouvement(text, text, text, text, integer, integer, text, text, text, text, numeric, boolean, uuid) RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb';
        CREATE FUNCTION public.appliquer_mouvements(text, jsonb, text, text, text, text, boolean, uuid) RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb';
        CREATE FUNCTION public.wms_mouvement(text, text, text, text, integer, integer, text, text, text, text, numeric, boolean, boolean) RETURNS public.mouvements LANGUAGE sql AS 'SELECT NULL::public.mouvements';`)
      await base.appliquerMigrations()
      assert.deepEqual(await base.sql('SELECT * FROM public.mouvements ORDER BY id'), avant)
      const noms = ['appliquer_mouvement', 'appliquer_mouvements', 'chercher_doublons_bl', 'wms_mouvement']
      assert.deepEqual(await base.sql(`SELECT proname::text AS nom, count(*)::int AS n FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace AND proname = ANY ($1) GROUP BY 1 ORDER BY 1`, [noms]), noms.map(nom => ({ nom, n: 1 })))
    })

    test('retour arriere (joue deux fois) puis nouvelle migration : BL et auteurs conserves, ancien client utilisable', async () => {
      const avant = await base.sql('SELECT * FROM public.mouvements ORDER BY id')
      assert.ok(avant.some(m => m.num_bl), 'temoin : des BL sont saisis')
      await base.pool.query(SQL_RETOUR_ARRIERE)
      await base.pool.query(SQL_RETOUR_ARRIERE)
      assert.deepEqual(await base.sql('SELECT * FROM public.mouvements ORDER BY id'), avant)
      assert.deepEqual(await base.sql(`SELECT to_regproc('public.chercher_doublons_bl') AS f`), [{ f: null }])
      await base.commeUtilisateur(mag, c => c.query(`INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id)
        VALUES ('entree', 'ANCIEN', 'x', 1, 0, 1, $1)`, [SITE]))
      await base.appliquerMigrations()
      assert.equal((await chercher('DROITS', 'BL-D')).total, 1)
      assert.equal((await mouvements('ANCIEN'))[0].num_bl, null)
    })
  })
})
