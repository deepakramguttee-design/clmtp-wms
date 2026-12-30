// Migration 20261227190000 : chaque sortie dit pour quoi la piece est prise (OR, chantier, autre).
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { demarrerBase } from './harness.mjs'
import { arrondiCentimes, valeurPieces } from '../../src/valeurStock.js'   // le calcul de l'ecran

const SITE = 'claisse_rail'
const CODE = '4826'
const INVALIDE = '22023'

async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(
    `SELECT to_jsonb(r) AS r FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')}) r`, valeurs)
  return rows[0].r
}
const refuse = (promesse, code, hint) => assert.rejects(promesse, e => {
  assert.deepEqual([e.code, e.hint], [code, hint], e.message)
  return true
})

describe('36 — destination des sorties', { timeout: 240_000 }, () => {
  let base, jeton, n = 0
  const u = {}
  const appel = (qui, nom, args) => base.commeUtilisateur(qui, c => rpc(c, nom, args))
  const article = async (stock = 20) => {
    const id = `DEST-${++n}`
    await base.sql('INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ($1, $2, $3)', [id, SITE, stock])
    return id
  }
  const stock = async id => (await base.sql('SELECT stock FROM public.stock_overrides WHERE article_id = $1', [id]))[0].stock
  const ordre = (pieces = [], site = SITE) => appel(u.admin, 'creer_ordre_reparation', { p_site: site, p_donnees: { machine: 'Pelle 9', pieces } })
  const relire = async id => (await base.sql('SELECT * FROM public.ordres_reparation WHERE id = $1', [id]))[0]
  const chantier = async (nom, { site = SITE, statut = 'en_cours' } = {}) => (await base.sql(
    `INSERT INTO public.chantiers (nom, code, client, budget, statut, site_id) VALUES ($1, $4, 'SECRET', 9999, $2, $3) RETURNING id`, [nom, statut, site, `C${++n}`]))[0].id
  const sortir = (id, quantite, p_destination, reste = {}, qui = u.mag) => appel(qui, 'appliquer_mouvement',
    { p_site: SITE, p_article_id: id, p_article_name: 'Filtre', p_type: 'sortie', p_quantite: quantite, ...(p_destination === undefined ? {} : { p_destination }), ...reste })
  const tablette = (id, reste = {}) => appel(u.tablette, 'tablette_sortir',
    { p_jeton: jeton, p_cle: randomUUID(), p_lignes: [{ article_id: id, article_name: 'Filtre', quantite: 1 }], ...reste })
  const resume = o => o.pieces.map(p => [p.id, p.qte, p.sortie === true])

  before(async () => {
    base = await demarrerBase({ migration: false })
    // Table deja remplie avant la migration, comme en production : aucune ligne ne change.
    await base.sql(`INSERT INTO public.chantiers (nom, code, client, budget, statut, site_id) VALUES
      ('Ancien', 'A1', 'SNCF', 1200.5, 'en_cours', $1), ('Ancien fini', 'A2', NULL, NULL, 'termine', $1), ('Ancien stmf', 'A3', NULL, NULL, 'planifie', 'stmf')`, [SITE])
    const avant = await base.sql('SELECT to_jsonb(c) AS c FROM public.chantiers c ORDER BY id')
    await base.appliquerMigrations()
    await base.appliquerMigrations()   // rejouable
    assert.deepEqual(await base.sql('SELECT to_jsonb(c) AS c FROM public.chantiers c ORDER BY id'), avant)
    u.admin = await base.creerUtilisateur({ role: 'admin', site: SITE })
    u.mag = await base.creerUtilisateur({ role: 'magasinier', site: SITE })
    u.tech = await base.creerUtilisateur({ role: 'technicien', site: SITE })
    u.lecteur = await base.creerUtilisateur({ role: 'lecteur', site: SITE })
    u.tablette = await base.creerUtilisateur({ role: 'lecteur', site: SITE })
    await appel(u.admin, 'definir_tablette', { p_compte_id: u.tablette.id, p_active: true })
    await appel(u.admin, 'definir_code_atelier', { p_personne_id: u.tech.id, p_code: CODE })
    jeton = (await appel(u.tablette, 'ouvrir_session_tablette', { p_personne_id: u.tech.id, p_code: CODE })).jeton
  })
  after(() => base?.arreter())

  test('une seule signature par fonction, anciens appels sans destination acceptes', async () => {
    assert.deepEqual(await base.sql(`SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace GROUP BY proname HAVING count(*) > 1`), [])
    const id = await article()
    const { mouvement } = await sortir(id, 1)
    assert.deepEqual([mouvement.destination_type, mouvement.destination_libelle], [null, null])
    const r = await appel(u.mag, 'appliquer_mouvements', { p_site: SITE, p_type: 'sortie', p_lignes: [{ article_id: id, quantite: 2 }] })
    assert.equal(r.mouvements[0].destination_type, null)
    assert.equal(await stock(id), 17)
  })

  test('chantier : libelle fige apres suppression, nom libre accepte, autre site refuse', async () => {
    const id = await article()
    const c = await chantier('Gare de Laval')
    const { mouvement: m } = await sortir(id, 1, { type: 'chantier', id: c, texte: 'quai 2' })
    await base.sql('DELETE FROM public.chantiers WHERE id = $1', [c])
    const [lu] = await base.sql('SELECT * FROM public.mouvements WHERE id = $1', [m.id])
    assert.deepEqual([lu.destination_type, lu.destination_chantier_id, lu.destination_libelle, lu.destination_texte], ['chantier', c, 'Gare de Laval', 'quai 2'])
    const { mouvement: libre } = await sortir(id, 1, { type: 'chantier', nom: '  Pont neuf ' })
    assert.deepEqual([libre.destination_chantier_id, libre.destination_libelle], [null, 'Pont neuf'])
    await refuse(sortir(id, 1, { type: 'chantier', id: await chantier('Ailleurs', { site: 'stmf' }) }), 'WMS03', 'CHANTIER_INTROUVABLE')
    await refuse(sortir(id, 1, { type: 'chantier', id: randomUUID() }), 'WMS03', 'CHANTIER_INTROUVABLE')
    for (const faux of [999999, '999999', 'abc', '', c.slice(1), `${c}0`, `{${c}}`, [c]]) {
      await refuse(sortir(id, 1, { type: 'chantier', id: faux }), INVALIDE, 'PARAMETRE_INVALIDE')
    }
    await assert.rejects(sortir(id, 1, { type: 'chantier', id: 'abc' }), /Identifiant de chantier invalide : abc/)
    await refuse(sortir(id, 1, { type: 'or', id: c }), INVALIDE, 'PARAMETRE_INVALIDE')
    await refuse(sortir(id, 1, { type: 'chantier', nom: ' ' }), INVALIDE, 'DESTINATION_TEXTE_REQUIS')
    assert.equal(await stock(id), 18)
  })

  test('chantier termine ou annule : refuse pour une nouvelle sortie, tablette comprise ; une cle rejouee rend l\'ancien resultat', async () => {
    const id = await article()
    const [ancien] = await base.sql(`SELECT id FROM public.chantiers WHERE nom = 'Ancien'`)
    const cle = { p_cle: randomUUID() }
    const d = { type: 'chantier', id: ancien.id }
    const premier = await sortir(id, 1, d, cle)
    for (const statut of ['termine', 'annule']) {
      await base.sql('UPDATE public.chantiers SET statut = $1 WHERE id = $2', [statut, ancien.id])
      await refuse(sortir(id, 1, d), 'WMS05', 'CHANTIER_CLOS')
      await refuse(tablette(id, { p_destination: d }), 'WMS05', 'CHANTIER_CLOS')
      assert.deepEqual(await sortir(id, 1, d, cle), premier)
    }
    for (const statut of ['planifie', 'suspendu']) await sortir(id, 1, { type: 'chantier', id: await chantier(statut, { statut }) })
    assert.equal(await stock(id), 17)
  })

  test('autre : texte obligatoire ; formes invalides et entrees refusees', async () => {
    const id = await article()
    assert.equal((await sortir(id, 1, { type: 'autre', texte: ' Atelier ' })).mouvement.destination_libelle, 'Atelier')
    for (const d of [{ type: 'autre' }, { type: 'autre', texte: ' \n' }]) await refuse(sortir(id, 1, d), INVALIDE, 'DESTINATION_TEXTE_REQUIS')
    for (const d of [{}, { type: 'x' }, [], '"or"', { type: 'or' }, { type: 'or', id: 'abc' }, { type: 'or', id: 1.5 }, { type: 'or', id: '99999999999999999999' },
      { type: 'autre', texte: 5 }, { type: 'autre', texte: 'a', id: 1 }, { type: 'autre', texte: 'a', budget: 1 }, { type: 'autre', texte: 'a'.repeat(501) }]) {
      await refuse(sortir(id, 1, d), INVALIDE, 'PARAMETRE_INVALIDE')
    }
    await refuse(sortir(id, 1, { type: 'autre', texte: 'a' }, { p_type: 'entree' }), INVALIDE, 'PARAMETRE_INVALIDE')
    await refuse(appel(u.mag, 'appliquer_mouvements', { p_site: SITE, p_type: 'sortie', p_lignes: [{ article_id: id, quantite: 1, destination: {} }] }), INVALIDE, 'PARAMETRE_INVALIDE')
    assert.equal(await stock(id), 19)
  })

  test('OR : piece ajoutee et sortie une seule fois, cle rejouee comprise', async () => {
    const id = await article()
    const o = await ordre()
    const cle = { p_cle: randomUUID() }
    const d = { type: 'or', id: o.id }
    const premier = await sortir(id, 2, d, cle)
    assert.deepEqual(await sortir(id, 2, d, cle), premier)
    await refuse(sortir(id, 2, { type: 'autre', texte: 'x' }, cle), 'WMS06', 'CLE_REUTILISEE')
    assert.deepEqual(resume(await relire(o.id)), [[id, 2, true]])
    const m = premier.mouvement
    assert.deepEqual([m.destination_type, m.destination_ordre_id, m.destination_libelle, m.reference], ['or', o.id, o.numero, o.numero])
    assert.equal(await stock(id), 18)
    await refuse(appel(u.mag, 'sortir_piece_ordre', { p_ordre_id: o.id, p_article_id: id }), 'WMS04', 'PIECE_DEJA_SORTIE')
  })

  test('OR : la piece prevue est consommee d\'abord, jamais comptee deux fois', async () => {
    for (const [prevues, prise, attendu] of [
      [[2], 2, [[2, true]]],
      [[5], 2, [[2, true], [3, false]]],
      [[2], 5, [[5, true]]],
      [[2, 4], 3, [[3, true], [3, false]]],
    ]) {
      const id = await article()
      const o = await ordre([{ id: 'AUTRE', name: 'a', qte: 1 }, ...prevues.map(qte => ({ id, name: 'Prevu', qte }))])
      await sortir(id, prise, { type: 'or', id: o.id })
      assert.deepEqual(resume(await relire(o.id)), [['AUTRE', 1, false], ...attendu.map(([q, s]) => [id, q, s])], JSON.stringify([prevues, prise]))
      assert.equal(await stock(id), 20 - prise)
    }
  })

  const lot = (id, quantite, prix, date = '2026-01-01') => base.sql(
    `INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id) VALUES ($1, 'F', $2, $3, $3, $4, $5)`, [id, date, quantite, prix, SITE])
  const prixDe = o => o.pieces.map(p => [p.qte, p.prix, p.sortie === true])

  test('OR : prix = cout reel de la sortie ; le total de l\'OR egale celui des mouvements au centime', async () => {
    const id = await article()
    await lot(id, 2, 3.33); await lot(id, 5, 10.01, '2026-02-01'); await lot(id, 5, 0.07, '2026-03-01')
    const o = await ordre([{ id, name: 'F', qte: 4, prix: 99 }])
    const couts = []
    for (const q of [3, 1, 3.5, 0.333, 3]) couts.push((await sortir(id, q, { type: 'or', id: o.id })).mouvement.cout_fifo)
    const apres = await relire(o.id)
    assert.deepEqual(couts.slice(0, 2), [16.67, 10.01])
    assert.equal(valeurPieces(apres.pieces).manquants, 0)
    assert.deepEqual(apres.pieces.map(p => arrondiCentimes(p.qte * p.prix)).sort(), [...couts].sort())
    assert.equal(valeurPieces(apres.pieces).total, arrondiCentimes(couts.reduce((a, b) => a + b, 0)))
  })

  test('OR : lot sans prix, prix inconnu (null) meme si un prix etait prevu ; sans lot, prix inscrit, sinon catalogue, sinon inconnu', async () => {
    const id = await article()
    await lot(id, 5, null)
    const o = await ordre([{ id, name: 'F', qte: 3, prix: 8 }])
    await sortir(id, 1, { type: 'or', id: o.id })
    assert.deepEqual(prixDe(await relire(o.id)), [[1, null, true], [2, 8, false]])
    const [prevu, catalogue, inconnu] = [await article(), await article(), await article()]
    await base.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, prix_ht) VALUES ($1, $2, 'F', 4.5), ($1, $3, 'F', 0)`, [SITE, catalogue, inconnu])
    const o2 = await ordre([{ id: prevu, name: 'F', qte: 1, prix: 7 }])
    for (const a of [prevu, catalogue, inconnu]) await sortir(a, 1, { type: 'or', id: o2.id })
    assert.deepEqual(prixDe(await relire(o2.id)), [[1, 7, true], [1, 4.5, true], [1, null, true]])
  })

  test('fiche OR : meme regle de prix que la piece ajoutee, mouvement_id et prix_prevu gardes', async () => {
    const fiche = async (lots, qte, prix) => {
      const id = await article()
      for (const [i, [q, p]] of lots.entries()) await lot(id, q, p, `2026-01-0${i + 1}`)
      const o = await ordre([{ id, name: 'F', qte, prix }])
      const { mouvement, ordre: rendu } = await appel(u.mag, 'sortir_piece_ordre', { p_ordre_id: o.id, p_article_id: id })
      const [p] = rendu.pieces
      assert.deepEqual([p.qte, p.sortie, p.mouvement_id, p.prix_prevu], [qte, true, mouvement.id, prix])
      return { p, mouvement, o }
    }
    const reel = await fiche([[2, 3.33], [5, 10.01]], 3, 99)
    assert.equal(reel.mouvement.cout_fifo, 16.67)
    assert.equal(valeurPieces([reel.p]).total, 16.67)
    assert.equal((await fiche([[1, 5], [5, null]], 2, 8)).p.prix, null)   // un lot sans prix
    assert.equal((await fiche([[1, 5]], 2, 8)).p.prix, null)              // lots insuffisants
    assert.equal((await fiche([[2, 5]], 2, 8)).p.prix, 5)                 // lots justes suffisants
    assert.equal((await fiche([], 2, 8)).p.prix, 8)                       // aucun lot : prix inscrit
    assert.equal((await fiche([[2, 0]], 2, 8)).p.prix, 0)                 // lot a 0 : vrai prix
    await base.commeUtilisateur(u.admin, c => c.query('DELETE FROM public.mouvements WHERE id = $1', [reel.mouvement.id]))
    assert.deepEqual(prixDe(await relire(reel.o.id)), [[3, 99, false]])
  })

  test('piece ajoutee : lots insuffisants, prix inconnu ; par lignes, chaque ligne compte les lots restants', async () => {
    const id = await article()
    await lot(id, 3, 5)
    const o = await ordre()
    await appel(u.mag, 'appliquer_mouvements', { p_site: SITE, p_type: 'sortie', p_destination: { type: 'or', id: o.id },
      p_lignes: [2, 2, 1].map(quantite => ({ article_id: id, quantite })) })
    assert.deepEqual(prixDe(await relire(o.id)), [[2, 5, true], [2, null, true], [1, null, true]])
  })

  test('OR : supprimer un mouvement retire SA ligne et rend le prix prevu', async () => {
    const id = await article()
    await lot(id, 1, 5); await lot(id, 1, 50, '2026-02-01')
    const o = await ordre([{ id, name: 'F', qte: 1, prix: 9 }])
    const { mouvement: premier } = await sortir(id, 1, { type: 'or', id: o.id })
    await sortir(id, 1, { type: 'or', id: o.id })
    await base.commeUtilisateur(u.admin, c => c.query('DELETE FROM public.mouvements WHERE id = $1', [premier.id]))
    assert.deepEqual(prixDe(await relire(o.id)), [[1, 9, false], [1, 50, true]])
  })

  test('OR : autre site, termine, annule ou stock insuffisant : rien n\'est ecrit', async () => {
    const id = await article(3)
    const o = await ordre()
    const ailleurs = await ordre([], 'stmf')
    for (const qui of [u.mag, u.admin]) await refuse(sortir(id, 1, { type: 'or', id: ailleurs.id }, {}, qui), 'WMS03', 'ORDRE_INTROUVABLE')
    await refuse(sortir(id, 4, { type: 'or', id: o.id }), 'WMS01', 'STOCK_INSUFFISANT')
    for (const statut of ['termine', 'annule']) {
      await base.sql('UPDATE public.ordres_reparation SET statut = $1 WHERE id = $2', [statut, o.id])
      await refuse(sortir(id, 1, { type: 'or', id: o.id }), 'WMS05', 'ORDRE_CLOS')
    }
    assert.deepEqual([(await relire(o.id)).pieces, await stock(id)], [[], 3])
  })

  test('OR : dix sorties simultanees, dix pieces sorties', async () => {
    const id = await article()
    const o = await ordre([{ id, name: 'F', qte: 4 }])
    await Promise.all(Array.from({ length: 10 }, () => sortir(id, 1, { type: 'or', id: o.id })))
    assert.deepEqual(resume(await relire(o.id)), Array(10).fill([id, 1, true]))
    assert.equal(await stock(id), 10)
  })

  test('supprimer le mouvement remet l\'OR en ordre, sans rendre le stock', async () => {
    const id = await article()
    const o = await ordre([{ id, name: 'F', qte: 2 }])
    const { mouvement: prevue } = await appel(u.mag, 'sortir_piece_ordre', { p_ordre_id: o.id, p_article_id: id })
    const { mouvement: ajoutee } = await sortir(id, 3, { type: 'or', id: o.id })
    const supprimer = (qui, m) => base.commeUtilisateur(qui, c => c.query('DELETE FROM public.mouvements WHERE id = $1', [m]))
    await assert.rejects(supprimer(u.mag, ajoutee.id), e => e.code === '42501')
    await supprimer(u.admin, ajoutee.id)
    assert.deepEqual(resume(await relire(o.id)), [[id, 2, true]])
    await supprimer(u.admin, prevue.id)
    assert.deepEqual(resume(await relire(o.id)), [[id, 2, false]])
    assert.equal(await stock(id), 15)
  })

  test('tablette : destination obligatoire, renvoi identique, fiche OR automatique', async () => {
    const id = await article()
    await refuse(tablette(id), INVALIDE, 'DESTINATION_REQUISE')
    await refuse(tablette(id, { p_destination: null }), INVALIDE, 'DESTINATION_REQUISE')
    const o = await ordre([{ id, name: 'F', qte: 1 }])
    const args = { p_cle: randomUUID(), p_destination: { type: 'or', id: o.id } }
    const r = await tablette(id, args)
    assert.deepEqual(await tablette(id, args), r)
    assert.deepEqual(resume(await relire(o.id)), [[id, 1, true]])
    const o2 = await ordre([{ id, name: 'F', qte: 2 }])
    const { mouvement: m } = await appel(u.tablette, 'tablette_sortir_piece', { p_jeton: jeton, p_ordre_id: o2.id, p_article_id: id, p_cle: randomUUID() })
    assert.deepEqual([m.destination_type, m.destination_ordre_id, m.destination_libelle], ['or', o2.id, o2.numero])
    assert.equal(await stock(id), 17)
  })

  test('listes : OR ouverts et chantiers en cours du site, sans budget ni client', async () => {
    const ouvert = await ordre(); const clos = await ordre(); const loin = await ordre([], 'stmf')
    await base.sql(`UPDATE public.ordres_reparation SET statut = 'termine' WHERE id = $1`, [clos.id])
    await base.sql('DELETE FROM public.chantiers')
    const c = await chantier('Visible'); await chantier('Fini', { statut: 'termine' }); await chantier('Loin', { site: 'stmf' })
    const compte = await appel(u.mag, 'lister_destinations', { p_site: SITE })
    assert.deepEqual(compte.ordres.find(x => x.id === ouvert.id), { id: ouvert.id, libelle: ouvert.numero, engin: 'Pelle 9' })
    assert.ok(!compte.ordres.some(x => [clos.id, loin.id].includes(x.id)))
    assert.deepEqual(compte.chantiers, [{ id: c, libelle: 'Visible' }])
    assert.deepEqual(await appel(u.tablette, 'tablette_lister_destinations', { p_jeton: jeton }), compte)
    await refuse(appel(u.mag, 'lister_destinations', { p_site: 'stmf' }), '42501', 'SITE_INTERDIT')
    await refuse(appel(u.lecteur, 'lister_destinations', { p_site: SITE }), '42501', 'ROLE_INTERDIT')
    await refuse(appel(u.mag, 'tablette_lister_destinations', { p_jeton: jeton }), '42501', 'ROLE_INTERDIT')
    await refuse(appel(u.tablette, 'tablette_lister_destinations', { p_jeton: 'faux' }), 'WMS07', 'SESSION_INVALIDE')
  })
})
