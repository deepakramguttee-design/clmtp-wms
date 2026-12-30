// Statistiques sans les corrections de stock, controle des donnees avant migration, en-tete du retour arriere.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { demarrerBase } from './harness.mjs'

const RETOUR = new URL('../../supabase/rollback/20261226120000_fiabilite_stock.down.sql', import.meta.url)
const STATS = new URL('../../STATS_SETUP.sql', import.meta.url)
const SITE = 'claisse_rail'

describe('statistiques : une correction de stock n\'est ni une consommation ni un cout', () => {
  let base, admin
  const lire = (sql, params) => base.commeUtilisateur(admin, async c => (await c.query(sql, params)).rows)
  const mouvement = (article, type, quantite, prix = null, reference = '') => lire(
    `SELECT public.appliquer_mouvement(p_site => '${SITE}', p_article_id => $1, p_article_name => $1, p_type => $2, p_quantite => $3, p_prix_unitaire => $4, p_reference => $5)`,
    [article, type, quantite, prix, reference])
  const stats = async () => ({
    produits: (await lire('SELECT * FROM public.stats_top_produits()')).map(l => [l.article_id, l.total_qte, l.total_cout, Number(l.nb_sorties)]),
    mensuel: (await lire('SELECT * FROM public.stats_sorties_mensuel(1)')).map(l => [l.total_qte, l.total_cout]),
    sites: (await lire('SELECT * FROM public.stats_par_site()')).map(l => [l.site, l.total_qte, l.total_cout]),
    kpi: (await lire('SELECT * FROM public.stats_kpi()')).map(l => [l.sorties_mois, l.cout_mois, l.ref_top_id, l.ref_top_qte]),
    consommateurs: (await lire('SELECT * FROM public.stats_top_consommateurs()')).map(l => [l.label, l.total_qte, l.total_cout]),
  })
  const references = async article => (await base.sql('SELECT type, reference FROM public.mouvements WHERE article_id = $1 ORDER BY id', [article]))
    .map(m => `${m.type}:${m.reference}`)

  before(async () => {
    base = await demarrerBase({ migration: false })
    await base.sql(await readFile(STATS, 'utf8'))
    await base.appliquerMigrations()
    admin = await base.creerUtilisateur({ role: 'admin', site: SITE })
    await base.sql(`INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ('OR2026010101', 'Loco', '${SITE}')`)
    await mouvement('S-1', 'entree', 100, 10)
    await mouvement('S-1', 'sortie', 3, null, 'OR2026010101')
  })
  after(() => base?.arreter())

  const ATTENDU = {
    produits: [['S-1', 3, 30, 1]], mensuel: [[3, 30]], sites: [[SITE, 3, 30]], kpi: [[3, 30, 'S-1', 3]], consommateurs: [['Loco', 3, 30]],
  }

  test('INVENTAIRE a la baisse (avec un cout FIFO) puis a la hausse : statistiques inchangees', async () => {
    assert.deepEqual(await stats(), ATTENDU)
    for (const stock of [57, 80]) await lire(`SELECT public.corriger_stock('${SITE}', 'S-1', $1)`, [stock])
    assert.deepEqual((await references('S-1')).slice(-2), ['sortie:INVENTAIRE', 'entree:INVENTAIRE'])
    assert.equal((await base.sql(`SELECT cout_fifo FROM public.mouvements WHERE type = 'sortie' AND reference = 'INVENTAIRE'`))[0].cout_fifo, 400)
    assert.deepEqual(await stats(), ATTENDU)
  })

  test('REPRISE en sortie et en entree : statistiques inchangees', async () => {
    await base.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, stock) VALUES ('${SITE}', 'S-2', 'S-2', 20)`)
    await mouvement('S-2', 'entree', 5)
    for (const catalogue of [4, 60]) {
      await base.sql(`UPDATE public.catalogues SET stock = $1 WHERE article_id = 'S-2'`, [catalogue])
      await lire(`SELECT public.supprimer_stock('${SITE}', 'S-2')`)
      await mouvement('S-2', 'entree', 1)
    }
    assert.deepEqual(await references('S-2'), ['entree:', 'sortie:REPRISE', 'entree:', 'entree:REPRISE', 'entree:'])
    assert.deepEqual(await stats(), ATTENDU)
  })

  test('une sortie heritee sans reference (NULL) reste comptee', async () => {
    await base.sql(`INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id, reference, cout_fifo)
      VALUES ('sortie', 'S-3', 'S-3', 7, 7, 0, '${SITE}', NULL, 70)`)
    const s = await stats()
    assert.deepEqual([s.produits[0], s.mensuel, s.sites, s.kpi], [['S-3', 7, 70, 1], [[10, 100]], [[SITE, 10, 100]], [[10, 100, 'S-3', 7]]])
  })
})

describe('controle des donnees avant migration', () => {
  let base
  before(async () => {
    base = await demarrerBase({ migration: false })
    // En ligne, numeric(10,4) refuse deja Infinity et 100000000 : l'INSERT echouerait avant le controle de la migration.
    // Colonne sans limite ici, pour que ce soit bien ce controle qui soit verifie.
    await base.sql('ALTER TABLE public.lots_achat ALTER COLUMN prix_unitaire TYPE numeric')
  })
  after(() => base?.arreter())

  const INSERTIONS = {
    stock_overrides: `INSERT INTO public.stock_overrides (article_id, stock, site_id) VALUES ('X' || $2, 1, $1)`,
    mouvements: `INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id) VALUES ('entree', 'X' || $2, 'X', 1, 0, 1, $1)`,
    lots_achat: `INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id) VALUES ('X' || $2, 'X', '2026-01-01', 1, 1, 1, $1)`,
    ordres_reparation: `INSERT INTO public.ordres_reparation (numero, site_id) VALUES ('X' || $2, $1)`,
    catalogues: `INSERT INTO public.catalogues (site_id, article_id, nom) VALUES ($1, 'X' || $2, 'X')`,
  }
  const vider = () => base.sql(`TRUNCATE ${Object.keys(INSERTIONS).map(t => 'public.' + t).join(', ')}`)
  const inserer = (table, site, n = 1) => base.sql(INSERTIONS[table], [site, String(n)])
  const typeStock = async () => (await base.sql(`SELECT format_type(atttypid, atttypmod) AS t FROM pg_attribute WHERE attrelid = 'public.stock_overrides'::regclass AND attname = 'stock'`))[0].t
  /** La migration est refusee avec ces motifs, et le schema comme les donnees sont intacts. */
  async function refusee(...motifs) {
    const etat = async () => JSON.stringify([await typeStock(), ...await Promise.all(Object.keys(INSERTIONS).map(t => base.sql(`SELECT to_jsonb(t) AS l FROM public.${t} t ORDER BY to_jsonb(t)::text`)))])
    const avant = await etat()
    await assert.rejects(base.appliquerMigrations(), e => {
      assert.equal(e.cause?.code, 'WMS09', e.message)
      assert.match(e.message, /Migration refusée, données à corriger : \S+ = /)
      for (const motif of motifs) assert.ok(e.message.includes(motif), `« ${motif} » absent de : ${e.message}`)
      return true
    })
    assert.equal(await etat(), avant)
  }

  for (const table of Object.keys(INSERTIONS)) {
    test(`${table} : site inconnu, vide ou avec espace, refuse avec table, valeur et nombre`, async () => {
      await vider()
      await inserer(table, 'ancien_site', 1)
      await inserer(table, 'ancien_site', 2)
      await inserer(table, '', 3)
      await inserer(table, 'stmf ', 4)
      await inserer(table, 'stmf', 5)
      await refusee(`${table}.site_id = 'ancien_site' : 2 ligne(s)`, `${table}.site_id = '' (vide) : 1 ligne(s)`, `${table}.site_id = 'stmf ' : 1 ligne(s)`)
    })
  }

  test('lots : prix negatif, NaN, infini ou au-dela du plafond, refuse avec valeur et nombre', async () => {
    await vider()
    for (const prix of ['-1.5', '-1.5', 'NaN', 'Infinity', '100000000.01', '0', '100000000'])
      await base.sql(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire) VALUES ('P', 'P', '2026-01-01', 1, 1, $1)`, [prix])
    await refusee('-1.5 : 2 ligne(s)', 'NaN : 1 ligne(s)', 'Infinity : 1 ligne(s)', '100000000.01 : 1 ligne(s)')
  })

  test('toutes les anomalies sont listees en une seule fois', async () => {
    await vider()
    await inserer('mouvements', 'x1')
    await inserer('catalogues', 'x2')
    await refusee(`mouvements.site_id = 'x1'`, `catalogues.site_id = 'x2'`)
  })

  test('site NULL (= clmtp_sable) et prix aux bornes : acceptes ; second lancement sans effet', async () => {
    await vider()
    for (const table of Object.keys(INSERTIONS)) await inserer(table, 'claisse_rail', 1)
    for (const table of ['stock_overrides', 'mouvements', 'lots_achat', 'ordres_reparation']) await inserer(table, null, 2)
    await base.sql(`UPDATE public.lots_achat SET prix_unitaire = CASE WHEN site_id IS NULL THEN 0 ELSE 100000000 END`)
    await base.appliquerMigrations()
    const etat = async () => JSON.stringify(await Promise.all([...Object.keys(INSERTIONS), 'seuils_stock'].map(t =>
      base.sql(`SELECT to_jsonb(t) AS l, t.xmin::text AS x FROM public.${t} t ORDER BY to_jsonb(t)::text`))))
    const avant = await etat()
    await base.appliquerMigrations()
    assert.equal(await etat(), avant)
  })

  test('un seuil sur un site inconnu bloque aussi un nouveau lancement', async () => {
    await base.sql(`INSERT INTO public.seuils_stock (article_id, site_id) VALUES ('X', 'nulle_part')`)
    await refusee(`seuils_stock.site_id = 'nulle_part' : 1 ligne(s)`)
  })
})

test('en-tete du retour arriere : annonce ce qu\'il supprime et la reattribution des numeros d\'OR', async () => {
  const entete = (await readFile(RETOUR, 'utf8')).split('BEGIN;')[0]
  assert.doesNotMatch(entete, /Ne supprime aucune donn/)
  for (const motif of [/SUPPRIME/, /wms_compteurs_or/, /wms_cles_operation/, /colonne version/, /réattribué/]) assert.match(entete, motif)
})

test('retour arriere : le numero d\'un OR supprime est bien reattribue, comme l\'annonce l\'en-tete', async () => {
  const base = await demarrerBase()
  try {
    const admin = await base.creerUtilisateur({ role: 'admin' })
    const creer = async () => (await base.commeUtilisateur(admin, c => c.query(`SELECT numero FROM public.creer_ordre_reparation('clmtp_sable', '{"machine":"M"}')`))).rows[0].numero
    const supprime = await creer()
    await base.sql('DELETE FROM public.ordres_reparation')
    assert.notEqual(await creer(), supprime)
    await base.sql('DELETE FROM public.ordres_reparation')
    await base.sql(await readFile(RETOUR, 'utf8'))
    await base.appliquerMigrations()
    assert.equal(await creer(), supprime)
  } finally { await base.arreter() }
})
