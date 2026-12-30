// Migration 20261227200000 : rendre une piece sortie mais pas utilisee.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { demarrerBase } from './harness.mjs'
import { valeurPieces } from '../../src/valeurStock.js'   // le calcul de l'ecran

const lire = chemin => readFile(new URL(`../../${chemin}`, import.meta.url), 'utf8')
const NOM = '20261227200000_rendre_piece'
const SITE = 'claisse_rail'
const CODE = '4826'
const INVALIDE = '22023'
const TROP_GRAND = ['WMS12', 'RETOUR_TROP_GRAND'], TROP_ANCIEN = ['WMS13', 'RETOUR_TROP_ANCIEN']
const INTROUVABLE = ['WMS03', 'SORTIE_INTROUVABLE'], CLOS = ['WMS05', 'ORDRE_CLOS'], RENDU = ['WMS14', 'MOUVEMENT_RENDU']

async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(
    `SELECT to_jsonb(r) AS r FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')}) r`, valeurs)
  return rows[0].r
}
const refuse = (promesse, [code, hint]) => assert.rejects(promesse, e => {
  assert.deepEqual([e.code, e.hint], [code, hint], e.message)
  return true
})

describe('37 — rendre une piece', { timeout: 240_000 }, () => {
  let base, jeton, n = 0
  const u = {}
  const appel = (qui, nom, args) => base.commeUtilisateur(qui, c => rpc(c, nom, args))
  /** Article avec ses lots [quantite, prix] du plus ancien au plus recent ; sansLot : stock que rien ne valorise. */
  const article = async (lots = [], { sansLot = 0, site = SITE } = {}) => {
    const id = `REND-${++n}`
    const total = lots.reduce((s, [q]) => s + q, sansLot)
    await base.sql('INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ($1, $2, $3)', [id, site, total])
    for (const [i, [q, prix]] of lots.entries()) await base.sql(
      `INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id, clos)
       VALUES ($1, 'Filtre', date '2026-01-01' + $2::int, $3, $3, $4, $5, false)`, [id, i, q, prix, site])
    return id
  }
  const stock = async id => (await base.sql('SELECT stock FROM public.stock_overrides WHERE article_id = $1', [id]))[0].stock
  const lots = async id => (await base.sql('SELECT qty_restante, prix_unitaire, clos FROM public.lots_achat WHERE article_id = $1 ORDER BY id', [id]))
    .map(l => [l.qty_restante, l.prix_unitaire, l.clos])
  const relire = async id => (await base.sql('SELECT * FROM public.ordres_reparation WHERE id = $1', [id]))[0]
  const ordre = (pieces = [], site = SITE) => appel(u.admin, 'creer_ordre_reparation', { p_site: site, p_donnees: { machine: 'Pelle 9', pieces } })
  const sortir = async (id, quantite, { qui = u.mag, site = SITE, ...reste } = {}) => (await appel(qui, 'appliquer_mouvement',
    { p_site: site, p_article_id: id, p_article_name: 'Filtre', p_type: 'sortie', p_quantite: quantite, ...reste })).mouvement
  const rendre = (m, quantite, { qui = u.mag, cle = randomUUID() } = {}) => appel(qui, 'rendre_piece', { p_mouvement_id: m.id ?? m, p_quantite: quantite, p_cle: cle })
  const tabRendre = (m, quantite, { cle = randomUUID(), j = jeton } = {}) => appel(u.tablette, 'tablette_rendre_piece',
    { p_jeton: j, p_mouvement_id: m.id ?? m, p_quantite: quantite, p_cle: cle })
  const tabSortir = async (id, quantite, p_destination = { type: 'autre', texte: 'Atelier' }) => (await appel(u.tablette, 'tablette_sortir',
    { p_jeton: jeton, p_cle: randomUUID(), p_lignes: [{ article_id: id, article_name: 'Filtre', quantite }], p_destination })).mouvements[0]
  const vieillir = (m, jours) => base.sql(`UPDATE public.mouvements SET created_at = now() - make_interval(days => $2) WHERE id = $1`, [m.id, jours])
  /** Sortie d'avant la migration : ni lots notes, ni identifiant de la personne. */
  const ancienne = m => base.sql('UPDATE public.mouvements SET lots_pris = NULL, auteur_id = NULL WHERE id = $1', [m.id])
  const ouvrir = async personne => (await appel(u.tablette, 'ouvrir_session_tablette', { p_personne_id: personne.id, p_code: CODE })).jeton
  const stats = async () => base.commeUtilisateur(u.admin, async c => {
    const q = async (f, colonnes) => (await c.query(`SELECT * FROM public.${f}`)).rows.map(l => colonnes.map(k => (k === 'nb_sorties' ? Number(l[k]) : l[k])))
    return {
      produits: await q(`stats_top_produits(90, 'stmf')`, ['article_id', 'total_qte', 'total_cout', 'nb_sorties']),
      consommateurs: await q(`stats_top_consommateurs(90, 'stmf')`, ['label', 'total_qte', 'total_cout']),
      mensuel: await q(`stats_sorties_mensuel(1, 'stmf')`, ['total_qte', 'total_cout']),
      sites: (await q('stats_par_site()', ['site', 'total_qte', 'total_cout'])).filter(l => l[0] === 'stmf'),
      kpi: await q(`stats_kpi('stmf')`, ['sorties_mois', 'cout_mois', 'ref_top_id', 'ref_top_qte']),
    }
  })

  before(async () => {
    base = await demarrerBase({ migration: false })
    await base.sql(await lire('STATS_SETUP.sql'))
    await base.appliquerMigrations()
    await base.appliquerMigrations()   // rejouable
    const compte = (cle, role, nom, site = SITE) => base.creerUtilisateur({ role, site, prenom: 'Jo', nom }).then(x => { u[cle] = x })
    for (const c of [['admin', 'admin', 'Chef'], ['mag', 'magasinier', 'Magasin'], ['magPrep', 'magasinier_preparateur', 'MagPrep'], ['tech', 'technicien', 'Tech'],
      ['tech2', 'technicien', 'Autre'], ['jumeau', 'technicien', 'Jumeau'], ['jumelle', 'technicien', 'Jumeau'], ['lecteur', 'lecteur', 'Vue'],
      ['tablette', 'lecteur', 'Tablette'], ['magStmf', 'magasinier', 'Loin', 'stmf']]) await compte(...c)
    await appel(u.admin, 'definir_tablette', { p_compte_id: u.tablette.id, p_active: true })
    for (const p of [u.tech, u.mag]) await appel(u.admin, 'definir_code_atelier', { p_personne_id: p.id, p_code: CODE })
    jeton = await ouvrir(u.tech)
  })
  after(() => base?.arreter())

  test('le stock remonte ; mouvement lie, reconnaissable, au nom de la personne ; les lots reprennent leur contenu', async () => {
    const id = await article([[2, 10], [3, 12.5]])
    const sortie = await sortir(id, 4, { qui: u.tech })
    assert.deepEqual([sortie.cout_fifo, await lots(id)], [45, [[0, 10, true], [1, 12.5, false]]])
    const r = await rendre(sortie, 1, { qui: u.tech })
    assert.deepEqual([r.stock, r.quantite_rendable, 'ordre' in r], [2, 3, false])
    const m = r.mouvement
    assert.deepEqual([m.type, m.reference, m.retour_de, m.quantite, m.stock_avant, m.stock_apres, m.auteur, m.article_name, m.site_id, m.cout_fifo, m.prix_unitaire, m.num_bl],
      ['entree', 'RETOUR', sortie.id, 1, 1, 2, 'Jo Tech', 'Filtre', SITE, 12.5, null, null])
    // Dernier lot pris, premier rendu : comme si on n'avait pris que 3.
    assert.deepEqual(await lots(id), [[0, 10, true], [2, 12.5, false]])
    const fin = await rendre(sortie, 3, { qui: u.tech })
    assert.deepEqual([fin.stock, fin.quantite_rendable, fin.mouvement.cout_fifo], [5, 0, 32.5])
    assert.deepEqual(await lots(id), [[2, 10, false], [3, 12.5, false]])
    await refuse(rendre(sortie, 1, { qui: u.tech }), TROP_GRAND)
  })

  test('prix inconnu et part sans lot : rendus tels quels, aucun prix invente', async () => {
    const inconnu = await article([[1, 8], [2, null]])
    const s1 = await sortir(inconnu, 3)
    assert.equal(s1.cout_fifo, null)
    assert.equal((await rendre(s1, 2)).mouvement.cout_fifo, null)
    assert.deepEqual(await lots(inconnu), [[0, 8, true], [2, null, false]])
    await rendre(s1, 1)
    assert.deepEqual(await lots(inconnu), [[1, 8, false], [2, null, false]])

    const partiel = await article([[1, 8]], { sansLot: 2 })
    const s2 = await sortir(partiel, 3)
    assert.equal((await rendre(s2, 2)).mouvement.cout_fifo, 0)
    assert.deepEqual(await lots(partiel), [[0, 8, true]])
    assert.equal((await rendre(s2, 1)).mouvement.cout_fifo, 8)
    assert.deepEqual([await lots(partiel), await stock(partiel)], [[[1, 8, false]], 3])
  })

  test('retours en plusieurs fois : la somme des couts rendus est exactement celle de la sortie', async () => {
    const id = await article([[7, 0.333], [2, 1.115]])
    const s = await sortir(id, 9)
    let somme = 0
    for (const q of [0.5, 1.25, 3, 4.25]) somme += Math.round((await rendre(s, q)).mouvement.cout_fifo * 100)
    assert.equal(somme, Math.round(s.cout_fifo * 100))
    assert.deepEqual(await lots(id), [[7, 0.333, false], [2, 1.115, false]])
  })

  test('lot disparu ou deja plein : un lot neuf au meme prix et a la meme date', async () => {
    const id = await article([[2, 10]])
    const s = await sortir(id, 2)
    await base.sql('DELETE FROM public.lots_achat WHERE article_id = $1', [id])
    await rendre(s, 2)
    const [l] = await base.sql('SELECT qty_initiale, qty_restante, prix_unitaire, date_achat::text AS jour, num_bl, clos FROM public.lots_achat WHERE article_id = $1', [id])
    assert.deepEqual(l, { qty_initiale: 2, qty_restante: 2, prix_unitaire: 10, jour: '2026-01-01', num_bl: null, clos: false })
    const id2 = await article([[3, 5]])
    const s2 = await sortir(id2, 2)
    await base.sql('UPDATE public.lots_achat SET qty_restante = 2 WHERE article_id = $1', [id2])
    await rendre(s2, 2)
    assert.deepEqual(await lots(id2), [[3, 5, false], [1, 5, false]])
  })

  test('ancienne sortie sans lots notes : prix moyen de la sortie, prix inconnu, ou aucun lot', async () => {
    for (const [avant, prise, attendu] of [[[[1, 10], [1, 13]], 2, 11.5], [[[2, null]], 2, null]]) {
      const id = await article(avant)
      const s = await sortir(id, prise)
      await ancienne(s)
      await rendre(s, 1); await rendre(s, 1)
      const crees = (await lots(id)).slice(avant.length)
      assert.deepEqual([crees, await stock(id)], [[[1, attendu, false], [1, attendu, false]], 2])
    }
    const nu = await article([], { sansLot: 3 })
    const s = await sortir(nu, 2)
    await ancienne(s)
    assert.equal((await rendre(s, 2)).mouvement.cout_fifo, 0)
    assert.deepEqual([await lots(nu), await stock(nu)], [[], 3])
  })

  test('sortie pour un OR : quantite et cout de l\'OR baissent, la ligne part quand tout est rendu', async () => {
    const id = await article([[2, 10], [3, 13]])
    const o = await ordre([{ id, name: 'F', qte: 2, prix: 99 }, { id: 'AUTRE', name: 'A', qte: 1 }])
    const s = await sortir(id, 4, { p_destination: { type: 'or', id: o.id } })
    const ligne = x => x.pieces.filter(p => p.id === id).map(p => [p.qte, p.prix, p.sortie])
    assert.deepEqual(ligne(await relire(o.id)), [[4, 11.5, true]])
    const r = await rendre(s, 1)
    assert.deepEqual([ligne(r.ordre), r.ordre.version], [[[3, 11, true]], (await relire(o.id)).version])
    assert.equal(r.mouvement.destination_type, null)
    const fin = await rendre(s, 3)
    assert.deepEqual(fin.ordre.pieces.map(p => p.id), ['AUTRE'])
    assert.deepEqual([await lots(id), await stock(id)], [[[2, 10, false], [3, 13, false]], 5])

    // Prix inconnu sur ce qui reste, puis connu : jamais un prix trop bas.
    const id2 = await article([[1, 10], [2, null]])
    const o2 = await ordre()
    const s2 = await sortir(id2, 3, { p_destination: { type: 'or', id: o2.id } })
    assert.deepEqual((await rendre(s2, 1)).ordre.pieces.map(p => [p.qte, p.prix]), [[2, null]])
    assert.deepEqual((await rendre(s2, 1)).ordre.pieces.map(p => [p.qte, p.prix]), [[1, 10]])
  })

  test('fiche OR et piece ajoutee : apres chaque retour, le total de l\'OR egale sorties moins retours, au centime', async () => {
    const id = await article([[2, 3.33], [5, 10.01], [9, 0.07]])
    const o = await ordre([{ id, name: 'F', qte: 3, prix: 99 }])
    const { mouvement: fiche } = await appel(u.mag, 'sortir_piece_ordre', { p_ordre_id: o.id, p_article_id: id })
    const ajoutee = await sortir(id, 5.333, { p_destination: { type: 'or', id: o.id } })
    let total = Math.round((fiche.cout_fifo + ajoutee.cout_fifo) * 100)
    for (const [m, q] of [[fiche, 1], [ajoutee, 0.333], [ajoutee, 2.5], [fiche, 0.5], [fiche, 1.5], [ajoutee, 2.5]]) {
      const { mouvement, ordre: apres } = await rendre(m, q)
      total -= Math.round(mouvement.cout_fifo * 100)
      const v = valeurPieces(apres.pieces)
      assert.deepEqual([v.manquants, Math.round(v.total * 100)], [0, total])
    }
    assert.deepEqual([total, (await relire(o.id)).pieces, await lots(id)], [0, [], [[2, 3.33, false], [5, 10.01, false], [9, 0.07, false]]])
  })

  test('OR : seule la ligne de cette sortie change ; sorties d\'avant les destinations comprises', async () => {
    const id = await article([[10, 4]])
    const o = await ordre()
    const vers = { p_destination: { type: 'or', id: o.id } }
    const a = await sortir(id, 2, vers), b = await sortir(id, 2, vers)
    await rendre(a, 1)
    assert.deepEqual((await relire(o.id)).pieces.map(p => [p.mouvement_id, p.qte]), [[a.id, 1], [b.id, 2]])

    const o2 = await ordre([{ id, name: 'F', qte: 3, prix: 7 }])
    const { mouvement: vieux } = await appel(u.mag, 'sortir_piece_ordre', { p_ordre_id: o2.id, p_article_id: id })
    await ancienne(vieux)
    await base.sql(`UPDATE public.mouvements SET destination_type = NULL, destination_ordre_id = NULL, destination_libelle = NULL, destination_prevu = NULL WHERE id = $1`, [vieux.id])
    await base.sql(`UPDATE public.ordres_reparation SET pieces = jsonb_build_array(jsonb_build_object('id', $2::text, 'qte', 3, 'prix', 7, 'sortie', true)) WHERE id = $1`, [o2.id, id])
    assert.deepEqual((await rendre(vieux, 1)).ordre.pieces.map(p => [p.qte, p.prix]), [[2, 7]])
    await base.sql(`UPDATE public.ordres_reparation SET statut = 'termine' WHERE id = $1`, [o2.id])
    await refuse(rendre(vieux, 1), CLOS)
  })

  test('OR termine ou annule : refuse, rien ne change ; OR supprime : permis', async () => {
    const id = await article([[5, 4]])
    const o = await ordre()
    const s = await sortir(id, 2, { qui: u.tech, p_destination: { type: 'or', id: o.id } })
    for (const statut of ['termine', 'annule']) {
      await base.sql('UPDATE public.ordres_reparation SET statut = $1 WHERE id = $2', [statut, o.id])
      await refuse(rendre(s, 1), CLOS)
      await refuse(tabRendre(s, 1), CLOS)
    }
    assert.deepEqual([(await relire(o.id)).pieces[0].qte, await stock(id)], [2, 3])
    await base.sql('DELETE FROM public.ordres_reparation WHERE id = $1', [o.id])
    const r = await rendre(s, 2)
    assert.deepEqual([r.stock, 'ordre' in r], [5, false])
  })

  test('article retire du stock : retour permis, et compte dans la limite de l\'ancien retour sans lien', async () => {
    const id = await article([[4, 6]])
    const o = await ordre()
    const s = await sortir(id, 2, { p_destination: { type: 'or', id: o.id } })
    await base.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, stock, actif) VALUES ($1, $2, 'F', 0, false)`, [SITE, id])
    await refuse(sortir(id, 1), ['WMS11', 'ARTICLE_RETIRE'])
    assert.equal((await rendre(s, 2)).stock, 4)
    await refuse(appel(u.mag, 'appliquer_mouvement', { p_site: SITE, p_article_id: id, p_article_name: 'F', p_type: 'entree', p_quantite: 1, p_reference: o.numero }),
      ['WMS11', 'ARTICLE_RETIRE'])
  })

  test('un retour n\'est pas un achat : ni lot en plus, ni BL ; la reference RETOUR est reservee', async () => {
    const id = await article([[5, 4]])
    const s = await sortir(id, 2)
    const avant = await appel(u.mag, 'chercher_doublons_bl', { p_site: SITE, p_num_bl: 'RETOUR', p_articles: [{ article_id: id, quantite: 1 }] })
    await rendre(s, 1)
    assert.equal((await lots(id)).length, 1)
    assert.deepEqual(await appel(u.mag, 'chercher_doublons_bl', { p_site: SITE, p_num_bl: 'RETOUR', p_articles: [{ article_id: id, quantite: 1 }] }), avant)
    for (const p_reference of ['RETOUR', ' retour ']) await refuse(appel(u.mag, 'appliquer_mouvement',
      { p_site: SITE, p_article_id: id, p_article_name: 'F', p_type: 'entree', p_quantite: 1, p_reference }), [INVALIDE, 'PARAMETRE_INVALIDE'])
    await sortir(id, 1, { p_reference: 'RETOUR' })   // une sortie n'est jamais prise pour un retour
  })

  test('supprimer une sortie rendue ou un retour : refuse, meme pour un admin ; une sortie non rendue se supprime', async () => {
    const id = await article([[5, 4]])
    const s = await sortir(id, 2), libre = await sortir(id, 1)
    const { mouvement: r } = await rendre(s, 1)
    const supprimer = (qui, m) => base.commeUtilisateur(qui, c => c.query('DELETE FROM public.mouvements WHERE id = $1', [m.id]))
    for (const m of [s, r]) await refuse(supprimer(u.admin, m), RENDU)
    assert.equal((await supprimer(u.admin, libre)).rowCount, 1)
    await refuse(rendre(libre, 1), INTROUVABLE)
    assert.equal(await stock(id), 3)
  })

  test('droits : un technicien et la tablette rendent leurs seules sorties, sur 31 jours ; le magasin toutes celles du site', async () => {
    const id = await article([[60, 1]])
    const mienne = await sortir(id, 5, { qui: u.tech }), autre = await sortir(id, 5, { qui: u.tech2 }), duMag = await sortir(id, 5)
    await rendre(mienne, 1, { qui: u.tech }); await tabRendre(mienne, 1)
    for (const m of [autre, duMag]) {
      await refuse(rendre(m, 1, { qui: u.tech }), INTROUVABLE)
      await refuse(tabRendre(m, 1), INTROUVABLE)
    }
    await vieillir(mienne, 32)
    await refuse(rendre(mienne, 1, { qui: u.tech }), TROP_ANCIEN)
    await refuse(tabRendre(mienne, 1), TROP_ANCIEN)
    for (const qui of [u.mag, u.magPrep, u.admin]) await rendre(mienne, 1, { qui })
    await vieillir(autre, 30)
    await rendre(autre, 1, { qui: u.tech2 })
    await refuse(rendre(autre, 1, { qui: u.magStmf }), INTROUVABLE)
    const loin = await article([[2, 1]], { site: 'stmf' })
    const sLoin = await sortir(loin, 1, { qui: u.magStmf, site: 'stmf' })
    await refuse(rendre(sLoin, 1), INTROUVABLE)
    await rendre(sLoin, 1, { qui: u.admin })
    await refuse(rendre(duMag, 1, { qui: u.lecteur }), ['42501', 'ROLE_INTERDIT'])
    await refuse(rendre(duMag, 1, { qui: u.tablette }), ['42501', 'ROLE_INTERDIT'])
    await refuse(appel(u.mag, 'tablette_rendre_piece', { p_jeton: jeton, p_mouvement_id: duMag.id, p_quantite: 1, p_cle: randomUUID() }), ['42501', 'ROLE_INTERDIT'])
    await assert.rejects(base.commeAnonyme(c => rpc(c, 'rendre_piece', { p_mouvement_id: duMag.id, p_quantite: 1, p_cle: randomUUID() })), e => e.code === '42501')
    // Sur la tablette, un magasinier ne rend lui aussi que ses sorties.
    jeton = await ouvrir(u.mag)
    await tabRendre(duMag, 1)
    await refuse(tabRendre(autre, 1), INTROUVABLE)
    jeton = await ouvrir(u.tech)
  })

  test('homonymes : l\'identifiant fait foi ; une ancienne sortie a nom double ne se rend qu\'au magasin', async () => {
    const id = await article([[20, 1]])
    const s = await sortir(id, 3, { qui: u.jumeau }), vieille = await sortir(id, 3, { qui: u.tech })
    await rendre(s, 1, { qui: u.jumeau })
    await refuse(rendre(s, 1, { qui: u.jumelle }), INTROUVABLE)
    await ancienne(s); await ancienne(vieille)
    await refuse(rendre(s, 1, { qui: u.jumeau }), INTROUVABLE)
    await rendre(s, 1)
    await rendre(vieille, 1, { qui: u.tech })
  })

  test('quantites et mouvements impossibles : refus, rien n\'est ecrit', async () => {
    const id = await article([[5, 1]])
    const s = await sortir(id, 2)
    for (const q of [0, -1, null, 1.0001, 'NaN']) await refuse(rendre(s, q), [INVALIDE, 'PARAMETRE_INVALIDE'])
    await refuse(rendre(s, 1, { cle: null }), [INVALIDE, 'PARAMETRE_INVALIDE'])
    await refuse(rendre(s, 2.001), TROP_GRAND)
    await refuse(rendre(999999, 1), INTROUVABLE)
    const { mouvement: r } = await rendre(s, 1)
    await refuse(rendre(r, 1), INTROUVABLE)   // on ne rend pas un retour
    await appel(u.mag, 'corriger_stock', { p_site: SITE, p_article_id: id, p_nouveau_stock: 1 })
    const [inventaire] = await base.sql(`SELECT id::int FROM public.mouvements WHERE article_id = $1 AND reference = 'INVENTAIRE'`, [id])
    await refuse(rendre(inventaire, 1), INTROUVABLE)
    assert.equal(await stock(id), 1)
  })

  test('cle rejouee : meme resultat, meme apres cloture ou session finie ; autre usage de la cle refuse', async () => {
    const id = await article([[9, 2]])
    const o = await ordre()
    const s = await sortir(id, 4, { qui: u.tech, p_destination: { type: 'or', id: o.id } })
    const [c1, c2] = [randomUUID(), randomUUID()]
    const r1 = await rendre(s, 1, { qui: u.tech, cle: c1 }), r2 = await tabRendre(s, 1, { cle: c2 })
    const [j] = await base.sql('SELECT operation, personne, objet FROM public.wms_journal_tablette WHERE cle = $1', [c2])
    assert.deepEqual(j, { operation: 'tablette_rendre_piece', personne: 'Jo Tech', objet: { mouvements: [r2.mouvement.id], sortie: s.id } })
    await base.sql(`UPDATE public.ordres_reparation SET statut = 'termine' WHERE id = $1`, [o.id])
    assert.deepEqual(await rendre(s, 1, { qui: u.tech, cle: c1 }), r1)
    assert.deepEqual(await tabRendre(s, 1, { cle: c2, j: 'faux' }), r2)
    await refuse(rendre(s, 2, { qui: u.tech, cle: c1 }), ['WMS06', 'CLE_REUTILISEE'])
    await refuse(tabRendre(s, 1, { j: 'faux' }), ['WMS07', 'SESSION_INVALIDE'])
    assert.equal(await stock(id), 7)
  })

  test('simultane : jamais plus que la sortie, OR et lots justes ; retours et sorties croises sans interblocage', async () => {
    const id = await article([[4, 3], [4, 5]])
    const o = await ordre()
    const s = await sortir(id, 6, { p_destination: { type: 'or', id: o.id } })
    const issues = await Promise.allSettled(Array.from({ length: 10 }, () => rendre(s, 1)))
    assert.equal(issues.filter(i => i.status === 'fulfilled').length, 6)
    for (const i of issues.filter(x => x.status === 'rejected')) assert.equal(i.reason.hint, 'RETOUR_TROP_GRAND')
    assert.deepEqual([await stock(id), await lots(id), (await relire(o.id)).pieces], [8, [[4, 3, false], [4, 5, false]], []])

    const vers = { p_destination: { type: 'or', id: o.id } }
    const s2 = await sortir(id, 4, vers)
    await Promise.all(Array.from({ length: 4 }, () => [rendre(s2, 1), sortir(id, 1, vers)]).flat())
    assert.equal(await stock(id), 4)
    assert.equal((await relire(o.id)).pieces.reduce((t, p) => t + p.qte, 0), 4)
    assert.equal((await lots(id)).reduce((t, l) => t + l[0], 0), 4)
  })

  test('premieres sorties simultanees d\'un article sans ligne de stock : les lots notes sont justes', async () => {
    const id = `REND-NEUF`
    await base.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, stock) VALUES ($1, $2, 'F', 10)`, [SITE, id])
    await base.sql(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id, clos) VALUES ($1, 'F', '2026-01-01', 10, 10, 2, $2, false)`, [id, SITE])
    const sorties = await Promise.all(Array.from({ length: 6 }, () => sortir(id, 1)))
    assert.deepEqual(sorties.map(s => s.lots_pris.map(l => [l.qte, l.prix])), Array(6).fill([[1, 2]]))
    await Promise.all(sorties.map(s => rendre(s, 1)))
    assert.deepEqual([await stock(id), await lots(id)], [10, [[10, 2, false]]])
  })

  test('suppression et retour simultanes : l\'un des deux est refuse', async () => {
    for (let i = 0; i < 6; i++) {
      const id = await article([[2, 1]])
      const s = await sortir(id, 1)
      const [retour, suppression] = await Promise.allSettled([rendre(s, 1), base.commeUtilisateur(u.admin, c => c.query('DELETE FROM public.mouvements WHERE id = $1', [s.id]))])
      const hint = [retour, suppression].map(x => (x.status === 'fulfilled' ? 'ok' : x.reason.hint))
      assert.ok(['ok,MOUVEMENT_RENDU', 'SORTIE_INTROUVABLE,ok'].includes(hint.join()), hint.join())
      assert.equal(await stock(id), hint[0] === 'ok' ? 2 : 1)
    }
  })

  test('listes : format, tri, exclusions et droits', async () => {
    await base.sql(`UPDATE public.mouvements SET created_at = now() - interval '40 days' WHERE type = 'sortie'`)
    const id = await article([[50, 1]])
    const o = await ordre(), clos = await ordre()
    const s1 = await sortir(id, 3, { qui: u.tech, p_destination: { type: 'or', id: o.id } })
    const s2 = await sortir(id, 2, { p_destination: { type: 'chantier', nom: 'Gare' } })
    const rendue = await sortir(id, 1, { qui: u.tech })
    await rendre(rendue, 1)
    await sortir(id, 1, { qui: u.tech, p_destination: { type: 'or', id: clos.id } })
    await base.sql(`UPDATE public.ordres_reparation SET statut = 'termine' WHERE id = $1`, [clos.id])
    await rendre(s1, 0.5)
    const lister = (qui, p_site = SITE) => appel(qui, 'lister_sorties_rendables', { p_site })
    const mag = (await lister(u.mag)).filter(l => l.article_id === id)
    assert.deepEqual(mag.map(l => ({ ...l, date: typeof l.date })), [
      { mouvement_id: s2.id, date: 'string', article_id: id, article_nom: 'Filtre', quantite_sortie: 2, quantite_rendable: 2, destination: 'Gare', nom: 'Jo Magasin' },
      { mouvement_id: s1.id, date: 'string', article_id: id, article_nom: 'Filtre', quantite_sortie: 3, quantite_rendable: 2.5, destination: o.numero, nom: 'Jo Tech' }])
    const deTech = await lister(u.tech)
    assert.deepEqual(deTech.map(l => l.mouvement_id), [s1.id], 'ni les sorties des autres, ni au-dela de 31 jours')
    assert.deepEqual(await appel(u.tablette, 'tablette_lister_sorties_rendables', { p_jeton: jeton }), deTech)
    assert.deepEqual(await lister(u.magStmf, 'stmf'), [])
    await refuse(lister(u.mag, 'stmf'), ['42501', 'SITE_INTERDIT'])
    await refuse(lister(u.lecteur), ['42501', 'ROLE_INTERDIT'])
    await refuse(appel(u.tablette, 'tablette_lister_sorties_rendables', { p_jeton: 'faux' }), ['WMS07', 'SESSION_INVALIDE'])
    const beaucoup = await article([], { sansLot: 200 })
    await appel(u.mag, 'appliquer_mouvements', { p_site: SITE, p_type: 'sortie', p_lignes: Array.from({ length: 105 }, () => ({ article_id: beaucoup, quantite: 1 })) })
    assert.equal((await lister(u.mag)).length, 100)
  })

  test('statistiques : un retour se deduit de sa sortie ; une sortie toute rendue disparait', async () => {
    const id = await article([[2, 10], [8, 20]], { site: 'stmf' })
    const o = await ordre([], 'stmf')
    const opts = { qui: u.magStmf, site: 'stmf' }
    const s = await sortir(id, 4, { ...opts, p_destination: { type: 'or', id: o.id } })
    const annulee = await sortir(id, 1, opts)
    await rendre(s, 1, { qui: u.magStmf }); await rendre(annulee, 1, { qui: u.magStmf })
    assert.deepEqual(await stats(), {
      produits: [[id, 3, 40, 1]], consommateurs: [['Pelle 9', 3, 40]], mensuel: [[3, 40]], sites: [['stmf', 3, 40]], kpi: [[3, 40, id, 3]],
    })
  })

  test('retour arriere exact et rejouable, donnees gardees, puis re-application', async () => {
    const [migration, retour] = [await lire(`supabase/migrations/${NOM}.sql`), await lire(`supabase/rollback/${NOM}.down.sql`)]
    const etat = b => b.sql(`SELECT p.oid::regprocedure::text AS f, md5(p.prosrc) AS h, p.prosecdef, p.proacl::text AS acl, p.proconfig::text AS conf, p.provolatile::text AS v
                               FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace ORDER BY 1`)
    const temoin = await demarrerBase({ migration: false })
    let attendu
    try {
      await assert.rejects(temoin.sql(migration), e => e.code === 'WMS09')
      await temoin.sql('ROLLBACK').catch(() => {})
      await temoin.sql(await lire('STATS_SETUP.sql'))
      await temoin.appliquerMigrations()
      await temoin.sql(await lire('supabase/rollback/20261230200000_roles_responsables.down.sql'))
      await temoin.sql(await lire('supabase/rollback/20261227210000_couts_chantiers.down.sql'))   // le plus recent d'abord
      const avec = await etat(temoin)
      await temoin.sql(retour)
      attendu = await etat(temoin)
      const noms = new Set(attendu.map(f => f.f))
      assert.deepEqual(avec.map(f => f.f).filter(f => !noms.has(f) && !f.startsWith('wms_')).sort(),
        ['lister_sorties_rendables(text)', 'rendre_piece(bigint,numeric,uuid)', 'tablette_lister_sorties_rendables(text)', 'tablette_rendre_piece(text,bigint,numeric,uuid)'])
    } finally { await temoin.arreter() }
    const sans = await demarrerBase({ migration: false, sauf: [`${NOM}.sql`, '20261227210000_couts_chantiers.sql', '20261230200000_roles_responsables.sql'] })
    try {
      await sans.sql(await lire('STATS_SETUP.sql'))
      await sans.appliquerMigrations()
      assert.deepEqual(attendu, await etat(sans), 'fonctions et droits d\'avant')
    } finally { await sans.arreter() }

    const id = await article([[5, 1]])
    const s = await sortir(id, 2)
    const { mouvement: r } = await rendre(s, 1)
    await base.sql(retour); await base.sql(retour)
    assert.equal((await base.sql('SELECT retour_de::int FROM public.mouvements WHERE id = $1', [r.id]))[0].retour_de, s.id)
    const pendant = await sortir(id, 1)
    await base.sql(migration); await base.sql(migration)
    await refuse(rendre(s, 2), TROP_GRAND)
    await rendre(s, 1)
    await rendre(pendant, 1)   // sortie faite pendant le retour arriere : regle des anciennes sorties
    assert.equal(await stock(id), 5)
  })
})
