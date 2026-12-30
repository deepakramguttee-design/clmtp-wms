// Quantites decimales : metres, litres, kilos, au millieme pres. Rien n'est jamais arrondi en silence.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { demarrerBase, DOSSIER_MIGRATIONS } from './harness.mjs'

const SITE = 'claisse_rail', MAX = 2147483647
const RETOUR = new URL('../../supabase/rollback/20261226120000_fiabilite_stock.down.sql', import.meta.url)
const STATS = new URL('../../STATS_SETUP.sql', import.meta.url)
const COLONNES = ['catalogues.stock', 'catalogues.stock_min', 'lots_achat.qty_initiale', 'lots_achat.qty_restante',
  'mouvements.quantite', 'mouvements.stock_apres', 'mouvements.stock_avant', 'seuils_stock.seuil_min',
  'seuils_stock.seuil_min_equivalence', 'stock_overrides.seuil_min', 'stock_overrides.seuil_min_equivalence', 'stock_overrides.stock']

async function rpc(client, nom, args) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(`SELECT to_jsonb(public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')})) AS r`, valeurs)
  return rows[0].r
}
const typesDe = async (base, type) => (await base.sql(`SELECT c.relname || '.' || a.attname AS colonne FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND format_type(a.atttypid, a.atttypmod) = $1
    AND c.relname || '.' || a.attname = ANY($2) ORDER BY 1`, [type, COLONNES])).map(l => l.colonne)

describe('quantites decimales : fonctions', () => {
  let base, mag
  const en = (nom, args, qui = mag) => base.commeUtilisateur(qui, c => rpc(c, nom, args))
  const mouvement = (article, type, quantite, extra = {}) => en('appliquer_mouvement',
    { p_site: SITE, p_article_id: article, p_article_name: article, p_type: type, p_quantite: quantite, ...extra })
  const texte = async (sql, params) => (await base.sql(sql, params))[0]?.v
  const stock = article => texte('SELECT stock::text AS v FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2', [article, SITE])
  const nbMouvements = article => texte('SELECT count(*)::int AS v FROM public.mouvements WHERE article_id = $1', [article])
  const refuse = (promesse, motif = /./) => assert.rejects(promesse, e => e.code === '22023' && e.hint === 'PARAMETRE_INVALIDE' && motif.test(e.message))

  before(async () => {
    base = await demarrerBase()
    mag = await base.creerUtilisateur({ role: 'magasinier', site: SITE })
  })
  after(() => base?.arreter())

  test('toutes les colonnes de quantite sont en numeric(14,3)', async () => {
    assert.deepEqual(await typesDe(base, 'numeric(14,3)'), COLONNES)
  })

  test('entree puis sortie de 0,25 ; 279,75 reste 279,75', async () => {
    assert.equal((await mouvement('D-1', 'entree', 279.75)).stock, 279.75)
    const r = await mouvement('D-1', 'sortie', '0.25')
    assert.deepEqual([r.stock, r.mouvement.quantite, r.mouvement.stock_avant, r.mouvement.stock_apres], [279.5, 0.25, 279.75, 279.5])
    assert.equal(await stock('D-1'), '279.500')
  })

  test('200 mouvements de 0,1 / 0,2 / 0,001 : stock exact, puis zero exact', async () => {
    await mouvement('D-SUITE', 'entree', 0.001)
    const lignes = Array.from({ length: 200 }, (_, i) => ({ article_id: 'D-SUITE', article_name: 'x', quantite: [0.1, 0.2, 0.001][i % 3] }))
    await en('appliquer_mouvements', { p_site: SITE, p_type: 'entree', p_lignes: lignes })
    assert.equal(await stock('D-SUITE'), '20.167')   // 67 x 0,1 + 67 x 0,2 + 66 x 0,001 + 0,001
    assert.equal((await mouvement('D-SUITE', 'sortie', 20.167)).stock, 0)
    await assert.rejects(mouvement('D-SUITE', 'sortie', 0.001), e => e.code === 'WMS01' && /disponible 0, demandé 0,001/.test(e.message))
  })

  test('4 decimales, NaN, infini, zero, negatif, hors bornes : refuses partout sans rien ecrire', async () => {
    await mouvement('D-REF', 'entree', 5)
    for (const q of ['1.0005', 0.0001, 'NaN', 'Infinity', '-Infinity', 0, -0.5, MAX + 0.001, null]) {
      await refuse(mouvement('D-REF', 'entree', q))
      await refuse(mouvement('D-REF', 'sortie', q))
      await refuse(en('appliquer_mouvements', { p_site: SITE, p_type: 'entree', p_lignes: [{ article_id: 'D-REF', article_name: 'x', quantite: q }] }))
    }
    for (const q of ['1.0005', 'NaN', 'Infinity', -0.001, null]) await refuse(en('corriger_stock', { p_site: SITE, p_article_id: 'D-REF', p_nouveau_stock: q }))
    await refuse(mouvement('D-REF2', 'entree', 1, { p_stock_initial: '1.0005' }), /3 décimales/)
    assert.deepEqual([await stock('D-REF'), await nbMouvements('D-REF'), await stock('D-REF2')], ['5.000', 1, undefined])
    // Zeros de fin : 1.5000 n'a qu'une decimale. Borne exacte acceptee, un millieme au-dela refuse.
    assert.equal((await mouvement('D-REF', 'entree', '1.5000')).stock, 6.5)
    assert.equal((await mouvement('D-MAX', 'entree', MAX - 0.001)).stock, 2147483646.999)
    await assert.rejects(mouvement('D-MAX', 'entree', 0.002))
    assert.equal((await mouvement('D-MAX', 'entree', 0.001)).stock, MAX)
  })

  test('ecriture directe de NaN dans une colonne de quantite : refusee par contrainte', async () => {
    await assert.rejects(base.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, stock) VALUES ('${SITE}', 'D-NAN', 'x', 'NaN')`), { code: '23514' })
    await assert.rejects(base.sql(`UPDATE public.stock_overrides SET stock = 'NaN' WHERE article_id = 'D-1'`), { code: '23514' })
  })

  test('FIFO sur trois lots decimaux : lots, couts et reste exacts', async () => {
    for (const [q, prix] of [[1.25, 3.33], [0.5, 10], [2.125, 0.07]]) await mouvement('D-FIFO', 'entree', q, { p_prix_unitaire: prix })
    const r = await mouvement('D-FIFO', 'sortie', 2.75)
    // 1,25 x 3,33 + 0,5 x 10 + 1 x 0,07 = 9,2325 : un seul arrondi, sur la somme.
    assert.equal(r.mouvement.cout_fifo, 9.23)
    const lots = await base.sql(`SELECT qty_restante::text AS r FROM public.lots_achat WHERE article_id = 'D-FIFO' ORDER BY id`)
    assert.deepEqual(lots.map(l => l.r), ['0.000', '0.000', '1.125'])
  })

  test('cout FIFO : n sorties valent le lot a n x 0,005 pres, et le lot finit a zero', async () => {
    await mouvement('D-COUT', 'entree', 10, { p_prix_unitaire: 7.77 })
    const sorties = [0.333, 1.111, 0.007, 2.5, 3.049, 0.001, 1.499, 1.5]   // = 10
    for (const q of sorties) {
      const { mouvement: m } = await mouvement('D-COUT', 'sortie', q)
      assert.ok(Math.abs(m.cout_fifo - q * 7.77) <= 0.005 + 1e-9, `sortie de ${q} : ${m.cout_fifo}`)
    }
    const [{ ecart, reste }] = await base.sql(`SELECT abs((SELECT sum(cout_fifo) FROM public.mouvements WHERE article_id = 'D-COUT' AND type = 'sortie') - 77.70)::text AS ecart,
      (SELECT sum(qty_restante)::text FROM public.lots_achat WHERE article_id = 'D-COUT') AS reste`)
    assert.ok(Number(ecart) <= sorties.length * 0.005, `ecart ${ecart}`)
    assert.equal(reste, '0.000')
  })

  test('OR : piece de 0,75 sortie au millieme ; 4 decimales refusees a la creation', async () => {
    await mouvement('D-OR', 'entree', 2)
    const piece = qte => ({ machine: 'Loco', pieces: [{ id: 'D-OR', name: 'Huile', qte, sortie: false }] })
    const ordre = await en('creer_ordre_reparation', { p_site: SITE, p_donnees: piece(0.75) })
    const r = await en('sortir_piece_ordre', { p_ordre_id: ordre.id, p_article_id: 'D-OR' })
    assert.deepEqual([r.stock, r.mouvement.quantite, r.ordre.pieces[0].qte], [1.25, 0.75, 0.75])
    await refuse(en('creer_ordre_reparation', { p_site: SITE, p_donnees: piece(0.7505) }), /3 décimales/)
  })

  test('seuils et correction decimaux', async () => {
    const seuil = await en('definir_seuil', { p_article_id: 'D-1', p_site_id: SITE, p_seuil_min: 12.5, p_seuil_min_equivalence: 0.125 })
    assert.deepEqual([seuil.seuil_min, seuil.seuil_min_equivalence], [12.5, 0.125])
    await refuse(en('definir_seuil', { p_article_id: 'D-1', p_site_id: SITE, p_seuil_min: '1.0005', p_seuil_min_equivalence: 1 }), /3 décimales/)
    const r = await en('corriger_stock', { p_site: SITE, p_article_id: 'D-1', p_nouveau_stock: 279.125 })
    assert.deepEqual([r.stock, r.mouvement.type, r.mouvement.quantite], [279.125, 'sortie', 0.375])
    assert.equal((await en('corriger_stock', { p_site: SITE, p_article_id: 'D-1', p_nouveau_stock: '279.1250' })).mouvement, null)
  })

  test('concurrence : 40 sorties de 0,25 sur un stock de 7,5 : 30 passent, stock zero', async () => {
    await mouvement('D-CONC', 'entree', 7.5)
    const essais = await Promise.allSettled(Array.from({ length: 40 }, () => mouvement('D-CONC', 'sortie', 0.25)))
    assert.equal(essais.filter(e => e.status === 'fulfilled').length, 30)
    assert.ok(essais.filter(e => e.status === 'rejected').every(e => e.reason.code === 'WMS01'))
    assert.equal(await stock('D-CONC'), '0.000')
  })

  test('meme cle avec 2, 2.0 puis 2.000 : un seul effet ; 2.001 : cle refusee', async () => {
    const cles = [1, 2, 3].map(n => `00000000-0000-4000-8000-00000000000${n}`)
    const formes = ['2', '2.0', '2.000']
    for (const q of formes) await mouvement('D-CLE', 'entree', q, { p_cle: cles[0] })
    for (const q of formes) {
      await base.commeUtilisateur(mag, c => c.query(`SELECT public.appliquer_mouvements(p_site => $1, p_type => 'entree', p_cle => $2, p_lignes => $3::jsonb)`,
        [SITE, cles[1], `[{"article_id":"D-CLE","article_name":"x","quantite":${q}}]`]))
      await base.commeUtilisateur(mag, c => c.query('SELECT public.creer_ordre_reparation(p_site => $1, p_cle => $2, p_donnees => $3::jsonb)',
        [SITE, cles[2], `{"machine":"Loco cle","pieces":[{"id":"D-CLE","name":"x","qte":${q},"sortie":false}]}`]))
    }
    assert.deepEqual([await stock('D-CLE'), await nbMouvements('D-CLE')], ['4.000', 2])
    assert.equal(await texte(`SELECT count(*)::int AS v FROM public.ordres_reparation WHERE machine = 'Loco cle'`), 1)
    await assert.rejects(mouvement('D-CLE', 'entree', '2.001', { p_cle: cles[0] }))
    assert.equal(await stock('D-CLE'), '4.000')
  })
})

describe('quantites decimales : migration et retour arriere', () => {
  let base, retour
  before(async () => {
    base = await demarrerBase({ migration: false })
    retour = await readFile(RETOUR, 'utf8')
    await base.sql(`
      INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('E-1', '${SITE}', 7), ('E-MAX', '${SITE}', ${MAX}), ('E-0', '${SITE}', 0);
      INSERT INTO public.catalogues (site_id, article_id, nom, stock, stock_min) VALUES ('${SITE}', 'E-1', 'Tuyau', 7, 3);
      INSERT INTO public.mouvements (article_id, article_name, type, quantite, stock_avant, stock_apres, site_id) VALUES ('E-1', 'Tuyau', 'entree', 7, 0, 7, '${SITE}');
      CREATE TABLE public.prix_fournisseurs (id bigint PRIMARY KEY, quantite_min integer DEFAULT 1);   -- hors baseline, presente en production
      INSERT INTO public.prix_fournisseurs VALUES (1, 4);
      CREATE VIEW public.vue_essai WITH (security_invoker = true) AS SELECT article_id, stock FROM public.stock_overrides WHERE stock <= 5;
      CREATE VIEW public.vue_sur_vue AS SELECT count(*) AS n, sum(stock) AS total FROM public.vue_essai;
      COMMENT ON VIEW public.vue_essai IS 'essai'; REVOKE ALL ON public.vue_essai FROM anon; GRANT SELECT ON public.vue_essai TO authenticated;`)
    await base.sql(await readFile(STATS, 'utf8'))
  })
  after(() => base?.arreter())

  const donnees = async () => (await base.sql(`SELECT
    (SELECT jsonb_agg(jsonb_build_array(article_id, trim_scale(stock::numeric)) ORDER BY article_id) FROM public.stock_overrides) AS stocks,
    (SELECT jsonb_agg(jsonb_build_array(article_id, trim_scale(stock::numeric), trim_scale(stock_min::numeric)) ORDER BY article_id) FROM public.catalogues) AS catalogues,
    (SELECT jsonb_agg(jsonb_build_array(id, trim_scale(quantite::numeric), trim_scale(stock_avant::numeric), trim_scale(stock_apres::numeric)) ORDER BY id) FROM public.mouvements) AS mouvements`))[0]
  const vue = async () => (await base.sql(`SELECT c.reloptions, obj_description(c.oid) AS commentaire, has_table_privilege('anon', c.oid, 'SELECT') AS anon,
    has_table_privilege('authenticated', c.oid, 'SELECT') AS auth, (SELECT n::int FROM public.vue_sur_vue) AS n FROM pg_class c WHERE c.oid = 'public.vue_essai'::regclass`))[0]
  const fichiers = async () => (await base.sql(`SELECT c.relname, pg_relation_filenode(c.oid)::text AS f FROM pg_class c WHERE c.oid IN ('public.stock_overrides'::regclass, 'public.mouvements'::regclass, 'public.lots_achat'::regclass, 'public.catalogues'::regclass) ORDER BY 1`))

  test('donnees entieres conservees, vues recreees a l\'identique, rejeu sans reecriture de table', async () => {
    const avant = await donnees(), vueAvant = await vue()
    await base.appliquerMigrations(DOSSIER_MIGRATIONS)
    assert.deepEqual([await donnees(), await vue()], [avant, vueAvant])
    assert.deepEqual(await typesDe(base, 'numeric(14,3)'), COLONNES)
    const fichiersAvant = await fichiers()
    await base.appliquerMigrations(DOSSIER_MIGRATIONS)
    assert.deepEqual([await donnees(), await vue(), await fichiers()], [avant, vueAvant, fichiersAvant])
  })

  test('statistiques : 0,25 + 0,5 = 0,75, plus d\'arrondi a l\'entier', async () => {
    const admin = await base.creerUtilisateur({ role: 'admin', site: SITE })
    await base.sql(`INSERT INTO public.mouvements (article_id, article_name, type, quantite, stock_avant, stock_apres, site_id)
      VALUES ('E-STAT', 's', 'sortie', 0.25, 1, 0.75, '${SITE}'), ('E-STAT', 's', 'sortie', 0.5, 0.75, 0.25, '${SITE}')`)
    const lire = sql => base.commeUtilisateur(admin, async c => (await c.query(sql)).rows)
    assert.equal((await lire('SELECT total_qte FROM public.stats_top_produits()'))[0].total_qte, 0.75)
    assert.equal((await lire('SELECT total_qte FROM public.stats_par_site()'))[0].total_qte, 0.75)
    assert.equal((await lire('SELECT total_qte FROM public.stats_sorties_mensuel(1)'))[0].total_qte, 0.75)
    assert.equal((await lire('SELECT sorties_mois FROM public.stats_kpi()'))[0].sorties_mois, 0.75)
    assert.deepEqual(await lire('SELECT * FROM public.stats_top_consommateurs()'), [])
    await base.sql(`DELETE FROM public.mouvements WHERE article_id = 'E-STAT'`)
  })

  test('retour arriere : refuse tant qu\'une quantite n\'est pas entiere, puis accepte sans rien changer', async () => {
    const refus = async motif => {
      const avant = await donnees()
      await assert.rejects(base.sql(retour), e => e.code === 'WMS09' && motif.test(e.message))
      await base.sql('ROLLBACK').catch(() => {})
      assert.deepEqual([await donnees(), await typesDe(base, 'numeric(14,3)')], [avant, COLONNES])
    }
    await base.sql(`UPDATE public.catalogues SET stock_min = 2.5 WHERE article_id = 'E-1'`)
    await refus(/catalogues\.stock_min : 1 ligne/)
    await base.sql(`UPDATE public.catalogues SET stock_min = 3 WHERE article_id = 'E-1'`)
    await base.sql('UPDATE public.prix_fournisseurs SET quantite_min = 4.5')   // prouve aussi la conversion a l'aller
    await refus(/prix_fournisseurs\.quantite_min : 1 ligne\(s\) \(1 : 4\.500\)/)
    await base.sql('UPDATE public.prix_fournisseurs SET quantite_min = 4')
    const [{ id }] = await base.sql(`INSERT INTO public.ordres_reparation (numero, machine, site_id, pieces) VALUES ('OR-DEC', 'M', '${SITE}', '[{"id":"E-1","qte":0.5}]') RETURNING id`)
    await refus(/pièces d'OR : 1 ordre\(s\) \(OR-DEC\)/)
    await base.sql('DELETE FROM public.ordres_reparation WHERE id = $1', [id])

    const avant = await donnees(), vueAvant = await vue()
    await base.sql(retour)
    assert.deepEqual([await donnees(), await vue()], [avant, vueAvant])
    assert.deepEqual(await typesDe(base, 'numeric(14,3)'), [])
    assert.ok((await typesDe(base, 'integer')).includes('stock_overrides.stock'))
    await base.appliquerMigrations(DOSSIER_MIGRATIONS)
    assert.deepEqual([await donnees(), await typesDe(base, 'numeric(14,3)')], [avant, COLONNES])
  })
})
