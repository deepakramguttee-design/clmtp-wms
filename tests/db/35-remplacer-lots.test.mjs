// Remplacer le stock avec les arrivages du fichier : lots créés, ordre et prix des sorties, prix inconnu, restauration exacte.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { demarrerBase } from './harness.mjs'

const RETOUR = new URL('../../supabase/rollback/20261227170000_remplacer_stock.down.sql', import.meta.url)
const STATS = new URL('../../STATS_SETUP.sql', import.meta.url)
const SITE = 'claisse_rail', AUTRE = 'stmf'
const ligne = (id, stock, lots, extra = {}) => ({ id, nom: `Article ${id}`, stock, ...(lots === undefined ? {} : { lots }), ...extra })
const arrivage = (date, quantite, prix, num_bl = 'BL-1', fournisseur = 'ACME') => ({ date, num_bl, fournisseur, quantite, prix })
const ouverture = (quantite, prix, extra = {}) => ({ ouverture: true, quantite, prix, ...extra })

describe('remplacer le stock avec les lots du fichier', () => {
  let base, admin, magasinier
  const rpc = (u, nom, args) => base.commeUtilisateur(u, async c => {
    await c.query(`SET statement_timeout = '8s'`)
    const cles = Object.keys(args)
    return (await c.query(`SELECT public.${nom}(${cles.map((k, i) => `${k} => $${i + 1}`).join(', ')}) AS r`, cles.map(k => args[k]))).rows[0].r
  })
  const apercu = (lignes, site = SITE) => rpc(admin, 'apercu_remplacement_stock', { p_site: site, p_lignes: JSON.stringify(lignes) })
  const remplacer = async (lignes, { site = SITE, empreinte } = {}) => rpc(admin, 'remplacer_stock', {
    p_site: site, p_lignes: JSON.stringify(lignes), p_empreinte: empreinte ?? (await apercu(lignes, site)).empreinte, p_cle: randomUUID() })
  const restaurer = async id => {
    const a = await rpc(admin, 'apercu_restauration_stock', { p_sauvegarde_id: id })
    return rpc(admin, 'restaurer_stock', { p_sauvegarde_id: id, p_empreinte: a.empreinte, p_cle: randomUUID() })
  }
  const mouvement = (type, id, q, extra = {}) => rpc(magasinier, 'appliquer_mouvement', { p_site: SITE, p_article_id: id, p_article_name: id, p_type: type, p_quantite: q, ...extra })
  const cout = async id => (await base.sql(`SELECT cout_fifo FROM public.mouvements WHERE article_id = $1 AND type = 'sortie' AND reference <> 'INVENTAIRE' ORDER BY id DESC LIMIT 1`, [id]))[0].cout_fifo
  const nombre = v => (v === null ? null : Number(v))
  const ouverts = async (id, site = SITE) => (await base.sql(`SELECT date_achat::text AS jour, qty_restante, prix_unitaire, reference_bon, fournisseur, notes FROM public.lots_achat
    WHERE article_id = $1 AND site_id = $2 AND NOT clos ORDER BY date_achat, id`, [id, site])).map(l => ({ ...l, qty_restante: Number(l.qty_restante), prix_unitaire: nombre(l.prix_unitaire) }))
  const tousLesLots = () => base.sql('SELECT to_jsonb(l) AS l FROM public.lots_achat l WHERE site_id = $1 ORDER BY id', [SITE]).then(r => r.map(x => x.l))
  const refus = (lots, stock, hint, motif) => assert.rejects(apercu([ligne('BON', 1), ligne('REF-42', stock, lots)]), e => {
    assert.equal(e.code, '22023'); assert.equal(e.hint, hint, e.message); assert.match(e.message, /REF-42/); if (motif) assert.match(e.message, motif); return true })

  before(async () => {
    base = await demarrerBase({ migration: false })
    await base.sql(await readFile(STATS, 'utf8'))
    await base.appliquerMigrations()
    admin = await base.creerUtilisateur({ role: 'admin', site: SITE })
    magasinier = await base.creerUtilisateur({ role: 'magasinier', site: SITE })
    await mouvement('entree', 'A', 10, { p_prix_unitaire: 9, p_num_bl: 'VIEUX' })
    await mouvement('entree', 'SANS-LOTS', 8, { p_prix_unitaire: 3 })
  })
  after(() => base?.arreter())

  test('refus clairs, avec la référence : somme, quantité, prix, date, ouverture', async () => {
    await refus([arrivage('2026-01-05', 3, 2)], 5, 'LOTS_SOMME', /3.*5/)
    await refus([], 5, 'LOTS_SOMME')
    for (const q of [0, -1, 'NaN', 'Infinity', 1.0005, null]) await refus([arrivage('2026-01-05', q, 2)], 1, 'LOT_INVALIDE', /quantité/)
    for (const p of [-1, 'abc', 'NaN', 2e8]) await refus([arrivage('2026-01-05', 1, p)], 1, 'LOT_INVALIDE', /prix/)
    for (const d of [null, '', '05/01/2026', '2026-02-30', '0026-01-05', '2999-01-01']) await refus([arrivage(d, 1, 2)], 1, 'LOT_INVALIDE', /date/)
    await refus([ouverture(1, 2, { num_bl: 'BL-9' })], 1, 'LOT_INVALIDE', /ouverture/)
    await refus([ouverture(1, 2), ouverture(1, 2)], 2, 'LOT_INVALIDE', /ouverture/)
    await refus([arrivage('2026-01-05', 1, 2, 'x'.repeat(101))], 1, 'LOT_INVALIDE', /BL/)
    const inventaire = { type: 'inventaire', date: '2026-01-05', quantite: 1, prix: 2 }
    for (const date of ['05/01/2026', '2999-01-01']) await refus([{ ...inventaire, date }], 1, 'LOT_INVALIDE', /date/)
    await refus([{ type: 'arrivage', quantite: 1, prix: 2 }], 1, 'LOT_INVALIDE', /date manquante/)
    await refus([{ ...inventaire, num_bl: 'BL-1' }], 1, 'LOT_INVALIDE', /inventaire/)
    await refus([{ ...inventaire, ouverture: true }], 1, 'LOT_INVALIDE', /type/)
    for (const type of ['autre', 1]) await refus([{ ...inventaire, type }], 1, 'LOT_INVALIDE', /type/)
    await refus([ouverture(1, 2), { type: 'ouverture', quantite: 1, prix: 2 }], 2, 'LOT_INVALIDE', /ouverture/)
    for (const lots of ['texte', { a: 1 }, ['x'], [null]]) await refus(lots, 1, 'LOT_INVALIDE')
  })

  test('aperçu : lots créés, valeur par lots, articles sans prix ; aucune écriture', async () => {
    const avant = await tousLesLots()
    const lignes = [
      ligne('A', 6, [arrivage('2026-03-01', 2, 5), ouverture(4, 2.5)]),
      ligne('INCONNU', 3, [arrivage('2026-02-01', 2, null), arrivage('2026-02-02', 1, 4)]),
      ligne('ZERO', 1, [arrivage('2026-02-01', 1, 0)]),
      ligne('SANS-LOTS', 5),
      ligne('NU', 2),
      ligne('VIDE', 0, []),
    ]
    const a = await apercu(lignes)
    assert.deepEqual(await tousLesLots(), avant)
    const { details, ...lots } = a.lots
    assert.deepEqual(lots, { articles_avec_lots: 4, crees: 5, ouverture: 1, inventaire: 0, inventaire_sans_date: 0, arrivages_sans_bl: 0, fermes: 1, valeur_totale: 6 * 0 + 2 * 5 + 4 * 2.5 + 4 + 5 * 3,
      lots_sans_prix: 1, lots_prix_zero: 1, articles_sans_prix: 2, quantite_sans_prix: 4 })
    assert.deepEqual(details, [{ id: 'INCONNU', nom: 'Article INCONNU', quantite: 2 }, { id: 'NU', nom: 'Article NU', quantite: 2 }])
    const formes = await Promise.all([[ouverture(4, 2.5), arrivage('2026-03-01', 2, 5)], [arrivage(' 2026-03-01 ', '2.0', '5.00', ' BL-1 '), ouverture('4', 2.50, { num_bl: '' })]]
      .map(l => apercu([ligne('A', 6, l), ...lignes.slice(1)])))
    assert.deepEqual(formes.map(f => f.empreinte), [a.empreinte, a.empreinte], 'même demande, même empreinte')
    assert.notEqual((await apercu([ligne('A', 6, [arrivage('2026-03-01', 2, 6), ouverture(4, 2.5)]), ...lignes.slice(1)])).empreinte, a.empreinte, 'un prix changé change l\'empreinte')
  })

  let sauvegarde, etatAvant
  test('remplacement : anciens lots clos et sauvegardés, nouveaux dans l\'ordre ; sans « lots » rien ne change', async () => {
    etatAvant = await tousLesLots()
    // Ouverture datée APRÈS le premier arrivage : elle sort quand même en premier.
    const lignes = [
      ligne('a', 9, [arrivage('2026-03-01', 3, 5, 'BL-2'), arrivage('2026-02-01', 2, 7, 'BL-1'), ouverture(4, 2.5, { date: '2026-02-15' })]),
      ligne('B', 5, [arrivage('2026-02-01', 2, null), arrivage('2026-02-02', 3, 4)]),
      ligne('SANS-LOTS', 5)]
    const r = await remplacer(lignes)
    sauvegarde = r.sauvegarde_id
    assert.equal(r.lots_crees, 5); assert.equal(r.lots_fermes, 1)
    assert.deepEqual((await ouverts('A')).map(l => [l.jour, l.qty_restante, l.prix_unitaire, l.reference_bon, l.fournisseur]),
      [['2026-02-01', 4, 2.5, '', ''], ['2026-02-01', 2, 7, 'BL-1', 'ACME'], ['2026-03-01', 3, 5, 'BL-2', 'ACME']])
    assert.match((await ouverts('A'))[0].notes, /ouverture/i)
    assert.match((await ouverts('B'))[0].notes, /prix inconnu/i)
    assert.equal((await ouverts('B'))[0].prix_unitaire, null, 'inconnu, jamais 0')
    const vieux = (await tousLesLots()).find(l => l.reference_bon === 'VIEUX')
    assert.deepEqual([vieux.clos, Number(vieux.qty_restante), Number(vieux.qty_initiale)], [true, 0, 10], 'clos, pas supprimé')
    assert.deepEqual((await ouverts('SANS-LOTS')).map(l => [l.qty_restante, l.prix_unitaire]), [[5, 3]])
    const contenu = (await base.sql(`SELECT contenu -> 'lots' AS lots FROM public.sauvegardes_stock WHERE id = $1`, [sauvegarde]))[0].lots
    assert.deepEqual(contenu, etatAvant)
  })

  test('sorties : ouverture d\'abord, puis à cheval sur deux lots, au bon prix', async () => {
    await mouvement('sortie', 'A', 3)
    assert.equal(Number(await cout('A')), 7.5)
    await mouvement('sortie', 'A', 4)   // 1 à 2,5 + 2 à 7 + 1 à 5
    assert.equal(Number(await cout('A')), 21.5)
    assert.deepEqual((await ouverts('A')).map(l => [l.reference_bon, l.qty_restante]), [['BL-2', 2]])
    await mouvement('entree', 'A', 1, { p_prix_unitaire: 99 })
    await mouvement('sortie', 'A', 2)
    assert.equal(Number(await cout('A')), 10, 'la réception du jour passe après')
  })

  test('prix inconnu : coût inconnu, pas faux ; saisi ensuite, il sert ; un poste ne peut pas en créer', async () => {
    await mouvement('sortie', 'B', 1)
    assert.equal(await cout('B'), null)
    const poste = (texte, params) => base.commeUtilisateur(magasinier, c => c.query(texte, params))
    await poste(`UPDATE public.lots_achat SET prix_unitaire = 6 WHERE article_id = 'B' AND prix_unitaire IS NULL`)
    await mouvement('sortie', 'B', 2)   // 1 à 6 + 1 à 4
    assert.equal(Number(await cout('B')), 10)
    await assert.rejects(poste(`UPDATE public.lots_achat SET prix_unitaire = NULL WHERE article_id = 'B'`), e => e.hint === 'PARAMETRE_INVALIDE')
    await assert.rejects(poste(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, site_id) VALUES ('B', 'B', '2026-01-01', 1, 1, $1)`, [SITE]),
      e => e.hint === 'PARAMETRE_INVALIDE')
  })

  test('ni achat ni sortie dans les statistiques ; même BL reçu ensuite : accepté', async () => {
    const m = await base.sql(`SELECT type, reference, num_bl, prix_unitaire FROM public.mouvements WHERE motif LIKE 'Remplacement%'`)
    assert.ok(m.length > 0 && m.every(x => x.reference === 'INVENTAIRE' && x.num_bl === null && x.prix_unitaire === null))
    const avant = await base.commeUtilisateur(admin, async c => (await c.query('SELECT * FROM public.stats_top_produits()')).rows)
    await remplacer([ligne('A', 5, [arrivage('2026-02-01', 5, 7, 'BL-1')]), ligne('B', 2)])
    assert.deepEqual(await base.commeUtilisateur(admin, async c => (await c.query('SELECT * FROM public.stats_top_produits()')).rows), avant)
    const r = await mouvement('entree', 'A', 2, { p_prix_unitaire: 8, p_num_bl: 'BL-1' })
    assert.equal(Number(r.stock), 7)
    assert.equal((await ouverts('A')).length, 2)
  })

  test('restauration : lots remis à l\'identique, même supprimés ou modifiés depuis ; puis annulée', async () => {
    const etatCourant = await tousLesLots()
    await base.sql(`UPDATE public.lots_achat SET prix_unitaire = 1, fournisseur = 'AUTRE' WHERE reference_bon = 'VIEUX'`)
    await base.sql(`DELETE FROM public.lots_achat WHERE article_id = 'SANS-LOTS'`)
    const r = await restaurer(sauvegarde)
    const ids = new Set(etatAvant.map(l => l.id))
    const lots = await tousLesLots()
    assert.deepEqual(lots.filter(l => ids.has(l.id)), etatAvant)
    assert.ok(lots.filter(l => !ids.has(l.id)).every(l => l.clos && Number(l.qty_restante) === 0), 'les lots du fichier sont clos')
    await restaurer(r.sauvegarde_id)
    const crees = etatCourant.filter(l => !ids.has(l.id))
    assert.deepEqual((await tousLesLots()).filter(l => !ids.has(l.id)), crees, 'lots du fichier rouverts à l\'identique')
  })

  test('5 200 articles et 6 000 lots sous 8 s', async () => {
    const lignes = Array.from({ length: 5200 }, (_, i) => ligne(`G${i}`, 5, i < 800
      ? [ouverture(2, 1.5), arrivage('2026-04-01', 3, i % 10 ? 2 : null, `BL-${i}`)] : [arrivage('2026-05-01', 5, 3, `BL-${i}`)]))
    const mesurer = async f => { const t = Date.now(); const r = await f(); return [r, Date.now() - t] }
    const [a, tA] = await mesurer(() => apercu(lignes, AUTRE))
    const [r, tR] = await mesurer(() => remplacer(lignes, { site: AUTRE, empreinte: a.empreinte }))
    assert.equal(a.lots.crees, 6000); assert.equal(r.lots_crees, 6000)
    const a2 = await apercu(lignes, AUTRE)
    const [r2, tR2] = await mesurer(() => remplacer(lignes, { site: AUTRE, empreinte: a2.empreinte }))
    assert.equal(r2.lots_fermes, 6000)
    const [, tS] = await mesurer(() => restaurer(r2.sauvegarde_id))
    for (const t of [tA, tR, tR2, tS]) assert.ok(t < 8000, `${t} ms`)
    console.log(`  [mesure] 5200 articles, 6000 lots, ${Math.round(JSON.stringify(lignes).length / 1024)} Ko : aperçu ${tA} ms, remplacement ${tR} ms, second ${tR2} ms, restauration (aperçu+exécution) ${tS} ms`)
  })

  const prixDe = async id => nombre((await base.sql('SELECT prix_ht FROM public.catalogues WHERE site_id = $1 AND article_id = $2', [SITE, id]))[0].prix_ht)

  test('types de lots : ouverture, arrivage, ajout d\'inventaire, dans l\'ordre des dates', async () => {
    const lignes = [ligne('T', 6, [{ type: 'arrivage', ...arrivage('2026-04-01', 1, 4) }, { type: 'arrivage', ...arrivage('2026-02-01', 1, 2, null) },
      { type: 'inventaire', date: '2026-03-01', quantite: 3, prix: 3 }, { type: 'ouverture', quantite: 1, prix: 1 }])]
    const a = await apercu(lignes)
    assert.deepEqual([a.lots.crees, a.lots.ouverture, a.lots.inventaire, a.lots.arrivages_sans_bl], [4, 1, 1, 1])
    await remplacer(lignes)
    const lots = await ouverts('T')
    assert.deepEqual(lots.map(l => l.prix_unitaire), [1, 2, 3, 4])
    assert.match(lots[2].notes, /inventaire/i)
  })

  test('inventaire sans date : après l\'ouverture, avant tout lot daté ; date signalée inconnue ; restauration exacte', async () => {
    const inv = (quantite, prix, date) => ({ type: 'inventaire', quantite, prix, ...(date === undefined ? {} : { date }) })
    const lignes = [
      ligne('I', 7, [arrivage('2026-03-01', 1, 5), inv(1, 4, '2026-02-01'), inv(2, 2, null), arrivage('2026-01-10', 1, 3), inv(1, 2.5), { type: 'ouverture', quantite: 1, prix: 1, date: '2026-01-05' }]),
      ligne('I-SEUL', 2, [inv(2, 6)]), ligne('I-OUV', 2, [arrivage('2026-03-01', 1, 5), { type: 'ouverture', quantite: 1, prix: 1 }])]
    const a = await apercu(lignes)
    assert.deepEqual([a.lots.inventaire, a.lots.inventaire_sans_date], [4, 3])
    const { sauvegarde_id } = await remplacer(lignes)
    const lots = async id => (await base.sql(`SELECT prix_unitaire, date_inconnue, date_achat::text AS jour FROM public.lots_achat WHERE site_id = $1 AND article_id = $2 AND NOT clos ORDER BY date_achat, id`, [SITE, id]))
      .map(l => [Number(l.prix_unitaire), l.date_inconnue, ...(l.date_inconnue ? [] : [l.jour])])
    const attendu = [[1, false, '2026-01-05'], [2, true], [2.5, true], [3, false, '2026-01-10'], [4, false, '2026-02-01'], [5, false, '2026-03-01']]
    assert.deepEqual(await lots('I'), attendu)
    assert.deepEqual(await lots('I-SEUL'), [[6, true]])
    assert.deepEqual(await lots('I-OUV'), [[1, true], [5, false, '2026-03-01']], 'ouverture sans date : signalée aussi')
    const avant = await tousLesLots()
    await mouvement('sortie', 'I', 2); assert.equal(Number(await cout('I')), 3)            // 1 + 2
    await mouvement('sortie', 'I', 3); assert.equal(Number(await cout('I')), 7.5)          // 2 + 2,5 + 3
    await mouvement('entree', 'I-SEUL', 1, { p_prix_unitaire: 9 })
    await mouvement('sortie', 'I-SEUL', 2); assert.equal(Number(await cout('I-SEUL')), 12, 'la réception du jour passe après')
    const r = await remplacer([ligne('I', 1)])
    await base.sql(`UPDATE public.lots_achat SET date_inconnue = false WHERE article_id = 'I'`)
    await restaurer(r.sauvegarde_id)
    assert.deepEqual(await lots('I'), [attendu[4], attendu[5]])
    assert.deepEqual((await tousLesLots()).filter(l => l.article_id === 'I').map(l => l.date_inconnue), avant.filter(l => l.article_id === 'I').map(l => l.date_inconnue))
    const retour = await restaurer(sauvegarde_id)
    assert.deepEqual(await lots('I'), [])
    await restaurer(retour.sauvegarde_id)
    assert.deepEqual(await lots('I'), [attendu[4], attendu[5]])
  })

  test('prix_vide : l\'ancien prix ne revient pas ; colonne absente : il est gardé ; compté, listé, restauré', async () => {
    const depart = [['PV-VIDE', 5, 12], ['PV-ABSENT', 5, 13], ['PV-ZERO', 5, 0], ['PV-NUL', 0, 15], ['PV-LOTS', 2, 16]]
    await remplacer(depart.map(([id, q, prix]) => ligne(id, q, q ? [ouverture(q, prix)] : undefined, { prix })))
    const lignes = [ligne('PV-VIDE', 5, undefined, { prix_vide: true }), ligne('PV-ABSENT', 5), ligne('PV-ZERO', 5, undefined, { prix: '', prix_vide: true }),
      ligne('PV-NUL', 0, undefined, { prix: null, prix_vide: true }), ligne('PV-LOTS', 2, [arrivage('2026-02-01', 2, 8)], { prix_vide: true }),
      ligne('PV-NEUF', 1, undefined, { prix_vide: true })]
    const a = await apercu(lignes)
    assert.equal(a.prix_retires, 3); assert.equal(a.prix_vides_gardes, 1)
    assert.deepEqual(a.details.prix_retires.map(d => [d.id, d.ancien]), [['PV-LOTS', 16], ['PV-NUL', 15], ['PV-VIDE', 12]])
    assert.notEqual((await apercu(lignes.map(l => ({ ...l, prix_vide: false })))).empreinte, a.empreinte)
    for (const extra of [{ prix: 3, prix_vide: true }, { prix_vide: 'oui' }])
      await assert.rejects(apercu([ligne('X', 1, undefined, extra)]), e => e.hint === 'LIGNE_INVALIDE')
    const { sauvegarde_id } = await remplacer(lignes)
    const prix = async () => Object.fromEntries(await Promise.all([...depart.map(d => d[0]), 'PV-NEUF'].map(async id => [id, await prixDe(id)])))
    const apres = { 'PV-VIDE': null, 'PV-ABSENT': 13, 'PV-ZERO': null, 'PV-NUL': null, 'PV-LOTS': null, 'PV-NEUF': null }
    assert.deepEqual(await prix(), apres)
    assert.deepEqual((await ouverts('PV-VIDE')).map(l => [l.qty_restante, l.prix_unitaire]), [[5, null]], 'le lot à l\'ancien prix est clos')
    assert.deepEqual((await ouverts('PV-ABSENT')).map(l => l.prix_unitaire), [13])
    assert.equal((await apercu(lignes)).prix_retires, 0, 'déjà sans prix')
    // Colonne absente ensuite : reste inconnu, ne devient pas 0.
    await remplacer(lignes.map(({ prix_vide, prix, ...l }) => l))
    assert.deepEqual(await prix(), apres)
    // Restauration d'un état avec prix, puis retour à l'état sans prix.
    const retour = await restaurer(sauvegarde_id)
    assert.equal(await prixDe('PV-VIDE'), 12); assert.equal((await ouverts('PV-VIDE'))[0].prix_unitaire, 12)
    await restaurer(retour.sauvegarde_id)
    assert.equal(await prixDe('PV-VIDE'), null); assert.equal((await ouverts('PV-VIDE'))[0].prix_unitaire, null)
  })

  test('article sans prix : sortie, réception, OR, correction, statistiques fonctionnent', async () => {
    await mouvement('sortie', 'PV-VIDE', 1)
    assert.equal(await cout('PV-VIDE'), null)
    const pieces = [{ id: 'PV-VIDE', name: 'x', prix: null, qte: 1, sortie: false }]
    const o = await base.commeUtilisateur(magasinier, async c => (await c.query('SELECT * FROM public.creer_ordre_reparation(p_site => $1, p_donnees => $2)', [SITE, JSON.stringify({ machine: 'Loco', pieces })])).rows[0])
    assert.equal(Number((await rpc(magasinier, 'sortir_piece_ordre', { p_ordre_id: o.id, p_article_id: 'PV-VIDE' })).stock), 3)
    assert.equal(await cout('PV-VIDE'), null)
    await rpc(magasinier, 'corriger_stock', { p_site: SITE, p_article_id: 'PV-VIDE', p_nouveau_stock: 2 })
    assert.equal((await ouverts('PV-VIDE')).reduce((t, l) => t + l.qty_restante, 0), 2)
    await mouvement('entree', 'PV-VIDE', 1, { p_prix_unitaire: 20 })
    await mouvement('sortie', 'PV-VIDE', 2)
    await mouvement('sortie', 'PV-VIDE', 1)
    assert.equal(Number(await cout('PV-VIDE')), 20, 'le prix connu ressert une fois le lot inconnu épuisé')
    await base.commeUtilisateur(admin, async c => {
      const lire = async f => (await c.query(`SELECT * FROM public.${f}()`)).rows
      const top = (await lire('stats_top_produits')).find(l => l.article_id === 'PV-VIDE')
      assert.ok(top && Object.values(top).every(v => v !== null), JSON.stringify(top))
      for (const f of ['stats_par_site', 'stats_kpi']) for (const l of await lire(f)) assert.ok(Object.values(l).every(v => v !== null && v !== 'NaN'), f + JSON.stringify(l))
    })
  })

  test('BL déjà repris du fichier : alerte à la réception, jamais de blocage', async () => {
    const chercher = (bl, fournisseur, id = 'D') => rpc(magasinier, 'chercher_doublons_bl', { p_site: SITE, p_num_bl: bl, p_articles: JSON.stringify([{ article_id: id, fournisseur }]) })
    const lignes = [ligne('D', 6, [arrivage('2026-05-01', 2, 3, 'BL-77'), arrivage('2026-05-01', 3, 4, 'BL-77'), arrivage('2026-05-02', 1, 4, 'BL-78', '')])]
    assert.equal((await chercher('BL-77', 'ACME')).total, 0)
    const { sauvegarde_id } = await remplacer(lignes)
    const { total, doublons: [d] } = await chercher(' bl-77 ', 'acme')
    assert.equal(total, 1); assert.deepEqual([d.source, d.article_id, Number(d.quantite), d.num_bl, d.fournisseur, d.fournisseur_inconnu], ['lot', 'D', 5, 'BL-77', 'ACME', false])
    assert.equal(new Date(d.created_at).toISOString(), '2026-04-30T22:00:00.000Z', 'date de l\'arrivage, heure de Paris')
    assert.equal((await chercher('BL-77', 'Autre')).total, 0); assert.equal((await chercher('BL-77', 'ACME', 'A')).total, 0); assert.equal((await chercher('BL-79', 'ACME')).total, 0)
    assert.equal((await chercher('BL-78', 'ACME')).doublons[0].fournisseur_inconnu, true)
    await remplacer(lignes)
    assert.equal((await chercher('BL-77', 'ACME')).total, 1, 'fichier importé deux fois : une seule alerte')
    await mouvement('sortie', 'D', 6)
    assert.equal((await chercher('BL-77', 'ACME')).total, 1, 'lot épuisé : toujours signalé')
    await mouvement('entree', 'D', 2, { p_num_bl: 'BL-77', p_fournisseur: 'ACME', p_prix_unitaire: 3 })
    assert.deepEqual((await chercher('BL-77', 'ACME')).doublons.map(x => x.source), ['mouvement', 'lot'], 'deuxième livraison acceptée')
    await remplacer([ligne('D', 7, [arrivage('2026-05-01', 7, 3, 'BL-77')])])
    assert.deepEqual((await chercher('BL-77', 'ACME')).doublons.map(x => x.source), ['mouvement'], 'déjà reçu dans l\'application avant l\'import : une seule fois')
    const retour = await restaurer(sauvegarde_id)
    assert.equal((await chercher('BL-78', 'ACME')).total, 0, 'import annulé : plus d\'alerte')
    await restaurer(retour.sauvegarde_id)
    assert.equal((await chercher('BL-78', '')).total, 1, 'annulation annulée : alerte de retour')
  })

  test('volume réel : 5 225 articles, 3 752 lots, les autres sans prix', async () => {
    const lignes = Array.from({ length: 5225 }, (_, i) => ligne(`R${i}`, i < 3752 ? 5 : i % 3, i < 3752 ? [arrivage('2026-05-01', 5, 3, `BL-${i}`)] : undefined, i < 3752 ? { prix: 3 } : { prix_vide: true }))
    const temps = []
    for (let i = 0; i < 2; i++) {
      let t = Date.now(); const a = await apercu(lignes, AUTRE); temps.push(Date.now() - t)
      t = Date.now(); await remplacer(lignes, { site: AUTRE, empreinte: a.empreinte }); temps.push(Date.now() - t)
    }
    assert.ok(temps.every(t => t < 8000), temps.join())
    console.log(`  [mesure] volume réel : aperçu ${temps[0]} ms, remplacement ${temps[1]} ms ; second : ${temps[2]} et ${temps[3]} ms`)
  })

  test('retour arrière : prix inconnus conservés, puis colonne de nouveau obligatoire une fois saisis', async () => {
    const texte = await readFile(RETOUR, 'utf8')
    const obligatoire = async () => (await base.sql(`SELECT attnotnull AS o FROM pg_attribute WHERE attrelid = 'public.lots_achat'::regclass AND attname = 'prix_unitaire'`))[0].o
    const inconnus = async () => Number((await base.sql('SELECT count(*) AS n FROM public.lots_achat WHERE prix_unitaire IS NULL'))[0].n)
    const n = await inconnus(); assert.ok(n > 0)
    await base.sql(texte)
    assert.equal(await inconnus(), n); assert.equal(await obligatoire(), false)
    await base.sql('UPDATE public.lots_achat SET prix_unitaire = 1 WHERE prix_unitaire IS NULL')
    await base.sql(texte)
    assert.equal(await obligatoire(), true)
    await base.appliquerMigrations()
    assert.equal(await obligatoire(), false)
  })
})
