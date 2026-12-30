// Seuils d'alerte : tests ADVERSES de la migration 20261226120000_fiabilite_stock.
// Regles verifiees (metier / securite), independamment de ce que fait le code :
//   R1. Poser ou modifier un seuil ne cree jamais de ligne de stock et ne change jamais un stock.
//   R2. Un seuil est un entier >= 0 ; 0 est une vraie valeur ; rien n'est tronque en silence.
//   R3. Un parametre NULL conserve la valeur existante ; deux postes qui reglent chacun un champ
//       different ne s'ecrasent pas.
//   R4. Cloisonnement : lecteur, compte inactif, anonyme et autre site ne modifient aucun seuil.
//   R5. La migration reprend les seuils existants sans changer le seuil effectif d'aucun article
//       et sans toucher a un seul stock ; elle se rejoue sans rien ecraser.
//   R6. Les colonnes de seuil depreciees de stock_overrides (lues par l'ancien client) sont
//       « tenues a jour » (engagement ecrit dans la migration).
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { demarrerBase } from './harness.mjs'

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SQL_RETOUR_ARRIERE = fs.readFileSync(
  path.join(RACINE, 'supabase', 'rollback', '20261226120000_fiabilite_stock.down.sql'), 'utf8')
const INTERDIT = '42501'
const INVALIDE = '22023'
const ENTIER_MAX = 2147483647
const CR = 'claisse_rail'

/** Appel RPC en notation nommee, comme PostgREST. Renvoie la valeur (jsonb, booleen) ou la ligne. */
async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(
    `SELECT * FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')})`, valeurs)
  const ligne = rows[0]
  return Object.keys(ligne).length === 1 && nom in ligne ? ligne[nom] : ligne
}
const definirSeuil = (client, article, site, min, equivalence) =>
  rpc(client, 'definir_seuil', { p_article_id: article, p_site_id: site, p_seuil_min: min, p_seuil_min_equivalence: equivalence })
const mouvement = (client, site, article, type, quantite, initial = null) =>
  rpc(client, 'appliquer_mouvement', {
    p_site: site, p_article_id: article, p_article_name: `Article ${article}`, p_type: type, p_quantite: quantite, p_stock_initial: initial })
const refuse = (promesse, code, hint) =>
  assert.rejects(promesse, e => {
    assert.equal(e.code, code, e.message)
    if (hint) assert.equal(e.hint, hint, e.message)
    return true
  })
const tenter = promesse => promesse.then(valeur => ({ ok: true, valeur }), erreur => ({ ok: false, erreur }))
const resume = erreurs => erreurs.map(e => `${e.code ?? '?'} ${e.message}`)

const ligneStock = async (base, article, site) => (await base.sql(
  'SELECT stock, seuil_min, seuil_min_equivalence FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2', [article, site]))[0]
const seuilDe = async (base, article, site) => (await base.sql(
  'SELECT seuil_min, seuil_min_equivalence FROM public.seuils_stock WHERE article_id = $1 AND site_id = $2', [article, site]))[0]
const compter = async (base, table, filtre, params = []) =>
  (await base.sql(`SELECT count(*)::int AS n FROM public.${table} WHERE ${filtre}`, params))[0].n

/** Generateur pseudo-aleatoire a graine : les suites « aleatoires » sont rejouables a l'identique. */
function generateur(graine) {
  let a = graine >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function melanger(liste, alea) {
  const copie = [...liste]
  for (let i = copie.length - 1; i > 0; i--) {
    const j = Math.floor(alea() * (i + 1))
    ;[copie[i], copie[j]] = [copie[j], copie[i]]
  }
  return copie
}

/** Connexion tenue ouverte au nom d'un utilisateur (pour piloter BEGIN/COMMIT a la main). */
function ouvrirSession(base, utilisateur) {
  return new Promise((resolve, reject) => {
    let liberer
    const fin = new Promise(r => { liberer = r })
    const termine = base.commeUtilisateur(utilisateur, async client => {
      const { rows: [{ pid }] } = await client.query('SELECT pg_backend_pid() AS pid')
      resolve({ client, pid, fermer: async () => { liberer(); await termine } })
      await fin
    })
    termine.catch(reject)
  })
}

/** Attend que la requete du backend `pid` soit bloquee sur un verrou, ou terminee. */
async function attendreBlocageOuFin(base, pid, promesse) {
  let finie = false
  promesse.then(() => { finie = true }, () => { finie = true })
  for (let essai = 0; essai < 300 && !finie; essai++) {
    const [activite] = await base.sql('SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1', [pid])
    if (activite?.wait_event_type === 'Lock') return 'bloquee'
    await pause(10)
  }
  return finie ? 'finie' : 'indeterminee'
}

/**
 * Execute `taches` sur `nb` connexions distinctes reellement concurrentes : toutes les connexions
 * sont ouvertes et identifiees avant le depart, puis chacune depile la file commune.
 */
async function enParallele(base, utilisateurs, nb, taches) {
  const file = [...taches]
  const erreurs = []
  const pids = new Set()
  let prets = 0
  let partir
  const depart = new Promise(r => { partir = r })
  await Promise.all(Array.from({ length: nb }, (_, i) =>
    base.commeUtilisateur(utilisateurs[i % utilisateurs.length], async client => {
      pids.add((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      if (++prets === nb) partir()
      await depart
      for (let tache = file.shift(); tache; tache = file.shift()) {
        try { await tache(client) } catch (erreur) { erreurs.push(erreur) }
      }
    })))
  return { erreurs, pids }
}

// ═════════════════════════════════════════════════════════════════════════════
describe('reprise des seuils existants par la migration', () => {
  let base, magCr, lecteurStmf
  const NB_VOLUME = 3000

  before(async () => {
    base = await demarrerBase({ migration: false })
    // Donnees « de production » : la cle primaire est article_id seul, d'ou un article par ligne.
    await base.sql(`
      -- Comme sur Supabase : tout nouvel objet de public est ouvert d'office a anon et authenticated.
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
      INSERT INTO public.stock_overrides (article_id, stock, site_id, seuil_min, seuil_min_equivalence) VALUES
        ('R-DEFAUT',    10, 'clmtp_sable',  2, 1),
        ('R-PERSO',      4, 'claisse_rail', 7, 3),
        ('R-ZERO',       5, 'stmf',         0, 0),
        ('R-SANS-SITE',  6, NULL,           4, 2),
        ('R-NUL-NUL',    8, 'claisse_rail', NULL, NULL),
        ('R-NEG',        3, 'clmtp_sable', -5, -1),
        ('R-GROS',       1, 'stmf',         ${ENTIER_MAX}, ${ENTIER_MAX}),
        ('R-MIN-NUL',    9, 'claisse_rail', NULL, 5),
        ('R-EQ-NUL',     9, 'claisse_rail', 6, NULL);
      INSERT INTO public.stock_overrides (article_id, stock, site_id, seuil_min, seuil_min_equivalence)
      SELECT 'V-' || lpad(i::text, 5, '0'), i % 50, (ARRAY['clmtp_sable', 'claisse_rail', 'stmf'])[1 + i % 3], i % 11, i % 4
        FROM generate_series(1, ${NB_VOLUME}) i;
      INSERT INTO public.catalogues (site_id, article_id, nom, stock, stock_min) VALUES
        ('claisse_rail', 'R-MIN-NUL', 'Seuil mini jamais personnalise', 9, 10),
        ('claisse_rail', 'R-EQ-NUL',  'Seuil equivalence jamais personnalise', 9, 10);
      CREATE SCHEMA temoin;
      CREATE TABLE temoin.avant AS
        SELECT article_id, COALESCE(site_id, 'clmtp_sable') AS site_id, stock, seuil_min, seuil_min_equivalence
          FROM public.stock_overrides;`)
    magCr = await base.creerUtilisateur({ role: 'magasinier', site: CR })
    lecteurStmf = await base.creerUtilisateur({ role: 'lecteur', site: 'stmf' })
  })
  after(() => base?.arreter())

  test('la migration s\'applique sur 3 009 lignes sans creer, supprimer ni modifier un seul stock', async () => {
    await base.appliquerMigrations()
    const [bilan] = await base.sql(`SELECT
      (SELECT count(*)::int FROM temoin.avant) AS avant,
      (SELECT count(*)::int FROM public.stock_overrides) AS apres,
      (SELECT count(*)::int FROM temoin.avant a LEFT JOIN public.stock_overrides s USING (article_id, site_id)
        WHERE s.stock IS DISTINCT FROM a.stock) AS stocks_modifies,
      (SELECT count(*)::int FROM public.mouvements) AS mouvements`)
    assert.deepEqual(bilan, { avant: NB_VOLUME + 9, apres: NB_VOLUME + 9, stocks_modifies: 0, mouvements: 0 })
  })

  test('chaque seuil valide est repris a l\'identique, sans seuil invente ni oublie', async () => {
    const [bilan] = await base.sql(`SELECT
      (SELECT count(*)::int FROM temoin.avant a LEFT JOIN public.seuils_stock t USING (article_id, site_id)
        WHERE a.seuil_min >= 0 AND a.seuil_min_equivalence >= 0
          AND (t.seuil_min IS DISTINCT FROM a.seuil_min OR t.seuil_min_equivalence IS DISTINCT FROM a.seuil_min_equivalence)) AS ecarts,
      (SELECT count(*)::int FROM public.seuils_stock t LEFT JOIN temoin.avant a USING (article_id, site_id)
        WHERE a.article_id IS NULL) AS inventes,
      (SELECT count(*)::int FROM temoin.avant a LEFT JOIN public.stock_overrides s USING (article_id, site_id)
        WHERE a.seuil_min >= 0 AND a.seuil_min_equivalence >= 0
          AND (s.seuil_min IS DISTINCT FROM a.seuil_min OR s.seuil_min_equivalence IS DISTINCT FROM a.seuil_min_equivalence)) AS colonnes_ancien_client_modifiees`)
    assert.deepEqual(bilan, { ecarts: 0, inventes: 0, colonnes_ancien_client_modifiees: 0 })
  })

  test('cas limites de la reprise : 0 reste 0, site absent, entier maximal, negatif, aucun seuil', async () => {
    assert.deepEqual(await seuilDe(base, 'R-ZERO', 'stmf'), { seuil_min: 0, seuil_min_equivalence: 0 }, '0 n\'est pas « non renseigne »')
    assert.deepEqual(await seuilDe(base, 'R-SANS-SITE', 'clmtp_sable'), { seuil_min: 4, seuil_min_equivalence: 2 })
    assert.deepEqual(await seuilDe(base, 'R-GROS', 'stmf'), { seuil_min: ENTIER_MAX, seuil_min_equivalence: ENTIER_MAX })
    // Un seuil negatif ne declenchait jamais d'alerte : son equivalent valide est 0.
    assert.deepEqual(await seuilDe(base, 'R-NEG', 'clmtp_sable'), { seuil_min: 0, seuil_min_equivalence: 0 })
    assert.equal(await compter(base, 'seuils_stock', 'seuil_min < 0 OR seuil_min_equivalence < 0'), 0)
    // Aucun seuil personnalise : aucune ligne fabriquee (sinon le seuil du catalogue serait masque).
    assert.equal(await compter(base, 'seuils_stock', `article_id = 'R-NUL-NUL'`), 0)
  })

  test('un seuil renseigne a moitie garde son seuil EFFECTIF (ancien client : mini du catalogue, equivalence 0)', async () => {
    // Ancien client (git HEAD) : seuil_min ?? min du catalogue ?? 0, et seuil_min_equivalence ?? 0.
    const effectif = async article => (await base.sql(`
      SELECT COALESCE(t.seuil_min, c.stock_min, 0) AS seuil_min, COALESCE(t.seuil_min_equivalence, 0) AS seuil_min_equivalence
        FROM public.catalogues c
        LEFT JOIN public.seuils_stock t ON t.article_id = c.article_id AND t.site_id = c.site_id
       WHERE c.site_id = 'claisse_rail' AND c.article_id = $1`, [article]))[0]
    assert.deepEqual(
      { 'R-MIN-NUL': await effectif('R-MIN-NUL'), 'R-EQ-NUL': await effectif('R-EQ-NUL') },
      { 'R-MIN-NUL': { seuil_min: 10, seuil_min_equivalence: 5 }, 'R-EQ-NUL': { seuil_min: 6, seuil_min_equivalence: 0 } })
  })

  test('apres reprise, chacun ne lit que les seuils de son site', async () => {
    const attendu = await base.sql(`SELECT site_id, count(*)::int AS n FROM public.seuils_stock GROUP BY site_id ORDER BY site_id`)
    const vuPar = utilisateur => base.commeUtilisateur(utilisateur, async c =>
      (await c.query(`SELECT site_id, count(*)::int AS n FROM public.seuils_stock GROUP BY site_id ORDER BY site_id`)).rows)
    assert.deepEqual(await vuPar(magCr), attendu.filter(l => l.site_id === CR))
    assert.deepEqual(await vuPar(lecteurStmf), attendu.filter(l => l.site_id === 'stmf'))
    assert.ok(attendu.every(l => l.n > 900), 'les trois sites portent des seuils')
  })

  test('rejouee deux fois, elle n\'ecrase ni un seuil modifie depuis, ni un seuil remis a 0, et ne cree aucun stock', async () => {
    await base.commeUtilisateur(magCr, async c => {
      await definirSeuil(c, 'R-PERSO', CR, 0, null)        // 7 -> 0 : ne doit pas « revenir » a 7 ni a 2
      await definirSeuil(c, 'R-SEUIL-SEUL', CR, 6, 2)      // seuil sans ligne de stock
      await definirSeuil(c, 'V-00001', CR, 77, 7)
    })
    const empreinte = () => base.sql(`SELECT
      (SELECT md5(string_agg(to_jsonb(t)::text, '|' ORDER BY article_id, site_id)) FROM public.seuils_stock t) AS seuils,
      (SELECT md5(string_agg(to_jsonb(s)::text, '|' ORDER BY article_id, site_id)) FROM public.stock_overrides s) AS stock`)
    const avant = await empreinte()
    await base.appliquerMigrations()
    await base.appliquerMigrations()
    assert.deepEqual(await empreinte(), avant)
    assert.deepEqual(await seuilDe(base, 'R-PERSO', CR), { seuil_min: 0, seuil_min_equivalence: 3 })
    assert.equal(await compter(base, 'stock_overrides', `article_id = 'R-SEUIL-SEUL'`), 0)
  })

  test('avec les privileges par defaut de Supabase, seuils_stock ne s\'ouvre ni a l\'anonyme ni au TRUNCATE', async () => {
    const droits = await base.sql(`
      SELECT r AS role, p AS privilege
        FROM unnest(ARRAY['anon', 'authenticated']) r,
             unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
       WHERE has_table_privilege(r, 'public.seuils_stock', p) ORDER BY 1, 2`)
    assert.deepEqual(droits.filter(d => d.role === 'anon'), [])
    assert.deepEqual(droits.filter(d => ['TRUNCATE', 'REFERENCES', 'TRIGGER'].includes(d.privilege)), [])
    const [{ anon_execute }] = await base.sql(
      `SELECT has_function_privilege('anon', 'public.definir_seuil(text, text, numeric, numeric, numeric, numeric)', 'EXECUTE') AS anon_execute`)
    assert.equal(anon_execute, false)
    await assert.rejects(base.commeAnonyme(c => c.query('SELECT * FROM public.seuils_stock')))
    await assert.rejects(base.commeAnonyme(c => definirSeuil(c, 'R-PERSO', CR, 1, 1)))
    await assert.rejects(base.commeUtilisateur(magCr, c => c.query('TRUNCATE public.seuils_stock')))
    assert.ok(await compter(base, 'seuils_stock', 'true') > 3000)
  })

  test('retour arriere puis nouvelle migration : le seuil ressaisi par l\'ancien client l\'emporte sur la valeur perimee', async () => {
    await base.pool.query(SQL_RETOUR_ARRIERE)
    // L'ancien client redevient le seul auteur des seuils (upsert sur stock_overrides, git HEAD db.js).
    const ancienUpsert = (c, article, min, equivalence) => c.query(
      `INSERT INTO public.stock_overrides (article_id, site_id, seuil_min, seuil_min_equivalence) VALUES ($1, 'claisse_rail', $2, $3)
       ON CONFLICT (article_id, site_id) DO UPDATE SET seuil_min = EXCLUDED.seuil_min, seuil_min_equivalence = EXCLUDED.seuil_min_equivalence`,
      [article, min, equivalence])
    await base.commeUtilisateur(magCr, async c => {
      await ancienUpsert(c, 'R-PERSO', 12, 8)        // article qui avait une ligne de stock
      await ancienUpsert(c, 'R-SEUIL-SEUL', 9, 4)    // article dont le seuil (6, 2) etait reste dans seuils_stock
    })
    await base.appliquerMigrations()
    assert.deepEqual(
      { 'R-PERSO': await seuilDe(base, 'R-PERSO', CR), 'R-SEUIL-SEUL': await seuilDe(base, 'R-SEUIL-SEUL', CR) },
      { 'R-PERSO': { seuil_min: 12, seuil_min_equivalence: 8 }, 'R-SEUIL-SEUL': { seuil_min: 9, seuil_min_equivalence: 4 } },
      'la derniere saisie de l\'utilisateur doit faire foi apres la nouvelle migration')
  })
})

// ═════════════════════════════════════════════════════════════════════════════
describe('definir_seuil apres migration', () => {
  let base, magCr, techCr, prepCr, magPrepCr, lecteurCr, inactifCr, magStmf, magSable, admin
  let ecrivainsCr

  before(async () => {
    base = await demarrerBase()
    magCr = await base.creerUtilisateur({ role: 'magasinier', site: CR })
    techCr = await base.creerUtilisateur({ role: 'technicien', site: CR })
    prepCr = await base.creerUtilisateur({ role: 'preparateur', site: CR })
    magPrepCr = await base.creerUtilisateur({ role: 'magasinier_preparateur', site: CR })
    lecteurCr = await base.creerUtilisateur({ role: 'lecteur', site: CR })
    inactifCr = await base.creerUtilisateur({ role: 'magasinier', site: CR, actif: false })
    magStmf = await base.creerUtilisateur({ role: 'magasinier', site: 'stmf' })
    magSable = await base.creerUtilisateur({ role: 'magasinier', site: 'clmtp_sable' })
    admin = await base.creerUtilisateur({ role: 'admin', site: 'clmtp_sable' })
    ecrivainsCr = [magCr, techCr, prepCr, magPrepCr, admin]
    await base.sql(`
      INSERT INTO public.catalogues (site_id, article_id, nom, stock, stock_min) VALUES ('claisse_rail', 'CAT-1', 'Filtre catalogue', 25, 10);
      INSERT INTO public.stock_overrides (article_id, site_id, stock, seuil_min, seuil_min_equivalence) VALUES
        ('STK', 'claisse_rail', 37, NULL, NULL), ('SER-A', 'claisse_rail', 10, NULL, NULL),
        ('CONC-A', 'claisse_rail', 1000, NULL, NULL), ('DIRECT', 'claisse_rail', 10, NULL, NULL),
        ('MULTI', 'clmtp_sable', 30, NULL, NULL), ('MULTI', 'claisse_rail', 20, NULL, NULL);
      INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id) VALUES
        ('STK', 'Stocke', '2026-03-01', 40, 37, 9.9, 'claisse_rail');
      INSERT INTO public.seuils_stock (article_id, site_id, seuil_min, seuil_min_equivalence) VALUES
        ('LU-CR', 'claisse_rail', 3, 1), ('LU-STMF', 'stmf', 4, 2), ('LU-SABLE', 'clmtp_sable', 5, 3);`)
  })
  after(() => base?.arreter())

  // ── R1 ────────────────────────────────────────────────────────────────────
  test('un seuil sur un article sans ligne de stock ne cree aucun stock, quel que soit le role', async () => {
    for (const utilisateur of ecrivainsCr) {
      const article = `SANS-${utilisateur.role}`
      const seuil = await base.commeUtilisateur(utilisateur, async c => {
        let dernier
        for (let n = 0; n < 20; n++) dernier = await definirSeuil(c, article, CR, n, n % 3)   // 20 modifications de suite
        return dernier
      })
      assert.deepEqual([seuil.article_id, seuil.site_id, seuil.seuil_min, seuil.seuil_min_equivalence], [article, CR, 19, 1])
      assert.equal(await compter(base, 'stock_overrides', 'article_id = $1', [article]), 0, `ligne de stock creee pour ${article}`)
    }
    assert.equal(await compter(base, 'mouvements', `article_id LIKE 'SANS-%'`), 0)
    assert.equal(await compter(base, 'lots_achat', `article_id LIKE 'SANS-%'`), 0)
  })

  test('le stock catalogue survit au reglage du seuil : la premiere sortie part de 25, pas de 0', async () => {
    await base.commeUtilisateur(magCr, c => definirSeuil(c, 'CAT-1', CR, 4, 0))
    assert.equal(await ligneStock(base, 'CAT-1', CR), undefined)
    assert.deepEqual(await base.sql(`SELECT stock, stock_min FROM public.catalogues WHERE article_id = 'CAT-1'`), [{ stock: 25, stock_min: 10 }])
    const sortie = await base.commeUtilisateur(techCr, c => mouvement(c, CR, 'CAT-1', 'sortie', 5, 25))
    assert.deepEqual([sortie.mouvement.stock_avant, sortie.mouvement.stock_apres, sortie.stock], [25, 20, 20])
    // La ligne de stock nee de ce mouvement porte le seuil deja regle (colonnes lues par l'ancien client).
    assert.deepEqual(await ligneStock(base, 'CAT-1', CR), { stock: 20, seuil_min: 4, seuil_min_equivalence: 0 })
  })

  test('60 reglages de seuil sur un article en stock : stock, lots et historique intacts', async () => {
    const lotsAvant = await base.sql(`SELECT * FROM public.lots_achat WHERE article_id = 'STK'`)
    for (let n = 0; n < 60; n++) {
      await base.commeUtilisateur(ecrivainsCr[n % ecrivainsCr.length], c =>
        definirSeuil(c, 'STK', CR, n % 4 === 0 ? null : n * 3, n % 5 === 0 ? null : n))
      assert.equal((await ligneStock(base, 'STK', CR)).stock, 37, `stock modifie au reglage n°${n}`)
    }
    assert.deepEqual(await seuilDe(base, 'STK', CR), { seuil_min: 59 * 3, seuil_min_equivalence: 59 })
    assert.deepEqual(await ligneStock(base, 'STK', CR), { stock: 37, seuil_min: 59 * 3, seuil_min_equivalence: 59 })
    assert.deepEqual(await base.sql(`SELECT * FROM public.lots_achat WHERE article_id = 'STK'`), lotsAvant)
    assert.equal(await compter(base, 'mouvements', `article_id = 'STK'`), 0)
  })

  // ── R2 / R3 ───────────────────────────────────────────────────────────────
  test('valeurs limites : 0 est un vrai seuil, NULL conserve, negatif refuse, rien n\'est tronque', async () => {
    const etat = () => seuilDe(base, 'LIM', CR)
    await base.commeUtilisateur(magCr, async c => {
      const zero = await definirSeuil(c, 'LIM', CR, 0, 0)
      assert.deepEqual([zero.seuil_min, zero.seuil_min_equivalence], [0, 0], '0 ne doit pas etre remplace par un defaut')
      await definirSeuil(c, 'LIM', CR, 5, null)
      assert.deepEqual(await etat(), { seuil_min: 5, seuil_min_equivalence: 0 })
      await definirSeuil(c, 'LIM', CR, null, null)
      assert.deepEqual(await etat(), { seuil_min: 5, seuil_min_equivalence: 0 })
      await definirSeuil(c, 'LIM', CR, null, 9)
      assert.deepEqual(await etat(), { seuil_min: 5, seuil_min_equivalence: 9 })
      await definirSeuil(c, 'LIM', CR, 0, null)                       // retour a 0 : pas un « non renseigne »
      assert.deepEqual(await etat(), { seuil_min: 0, seuil_min_equivalence: 9 })
      await definirSeuil(c, 'LIM', CR, 5, null)

      for (const [min, equivalence] of [[-2, 0], [0, -1], [-2, null], [null, -1], [-2147483648, -2147483648]]) {
        await refuse(definirSeuil(c, 'LIM', CR, min, equivalence), INVALIDE, 'PARAMETRE_INVALIDE')
      }
      // Hors bornes ou plus de 3 decimales : refuse, jamais arrondi ni tronque.
      for (const valeur of ['2147483648', '99999999999999999999', '3.7001', 'abc', '']) {
        await assert.rejects(definirSeuil(c, 'LIM', CR, valeur, null), undefined, `seuil_min « ${valeur} » accepte`)
        await assert.rejects(definirSeuil(c, 'LIM', CR, null, valeur), undefined, `equivalence « ${valeur} » acceptee`)
      }
      assert.deepEqual(await etat(), { seuil_min: 5, seuil_min_equivalence: 9 }, 'un appel refuse ne doit rien ecrire')

      // Plus grand entier : soit refuse proprement, soit enregistre exactement.
      const maximum = await tenter(definirSeuil(c, 'LIM', CR, ENTIER_MAX, ENTIER_MAX))
      if (maximum.ok) assert.deepEqual(await etat(), { seuil_min: ENTIER_MAX, seuil_min_equivalence: ENTIER_MAX })
      else assert.equal(maximum.erreur.code, INVALIDE, maximum.erreur.message)

      // Article ou site absent.
      for (const article of ['', '   ', null]) await refuse(definirSeuil(c, article, CR, 1, 1), INVALIDE, 'PARAMETRE_INVALIDE')
      for (const site of ['', '   ', null]) {
        const essai = await tenter(definirSeuil(c, 'LIM', site, 1, 1))
        assert.equal(essai.ok, false, `site « ${site} » accepte`)
        assert.ok([INVALIDE, INTERDIT].includes(essai.erreur.code), essai.erreur.message)
      }
    })
    assert.equal(await compter(base, 'seuils_stock', `btrim(article_id) = '' OR btrim(site_id) = ''`), 0)
    assert.equal(await compter(base, 'stock_overrides', `article_id = 'LIM'`), 0)
  })

  test('un premier reglage partiel (un seul champ) donne une ligne complete, entiere et positive, sans stock', async () => {
    const seuil = await base.commeUtilisateur(prepCr, c => definirSeuil(c, 'PARTIEL', CR, null, 6))
    assert.equal(seuil.seuil_min_equivalence, 6)
    assert.ok(Number.isInteger(seuil.seuil_min) && seuil.seuil_min >= 0, `seuil_min = ${seuil.seuil_min}`)
    assert.equal(await compter(base, 'stock_overrides', `article_id = 'PARTIEL'`), 0)
  })

  // ── R4 ────────────────────────────────────────────────────────────────────
  test('lecteur, compte inactif, inconnu, anonyme et autre site sont refuses et n\'ecrivent rien', async () => {
    const empreinte = async () => (await base.sql(
      `SELECT md5(COALESCE(string_agg(to_jsonb(t)::text, '|' ORDER BY article_id, site_id), '')) AS e FROM public.seuils_stock t`))[0].e
    const avant = await empreinte()
    await refuse(base.commeUtilisateur(lecteurCr, c => definirSeuil(c, 'LU-CR', CR, 0, 0)), INTERDIT, 'ROLE_INTERDIT')
    await refuse(base.commeUtilisateur(inactifCr, c => definirSeuil(c, 'LU-CR', CR, 0, 0)), INTERDIT, 'COMPTE_INACTIF')
    await refuse(base.commeUtilisateur(randomUUID(), c => definirSeuil(c, 'LU-CR', CR, 0, 0)), INTERDIT, 'COMPTE_INACTIF')
    await refuse(base.commeAnonyme(c => definirSeuil(c, 'LU-CR', CR, 0, 0)), INTERDIT)
    await refuse(base.commeUtilisateur(magStmf, c => definirSeuil(c, 'LU-CR', CR, 0, 0)), INTERDIT, 'SITE_INTERDIT')
    await refuse(base.commeUtilisateur(magCr, c => definirSeuil(c, 'LU-STMF', 'stmf', 0, 0)), INTERDIT, 'SITE_INTERDIT')
    // Variantes d'ecriture du site : aucune ne doit passer pour « mon site ».
    for (const site of ['CLAISSE_RAIL', ' claisse_rail', 'claisse_rail ', 'stmf ', ' stmf', 'STMF', 'stmf%', '*']) {
      await assert.rejects(base.commeUtilisateur(magStmf, c => definirSeuil(c, 'LU-CR', site, 0, 0)), undefined, `site « ${site} » accepte`)
    }
    assert.equal(await empreinte(), avant)
    // L'administrateur regle les seuils de tous les sites.
    const parAdmin = await base.commeUtilisateur(admin, c => definirSeuil(c, 'LU-STMF', 'stmf', 8, null))
    assert.deepEqual([parAdmin.site_id, parAdmin.seuil_min, parAdmin.seuil_min_equivalence], ['stmf', 8, 2])
  })

  test('lecture cloisonnee : son site seulement, tout pour l\'admin, rien pour un inactif ou un anonyme', async () => {
    const sites = utilisateur => base.commeUtilisateur(utilisateur, async c =>
      (await c.query(`SELECT DISTINCT site_id FROM public.seuils_stock ORDER BY site_id`)).rows.map(l => l.site_id))
    assert.deepEqual(await sites(magStmf), ['stmf'])
    assert.deepEqual(await sites(lecteurCr), [CR])
    assert.deepEqual(await sites(admin), [CR, 'clmtp_sable', 'stmf'])
    assert.deepEqual(await sites(inactifCr), [])
    const anonyme = await tenter(base.commeAnonyme(async c => (await c.query(`SELECT * FROM public.seuils_stock`)).rows))
    assert.ok(!anonyme.ok || anonyme.valeur.length === 0, 'un anonyme lit des seuils')
  })

  test('ecriture directe dans seuils_stock : refusee au lecteur, a l\'inactif, a l\'anonyme et hors de son site', async () => {
    const ecrire = async c => ({
      modifiees: (await c.query(`UPDATE public.seuils_stock SET seuil_min = 999 WHERE article_id = 'LU-CR'`)).rowCount,
      supprimees: (await c.query(`DELETE FROM public.seuils_stock WHERE article_id = 'LU-CR'`)).rowCount,
    })
    const inserer = c => c.query(`INSERT INTO public.seuils_stock (article_id, site_id, seuil_min, seuil_min_equivalence) VALUES ('PIRATE', 'claisse_rail', 1, 1)`)
    for (const utilisateur of [lecteurCr, inactifCr, magStmf]) {
      const essai = await tenter(base.commeUtilisateur(utilisateur, ecrire))
      assert.ok(!essai.ok || (essai.valeur.modifiees === 0 && essai.valeur.supprimees === 0), `${utilisateur.role} ${utilisateur.site_id} a ecrit`)
      await assert.rejects(base.commeUtilisateur(utilisateur, inserer))
    }
    await assert.rejects(base.commeAnonyme(ecrire))
    await assert.rejects(base.commeAnonyme(inserer))
    // TRUNCATE ignore la RLS : personne ne doit pouvoir vider les seuils de tous les sites.
    for (const utilisateur of [magCr, admin]) {
      await assert.rejects(base.commeUtilisateur(utilisateur, c => c.query('TRUNCATE public.seuils_stock')))
    }
    await assert.rejects(base.commeAnonyme(c => c.query('TRUNCATE public.seuils_stock')))
    // Un magasinier ne peut pas « deplacer » un seuil vers un autre site.
    const deplacement = await tenter(base.commeUtilisateur(magStmf, c =>
      c.query(`UPDATE public.seuils_stock SET site_id = 'claisse_rail' WHERE article_id = 'LU-STMF'`)))
    assert.ok(!deplacement.ok || deplacement.valeur.rowCount === 0)
    assert.deepEqual(await seuilDe(base, 'LU-CR', CR), { seuil_min: 3, seuil_min_equivalence: 1 })
    assert.equal(await compter(base, 'seuils_stock', `article_id = 'PIRATE'`), 0)
    assert.equal(await compter(base, 'seuils_stock', `article_id = 'LU-STMF' AND site_id = 'stmf'`), 1)
  })

  test('l\'ancien upsert de seuil sur stock_overrides (celui qui creait un stock a 0) est refuse', async () => {
    for (const utilisateur of [magCr, techCr, admin]) {
      await refuse(base.commeUtilisateur(utilisateur, c => c.query(
        `INSERT INTO public.stock_overrides (article_id, site_id, seuil_min, seuil_min_equivalence) VALUES ('ANCIEN', 'claisse_rail', 3, 1)
         ON CONFLICT (article_id, site_id) DO UPDATE SET seuil_min = EXCLUDED.seuil_min`)), INTERDIT)
      await refuse(base.commeUtilisateur(utilisateur, c => c.query(
        `UPDATE public.stock_overrides SET seuil_min = 3 WHERE article_id = 'STK'`)), INTERDIT)
    }
    assert.equal(await compter(base, 'stock_overrides', `article_id = 'ANCIEN'`), 0)
  })

  test('un seuil ne s\'ecrit que par definir_seuil : une ecriture directe ne contourne ni les controles ni la tenue a jour', async () => {
    await base.commeUtilisateur(magCr, async c => {
      await definirSeuil(c, 'DIRECT', CR, 5, 1)
      await definirSeuil(c, 'DIRECT-2', CR, 6, 2)
    })
    assert.deepEqual(await ligneStock(base, 'DIRECT', CR), { stock: 10, seuil_min: 5, seuil_min_equivalence: 1 })
    await base.commeUtilisateur(techCr, async c => {
      await tenter(c.query(`UPDATE public.seuils_stock SET seuil_min = 99 WHERE article_id = 'DIRECT'`))
      await tenter(c.query(`INSERT INTO public.seuils_stock (article_id, site_id, seuil_min) VALUES ('', 'claisse_rail', 1)`))   // article vide, refuse par definir_seuil
      await tenter(c.query(`DELETE FROM public.seuils_stock WHERE article_id = 'DIRECT-2'`))
    })
    assert.deepEqual({
      seuil: await seuilDe(base, 'DIRECT', CR),
      colonnes_ancien_client: await ligneStock(base, 'DIRECT', CR),
      articles_vides: await compter(base, 'seuils_stock', `btrim(article_id) = ''`),
      seuil_supprime_en_direct: (await seuilDe(base, 'DIRECT-2', CR)) === undefined,
    }, {
      seuil: { seuil_min: 5, seuil_min_equivalence: 1 },
      colonnes_ancien_client: { stock: 10, seuil_min: 5, seuil_min_equivalence: 1 },
      articles_vides: 0,
      seuil_supprime_en_direct: false,
    })
  })

  // ── Concurrence seuil + mouvement, pas a pas ──────────────────────────────
  test('seuil regle pendant une sortie non validee, puis sortie pendant un seuil non valide : rien n\'est perdu', { timeout: 30_000 }, async () => {
    const poste1 = await ouvrirSession(base, magCr)
    const poste2 = await ouvrirSession(base, techCr)
    try {
      assert.notEqual(poste1.pid, poste2.pid)
      // 1. La sortie (10 -> 7) n'est pas encore validee quand l'autre poste regle le seuil.
      await poste1.client.query('BEGIN')
      await mouvement(poste1.client, CR, 'SER-A', 'sortie', 3)
      const reglage = definirSeuil(poste2.client, 'SER-A', CR, 8, 2)
      await attendreBlocageOuFin(base, poste2.pid, reglage)
      await poste1.client.query('COMMIT')
      const seuil = await reglage
      assert.deepEqual([seuil.seuil_min, seuil.seuil_min_equivalence], [8, 2])
      assert.deepEqual(await ligneStock(base, 'SER-A', CR), { stock: 7, seuil_min: 8, seuil_min_equivalence: 2 })

      // 2. Le seuil n'est pas encore valide quand l'autre poste sort 3 pieces.
      await poste2.client.query('BEGIN')
      await definirSeuil(poste2.client, 'SER-A', CR, 11, 3)
      const sortie = mouvement(poste1.client, CR, 'SER-A', 'sortie', 3)
      await attendreBlocageOuFin(base, poste1.pid, sortie)
      await poste2.client.query('COMMIT')
      assert.equal((await sortie).stock, 4)
      assert.deepEqual(await ligneStock(base, 'SER-A', CR), { stock: 4, seuil_min: 11, seuil_min_equivalence: 3 })

      // 3. Un reglage annule (ROLLBACK) ne laisse aucune trace, ni sur le seuil ni sur le stock.
      await poste2.client.query('BEGIN')
      await definirSeuil(poste2.client, 'SER-A', CR, 99, 9)
      await poste2.client.query('ROLLBACK')
      assert.deepEqual(await seuilDe(base, 'SER-A', CR), { seuil_min: 11, seuil_min_equivalence: 3 })
      assert.deepEqual(await ligneStock(base, 'SER-A', CR), { stock: 4, seuil_min: 11, seuil_min_equivalence: 3 })
      assert.equal(await compter(base, 'mouvements', `article_id = 'SER-A'`), 2)
    } finally {
      await poste2.fermer()
      await poste1.fermer()
    }
  })

  /**
   * Course a la creation : un poste regle le seuil d'un article SANS ligne de stock pendant qu'un
   * autre enregistre le premier mouvement de cet article (catalogue : 10). `seuilDAbord` choisit
   * laquelle des deux transactions est encore ouverte quand l'autre s'execute.
   */
  async function courseCreation(article, seuilDAbord) {
    const poste1 = await ouvrirSession(base, magCr)
    const poste2 = await ouvrirSession(base, techCr)
    try {
      const regler = c => definirSeuil(c, article, CR, 6, 2)
      const entrer = c => mouvement(c, CR, article, 'entree', 1, 10)
      const [premier, second] = seuilDAbord ? [regler, entrer] : [entrer, regler]
      await poste1.client.query('BEGIN')
      await premier(poste1.client)
      const enCours = second(poste2.client)
      await attendreBlocageOuFin(base, poste2.pid, enCours)
      await poste1.client.query('COMMIT')
      await enCours
    } finally {
      await poste2.fermer()
      await poste1.fermer()
    }
    return { stock: await ligneStock(base, article, CR), seuil: await seuilDe(base, article, CR) }
  }

  test('premier mouvement et premier seuil en meme temps : stock = catalogue + entree, seuil pose', { timeout: 30_000 }, async () => {
    for (const [article, seuilDAbord] of [['COURSE-1', true], ['COURSE-2', false]]) {
      const etat = await courseCreation(article, seuilDAbord)
      assert.equal(etat.stock.stock, 11, `${article} : le reglage du seuil a fausse le stock`)
      assert.deepEqual(etat.seuil, { seuil_min: 6, seuil_min_equivalence: 2 })
      assert.deepEqual(await base.sql(`SELECT stock_avant, stock_apres FROM public.mouvements WHERE article_id = $1`, [article]),
        [{ stock_avant: 10, stock_apres: 11 }])
    }
  })

  test('premier mouvement et premier seuil en meme temps : les colonnes lues par l\'ancien client suivent le seuil', { timeout: 30_000 }, async () => {
    const seuilDAbord = (await courseCreation('COURSE-3', true)).stock
    const mouvementDAbord = (await courseCreation('COURSE-4', false)).stock
    assert.deepEqual({ seuilDAbord, mouvementDAbord }, {
      seuilDAbord: { stock: 11, seuil_min: 6, seuil_min_equivalence: 2 },
      mouvementDAbord: { stock: 11, seuil_min: 6, seuil_min_equivalence: 2 },
    })
  })

  // ── Concurrence seuil + mouvement, en volume ──────────────────────────────
  test('30 connexions : 600 sorties et 600 reglages de seuil sur le meme article', { timeout: 60_000 }, async () => {
    const taches = []
    for (let k = 0; k < 600; k++) {
      taches.push(c => mouvement(c, CR, 'CONC-A', 'sortie', 1))
      taches.push(c => definirSeuil(c, 'CONC-A', CR, 100 + k, k % 7))
    }
    const { erreurs, pids } = await enParallele(base, ecrivainsCr, 30, melanger(taches, generateur(1)))
    assert.deepEqual(resume(erreurs), [])
    assert.equal(pids.size, 30)
    const ligne = await ligneStock(base, 'CONC-A', CR)
    assert.equal(ligne.stock, 400, 'mise a jour de stock perdue ou inventee pendant les reglages de seuil')
    const [historique] = await base.sql(`SELECT count(*)::int AS n, count(DISTINCT stock_apres)::int AS distincts,
      min(stock_apres) AS mini, max(stock_avant) AS maxi, count(*) FILTER (WHERE stock_avant - quantite <> stock_apres)::int AS incoherents
      FROM public.mouvements WHERE article_id = 'CONC-A'`)
    assert.deepEqual(historique, { n: 600, distincts: 600, mini: 400, maxi: 1000, incoherents: 0 })
    // Le couple (mini, equivalence) final est celui d'UN appel, pas un melange de deux.
    const seuil = await seuilDe(base, 'CONC-A', CR)
    assert.ok(seuil.seuil_min >= 100 && seuil.seuil_min < 700, JSON.stringify(seuil))
    assert.equal(seuil.seuil_min_equivalence, (seuil.seuil_min - 100) % 7, JSON.stringify(seuil))
    assert.deepEqual([ligne.seuil_min, ligne.seuil_min_equivalence], [seuil.seuil_min, seuil.seuil_min_equivalence])
  })

  test('400 articles neufs : deux reglages partiels et la premiere entree en meme temps, sur 30 connexions', { timeout: 60_000 }, async t => {
    const taches = []
    for (let i = 0; i < 400; i++) {
      const article = `NEUF-${String(i).padStart(3, '0')}`
      taches.push(c => definirSeuil(c, article, CR, 7, null))   // poste A : le seuil mini
      taches.push(c => definirSeuil(c, article, CR, null, 4))   // poste B : le seuil d'equivalence
      taches.push(c => mouvement(c, CR, article, 'entree', 2, 10))
    }
    const { erreurs, pids } = await enParallele(base, ecrivainsCr, 30, melanger(taches, generateur(2)))
    assert.deepEqual(resume(erreurs), [])
    assert.equal(pids.size, 30)
    const [bilan] = await base.sql(`SELECT
      (SELECT count(*)::int FROM public.stock_overrides WHERE article_id LIKE 'NEUF-%' AND site_id = 'claisse_rail' AND stock = 12) AS stocks_justes,
      (SELECT count(*)::int FROM public.stock_overrides WHERE article_id LIKE 'NEUF-%') AS lignes_de_stock,
      (SELECT count(*)::int FROM public.mouvements WHERE article_id LIKE 'NEUF-%' AND stock_avant = 10 AND stock_apres = 12) AS mouvements_justes,
      (SELECT count(*)::int FROM public.mouvements WHERE article_id LIKE 'NEUF-%') AS mouvements,
      (SELECT count(*)::int FROM public.seuils_stock WHERE article_id LIKE 'NEUF-%' AND seuil_min = 7 AND seuil_min_equivalence = 4) AS seuils_complets,
      (SELECT count(*)::int FROM public.seuils_stock WHERE article_id LIKE 'NEUF-%') AS seuils`)
    assert.deepEqual(bilan, { stocks_justes: 400, lignes_de_stock: 400, mouvements_justes: 400, mouvements: 400, seuils_complets: 400, seuils: 400 })
    // Mesure (sans assertion, la course est aleatoire) : colonnes depreciees en retard sur seuils_stock.
    t.diagnostic(`colonnes depreciees desynchronisees en concurrence reelle : ${await compter(base, 'stock_overrides',
      `article_id LIKE 'NEUF-%' AND (seuil_min IS DISTINCT FROM 7 OR seuil_min_equivalence IS DISTINCT FROM 4)`)} / 400`)
  })

  test('meme article sur trois sites, reglages simultanes : chaque site garde son seuil et son stock', { timeout: 60_000 }, async () => {
    const plage = { clmtp_sable: 1000, claisse_rail: 2000, stmf: 3000 }
    const tachesDe = site => Array.from({ length: 60 }, (_, k) => c => definirSeuil(c, 'MULTI', site, plage[site] + k, k % 5))
    const resultats = await Promise.all([
      enParallele(base, [magSable], 6, tachesDe('clmtp_sable')),
      enParallele(base, [magCr, techCr], 6, tachesDe(CR)),
      enParallele(base, [magStmf], 6, tachesDe('stmf')),
      enParallele(base, [admin], 6, melanger([...tachesDe('clmtp_sable'), ...tachesDe(CR), ...tachesDe('stmf')], generateur(3))),
    ])
    assert.deepEqual(resume(resultats.flatMap(r => r.erreurs)), [])
    assert.equal(new Set(resultats.flatMap(r => [...r.pids])).size, 24)
    for (const [site, debut] of Object.entries(plage)) {
      const seuil = await seuilDe(base, 'MULTI', site)
      assert.ok(seuil.seuil_min >= debut && seuil.seuil_min < debut + 60, `${site} : ${JSON.stringify(seuil)}`)
      assert.equal(seuil.seuil_min_equivalence, (seuil.seuil_min - debut) % 5, `${site} : ${JSON.stringify(seuil)}`)
    }
    assert.deepEqual(await base.sql(`SELECT site_id, stock FROM public.stock_overrides WHERE article_id = 'MULTI' ORDER BY site_id`),
      [{ site_id: CR, stock: 20 }, { site_id: 'clmtp_sable', stock: 30 }])   // toujours pas de ligne stmf
    assert.equal(await compter(base, 'mouvements', `article_id = 'MULTI'`), 0)
  })

  test('seuils, entrees et suppressions de stock meles sur un article : ni interblocage, ni seuil perdu, ni stock incoherent', { timeout: 60_000 }, async () => {
    const taches = []
    for (let k = 0; k < 60; k++) {
      taches.push(c => definirSeuil(c, 'MELE', CR, 50 + k, k % 3))
      taches.push(c => mouvement(c, CR, 'MELE', 'entree', 1, 5))
      if (k % 3 === 0) taches.push(c => rpc(c, 'supprimer_stock', { p_site: CR, p_article_id: 'MELE' }))
    }
    const { erreurs } = await enParallele(base, [magCr, magPrepCr, admin], 20, melanger(taches, generateur(4)))
    assert.deepEqual(resume(erreurs), [])
    // supprimer_stock retire le stock, jamais le seuil.
    const seuil = await seuilDe(base, 'MELE', CR)
    assert.ok(seuil && seuil.seuil_min >= 50 && seuil.seuil_min < 110, JSON.stringify(seuil))
    assert.equal(seuil.seuil_min_equivalence, (seuil.seuil_min - 50) % 3, JSON.stringify(seuil))
    // Hors mouvements de reprise : quand la ligne de stock est recreee apres un supprimer_stock, le serveur trace
    // lui-meme le retour au stock catalogue (reference 'REPRISE') pour que l'historique reste une chaine continue.
    const SAISIS = `article_id = 'MELE' AND reference IS DISTINCT FROM 'REPRISE'`
    assert.equal(await compter(base, 'mouvements', SAISIS), 60)
    assert.equal(await compter(base, 'mouvements', `${SAISIS} AND (stock_avant < 5 OR stock_apres <> stock_avant + 1)`), 0)
    assert.equal(await compter(base, 'mouvements', `article_id = 'MELE' AND reference = 'REPRISE' AND (type <> 'sortie' OR stock_apres <> 5 OR stock_avant - quantite <> 5)`), 0)
    const stock = await ligneStock(base, 'MELE', CR)
    if (stock) {
      const [dernier] = await base.sql(`SELECT stock_apres FROM public.mouvements WHERE article_id = 'MELE' ORDER BY id DESC LIMIT 1`)
      assert.equal(stock.stock, dernier.stock_apres, 'le stock courant doit etre celui du dernier mouvement')
    }
  })

  // ── Volume ────────────────────────────────────────────────────────────────
  test('3 000 seuils poses par 30 connexions sans une seule ligne de stock, puis 500 premieres entrees en un lot', { timeout: 60_000 }, async () => {
    const taches = Array.from({ length: 3000 }, (_, i) => c =>
      definirSeuil(c, `VOL-${String(i).padStart(4, '0')}`, CR, i % 100, i % 10))
    const { erreurs, pids } = await enParallele(base, ecrivainsCr, 30, taches)
    assert.deepEqual(resume(erreurs), [])
    assert.equal(pids.size, 30)
    const [pose] = await base.sql(`SELECT
      (SELECT count(*)::int FROM public.seuils_stock WHERE article_id LIKE 'VOL-%' AND site_id = 'claisse_rail'
          AND seuil_min = substr(article_id, 5)::int % 100 AND seuil_min_equivalence = substr(article_id, 5)::int % 10) AS seuils_justes,
      (SELECT count(*)::int FROM public.stock_overrides WHERE article_id LIKE 'VOL-%') AS lignes_de_stock,
      (SELECT count(*)::int FROM public.mouvements WHERE article_id LIKE 'VOL-%') AS mouvements`)
    assert.deepEqual(pose, { seuils_justes: 3000, lignes_de_stock: 0, mouvements: 0 })

    const lignes = Array.from({ length: 500 }, (_, i) => ({
      article_id: `VOL-${String(i).padStart(4, '0')}`, article_name: `Volume ${i}`, quantite: 1, stock_initial: 40 }))
    await base.commeUtilisateur(magCr, c => rpc(c, 'appliquer_mouvements', { p_site: CR, p_lignes: lignes, p_type: 'entree' }))
    const [stocke] = await base.sql(`SELECT
      (SELECT count(*)::int FROM public.stock_overrides s JOIN public.seuils_stock t USING (article_id, site_id)
        WHERE s.article_id LIKE 'VOL-%' AND s.stock = 41 AND s.seuil_min = t.seuil_min AND s.seuil_min_equivalence = t.seuil_min_equivalence) AS stocks_justes_avec_seuil,
      (SELECT count(*)::int FROM public.stock_overrides WHERE article_id LIKE 'VOL-%') AS lignes_de_stock,
      (SELECT count(*)::int FROM public.seuils_stock WHERE article_id LIKE 'VOL-%') AS seuils`)
    assert.deepEqual(stocke, { stocks_justes_avec_seuil: 500, lignes_de_stock: 500, seuils: 3000 })
  })

  // ── Suite aleatoire rejouable, comparee a un modele ───────────────────────
  test('400 operations aleatoires (seuils, entrees, sorties, corrections, suppressions) : le stock suit le modele', { timeout: 60_000 }, async () => {
    const STOCK_CATALOGUE = 50
    const alea = generateur(20261226)
    const entier = n => Math.floor(alea() * n)
    const stocks = new Map()   // « article|site » -> stock, absent = pas de ligne (stock du catalogue)
    const seuils = new Map()   // « article|site » -> [mini, equivalence]
    const postes = [
      { session: await ouvrirSession(base, magCr), site: CR },
      { session: await ouvrirSession(base, magStmf), site: 'stmf' },
    ]
    try {
      for (let n = 0; n < 400; n++) {
        const { session: { client }, site } = postes[entier(2)]
        const article = `F-${entier(8)}`
        const cle = `${article}|${site}`
        const tirage = alea()
        const contexte = `operation n°${n} sur ${cle}`
        if (tirage < 0.35) {
          const mini = alea() < 0.3 ? null : entier(31)
          const equivalence = alea() < 0.3 ? null : entier(31)
          const [ancienMini, ancienneEquivalence] = seuils.get(cle) ?? [2, 1]   // defauts documentes a la creation
          const attendu = [mini ?? ancienMini, equivalence ?? ancienneEquivalence]
          const recu = await definirSeuil(client, article, site, mini, equivalence)
          assert.deepEqual([recu.seuil_min, recu.seuil_min_equivalence], attendu, contexte)
          seuils.set(cle, attendu)
          assert.equal((await ligneStock(base, article, site))?.stock, stocks.get(cle), `${contexte} : le reglage du seuil a touche le stock`)
        } else if (tirage < 0.6) {
          const quantite = 1 + entier(5)
          const recu = await mouvement(client, site, article, 'entree', quantite, STOCK_CATALOGUE)
          stocks.set(cle, (stocks.get(cle) ?? STOCK_CATALOGUE) + quantite)
          assert.equal(recu.stock, stocks.get(cle), contexte)
        } else if (tirage < 0.85) {
          const quantite = 1 + entier(60)
          const disponible = stocks.get(cle) ?? STOCK_CATALOGUE
          const essai = await tenter(mouvement(client, site, article, 'sortie', quantite, STOCK_CATALOGUE))
          if (quantite > disponible) {
            assert.equal(essai.ok, false, `${contexte} : sortie de ${quantite} acceptee avec ${disponible} en stock`)
            assert.equal(essai.erreur.code, 'WMS01', essai.erreur.message)
          } else {
            assert.ok(essai.ok, `${contexte} : ${essai.erreur?.message}`)
            stocks.set(cle, disponible - quantite)
            assert.equal(essai.valeur.stock, stocks.get(cle), contexte)
          }
        } else if (tirage < 0.95) {
          const nouveau = entier(81)
          const recu = await rpc(client, 'corriger_stock', {
            p_site: site, p_article_id: article, p_nouveau_stock: nouveau, p_motif: 'comptage', p_article_name: article, p_stock_initial: STOCK_CATALOGUE })
          stocks.set(cle, nouveau)
          assert.equal(recu.stock, nouveau, contexte)
        } else {
          const supprime = await rpc(client, 'supprimer_stock', { p_site: site, p_article_id: article })
          assert.equal(supprime, stocks.has(cle), contexte)
          stocks.delete(cle)
        }
      }
    } finally {
      for (const { session } of postes) await session.fermer()
    }
    const trier = lignes => lignes.sort((a, b) => `${a.article_id}|${a.site_id}`.localeCompare(`${b.article_id}|${b.site_id}`))
    const decouper = cle => { const [article_id, site_id] = cle.split('|'); return { article_id, site_id } }
    assert.ok(stocks.size > 8 && seuils.size > 8, 'la suite doit couvrir assez d\'articles')
    assert.deepEqual(
      trier(await base.sql(`SELECT article_id, site_id, seuil_min, seuil_min_equivalence FROM public.seuils_stock WHERE article_id LIKE 'F-%'`)),
      trier([...seuils].map(([cle, [seuil_min, seuil_min_equivalence]]) => ({ ...decouper(cle), seuil_min, seuil_min_equivalence }))))
    // Stock = modele ; colonnes depreciees = seuil regle, ou NULL quand aucun seuil n'a ete regle.
    assert.deepEqual(
      trier(await base.sql(`SELECT article_id, site_id, stock, seuil_min, seuil_min_equivalence FROM public.stock_overrides WHERE article_id LIKE 'F-%'`)),
      trier([...stocks].map(([cle, stock]) => ({
        ...decouper(cle), stock, seuil_min: seuils.get(cle)?.[0] ?? null, seuil_min_equivalence: seuils.get(cle)?.[1] ?? null }))))
  })
})
