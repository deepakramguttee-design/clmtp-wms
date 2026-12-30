// Test de fumee du harnais : la base locale demarre, la RLS de production s'y comporte
// comme attendu, et le defaut « mise a jour perdue » est reproductible sans migration.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { demarrerBase, listerMigrations, dossiersActifs } from './harness.mjs'

const REFUS_RLS = '42501' // insufficient_privilege : politique RLS ou droit de table

/** Upsert de valeur ABSOLUE, tel que l'emet src/db.js (saveStockOverrideSite). */
const UPSERT_ABSOLU = `
  INSERT INTO public.stock_overrides (article_id, stock, site_id) VALUES ($1, $2, $3)
  ON CONFLICT (article_id, site_id) DO UPDATE SET stock = EXCLUDED.stock`
const LIRE_STOCK = 'SELECT stock FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2'

async function attendre(condition, { delaiMs = 5000, pasMs = 20 } = {}) {
  const limite = Date.now() + delaiMs
  while (Date.now() < limite) {
    if (await condition()) return true
    await new Promise(resolve => setTimeout(resolve, pasMs))
  }
  return false
}

describe('harnais : schema courant (baseline + migrations)', () => {
  let base, magasinier, lecteur, inactif
  before(async () => {
    base = await demarrerBase()
    magasinier = await base.creerUtilisateur({ role: 'magasinier', site: 'claisse_rail' })
    lecteur = await base.creerUtilisateur({ role: 'lecteur', site: 'claisse_rail' })
    inactif = await base.creerUtilisateur({ role: 'magasinier', site: 'claisse_rail', actif: false })
    await base.sql(
      `INSERT INTO public.stock_overrides (article_id, stock, site_id) VALUES ('FUMEE-CR', 12, 'claisse_rail'), ('FUMEE-STMF', 7, 'stmf')`)
  })
  after(() => base?.arreter())

  test('la base demarre en Postgres 17 et baseline.sql s\'applique', async () => {
    const [{ version }] = await base.sql(`SELECT current_setting('server_version_num')::int AS version`)
    assert.equal(Math.floor(version / 10000), 17)
    const tables = (await base.sql(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).map(l => l.tablename)
    for (const attendue of ['utilisateurs', 'stock_overrides', 'mouvements', 'lots_achat', 'ordres_reparation', 'catalogues', 'or_temps_passe']) {
      assert.ok(tables.includes(attendue), `table ${attendue} absente`)
    }
    assert.equal(base.migrations.length, listerMigrations().length)
  })

  test('creerUtilisateur renvoie la ligne avec un auth_id uuid', () => {
    assert.match(magasinier.auth_id, /^[0-9a-f-]{36}$/)
    assert.equal(magasinier.role, 'magasinier')
    assert.equal(magasinier.site_id, 'claisse_rail')
    assert.equal(inactif.actif, false)
  })

  test('commeUtilisateur pose le role et le sub, puis rend une connexion propre', async () => {
    const vu = await base.commeUtilisateur(magasinier, async c =>
      (await c.query(`SELECT current_user AS qui, auth.uid() AS uid, public.get_my_role() AS role, public.get_my_site() AS site`)).rows[0])
    assert.deepEqual(vu, { qui: 'authenticated', uid: magasinier.auth_id, role: 'magasinier', site: 'claisse_rail' })
    const apres = await base.sql(`SELECT current_user AS qui, current_setting('request.jwt.claim.sub', true) AS sub`)
    assert.equal(apres[0].qui, 'postgres')
    assert.ok(!apres[0].sub, 'le sub ne doit pas fuir vers le pool')
  })

  // Depuis la migration fiabilite_stock, stock_overrides ne s'ecrit plus en direct (fonctions
  // uniquement) : l'ecriture RLS « de son site » est verifiee sur catalogues, de meme forme (seuils_stock ne s'ecrit plus que par definir_seuil).
  test('un magasinier lit stock_overrides et ecrit catalogues de son site, et ne voit pas les autres sites', async () => {
    await base.sql(`INSERT INTO public.catalogues (article_id, site_id, nom, stock_min) VALUES ('FUMEE-CR', 'claisse_rail', 'Fumee', 2), ('FUMEE-STMF', 'stmf', 'Fumee', 2)`)
    await base.commeUtilisateur(magasinier, async c => {
      const lus = (await c.query('SELECT article_id, stock FROM public.stock_overrides ORDER BY article_id')).rows
      assert.deepEqual(lus, [{ article_id: 'FUMEE-CR', stock: 12 }])
      await assert.rejects(c.query(`UPDATE public.stock_overrides SET stock = 11 WHERE article_id = 'FUMEE-CR'`), { code: REFUS_RLS })
      const maj = await c.query(`UPDATE public.catalogues SET stock_min = 5 WHERE article_id = 'FUMEE-CR'`)
      assert.equal(maj.rowCount, 1)
      const autreSite = await c.query(`UPDATE public.catalogues SET stock_min = 0 WHERE article_id = 'FUMEE-STMF'`)
      assert.equal(autreSite.rowCount, 0)
    })
    const reel = await base.sql(`SELECT article_id, stock_min AS seuil_min FROM public.catalogues ORDER BY article_id`)
    assert.deepEqual(reel, [{ article_id: 'FUMEE-CR', seuil_min: 5 }, { article_id: 'FUMEE-STMF', seuil_min: 2 }])
    const stock = await base.sql(`SELECT article_id, stock FROM public.stock_overrides ORDER BY article_id`)
    assert.deepEqual(stock, [{ article_id: 'FUMEE-CR', stock: 12 }, { article_id: 'FUMEE-STMF', stock: 7 }])
  })

  test('un lecteur lit mais ne peut pas ecrire', async () => {
    await base.commeUtilisateur(lecteur, async c => {
      assert.equal((await c.query('SELECT 1 FROM public.stock_overrides')).rowCount, 1)
      await assert.rejects(c.query(UPSERT_ABSOLU, ['FUMEE-LECTEUR', 5, 'claisse_rail']), { code: REFUS_RLS })
      // Un UPDATE refuse par la RLS ne leve pas : il ne touche simplement aucune ligne.
      const maj = await c.query(`UPDATE public.stock_overrides SET stock = 999 WHERE article_id = 'FUMEE-CR'`).catch(e => e)
      assert.ok(maj.code === REFUS_RLS || maj.rowCount === 0, 'le lecteur a pu modifier le stock')
    })
    const [{ stock }] = await base.sql(`SELECT stock FROM public.stock_overrides WHERE article_id = 'FUMEE-CR'`)
    assert.notEqual(stock, 999)
  })

  test('un compte inactif ne lit rien', async () => {
    const lignes = await base.commeUtilisateur(inactif, async c =>
      (await c.query('SELECT 1 FROM public.stock_overrides')).rows)
    assert.equal(lignes.length, 0)
  })

  test('un anonyme ne lit rien et n\'ecrit rien', async () => {
    await base.commeAnonyme(async c => {
      const [{ qui, uid }] = (await c.query('SELECT current_user AS qui, auth.uid() AS uid')).rows
      assert.equal(qui, 'anon')
      assert.equal(uid, null)
      for (const table of ['stock_overrides', 'utilisateurs', 'mouvements', 'lots_achat', 'ordres_reparation', 'catalogues']) {
        // Zero ligne ou refus explicite : les deux sont un « ne lit rien ».
        const lu = await c.query(`SELECT 1 FROM public.${table}`).catch(e => e)
        assert.ok(lu.code === REFUS_RLS || lu.rowCount === 0, `anon lit ${table} : ${lu.message ?? lu.rowCount + ' ligne(s)'}`)
      }
      await assert.rejects(c.query(UPSERT_ABSOLU, ['FUMEE-ANON', 1, 'claisse_rail']), { code: REFUS_RLS })
    })
  })

  test('une erreur dans fn est propagee et la connexion revient saine au pool', async () => {
    await assert.rejects(
      base.commeUtilisateur(magasinier, async c => {
        await c.query('BEGIN')
        await c.query('SELECT 1 / 0')
      }),
      { code: '22012' },
    )
    assert.equal(base.pool.waitingCount, 0)
    const [{ qui }] = await base.sql('SELECT current_user AS qui')
    assert.equal(qui, 'postgres')
  })

  test('{ transaction: true } : une erreur annule tout ce que fn a ecrit', async () => {
    await assert.rejects(base.commeUtilisateur(magasinier, async c => {
      await c.query(`INSERT INTO public.catalogues (article_id, site_id, nom) VALUES ('FUMEE-TX', 'claisse_rail', 'Fumee')`)
      throw new Error('panne simulee')
    }, { transaction: true }), /panne simulee/)
    assert.equal((await base.sql(`SELECT 1 FROM public.catalogues WHERE article_id = 'FUMEE-TX'`)).length, 0)
  })
})

describe('defaut de production (schema SANS migration) : mise a jour perdue', () => {
  const ARTICLE = 'PERDU-1'
  const SITE = 'clmtp_sable'
  let base, posteA, posteB
  before(async () => {
    base = await demarrerBase({ migration: false })
    posteA = await base.creerUtilisateur({ role: 'magasinier', site: SITE })
    posteB = await base.creerUtilisateur({ role: 'technicien', site: SITE })
  })
  after(() => base?.arreter())

  test('migration:false n\'applique aucune migration', () => {
    assert.deepEqual(base.migrations, [])
  })

  test('deux transactions concurrentes « lire puis upsert absolu » perdent une sortie', async () => {
    await base.sql(`INSERT INTO public.stock_overrides (article_id, stock, site_id) VALUES ($1, 10, $2)`, [ARTICLE, SITE])
    const pidA = await base.commeUtilisateur(posteA, clientA => base.commeUtilisateur(posteB, async clientB => {
      const [{ pid: pidDeB }] = (await clientB.query('SELECT pg_backend_pid() AS pid')).rows
      const [{ pid: pidDeA }] = (await clientA.query('SELECT pg_backend_pid() AS pid')).rows
      assert.notEqual(pidDeA, pidDeB, 'il faut deux connexions reelles')

      await clientA.query('BEGIN')
      await clientB.query('BEGIN')
      const luParA = (await clientA.query(LIRE_STOCK, [ARTICLE, SITE])).rows[0].stock
      const luParB = (await clientB.query(LIRE_STOCK, [ARTICLE, SITE])).rows[0].stock
      assert.deepEqual([luParA, luParB], [10, 10])

      await clientA.query(UPSERT_ABSOLU, [ARTICLE, luParA - 3, SITE]) // A sort 3 pieces
      const ecritureB = clientB.query(UPSERT_ABSOLU, [ARTICLE, luParB - 2, SITE]) // B sort 2 pieces
      // B est reellement bloque sur le verrou de ligne de A : preuve de concurrence entre connexions.
      const bloque = await attendre(async () => (await base.sql(
        `SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'`, [pidDeB])).length === 1)
      assert.ok(bloque, 'la transaction B aurait du attendre le verrou de A')
      await clientA.query('COMMIT')
      await ecritureB
      await clientB.query('COMMIT')
      return pidDeA
    }))
    assert.ok(pidA > 0)

    const [{ stock }] = await base.sql(LIRE_STOCK, [ARTICLE, SITE])
    // 10 - 3 - 2 devrait donner 5. La production garde 8 : la sortie de A a disparu.
    assert.equal(stock, 8)
    assert.notEqual(stock, 5)
  })

  test('dix postes simultanes sortent chacun 1 piece : neuf sorties sont perdues', async () => {
    const POSTES = 10
    const article = 'PERDU-10'
    await base.sql(`INSERT INTO public.stock_overrides (article_id, stock, site_id) VALUES ($1, 100, $2)`, [article, SITE])

    let lecturesFaites = 0
    let ouvrirEcritures
    const toutLeMondeALu = new Promise(resolve => { ouvrirEcritures = resolve })
    const pids = await Promise.all(Array.from({ length: POSTES }, () =>
      base.commeUtilisateur(posteA, async client => {
        const [{ pid }] = (await client.query('SELECT pg_backend_pid() AS pid')).rows
        const lu = (await client.query(LIRE_STOCK, [article, SITE])).rows[0].stock
        if (++lecturesFaites === POSTES) ouvrirEcritures()
        await toutLeMondeALu
        await client.query(UPSERT_ABSOLU, [article, lu - 1, SITE])
        return pid
      })))

    assert.equal(new Set(pids).size, POSTES, 'chaque poste doit avoir sa propre connexion')
    const [{ stock }] = await base.sql(LIRE_STOCK, [article, SITE])
    assert.equal(stock, 99, 'attendu sans le defaut : 90')
  })

  test('arreter() supprime le dossier de donnees et peut etre rappele', async () => {
    const jetable = await demarrerBase({ migration: false })
    assert.ok(fs.existsSync(jetable.dossier))
    await jetable.arreter()
    await jetable.arreter()
    assert.equal(fs.existsSync(jetable.dossier), false)
    await assert.rejects(jetable.pool.query('SELECT 1'))
  })
})

describe('harnais : application des migrations', () => {
  let dossierMigrations
  before(() => { dossierMigrations = fs.mkdtempSync(path.join(os.tmpdir(), 'clmtp-wms-migtest-')) })
  after(() => fs.rmSync(dossierMigrations, { recursive: true, force: true }))

  test('les fichiers .sql sont appliques par ordre de nom, par-dessus la baseline', async () => {
    fs.writeFileSync(path.join(dossierMigrations, '20260102_b.sql'), 'ALTER TABLE public.fumee_migration ADD COLUMN b integer;')
    fs.writeFileSync(path.join(dossierMigrations, '20260101_a.sql'), 'CREATE TABLE public.fumee_migration (a integer);')
    fs.writeFileSync(path.join(dossierMigrations, 'notes.txt'), 'ignore')
    const base = await demarrerBase({ dossierMigrations })
    try {
      assert.deepEqual(base.migrations, ['20260101_a.sql', '20260102_b.sql'])
      assert.deepEqual(await base.sql('SELECT a, b FROM public.fumee_migration'), [])
      assert.equal((await base.sql('SELECT 1 FROM public.stock_overrides')).length, 0)
    } finally {
      await base.arreter()
    }
  })

  test('une migration fautive echoue avec fichier:ligne, est annulee en entier, et rien ne reste sur disque', async () => {
    fs.writeFileSync(path.join(dossierMigrations, '20260103_c.sql'),
      'CREATE TABLE public.fumee_avant_erreur (x integer);\n\nSELECT colonne_inexistante FROM public.utilisateurs;\n')
    await assert.rejects(demarrerBase({ dossierMigrations }), /20260103_c\.sql:3 .*colonne_inexistante.*42703/s)
    assert.deepEqual(dossiersActifs(), [], 'dossier de donnees non nettoye apres echec')

    // Appliquee a la main sur une base saine : la transaction implicite annule aussi le CREATE TABLE qui precedait.
    const base = await demarrerBase({ migration: false, dossierMigrations })
    try {
      await assert.rejects(base.appliquerMigrations(), /20260103_c\.sql/)
      assert.equal((await base.sql(`SELECT to_regclass('public.fumee_avant_erreur') AS t`))[0].t, null)
    } finally {
      await base.arreter()
    }
  })
})
