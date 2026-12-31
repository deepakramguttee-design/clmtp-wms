// Migration 20261226120000_fiabilite_stock : elle s'applique sur des donnees existantes sans rien
// perdre, se rejoue, expose les fonctions atomiques attendues, et son retour arriere rend un schema
// utilisable par l'ancien client.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { demarrerBase } from './harness.mjs'

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
// Retours arriere dans l'ordre impose : le plus recent d'abord.
const SQL_RETOUR_ARRIERE = ['20261231180000_or_verrou_et_prix.down.sql', '20261231150000_droits_ecriture.down.sql', '20261231120000_comptes_desactives.down.sql', '20261230210000_taux_horaires_responsables.down.sql', '20261230200000_roles_responsables.down.sql', '20261227230000_valeur_stock.down.sql', '20261227220000_precision_prix.down.sql', '20261227210000_couts_chantiers.down.sql','20261227200000_rendre_piece.down.sql', '20261227190000_destination_sortie.down.sql','20261227180000_articles_retires.down.sql', '20261227170000_remplacer_stock.down.sql', '20261227160000_heures_fermer_ecriture.down.sql', '20261227150000_technicien3.down.sql', '20261227140000_chrono_tablette.down.sql', '20261227130000_parc_lecture_seule.down.sql', '20261227120000_codes_atelier.down.sql', '20261226120000_fiabilite_stock.down.sql']
  .map(nom => fs.readFileSync(path.join(RACINE, 'supabase', 'rollback', nom), 'utf8')).join('\n')
const INTERDIT = '42501'
const INVALIDE = '22023'

/** Appel RPC en notation nommee, comme PostgREST. Renvoie la valeur (jsonb, booleen) ou la ligne. */
async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(
    `SELECT * FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')})`, valeurs)
  const ligne = rows[0]
  return Object.keys(ligne).length === 1 && nom in ligne ? ligne[nom] : ligne
}
const refuse = (promesse, code, hint) =>
  assert.rejects(promesse, e => {
    assert.equal(e.code, code, e.message)
    if (hint) assert.equal(e.hint, hint, e.message)
    return true
  })
const cle = async base => (await base.sql(`
  SELECT array_agg(a.attname::text ORDER BY k.ord) AS colonnes
    FROM pg_constraint c, unnest(c.conkey) WITH ORDINALITY k(num, ord), pg_attribute a
   WHERE c.conrelid = 'public.stock_overrides'::regclass AND c.contype = 'p'
     AND a.attrelid = c.conrelid AND a.attnum = k.num`))[0].colonnes

describe('migration appliquee sur des donnees existantes', () => {
  let base, magasinierCr
  before(async () => {
    base = await demarrerBase({ migration: false })
    await base.sql(`
      INSERT INTO public.stock_overrides (article_id, stock, site_id, seuil_min, seuil_min_equivalence) VALUES
        ('A-COMMUN', 10, 'clmtp_sable', 2, 1), ('A-CR-SEUL', 4, 'claisse_rail', 7, 3), ('A-SANS-SITE', 6, NULL, NULL, NULL);
      INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id) VALUES
        ('A-COMMUN', 'Commun', '2026-01-10', 5, 5, 12.5, 'clmtp_sable'), ('A-SANS-SITE', 'Sans site', '2026-02-01', 3, 1, 4, NULL);
      INSERT INTO public.ordres_reparation (numero, machine, site_id, pieces) VALUES
        ('OR2026070601', 'Pelle 1', 'clmtp_sable', '[{"id":"A-COMMUN","qte":2,"sortie":false}]'), ('OR2026070602', 'Loco 2', 'claisse_rail', '[]');
      INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id) VALUES
        ('entree', 'A-COMMUN', 'Commun', 5, 5, 10, 'clmtp_sable'), ('sortie', 'A-CR-SEUL', 'Rail', 1, 5, 4, 'claisse_rail');`)
    magasinierCr = await base.creerUtilisateur({ role: 'magasinier', site: 'claisse_rail' })
  })
  after(() => base?.arreter())

  test('elle s\'applique et conserve toutes les lignes, dont l\'article present sur un seul site', async () => {
    assert.deepEqual(await base.appliquerMigrations(), ['20261226120000_fiabilite_stock.sql', '20261227120000_codes_atelier.sql', '20261227130000_parc_lecture_seule.sql',
      '20261227140000_chrono_tablette.sql', '20261227150000_technicien3.sql',
      '20261227160000_heures_fermer_ecriture.sql', '20261227170000_remplacer_stock.sql', '20261227180000_articles_retires.sql',
      '20261227190000_destination_sortie.sql', '20261227200000_rendre_piece.sql', '20261227210000_couts_chantiers.sql',
      '20261227220000_precision_prix.sql', '20261227230000_valeur_stock.sql', '20261230160000_or_visibles_tous_sites.sql', '20261230190000_seuil_achat_unique.sql', '20261230200000_roles_responsables.sql', '20261230210000_taux_horaires_responsables.sql', '20261231120000_comptes_desactives.sql', '20261231150000_droits_ecriture.sql', '20261231180000_or_verrou_et_prix.sql'])
    assert.deepEqual(await base.sql(`SELECT article_id, stock, site_id FROM public.stock_overrides ORDER BY article_id`), [
      { article_id: 'A-COMMUN', stock: 10, site_id: 'clmtp_sable' },
      { article_id: 'A-CR-SEUL', stock: 4, site_id: 'claisse_rail' },
      { article_id: 'A-SANS-SITE', stock: 6, site_id: 'clmtp_sable' }])
    const [compte] = await base.sql(`SELECT (SELECT count(*)::int FROM public.lots_achat) AS lots,
      (SELECT count(*)::int FROM public.lots_achat WHERE site_id IS NULL) AS lots_sans_site,
      (SELECT count(*)::int FROM public.ordres_reparation) AS ordres, (SELECT count(*)::int FROM public.mouvements) AS mouvements,
      (SELECT min(version) FROM public.ordres_reparation) AS version`)
    assert.deepEqual(compte, { lots: 2, lots_sans_site: 0, ordres: 2, mouvements: 2, version: 1 })
  })

  test('la cle devient (article_id, site_id), le stock negatif est interdit, les seuils sont repris', async () => {
    assert.deepEqual(await cle(base), ['article_id', 'site_id'])
    const [{ convalidated }] = await base.sql(`SELECT convalidated FROM pg_constraint WHERE conname = 'stock_overrides_stock_non_negatif'`)
    assert.equal(convalidated, true)
    await refuse(base.sql(`UPDATE public.stock_overrides SET stock = -1 WHERE article_id = 'A-COMMUN'`), '23514')
    assert.deepEqual(await base.sql(`SELECT article_id, site_id, seuil_min, seuil_min_equivalence FROM public.seuils_stock ORDER BY article_id`), [
      { article_id: 'A-COMMUN', site_id: 'clmtp_sable', seuil_min: 2, seuil_min_equivalence: 1 },
      { article_id: 'A-CR-SEUL', site_id: 'claisse_rail', seuil_min: 7, seuil_min_equivalence: 3 }])
    // L'ancien client lit toujours ses colonnes de seuil.
    const [ancien] = await base.sql(`SELECT seuil_min, seuil_min_equivalence FROM public.stock_overrides WHERE article_id = 'A-CR-SEUL'`)
    assert.deepEqual(ancien, { seuil_min: 7, seuil_min_equivalence: 3 })
  })

  test('elle se rejoue deux fois sans erreur et sans ecraser ce qui a change entre-temps', async () => {
    await base.commeUtilisateur(magasinierCr, async c => {
      await rpc(c, 'definir_seuil', { p_article_id: 'A-CR-SEUL', p_site_id: 'claisse_rail', p_seuil_min: 9, p_seuil_min_equivalence: null })
      await rpc(c, 'appliquer_mouvement', { p_site: 'claisse_rail', p_article_id: 'A-CR-SEUL', p_article_name: 'Rail', p_type: 'sortie', p_quantite: 1 })
      await rpc(c, 'appliquer_mouvement', { p_site: 'claisse_rail', p_article_id: 'A-COMMUN', p_article_name: 'Commun', p_type: 'entree', p_quantite: 3, p_stock_initial: 20 })
    })
    const etat = () => base.sql(`SELECT
      (SELECT jsonb_agg(to_jsonb(s) - 'updated_at' ORDER BY article_id, site_id) FROM public.stock_overrides s) AS stock,
      (SELECT jsonb_agg(to_jsonb(t) - 'updated_at' ORDER BY article_id, site_id) FROM public.seuils_stock t) AS seuils,
      (SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM public.ordres_reparation o) AS ordres,
      (SELECT count(*)::int FROM public.mouvements) AS mouvements, (SELECT count(*)::int FROM public.lots_achat) AS lots`)
    const avant = await etat()
    await base.appliquerMigrations()
    await base.appliquerMigrations()
    assert.deepEqual(await etat(), avant)
    // Le meme article vit maintenant sur deux sites, avec deux stocks independants.
    assert.deepEqual(await base.sql(`SELECT site_id, stock FROM public.stock_overrides WHERE article_id = 'A-COMMUN' ORDER BY site_id`),
      [{ site_id: 'claisse_rail', stock: 23 }, { site_id: 'clmtp_sable', stock: 10 }])
    assert.deepEqual(await base.sql(`SELECT seuil_min, seuil_min_equivalence FROM public.seuils_stock WHERE article_id = 'A-CR-SEUL'`),
      [{ seuil_min: 9, seuil_min_equivalence: 3 }])
  })
})

describe('fonctions et droits apres migration', () => {
  let base, magCr, techCr, lecteurCr, magStmf, admin, inactif, prefixe
  const SORTIE = { p_site: 'claisse_rail', p_article_name: 'Filtre', p_type: 'sortie' }
  const stock = async (article, site = 'claisse_rail') =>
    (await base.sql('SELECT stock FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2', [article, site]))[0]?.stock
  before(async () => {
    base = await demarrerBase()
    magCr = await base.creerUtilisateur({ role: 'magasinier', site: 'claisse_rail' })
    techCr = await base.creerUtilisateur({ role: 'technicien', site: 'claisse_rail' })
    lecteurCr = await base.creerUtilisateur({ role: 'lecteur', site: 'claisse_rail' })
    magStmf = await base.creerUtilisateur({ role: 'magasinier', site: 'stmf' })
    admin = await base.creerUtilisateur({ role: 'admin', site: 'clmtp_sable' })
    inactif = await base.creerUtilisateur({ role: 'magasinier', site: 'claisse_rail', actif: false })
    prefixe = (await base.sql(`SELECT 'OR' || to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD') AS p`))[0].p
  })
  after(() => base?.arreter())

  test('appliquer_mouvement : entree avec prix (lot cree), sortie valorisee FIFO sur le meme site', async () => {
    await base.sql(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id)
      VALUES ('F1', 'Filtre', '2026-01-01', 2, 2, 10, 'claisse_rail'), ('F1', 'Filtre', '2025-01-01', 50, 50, 1, 'stmf')`)
    // Par un magasinier : seuls admin / magasinier / magasinier_preparateur creent un lot (cf. 14-matrice-roles).
    const entree = await base.commeUtilisateur(magCr, c => rpc(c, 'appliquer_mouvement', {
      p_site: 'claisse_rail', p_article_id: 'F1', p_article_name: 'Filtre', p_type: 'entree', p_quantite: 4,
      p_stock_initial: 3, p_reference: 'BL-7', p_prix_unitaire: 20, p_fournisseur: 'ACME' }))
    assert.equal(entree.stock, 7)
    assert.deepEqual([entree.mouvement.stock_avant, entree.mouvement.stock_apres, entree.mouvement.motif, entree.mouvement.site_id],
      [3, 7, 'Réception fournisseur', 'claisse_rail'])
    // stock_initial n'est plus pris en compte une fois la ligne creee ; 2 x 10 + 3 x 20 = 80.
    const sortie = await base.commeUtilisateur(magCr, c => rpc(c, 'appliquer_mouvement', { ...SORTIE, p_article_id: 'F1', p_quantite: 5, p_stock_initial: 999 }))
    assert.equal(sortie.stock, 2)
    assert.equal(Number(sortie.mouvement.cout_fifo), 80)
    assert.deepEqual(await base.sql(`SELECT site_id, qty_restante, clos, reference_bon FROM public.lots_achat WHERE article_id = 'F1' ORDER BY site_id, id`), [
      { site_id: 'claisse_rail', qty_restante: 0, clos: true, reference_bon: '' },
      { site_id: 'claisse_rail', qty_restante: 1, clos: false, reference_bon: 'BL-7' },
      { site_id: 'stmf', qty_restante: 50, clos: false, reference_bon: '' }])
  })

  test('appliquer_mouvement : refus explicites, sans aucune ecriture', async () => {
    const avant = await base.sql(`SELECT (SELECT count(*)::int FROM public.mouvements) AS m, (SELECT count(*)::int FROM public.stock_overrides) AS s`)
    const appel = (qui, surcharge = {}) => base.commeUtilisateur(qui, c => rpc(c, 'appliquer_mouvement', { ...SORTIE, p_article_id: 'F1', p_quantite: 1, ...surcharge }))
    await assert.rejects(appel(magCr, { p_quantite: 3 }), e => {
      assert.deepEqual([e.code, e.hint], ['WMS01', 'STOCK_INSUFFISANT'])
      assert.deepEqual(JSON.parse(e.detail), { article_id: 'F1', site_id: 'claisse_rail', disponible: 2, demande: 3 })
      return true
    })
    await refuse(appel(lecteurCr), INTERDIT, 'ROLE_INTERDIT')
    await refuse(appel(magStmf), INTERDIT, 'SITE_INTERDIT')
    await refuse(appel(inactif), INTERDIT, 'COMPTE_INACTIF')
    await refuse(appel(magCr, { p_quantite: 0 }), INVALIDE)
    await refuse(appel(magCr, { p_type: 'ajustement' }), INVALIDE)
    await refuse(base.commeAnonyme(c => rpc(c, 'appliquer_mouvement', { ...SORTIE, p_article_id: 'F1', p_quantite: 1 })), INTERDIT)
    await refuse(base.commeUtilisateur(magCr, c => c.query(`SELECT public.wms_verrouiller_stock('claisse_rail', 'PIRATE', 1000)`)), INTERDIT)
    assert.deepEqual(await base.sql(`SELECT (SELECT count(*)::int FROM public.mouvements) AS m, (SELECT count(*)::int FROM public.stock_overrides) AS s`), avant)
  })

  test('dix postes sortent chacun 1 piece en meme temps : aucune sortie perdue', async () => {
    await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('CONC', 'claisse_rail', 100)`)
    await Promise.all(Array.from({ length: 10 }, () =>
      base.commeUtilisateur(magCr, c => rpc(c, 'appliquer_mouvement', { ...SORTIE, p_article_id: 'CONC', p_quantite: 1 }))))
    assert.equal(await stock('CONC'), 90)
    const apres = (await base.sql(`SELECT stock_apres FROM public.mouvements WHERE article_id = 'CONC' ORDER BY stock_apres`)).map(l => l.stock_apres)
    assert.deepEqual(apres, [90, 91, 92, 93, 94, 95, 96, 97, 98, 99])
  })

  test('appliquer_mouvements : tout ou rien, resultat dans l\'ordre recu, pas d\'interblocage entre lots croises', async () => {
    const lot = (ids, quantite) => ids.map(id => ({ article_id: id, article_name: id, quantite, stock_initial: 50 }))
    const recu = await base.commeUtilisateur(magCr, c => rpc(c, 'appliquer_mouvements', {
      p_site: 'claisse_rail', p_lignes: lot(['L-Z', 'L-A', 'L-Z'], 2), p_type: 'entree', p_reference: 'BL-9' }))
    assert.deepEqual(recu.mouvements.map(m => [m.article_id, m.stock_avant, m.stock_apres, m.reference]),
      [['L-Z', 50, 52, 'BL-9'], ['L-A', 50, 52, 'BL-9'], ['L-Z', 52, 54, 'BL-9']])
    assert.deepEqual(recu.stocks, { 'L-A': 52, 'L-Z': 54 })
    await refuse(base.commeUtilisateur(magCr, c => rpc(c, 'appliquer_mouvements', {
      p_site: 'claisse_rail', p_type: 'sortie', p_lignes: [...lot(['L-A'], 1), ...lot(['L-Z'], 500)] })), 'WMS01')
    assert.deepEqual([await stock('L-A'), await stock('L-Z')], [52, 54])
    await refuse(base.commeUtilisateur(magCr, c => rpc(c, 'appliquer_mouvements', { p_site: 'claisse_rail', p_type: 'sortie', p_lignes: [{ article_id: 'L-A', quantite: 'beaucoup' }] })), INVALIDE)
    await Promise.all(Array.from({ length: 12 }, (_, i) => base.commeUtilisateur(magCr, c => rpc(c, 'appliquer_mouvements', {
      p_site: 'claisse_rail', p_type: 'sortie', p_lignes: lot(i % 2 ? ['L-A', 'L-Z'] : ['L-Z', 'L-A'], 1) }))))
    assert.deepEqual([await stock('L-A'), await stock('L-Z')], [40, 42])
  })

  test('seuil -1 (achat unique) accepte et garde, tout autre negatif refuse', async () => {
    const poser = (min, equiv = null) => base.commeUtilisateur(magCr, c => rpc(c, 'definir_seuil', { p_article_id: 'SEUIL-UNIQUE', p_site_id: 'claisse_rail', p_seuil_min: min, p_seuil_min_equivalence: equiv, p_defaut_seuil_min: -1 }))
    assert.equal(Number((await poser(-1)).seuil_min), -1)
    assert.equal(Number((await poser(null, 2)).seuil_min), -1)
    for (const [min, equiv] of [[-2, null], [-0.5, null], [null, -1]]) await assert.rejects(poser(min, equiv), e => e.code === '22023')
    assert.equal(Number((await poser(4)).seuil_min), 4)
  })

  test('definir_seuil ne cree aucune ligne de stock et ne touche jamais au stock', async () => {
    const seuil = await base.commeUtilisateur(magCr, c => rpc(c, 'definir_seuil', { p_article_id: 'SEUIL-NEUF', p_site_id: 'claisse_rail', p_seuil_min: 6, p_seuil_min_equivalence: null }))
    assert.deepEqual([seuil.seuil_min, seuil.seuil_min_equivalence], [6, 1])
    assert.equal(await stock('SEUIL-NEUF'), undefined)
    // La ligne de stock creee plus tard reprend ce seuil dans les colonnes lues par l'ancien client.
    await base.commeUtilisateur(magCr, c => rpc(c, 'appliquer_mouvement', { p_site: 'claisse_rail', p_article_id: 'SEUIL-NEUF', p_article_name: 'S', p_type: 'entree', p_quantite: 1 }))
    assert.deepEqual(await base.sql(`SELECT stock, seuil_min, seuil_min_equivalence FROM public.stock_overrides WHERE article_id = 'SEUIL-NEUF'`),
      [{ stock: 1, seuil_min: 6, seuil_min_equivalence: 1 }])
    await base.commeUtilisateur(magCr, c => rpc(c, 'definir_seuil', { p_article_id: 'CONC', p_site_id: 'claisse_rail', p_seuil_min: 15, p_seuil_min_equivalence: 4 }))
    assert.deepEqual(await base.sql(`SELECT stock, seuil_min, seuil_min_equivalence FROM public.stock_overrides WHERE article_id = 'CONC'`),
      [{ stock: 90, seuil_min: 15, seuil_min_equivalence: 4 }])
    await refuse(base.commeUtilisateur(lecteurCr, c => rpc(c, 'definir_seuil', { p_article_id: 'CONC', p_site_id: 'claisse_rail', p_seuil_min: 1, p_seuil_min_equivalence: 1 })), INTERDIT, 'ROLE_INTERDIT')
    await refuse(base.commeUtilisateur(magCr, c => rpc(c, 'definir_seuil', { p_article_id: 'CONC', p_site_id: 'stmf', p_seuil_min: 1, p_seuil_min_equivalence: 1 })), INTERDIT, 'SITE_INTERDIT')
  })

  test('corriger_stock et supprimer_stock : reserves au magasin, ecart trace en entree ou en sortie', async () => {
    const corriger = (qui, nouveau, extra = {}) => base.commeUtilisateur(qui, c => rpc(c, 'corriger_stock', { p_site: 'claisse_rail', p_article_id: 'CONC', p_nouveau_stock: nouveau, ...extra }))
    await refuse(corriger(techCr, 5), INTERDIT, 'ROLE_INTERDIT')
    await refuse(corriger(magCr, -1), INVALIDE)
    const baisse = await corriger(magCr, 85, { p_motif: 'casse' })
    assert.deepEqual([baisse.stock, baisse.mouvement.type, baisse.mouvement.quantite, baisse.mouvement.motif, baisse.mouvement.reference, baisse.mouvement.article_name],
      [85, 'sortie', 5, 'Correction d\'inventaire — casse', 'INVENTAIRE', 'Filtre'])
    const hausse = await corriger(admin, 88)
    assert.deepEqual([hausse.stock, hausse.mouvement.type, hausse.mouvement.stock_avant], [88, 'entree', 85])
    assert.deepEqual(await corriger(magCr, 88), { mouvement: null, stock: 88 })
    await refuse(base.commeUtilisateur(techCr, c => rpc(c, 'supprimer_stock', { p_site: 'claisse_rail', p_article_id: 'CONC' })), INTERDIT, 'ROLE_INTERDIT')
    assert.equal(await base.commeUtilisateur(magCr, c => rpc(c, 'supprimer_stock', { p_site: 'claisse_rail', p_article_id: 'CONC' })), true)
    assert.equal(await stock('CONC'), undefined)
  })

  test('creer_ordre_reparation : numeros serveur sans collision, 3 chiffres au-dela de 99', async () => {
    const creer = (qui = techCr, site = 'claisse_rail') => base.commeUtilisateur(qui, c => rpc(c, 'creer_ordre_reparation', { p_site: site, p_donnees: { machine: 'Loco', typePanne: 'Frein' } }))
    const ordres = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? creer() : creer(magStmf, 'stmf'))))
    assert.deepEqual(ordres.map(o => o.numero).sort(), Array.from({ length: 20 }, (_, i) => prefixe + String(i + 1).padStart(2, '0')))
    assert.deepEqual([ordres[1].site_id, ordres[1].type_panne, ordres[1].statut, ordres[1].version, ordres[1].pieces], ['claisse_rail', 'Frein', 'ouvert', 1, []])
    await base.sql(`INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Semee', 'stmf')`, [prefixe + '99'])
    assert.equal((await creer()).numero, prefixe + '100')
    assert.equal((await creer()).numero, prefixe + '101')
    await refuse(creer(lecteurCr), INTERDIT, 'ROLE_INTERDIT')
    await refuse(creer(magCr, 'stmf'), INTERDIT, 'SITE_INTERDIT')
    await refuse(base.commeUtilisateur(techCr, c => rpc(c, 'creer_ordre_reparation', { p_site: 'claisse_rail', p_donnees: { immat: 'X' } })), INVALIDE)
  })

  test('maj_ordre_reparation : verrou optimiste, y compris face a une ecriture directe de l\'ancien client', async () => {
    const ordre = await base.commeUtilisateur(techCr, c => rpc(c, 'creer_ordre_reparation', { p_site: 'claisse_rail', p_donnees: { machine: 'Draisine' } }))
    const maj = (version, modifs, qui = techCr) => base.commeUtilisateur(qui, c => rpc(c, 'maj_ordre_reparation', { p_id: ordre.id, p_version_attendue: version, p_modifs: modifs }))
    const v2 = await maj(1, { statut: 'en_cours', pieces: [{ id: 'P1', qte: 1, sortie: false }], dateCloture: null })
    assert.deepEqual([v2.version, v2.statut, v2.machine, v2.pieces.length], [2, 'en_cours', 'Draisine', 1])
    await assert.rejects(maj(1, { notes: 'ecrase' }), e => {
      assert.deepEqual([e.code, e.hint], ['WMS02', 'CONFLIT_VERSION'])
      assert.deepEqual(JSON.parse(e.detail), { id: Number(ordre.id), version_attendue: 1, version_actuelle: 2 })
      return true
    })
    // L'ecriture directe d'un poste est desormais refusee (elle renumerotait un OR ou re-sortait une piece) ;
    // toute ecriture hors fonction qui passerait quand meme (service, SQL d'administration) incremente la version.
    await refuse(base.commeUtilisateur(techCr, c => c.query(`UPDATE public.ordres_reparation SET notes = 'ancien client' WHERE id = $1`, [ordre.id])), INTERDIT)
    await base.sql(`UPDATE public.ordres_reparation SET notes = 'ecriture hors fonction' WHERE id = $1`, [ordre.id])
    await refuse(maj(2, { notes: 'ecrase' }), 'WMS02')
    assert.equal((await maj(3, { notes: 'ok' })).notes, 'ok')
    await refuse(maj(4, { numero: 'OR1' }), INVALIDE)
    await refuse(maj(4, { notes: 'x' }, magStmf), 'WMS03', 'ORDRE_INTROUVABLE')   // OR d'un autre site : introuvable, comme un id inexistant
    await refuse(maj(4, { notes: 'x' }, lecteurCr), INTERDIT, 'ROLE_INTERDIT')
    await refuse(base.commeUtilisateur(techCr, c => rpc(c, 'maj_ordre_reparation', { p_id: 999999, p_version_attendue: 1, p_modifs: {} })), 'WMS03', 'ORDRE_INTROUVABLE')
  })

  test('sortir_piece_ordre : stock, mouvement et piece marquee dans la meme transaction, une seule fois', async () => {
    await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('P-OK', 'claisse_rail', 5), ('P-RARE', 'claisse_rail', 1)`)
    const ordre = await base.commeUtilisateur(techCr, c => rpc(c, 'creer_ordre_reparation', { p_site: 'claisse_rail', p_donnees: { machine: 'Bourreuse', pieces: [
      { id: 'P-OK', name: 'Plaquette', fournisseur: 'ACME', qte: 2, sortie: false }, { id: 'P-RARE', name: 'Joint', qte: 3, sortie: false }] } }))
    const sortir = (article, qui = techCr) => base.commeUtilisateur(qui, c => rpc(c, 'sortir_piece_ordre', { p_ordre_id: ordre.id, p_article_id: article }))
    const resultats = await Promise.allSettled([sortir('P-OK'), sortir('P-OK'), sortir('P-OK')])
    const reussis = resultats.filter(r => r.status === 'fulfilled').map(r => r.value)
    assert.equal(reussis.length, 1)
    assert.ok(resultats.filter(r => r.status === 'rejected').every(r => r.reason.code === 'WMS04' && r.reason.hint === 'PIECE_DEJA_SORTIE'))
    const [{ stock: restant, mouvement, ordre: apres }] = reussis
    assert.deepEqual([restant, mouvement.quantite, mouvement.article_name, mouvement.fournisseur, mouvement.reference, mouvement.motif],
      [3, 2, 'Plaquette', 'ACME', ordre.numero, `OR ${ordre.numero} — Bourreuse`])
    assert.deepEqual([apres.version, apres.pieces[0].sortie, apres.pieces[1].sortie], [2, true, false])
    assert.match(apres.pieces[0].dateSortie, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
    await refuse(sortir('P-RARE'), 'WMS01', 'STOCK_INSUFFISANT')
    await refuse(sortir('P-ABSENTE'), 'WMS03', 'PIECE_INTROUVABLE')
    await refuse(sortir('P-RARE', magStmf), 'WMS03', 'ORDRE_INTROUVABLE')
    const [{ pieces }] = await base.sql('SELECT pieces FROM public.ordres_reparation WHERE id = $1', [ordre.id])
    assert.equal(pieces[1].sortie, false)
    assert.deepEqual([await stock('P-OK'), await stock('P-RARE')], [3, 1])
  })

  test('droits : anon n\'a plus rien, stock et mouvements ne s\'ecrivent plus en direct, lots cloisonnes par site', async () => {
    const [droits] = await base.sql(`SELECT
      count(*) FILTER (WHERE c.relkind = 'S' AND has_sequence_privilege('anon', c.oid, 'USAGE, SELECT, UPDATE'))::int AS anon_sequences,
      count(*) FILTER (WHERE c.relkind = 'r' AND has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'))::int AS anon_tables,
      count(*) FILTER (WHERE c.relkind = 'r' AND has_table_privilege('authenticated', c.oid, 'TRUNCATE, REFERENCES, TRIGGER'))::int AS auth_dangereux
      FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace`)
    assert.deepEqual(droits, { anon_sequences: 0, anon_tables: 0, auth_dangereux: 0 })
    await base.commeUtilisateur(magCr, async c => {
      await refuse(c.query(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('DIRECT', 'claisse_rail', 1)`), INTERDIT)
      await refuse(c.query(`DELETE FROM public.stock_overrides WHERE article_id = 'F1'`), INTERDIT)
      await refuse(c.query(`INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id) VALUES ('entree', 'F1', 'F', 1, 0, 1, 'claisse_rail')`), INTERDIT)
      await refuse(c.query(`UPDATE public.mouvements SET quantite = 0`), INTERDIT)
      // Refus explicite : un « 0 ligne supprimee » sans erreur faisait disparaitre la ligne de l'ecran.
      await refuse(c.query(`DELETE FROM public.mouvements WHERE article_id = 'F1'`), INTERDIT)
      assert.deepEqual((await c.query(`SELECT DISTINCT site_id FROM public.lots_achat`)).rows, [{ site_id: 'claisse_rail' }])
      assert.equal((await c.query(`UPDATE public.lots_achat SET qty_restante = 0 WHERE site_id = 'stmf'`)).rowCount, 0)
      await refuse(c.query(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id) VALUES ('F1', 'F', '2026-01-01', 1, 1, 1, 'stmf')`), INTERDIT)
    })
    const supprimes = await base.commeUtilisateur(admin, async c => (await c.query(`DELETE FROM public.mouvements WHERE article_id = 'F1'`)).rowCount)
    assert.equal(supprimes, 2)
  })
})

describe('retour arriere', () => {
  let base, magasinier
  const UPSERT_ANCIEN = `INSERT INTO public.stock_overrides (article_id, stock, site_id) VALUES ($1, $2, $3)
    ON CONFLICT (article_id, site_id) DO UPDATE SET stock = EXCLUDED.stock`
  before(async () => {
    base = await demarrerBase({ migration: false })
    await base.sql(`INSERT INTO public.stock_overrides (article_id, stock, site_id, seuil_min) VALUES ('R-1', 8, 'clmtp_sable', 2), ('R-NEG', -2, 'clmtp_sable', 2)`)
    magasinier = await base.creerUtilisateur({ role: 'magasinier', site: 'clmtp_sable' })
    await base.appliquerMigrations()
  })
  after(() => base?.arreter())

  test('un stock negatif existant ne bloque pas la migration : contrainte NOT VALID, puis validee apres correction', async () => {
    const valide = async () => (await base.sql(`SELECT convalidated FROM pg_constraint WHERE conname = 'stock_overrides_stock_non_negatif'`))[0].convalidated
    assert.equal(await valide(), false)
    assert.equal((await base.sql(`SELECT stock FROM public.stock_overrides WHERE article_id = 'R-NEG'`))[0].stock, -2)
    const corrige = await base.commeUtilisateur(magasinier, c => rpc(c, 'corriger_stock', { p_site: 'clmtp_sable', p_article_id: 'R-NEG', p_nouveau_stock: 0 }))
    assert.deepEqual([corrige.stock, corrige.mouvement.type, corrige.mouvement.quantite], [0, 'entree', 2])
    await base.appliquerMigrations()
    assert.equal(await valide(), true)
  })

  test('apres le retour arriere, l\'ancien client lit et ecrit comme avant, sans perte de donnees', async () => {
    await base.commeUtilisateur(magasinier, c => rpc(c, 'definir_seuil', { p_article_id: 'R-1', p_site_id: 'clmtp_sable', p_seuil_min: 11, p_seuil_min_equivalence: 5 }))
    await base.sql(`UPDATE public.stock_overrides SET seuil_min = 0 WHERE article_id = 'R-1'`) // colonne depreciee desynchronisee
    await base.pool.query(SQL_RETOUR_ARRIERE)
    await base.pool.query(SQL_RETOUR_ARRIERE) // rejouable
    assert.deepEqual(await cle(base), ['article_id'])
    assert.deepEqual(await base.sql(`SELECT stock, seuil_min, seuil_min_equivalence FROM public.stock_overrides WHERE article_id = 'R-1'`),
      [{ stock: 8, seuil_min: 11, seuil_min_equivalence: 5 }])
    assert.equal((await base.sql(`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND (proname LIKE 'wms\\_%' OR proname IN ('appliquer_mouvement', 'creer_ordre_reparation', 'definir_seuil'))`))[0].n, 0)
    await base.commeUtilisateur(magasinier, async c => {
      await c.query(UPSERT_ANCIEN, ['R-1', 7, 'clmtp_sable'])
      await c.query(UPSERT_ANCIEN, ['R-NEUF', -1, 'clmtp_sable']) // l'ancien client pouvait passer en negatif
      await c.query(`INSERT INTO public.stock_overrides (article_id, site_id, seuil_min, seuil_min_equivalence) VALUES ('R-1', 'clmtp_sable', 3, 1)
        ON CONFLICT (article_id, site_id) DO UPDATE SET seuil_min = EXCLUDED.seuil_min`)
      await c.query(`INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id) VALUES ('sortie', 'R-1', 'R', 1, 8, 7, 'clmtp_sable')`)
      const { rows: [ordre] } = await c.query(`INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ('OR2026122601', 'Pelle', 'clmtp_sable') RETURNING *`)
      assert.equal('version' in ordre, false)
      assert.equal((await c.query(`UPDATE public.ordres_reparation SET statut = 'en_cours' WHERE id = $1`, [ordre.id])).rowCount, 1)
      assert.equal((await c.query(`DELETE FROM public.mouvements WHERE article_id = 'R-1'`)).rowCount, 1)
    })
    await refuse(base.commeAnonyme(c => c.query('SELECT 1 FROM public.stock_overrides')), INTERDIT) // anon reste ferme
  })

  test('la migration se reapplique apres un retour arriere, et un second retour est REFUSE tant qu\'un article est multi-site', async () => {
    await base.sql(`UPDATE public.stock_overrides SET stock = 0 WHERE stock < 0`)
    await base.appliquerMigrations()
    assert.deepEqual(await cle(base), ['article_id', 'site_id'])
    // Le seuil modifie par l'ancien client pendant le retour arriere est repris a jour.
    assert.deepEqual(await base.sql(`SELECT seuil_min, seuil_min_equivalence FROM public.seuils_stock WHERE article_id = 'R-1'`),
      [{ seuil_min: 3, seuil_min_equivalence: 5 }])
    const admin = await base.creerUtilisateur({ role: 'admin', site: 'clmtp_sable' })
    await base.commeUtilisateur(admin, c => rpc(c, 'appliquer_mouvement', { p_site: 'stmf', p_article_id: 'R-1', p_article_name: 'R', p_type: 'entree', p_quantite: 2 }))
    // L'ancien client ne sait pas gerer un article multi-site (upsert « onConflict: article_id » en 42P10 sur
    // TOUS les articles, « Reinitialiser » d'un admin qui efface les autres sites) : le retour est refuse, rien ne change.
    const connexion = await base.pool.connect()
    try {
      await assert.rejects(connexion.query(SQL_RETOUR_ARRIERE), e => e.code === 'WMS09' && /R-1/.test(e.message))
    } finally {
      await connexion.query('ROLLBACK')
      connexion.release()
    }
    assert.deepEqual(await cle(base), ['article_id', 'site_id'])
    assert.deepEqual(await base.sql(`SELECT site_id, stock FROM public.stock_overrides WHERE article_id = 'R-1' ORDER BY site_id`),
      [{ site_id: 'clmtp_sable', stock: 7 }, { site_id: 'stmf', stock: 2 }])
    assert.deepEqual(await base.sql(`SELECT to_regproc('public.appliquer_mouvement') IS NOT NULL AS fonctions_en_place`), [{ fonctions_en_place: true }])
    // Une fois le doublon retire, le retour passe et les DEUX requetes de l'ancien client fonctionnent.
    await base.sql(`DELETE FROM public.stock_overrides WHERE article_id = 'R-1' AND site_id = 'stmf'`)
    await base.pool.query(SQL_RETOUR_ARRIERE)
    assert.deepEqual(await cle(base), ['article_id'])
    await base.commeUtilisateur(magasinier, c => c.query(UPSERT_ANCIEN, ['R-1', 6, 'clmtp_sable']))
    // setStockOverride de l'ancien client : upsert sans site sur la cle article seule.
    await base.commeUtilisateur(magasinier, c => c.query(
      `INSERT INTO public.stock_overrides (article_id, stock) VALUES ('AUTRE-ARTICLE', 4) ON CONFLICT (article_id) DO UPDATE SET stock = EXCLUDED.stock`))
    assert.deepEqual(await base.sql(`SELECT column_default FROM information_schema.columns WHERE table_name = 'lots_achat' AND column_name = 'site_id'`),
      [{ column_default: "'clmtp_sable'::text" }])
  })
})
