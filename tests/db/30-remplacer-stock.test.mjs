// Remplacer le stock : aperçu sans écriture, remplacement atomique, clés, empreinte, verrou, sauvegarde, restauration.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { demarrerBase } from './harness.mjs'

const RETOUR = new URL('../../supabase/rollback/20261227170000_remplacer_stock.down.sql', import.meta.url)
const STATS = new URL('../../STATS_SETUP.sql', import.meta.url)
const SITE = 'claisse_rail'
const AUTRE = 'stmf'
const ligne = (id, stock, extra = {}) => ({ id, nom: `Article ${id}`, stock, ...extra })
const gros = (n, stock = 5) => Array.from({ length: n }, (_, i) => ligne(`A${String(i).padStart(5, '0')}`, stock + (i % 7), { minimum: 2, prix: 1.5 }))

describe('remplacer le stock', () => {
  let base, admin, admin2, magasinier, lecteur, inactif
  const rpc = (u, nom, args, options = {}) => base.commeUtilisateur(u, async c => {
    await c.query(`SET statement_timeout = '${options.timeout ?? '8s'}'`)
    const cles = Object.keys(args)
    return (await c.query(`SELECT public.${nom}(${cles.map((k, i) => `${k} => $${i + 1}`).join(', ')}) AS r`, cles.map(k => args[k]))).rows[0].r
  })
  const echec = async (promesse, hint, code) => {
    await assert.rejects(promesse, e => { assert.equal(e.hint ?? e.code, hint ?? e.code); if (code) assert.equal(e.code, code); return true })
  }
  const apercu = (lignes, depart = [], site = SITE) => rpc(admin, 'apercu_remplacement_stock', { p_site: site, p_lignes: JSON.stringify(lignes), p_depart: JSON.stringify(depart) })
  const remplacer = async (lignes, { depart = [], site = SITE, cle = randomUUID(), user = admin, empreinte } = {}) => {
    empreinte ??= (await apercu(lignes, depart, site)).empreinte
    return rpc(user, 'remplacer_stock', { p_site: site, p_lignes: JSON.stringify(lignes), p_depart: JSON.stringify(depart), p_empreinte: empreinte, p_cle: cle })
  }
  const stock = async (id, site = SITE) => (await base.sql('SELECT stock FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2', [id, site]))[0]?.stock
  const compte = async () => (await base.sql(`SELECT (SELECT count(*) FROM public.catalogues) c, (SELECT count(*) FROM public.stock_overrides) s,
    (SELECT count(*) FROM public.mouvements) m, (SELECT count(*) FROM public.sauvegardes_stock) b, (SELECT count(*) FROM public.lots_achat) l`))[0]
  const entree = (user, article, q, site = SITE) => rpc(user, 'appliquer_mouvement', { p_site: site, p_article_id: article, p_article_name: article, p_type: 'entree', p_quantite: q })

  before(async () => {
    base = await demarrerBase({ migration: false })
    await base.sql(await readFile(STATS, 'utf8'))
    await base.appliquerMigrations()
    admin = await base.creerUtilisateur({ role: 'admin', site: SITE })
    admin2 = await base.creerUtilisateur({ role: 'admin', site: SITE })
    magasinier = await base.creerUtilisateur({ role: 'magasinier', site: SITE })
    lecteur = await base.creerUtilisateur({ role: 'lecteur', site: SITE })
    inactif = await base.creerUtilisateur({ role: 'admin', site: SITE, actif: false })
    await entree(admin, 'OLD-1', 10); await entree(admin, 'OLD-2', 4); await entree(admin, 'KEEP', 7); await entree(admin, 'AUTRE-1', 9, AUTRE)
    await base.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, stock, stock_min, prix_ht) VALUES ('${SITE}', 'KEEP', 'Garde', 7, 3, 12.5)`)
    await base.sql(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id) VALUES ('KEEP', 'Garde', '2026-01-01', 7, 7, 2, '${SITE}')`)
  })
  after(() => base?.arreter())

  test('aperçu : aucune écriture, comptes et règles', async () => {
    const avant = await compte()
    const a = await apercu([ligne('keep', 3), ligne('NEW-1', 2, { prix: 4 })])
    assert.deepEqual(await compte(), avant)
    assert.equal(a.ajoutes, 1); assert.equal(a.retires, 2); assert.equal(a.codes_casse_repris, 1)
    assert.equal(a.prix_vides_gardes, 1); assert.equal(a.minimums_vides_gardes, 1)
    assert.equal(a.stock_total_avant, 21); assert.equal(a.stock_total_apres, 5)
    assert.match(a.empreinte, /^[0-9a-f]{64}$/)
    assert.equal((await apercu([ligne('NEW-1', 2, { prix: 4 }), ligne('keep', 3)])).empreinte, a.empreinte, 'indépendante de l\'ordre')
  })

  test('validation côté serveur : vide, doublon, nombres invalides ; 00123 et 123 restent distincts', async () => {
    await echec(apercu([]), 'FICHIER_VIDE')
    await echec(apercu([ligne('A', 1), ligne(' a ', 2)]), 'CODE_EN_DOUBLE')
    for (const mauvais of [-1, 'NaN', 'Infinity', 1.0005, 3e9]) await echec(apercu([ligne('X', mauvais)]), 'LIGNE_INVALIDE')
    await echec(apercu([ligne('X', 1, { minimum: -2 })]), 'LIGNE_INVALIDE')
    await echec(apercu([ligne('X', 1, { prix: -0.1 })]), 'LIGNE_INVALIDE')
    await echec(apercu([{ id: 'X', stock: 1 }]), 'LIGNE_INVALIDE')
    assert.equal((await apercu([ligne('00123', 1), ligne('123', 1)])).ajoutes, 2)
  })

  test('remplacement : stocks, inactifs à 0 avec ligne de stock, mouvements INVENTAIRE hors statistiques, lots', async () => {
    const r = await remplacer([ligne('keep', 3, { minimum: 5 }), ligne('NEW-1', 2, { prix: 4 })])
    assert.equal(r.ok, true); assert.equal(r.retires, 2); assert.equal(r.ajoutes, 1)
    assert.equal(await stock('KEEP'), 3); assert.equal(await stock('OLD-1'), 0); assert.equal(await stock('NEW-1'), 2)
    assert.equal(await stock('AUTRE-1', AUTRE), 9, 'autre site intact')
    const cat = await base.sql(`SELECT article_id, actif, stock_min, prix_ht FROM public.catalogues WHERE site_id = '${SITE}' ORDER BY article_id`)
    assert.deepEqual(cat.map(c => [c.article_id, c.actif]), [['KEEP', true], ['NEW-1', true], ['OLD-1', false], ['OLD-2', false]])
    assert.equal(cat[0].prix_ht, 12.5, 'prix vide : ancien prix gardé'); assert.equal(cat[0].stock_min, 5)
    const mv = await base.sql(`SELECT reference, type FROM public.mouvements WHERE motif LIKE 'Remplacement%'`)
    assert.equal(mv.length, 4); assert.ok(mv.every(m => m.reference === 'INVENTAIRE'))
    assert.equal(Number((await base.sql(`SELECT count(*) FROM public.mouvements WHERE article_id = 'OLD-1'`))[0].count), 2, 'historique conservé')
    const stats = await base.commeUtilisateur(admin, async c => (await c.query('SELECT * FROM public.stats_top_produits()')).rows)
    assert.deepEqual(stats, [], 'aucune sortie comptée')
    assert.equal((await base.sql(`SELECT sum(qty_restante) s FROM public.lots_achat WHERE article_id = 'KEEP'`))[0].s, 3, 'lots ramenés au stock')
    assert.equal(await stock('OLD-1'), 0)
  })

  test('clé : rejeu = même réponse sans réécrire ; autre demande = WMS06 ; empreinte périmée = WMS10', async () => {
    const lignes = [ligne('KEEP', 3), ligne('Z-1', 1)], cle = randomUUID()
    const a = await apercu(lignes)
    const un = await remplacer(lignes, { cle, empreinte: a.empreinte })
    const avant = await compte()
    const deux = await remplacer(lignes, { cle, empreinte: a.empreinte })
    assert.deepEqual(deux, un); assert.deepEqual(await compte(), avant)
    await echec(remplacer([ligne('KEEP', 9)], { cle, empreinte: (await apercu([ligne('KEEP', 9)])).empreinte }), 'CLE_REUTILISEE', 'WMS06')
    const b = await apercu([ligne('KEEP', 4)])
    await entree(admin, 'KEEP', 1)
    await echec(remplacer([ligne('KEEP', 4)], { empreinte: b.empreinte }), 'EMPREINTE_PERIMEE', 'WMS10')
    await echec(remplacer([ligne('KEEP', 5)], { empreinte: b.empreinte }), 'EMPREINTE_PERIMEE', 'WMS10')
  })

  test('rôles : admin seulement ; anonyme, inactif, lecteur, magasinier, autre site refusés', async () => {
    const args = { p_site: SITE, p_lignes: JSON.stringify([ligne('Q', 1)]), p_depart: '[]' }
    for (const u of [magasinier, lecteur]) await echec(rpc(u, 'apercu_remplacement_stock', args), 'ROLE_INTERDIT')
    await echec(rpc(inactif, 'apercu_remplacement_stock', args), 'COMPTE_INACTIF')
    await assert.rejects(base.commeAnonyme(c => c.query('SELECT public.apercu_remplacement_stock($1, $2::jsonb)', [SITE, args.p_lignes])), e => e.code === '42501')
    const autreAdmin = await base.creerUtilisateur({ role: 'admin', site: AUTRE })
    assert.equal((await rpc(autreAdmin, 'apercu_remplacement_stock', { ...args, p_site: AUTRE })).ajoutes, 1, 'admin : tout site')
    await echec(rpc(admin, 'apercu_remplacement_stock', { ...args, p_site: 'inconnu' }), 'SITE_INTERDIT')
  })

  test('double clic et deux admins en parallèle : un seul effet', async () => {
    const lignes = [ligne('KEEP', 6), ligne('P-1', 1)], a = await apercu(lignes), cle = randomUUID()
    const doubles = await Promise.all([1, 2].map(() => remplacer(lignes, { cle, empreinte: a.empreinte })))
    assert.deepEqual(doubles[0], doubles[1])
    const b = await apercu([ligne('KEEP', 8)])
    const deux = await Promise.allSettled([admin, admin2].map(u => remplacer([ligne('KEEP', 8)], { user: u, empreinte: b.empreinte })))
    assert.equal(deux.filter(d => d.status === 'fulfilled').length, 1, 'le second voit une empreinte périmée')
    assert.equal(deux.find(d => d.status === 'rejected').reason.code, 'WMS10')
  })

  // Cohérent = stock égal au dernier mouvement, chaque mouvement part du stock laissé par le précédent, lots <= stock.
  const verifierCoherence = async (id, attendu) => {
    assert.equal(await stock(id), attendu)
    const m = await base.sql('SELECT type, quantite, stock_avant, stock_apres FROM public.mouvements WHERE article_id = $1 AND site_id = $2 ORDER BY id', [id, SITE])
    assert.equal(m.at(-1).stock_apres, attendu)
    for (const [i, x] of m.entries()) {
      assert.equal(x.stock_apres - x.stock_avant, x.type === 'entree' ? x.quantite : -x.quantite)
      if (i) assert.equal(x.stock_avant, m[i - 1].stock_apres, `mouvement ${i} : écriture perdue`)
    }
    const [{ lots }] = await base.sql('SELECT COALESCE(sum(qty_restante), 0) AS lots FROM public.lots_achat WHERE article_id = $1 AND site_id = $2 AND NOT clos', [id, SITE])
    assert.ok(lots <= attendu, `lots ${lots} > stock ${attendu}`)
  }
  // Première opération laissée ouverte 400 ms, pendant que l'autre attend.
  const pendant = async (u, texte, params, autre) => {
    const c = await base.pool.connect()
    try {
      await c.query('BEGIN'); await c.query(`SELECT set_config('role', 'authenticated', true), set_config('request.jwt.claim.sub', $1, true)`, [u.auth_id])
      await c.query(texte, params)
      let finie = false
      const attente = autre().then(v => ({ v }), e => ({ e })).finally(() => { finie = true })
      await new Promise(r => setTimeout(r, 400))
      assert.equal(finie, false, 'l\'autre opération doit attendre')
      await c.query('COMMIT')
      return await attente
    } finally { await c.query('ROLLBACK'); await c.query('DISCARD ALL'); c.release() }
  }
  const sortie = (id, q) => rpc(magasinier, 'appliquer_mouvement', { p_site: SITE, p_article_id: id, p_article_name: id, p_type: 'sortie', p_quantite: q }, { timeout: '20s' })

  test('sortie puis remplacement : le remplacement attend, refuse (WMS10), et la sortie reste comptée', async () => {
    const lignes = [ligne('KEEP', 20)], a = await apercu(lignes), avant = await stock('KEEP')
    const r = await pendant(magasinier, `SELECT public.appliquer_mouvement(p_site => '${SITE}', p_article_id => 'KEEP', p_article_name => 'K', p_type => 'sortie', p_quantite => 1)`, [],
      () => remplacer(lignes, { empreinte: a.empreinte }))
    assert.equal(r.e?.code, 'WMS10')
    await verifierCoherence('KEEP', avant - 1)
    await remplacer(lignes)   // nouvel aperçu : part du stock d'après la sortie
    await verifierCoherence('KEEP', 20)
  })

  test('remplacement puis sortie : la sortie attend et part du nouveau stock ; article retiré : refusée, stock 0', async () => {
    const lignes = [ligne('KEEP', 30)]
    await entree(admin, 'RETIRE-EN-COURS', 5)
    const { empreinte } = await apercu(lignes)
    const r = await pendant(admin, `SELECT public.remplacer_stock(p_site => '${SITE}', p_lignes => $1::jsonb, p_depart => '[]', p_empreinte => $2, p_cle => $3)`,
      [JSON.stringify(lignes), empreinte, randomUUID()], () => Promise.all([sortie('KEEP', 2), sortie('RETIRE-EN-COURS', 1).catch(e => e)]))
    assert.equal(r.v?.[0].stock, 28)
    assert.equal(r.v[1].hint, 'ARTICLE_RETIRE')
    await verifierCoherence('KEEP', 28)
    await verifierCoherence('RETIRE-EN-COURS', 0)
  })

  test('rafale de sorties pendant un remplacement : aucune écriture perdue, stock final cohérent', async () => {
    const lignes = [ligne('KEEP', 50)]
    const { empreinte } = await apercu(lignes)
    const [remplacement, ...sorties] = await Promise.allSettled([remplacer(lignes, { empreinte }), ...Array.from({ length: 12 }, () => sortie('KEEP', 1))])
    assert.ok(sorties.every(x => x.status === 'fulfilled'))
    if (remplacement.status === 'rejected') assert.equal(remplacement.reason.code, 'WMS10')
    // Accepté : aucune sortie ne l'a précédé (empreinte), les 12 sont donc décomptées du nouveau stock.
    await verifierCoherence('KEEP', (remplacement.status === 'fulfilled' ? 50 : 28) - 12)
  })

  test('verrou occupé : WMS08 clair, rien d\'écrit', async () => {
    const a = await apercu([ligne('KEEP', 1)]), cv = await base.pool.connect()
    await cv.query('BEGIN'); await cv.query('LOCK TABLE public.stock_overrides IN ROW EXCLUSIVE MODE')
    const avant = await compte()
    try { await echec(remplacer([ligne('KEEP', 1)], { empreinte: a.empreinte }), 'STOCK_OCCUPE', 'WMS08') } finally { await cv.query('ROLLBACK'); cv.release() }
    assert.deepEqual(await compte(), avant)
  })

  test('panne au milieu : tout est annulé', async () => {
    const lignes = [ligne('KEEP', 1), ligne('F-1', 1)], a = await apercu(lignes)
    await base.sql(`CREATE FUNCTION public.t_panne() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'panne simulée'; END $$;
                    CREATE TRIGGER t_panne BEFORE INSERT ON public.mouvements FOR EACH ROW WHEN (NEW.motif LIKE 'Remplacement%') EXECUTE FUNCTION public.t_panne()`)
    const avant = await compte(), stockAvant = await stock('KEEP')
    try { await assert.rejects(remplacer(lignes, { empreinte: a.empreinte }), /panne simulée/) } finally {
      await base.sql('DROP TRIGGER t_panne ON public.mouvements; DROP FUNCTION public.t_panne()')
    }
    assert.deepEqual(await compte(), avant); assert.equal(await stock('KEEP'), stockAvant)
  })

  test('sauvegarde : lisible par l\'admin, jamais modifiable ni supprimable ; restauration avec aperçu', async () => {
    const liste = await rpc(admin, 'lister_sauvegardes_stock', { p_site: SITE })
    assert.ok(liste.length >= 3); assert.equal(liste[0].origine, 'remplacement')
    await assert.rejects(base.commeUtilisateur(admin, c => c.query('DELETE FROM public.sauvegardes_stock')), e => e.code === '42501')
    await assert.rejects(base.commeUtilisateur(admin, c => c.query('UPDATE public.sauvegardes_stock SET auteur = 1')), e => e.code === '42501')
    await assert.rejects(base.commeUtilisateur(magasinier, c => c.query('SELECT contenu FROM public.sauvegardes_stock')), e => e.code === '42501')
    for (const requete of ['DELETE FROM public.sauvegardes_stock', 'UPDATE public.sauvegardes_stock SET auteur = NULL', 'TRUNCATE public.sauvegardes_stock'])
      await assert.rejects(base.sql(requete), e => e.code === '42501', requete)
    const premiere = liste.at(-1)   // état d'avant le tout premier remplacement
    const a = await rpc(admin, 'apercu_restauration_stock', { p_sauvegarde_id: premiere.id, p_depart: '[]' })
    const nb = liste.length
    const r = await rpc(admin, 'restaurer_stock', { p_sauvegarde_id: premiere.id, p_depart: '[]', p_empreinte: a.empreinte, p_cle: randomUUID() })
    assert.equal(r.ok, true)
    assert.equal(await stock('OLD-1'), 10); assert.equal(await stock('OLD-2'), 4)
    assert.equal(await stock('NEW-1'), 0, 'absent de la sauvegarde : retiré')
    assert.equal((await rpc(admin, 'lister_sauvegardes_stock', { p_site: SITE })).length, nb + 1, 'la restauration sauvegarde l\'état courant')
    assert.deepEqual(await base.sql(`SELECT 1 FROM public.catalogues WHERE article_id = 'OLD-1'`), [], 'hors catalogue avant : hors catalogue après')
    assert.equal((await entree(admin, 'OLD-1', 1)).stock, 11, 'et toujours accepté')
    assert.equal((await base.sql(`SELECT actif FROM public.catalogues WHERE article_id = 'KEEP'`))[0].actif, true)
    await echec(rpc(magasinier, 'restaurer_stock', { p_sauvegarde_id: premiere.id, p_depart: '[]', p_empreinte: a.empreinte, p_cle: randomUUID() }), 'ROLE_INTERDIT')
  })

  test('fournisseur, emplacement, catégorie, unité : absent, null ou vide gardent l\'ancienne valeur ; aperçu compté', async () => {
    const CHAMPS = ['fournisseur', 'location', 'categorie', 'unite']
    const lire = async id => (await base.sql(`SELECT fournisseur, location, categorie, unite FROM public.catalogues WHERE site_id = '${SITE}' AND article_id = $1`, [id]))[0]
    const ancien = { fournisseur: 'ACME', location: 'A-12', categorie: 'Filtres', unite: 'litre' }
    const ids = ['G-ABSENT', 'G-NULL', 'G-VIDE']
    await remplacer([ligne('KEEP', 8), ligne('G-SANS', 1), ...[...ids, 'G-NEUF'].map(id => ligne(id, 1, ancien))])
    assert.deepEqual(await lire('G-SANS'), { fournisseur: '', location: '', categorie: 'Général', unite: 'pcs' }, 'article nouveau : valeurs par défaut')
    await base.sql(`UPDATE public.catalogues SET categorie = '' WHERE article_id = 'G-SANS'`)
    const tous = v => Object.fromEntries(CHAMPS.map(c => [c, v]))
    const neuf = { fournisseur: 'B', location: 'Z', categorie: 'C', unite: 'm' }
    const lignes = [ligne('KEEP', 8, neuf), ligne('G-SANS', 1), ligne('G-ABSENT', 1), ligne('G-NULL', 1, tous(null)), ligne('G-VIDE', 1, tous('  ')), ligne('G-NEUF', 1, neuf)]
    const a = await apercu(lignes)
    assert.deepEqual([a.fournisseurs_vides_gardes, a.emplacements_vides_gardes, a.categories_vides_gardes, a.unites_vides_gardes], [3, 3, 3, 4],
      'une ancienne valeur vide n\'est pas comptée ; G-SANS garde son unité')
    await remplacer(lignes, { empreinte: a.empreinte })
    for (const id of ids) assert.deepEqual(await lire(id), ancien, id)
    assert.deepEqual(await lire('G-NEUF'), neuf)
    assert.equal((await lire('G-SANS')).categorie, '')
    const formes = await Promise.all([{}, tous(null), tous('')].map(e => apercu([ligne('G-VIDE', 1, e)])))
    assert.equal(new Set(formes.map(f => f.empreinte)).size, 1, 'les trois formes sont la même demande')
    // Restauration : la valeur de la sauvegarde est remise, même vide.
    const id = (await rpc(admin, 'lister_sauvegardes_stock', { p_site: SITE }))[0].id
    await base.sql(`UPDATE public.catalogues SET fournisseur = 'APRES', categorie = 'APRES' WHERE article_id = 'G-SANS'`)
    const r = await rpc(admin, 'apercu_restauration_stock', { p_sauvegarde_id: id })
    assert.equal(r.fournisseurs_vides_gardes, 0)
    await rpc(admin, 'restaurer_stock', { p_sauvegarde_id: id, p_empreinte: r.empreinte, p_cle: randomUUID() })
    const { fournisseur, categorie } = await lire('G-SANS')
    assert.deepEqual([fournisseur, categorie], ['', ''])
  })

  test('catalogue_en_base : droits, puis première sauvegarde restaurée = même affichage qu\'avant', async () => {
    const S = 'clmtp_sable', base2 = await demarrerBase()
    try {
      const creer = (role, site, actif = true) => base2.creerUtilisateur({ role, site, actif })
      const [chef, lecteurSable, lecteurStmf, off] = [await creer('admin', 'stmf'), await creer('lecteur', S), await creer('lecteur', 'stmf'), await creer('lecteur', S, false)]
      const appel = (u, nom, args) => base2.commeUtilisateur(u, async c => {
        const cles = Object.keys(args)
        return (await c.query(`SELECT public.${nom}(${cles.map((k, i) => `${k} => $${i + 1}`).join(', ')}) AS r`, cles.map(k => args[k]))).rows[0].r
      })
      const enBase = (u, site = S) => appel(u, 'catalogue_en_base', { p_site: site })
      for (const u of [chef, lecteurSable]) assert.equal(await enBase(u), false)
      await echec(enBase(lecteurStmf), 'SITE_INTERDIT', '42501'); await echec(enBase(off), 'COMPTE_INACTIF', '42501')
      for (const u of [chef, lecteurSable]) {
        await echec(enBase(u, 'inconnu'), 'SITE_INTERDIT', '42501')
        for (const site of [null, ' ']) await echec(enBase(u, site), 'PARAMETRE_INVALIDE', '22023')
      }
      await assert.rejects(base2.commeAnonyme(c => c.query(`SELECT public.catalogue_en_base('${S}')`)), e => e.code === '42501')

      const produits = [['P1', 5], ['P2', 7], ['P3', 0]].map(([id, q]) => ({ id, nom: `Produit ${id}`, sku: `S-${id}`, fournisseur: 'ACME', location: 'N/A', stock: q, minimum: 2, prix: 1.25 }))
      await base2.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, sku, stock, stock_min, prix_ht, categorie, unite, actif) VALUES
        ('${S}', 'PERSO', 'Perso', 'PERSO', 3, 1, 9, 'Divers', 'm', true), ('${S}', 'PERSO-RETIRE', 'Vieux', '', 0, 0, 0, '', 'pcs', false)`)
      await base2.sql(`INSERT INTO public.stock_overrides (site_id, article_id, stock) VALUES ('${S}', 'P1', 4), ('${S}', 'ORPHELIN', 6)`)
      // Ce que montre l'écran : fichier statique + actifs de la base si la réponse est « faux », la base seule si « vrai ».
      const affichage = async () => {
        const cat = await base2.sql(`SELECT article_id AS id, nom, sku, fournisseur, location, stock, stock_min AS minimum, prix_ht AS prix, categorie, unite
          FROM public.catalogues WHERE site_id = '${S}' AND actif`)
        const stocks = Object.fromEntries((await base2.sql(`SELECT article_id, stock FROM public.stock_overrides WHERE site_id = '${S}'`)).map(l => [l.article_id, l.stock]))
        const vus = await enBase(lecteurSable) ? cat : [...produits.map(p => ({ ...p, categorie: '', unite: 'pcs' })), ...cat]
        return vus.map(p => ({ ...p, stock: stocks[p.id] ?? p.stock })).sort((x, y) => (x.id < y.id ? -1 : 1))
      }
      const resume = async () => (await affichage()).map(p => [p.id, p.stock])
      const avant = await affichage()
      assert.deepEqual(await resume(), [['P1', 4], ['P2', 7], ['P3', 0], ['PERSO', 3]])
      const p_depart = JSON.stringify(produits), p_lignes = JSON.stringify([ligne('P1', 1), ligne('NOUVEAU', 9)])
      const a = await appel(chef, 'apercu_remplacement_stock', { p_site: S, p_lignes, p_depart })
      assert.equal(await enBase(chef), false, 'un aperçu ne change rien')
      const { sauvegarde_id } = await appel(chef, 'remplacer_stock', { p_site: S, p_lignes, p_depart, p_empreinte: a.empreinte, p_cle: randomUUID() })
      for (const u of [chef, lecteurSable]) assert.equal(await enBase(u), true)
      assert.equal(await enBase(chef, 'stmf'), false, 'un autre site n\'est pas concerné')
      assert.deepEqual(await resume(), [['NOUVEAU', 9], ['P1', 1]])
      const restaurer = async id => {
        const r = await appel(chef, 'apercu_restauration_stock', { p_sauvegarde_id: id, p_depart })
        return appel(chef, 'restaurer_stock', { p_sauvegarde_id: id, p_depart, p_empreinte: r.empreinte, p_cle: randomUUID() })
      }
      const retour = await restaurer(sauvegarde_id)
      assert.equal(await enBase(lecteurSable), true, 'reste vrai : la base porte l\'état d\'avant, au complet')
      assert.deepEqual(await affichage(), avant, 'même affichage, sans l\'orphelin ni l\'ancien retiré')
      assert.equal((await base2.sql(`SELECT stock FROM public.stock_overrides WHERE article_id = 'ORPHELIN'`))[0].stock, 6)
      await restaurer(retour.sauvegarde_id)
      assert.deepEqual(await resume(), [['NOUVEAU', 9], ['P1', 1]], 'annuler la restauration')
    } finally { await base2.arreter() }
  })

  test('clmtp_sable : le stock de départ fourni sert à lire, jamais à écrire', async () => {
    const depart = Array.from({ length: 4299 }, (_, i) => ({ id: `P${i % 4229}`, nom: `Produit ${i}`, stock: 100, minimum: 1, prix: 2 }))
    const fichier = [ligne('P1', 7), ligne('NOUVEAU', 3)]
    const t0 = Date.now(), a = await apercu(fichier, depart, 'clmtp_sable'), tApercu = Date.now() - t0
    assert.equal(a.depart_doublons_ignores, 70); assert.equal(a.stock_total_avant, 422900); assert.equal(a.retires, 4228)
    const r = await remplacer(fichier, { depart, site: 'clmtp_sable' })
    assert.equal(r.stock_total_apres, 10)
    assert.equal(await stock('P2', 'clmtp_sable'), 0, 'le départ (100) n\'est jamais réécrit')
    assert.equal(Number((await base.sql(`SELECT count(*) FROM public.stock_overrides WHERE site_id = 'clmtp_sable'`))[0].count), 4230)
    const sauvegarde = (await base.sql(`SELECT stock_total, nb_articles FROM public.sauvegardes_stock WHERE site_id = 'clmtp_sable'`))[0]
    assert.equal(sauvegarde.stock_total, 422900); assert.ok(tApercu < 8000, `aperçu ${tApercu} ms`)
    console.log(`  [mesure] aperçu clmtp_sable 4299 départ : ${tApercu} ms, demande ${Math.round(JSON.stringify(depart).length / 1024)} Ko`)
  })

  test('restauration : codes jumeaux hérités et lots exacts, lot reçu depuis fermé', async () => {
    const lot = async (q, jour) => (await base.sql(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id)
      VALUES ('AUTRE-1', 'x', $1, $2, $2, 2, $3) RETURNING id`, [jour, q, AUTRE]))[0].id
    const reste = async id => Number((await base.sql('SELECT qty_restante FROM public.lots_achat WHERE id = $1', [id]))[0].qty_restante)
    await entree(admin, 'Jumeau', 3, AUTRE); await entree(admin, 'JUMEAU', 4, AUTRE)
    await base.sql('UPDATE public.stock_overrides SET stock = 9 WHERE article_id = $1 AND site_id = $2', ['AUTRE-1', AUTRE])
    await base.sql('UPDATE public.lots_achat SET qty_restante = 0, clos = true WHERE site_id = $1', [AUTRE])
    const ancien = await lot(9, '2026-01-01')
    const { sauvegarde_id } = await remplacer([ligne('AUTRE-1', 2)], { site: AUTRE })
    assert.equal(await reste(ancien), 2)
    const recent = await lot(5, '2026-06-01')
    const a = await rpc(admin, 'apercu_restauration_stock', { p_sauvegarde_id: sauvegarde_id })
    await rpc(admin, 'restaurer_stock', { p_sauvegarde_id: sauvegarde_id, p_empreinte: a.empreinte, p_cle: randomUUID() })
    assert.equal(Number(await stock('Jumeau', AUTRE)), 3); assert.equal(Number(await stock('JUMEAU', AUTRE)), 4)
    assert.equal(await reste(ancien), 9); assert.equal(await reste(recent), 0)
  })

  test('même clé et même empreinte, mais autres lignes : WMS06, pas un faux succès', async () => {
    const lignes = [ligne('AUTRE-1', 6)]
    const { empreinte } = await apercu(lignes, [], AUTRE)
    const cle = randomUUID()
    await remplacer(lignes, { site: AUTRE, cle, empreinte })
    await echec(remplacer([ligne('AUTRE-1', 8)], { site: AUTRE, cle, empreinte }), 'CLE_REUTILISEE', 'WMS06')
    assert.equal(Number(await stock('AUTRE-1', AUTRE)), 6)
  })

  test('4 500 articles sous statement_timeout 8 s : aperçu, remplacement, restauration', async () => {
    const SITE_G = 'stmf', lignes = gros(4500)
    const taille = Math.round(JSON.stringify(lignes).length / 1024)
    let t = Date.now(); const a = await apercu(lignes, [], SITE_G); const tA = Date.now() - t
    t = Date.now(); const r = await remplacer(lignes, { site: SITE_G, empreinte: a.empreinte }); const tR = Date.now() - t
    const id = (await rpc(admin, 'lister_sauvegardes_stock', { p_site: SITE_G }))[0].id
    t = Date.now(); const ap = await rpc(admin, 'apercu_restauration_stock', { p_sauvegarde_id: id, p_depart: '[]' })
    await rpc(admin, 'restaurer_stock', { p_sauvegarde_id: id, p_depart: '[]', p_empreinte: ap.empreinte, p_cle: randomUUID() }); const tS = Date.now() - t
    assert.equal(r.ajoutes, 4500)
    console.log(`  [mesure] 4500 articles, demande ${taille} Ko : aperçu ${tA} ms, remplacement ${tR} ms, restauration (aperçu+exécution) ${tS} ms`)
  })

  test('retour arrière : fonctions retirées, sauvegardes conservées, rejouable', async () => {
    const texte = await readFile(RETOUR, 'utf8')
    await base.sql(texte); await base.sql(texte)
    assert.equal(Number((await base.sql(`SELECT count(*) FROM pg_proc WHERE proname IN ('remplacer_stock', 'wms_plan_remplacement', 'catalogue_en_base')`))[0].count), 0)
    assert.ok(Number((await base.sql('SELECT count(*) FROM public.sauvegardes_stock'))[0].count) > 0)
    await base.appliquerMigrations()
    assert.equal((await apercu([ligne('KEEP', 1)])).ajoutes, 0)
  })
})
