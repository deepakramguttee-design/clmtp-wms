// Migration 20261227210000 : stock consomme par chantier, sur tous les mouvements du site.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { demarrerBase } from './harness.mjs'
import { estPourChantier } from '../../src/destination.js'   // les regles de l'ecran
import { mouvementsNets } from '../../src/retours.js'
import { arrondiCentimes, valeurMouvements } from '../../src/valeurStock.js'

const lire = chemin => readFile(new URL(`../../${chemin}`, import.meta.url), 'utf8')
const NOM = '20261227210000_couts_chantiers'
const SITE = 'claisse_rail'

describe('38 — couts des chantiers', { timeout: 180_000 }, () => {
  let base
  const u = {}, ch = {}
  const couts = (qui, site = SITE) => base.commeUtilisateur(qui, async c => (await c.query('SELECT public.couts_chantiers(p_site => $1) AS r', [site])).rows[0].r)
  const chantier = async (nom, code, site = SITE) => (await base.sql(
    `INSERT INTO public.chantiers (nom, code, site_id) VALUES ($1, $2, $3) RETURNING id`, [nom, code, site]))[0].id
  /** Ligne d'historique ecrite telle quelle. */
  const ligne = async (champs = {}) => {
    const l = { type: 'sortie', article_id: 'A', article_name: 'A', quantite: 1, stock_avant: 9, stock_apres: 8, site_id: SITE, cout_fifo: 10, ...champs }
    const cles = Object.keys(l)
    return (await base.sql(`INSERT INTO public.mouvements (${cles}) VALUES (${cles.map((_, i) => `$${i + 1}`)}) RETURNING id::int`, Object.values(l)))[0].id
  }
  const vers = (id, libelle) => ({ destination_type: 'chantier', destination_chantier_id: id, destination_libelle: libelle })
  const vider = () => base.sql('TRUNCATE public.mouvements')
  const de = (liste, id) => liste.find(l => l.chantier_id === id)

  before(async () => {
    base = await demarrerBase()
    for (const [cle, role, site] of [['admin', 'admin', SITE], ['mag', 'magasinier', SITE], ['tech', 'technicien', SITE], ['lecteur', 'lecteur', SITE], ['loin', 'magasinier', 'stmf']]) {
      u[cle] = await base.creerUtilisateur({ role, site })
    }
    u.inactif = await base.creerUtilisateur({ role: 'magasinier', site: SITE, actif: false })
    ch.gare = await chantier('Gare de Laval', ' Été-26 ')
    ch.pont = await chantier('Pont', 'P1')
    ch.sansCode = await chantier('Sans code', ' ')
    ch.loin = await chantier('Loin', 'p1 ', 'stmf')   // code UNIQUE en ligne : meme code une fois normalise
  })
  after(() => base?.arreter())

  test('par id, par nom libre, et anciennes sorties par N° chantier', async () => {
    await vider()
    await ligne({ ...vers(ch.gare, 'Ancien nom'), quantite: 2.5, cout_fifo: 12.34 })
    await ligne({ ...vers(null, ' GARE de laval') })
    await ligne({ num_bdc: 'ete-26', cout_fifo: 1 })
    await ligne({ num_bdc: ' ÉTÉ-26' })
    await ligne({ ...vers(ch.pont, 'Pont'), num_bdc: 'ete-26', cout_fifo: 5 })   // la destination l'emporte sur le N° chantier
    // Ne comptent pas : entree, OR, autre, N° vide ou inconnu.
    await ligne({ type: 'entree', num_bdc: 'P1' })
    await ligne({ num_bdc: '' }); await ligne({ num_bdc: null }); await ligne({ num_bdc: 'P9' })
    await ligne({ num_bdc: 'P1', destination_type: 'autre', destination_texte: 'x', destination_libelle: 'x' })
    await ligne({ num_bdc: 'P1', destination_type: 'or', destination_ordre_id: 1, destination_libelle: 'OR1' })
    assert.deepEqual(await couts(u.mag), [
      { chantier_id: ch.gare, nom: 'Gare de Laval', quantite: 5.5, cout: 33.34, sorties_sans_prix: 0 },
      { chantier_id: ch.pont, nom: 'Pont', quantite: 1, cout: 5, sorties_sans_prix: 0 }])
  })

  test('hors liste : nom libre et chantier supprime, chantier_id null ; un nom porte par deux chantiers n\'est pas devine', async () => {
    await vider()
    const parti = await chantier('Parti', 'X')
    await ligne(vers(parti, 'Parti'))
    await base.sql('DELETE FROM public.chantiers WHERE id = $1', [parti])
    await ligne(vers(null, 'Métro')); await ligne(vers(null, ' metro ')); await ligne(vers(null, 'Double'))
    const doubles = [await chantier('Double', 'D1'), await chantier('double', 'D2')]
    assert.deepEqual(await couts(u.mag), [
      { chantier_id: null, nom: 'Double', quantite: 1, cout: 10, sorties_sans_prix: 0 },
      { chantier_id: null, nom: 'Métro', quantite: 2, cout: 20, sorties_sans_prix: 0 },
      { chantier_id: null, nom: 'Parti', quantite: 1, cout: 10, sorties_sans_prix: 0 }])
    await base.sql('DELETE FROM public.chantiers WHERE id = ANY($1)', [doubles])
  })

  test('cout inconnu : compte dans sorties_sans_prix ; cout null si aucun n\'est connu', async () => {
    await vider()
    await ligne({ ...vers(ch.gare, 'G'), cout_fifo: null })
    await ligne({ ...vers(ch.gare, 'G'), cout_fifo: 0 })
    await ligne({ ...vers(ch.gare, 'G'), cout_fifo: 0, prix_unitaire: 3, quantite: 2 })
    await ligne({ ...vers(ch.pont, 'P'), cout_fifo: null, quantite: 4 })
    assert.deepEqual(await couts(u.mag), [
      { chantier_id: ch.gare, nom: 'Gare de Laval', quantite: 4, cout: 6, sorties_sans_prix: 2 },
      { chantier_id: ch.pont, nom: 'Pont', quantite: 4, cout: null, sorties_sans_prix: 1 }])
  })

  test('retours deduits, par rendre_piece ; une sortie toute rendue disparait', async () => {
    await vider()
    await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('R', $1, 10)`, [SITE])
    await base.sql(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id) VALUES ('R', 'R', '2026-01-01', 10, 10, 2.5, $1)`, [SITE])
    const appel = (sql, params) => base.commeUtilisateur(u.mag, async c => (await c.query(sql, params)).rows[0].r)
    const sortir = async (q, id) => (await appel(`SELECT public.appliquer_mouvement(p_site => $1, p_article_id => 'R', p_article_name => 'R', p_type => 'sortie', p_quantite => $2, p_destination => $3) AS r`,
      [SITE, q, JSON.stringify({ type: 'chantier', id })])).mouvement.id
    const rendre = (m, q) => appel('SELECT public.rendre_piece($1, $2, $3) AS r', [m, q, randomUUID()])
    const [a, b] = [await sortir(4, ch.gare), await sortir(3, ch.pont)]
    await rendre(a, 1); await rendre(a, 0.5); await rendre(b, 3)
    assert.deepEqual(await couts(u.mag), [{ chantier_id: ch.gare, nom: 'Gare de Laval', quantite: 2.5, cout: 6.25, sorties_sans_prix: 0 }])
  })

  test('droits : ceux de la lecture des mouvements', async () => {
    await vider()
    await ligne(vers(ch.gare, 'G')); await ligne({ num_bdc: 'P1', site_id: 'stmf' })
    const [ici, loin] = [[ch.gare, 'Gare de Laval'], [ch.loin, 'Loin']].map(([chantier_id, nom]) => [{ chantier_id, nom, quantite: 1, cout: 10, sorties_sans_prix: 0 }])
    for (const qui of [u.admin, u.mag, u.tech, u.lecteur]) assert.deepEqual(await couts(qui), ici)
    assert.deepEqual([await couts(u.loin, 'stmf'), await couts(u.admin, 'stmf')], [loin, loin])
    for (const [qui, site] of [[u.loin, SITE], [u.mag, 'stmf'], [u.inactif, SITE], [u.mag, null]]) assert.deepEqual(await couts(qui, site), [])
    await assert.rejects(base.commeAnonyme(c => c.query('SELECT public.couts_chantiers($1)', [SITE])), e => e.code === '42501')
  })

  test('5 000 mouvements : tous comptes, meme resultat que l\'ecran sur l\'historique entier', async () => {
    await vider()
    await base.sql(`INSERT INTO public.mouvements (created_at, type, article_id, article_name, quantite, stock_avant, stock_apres, site_id, num_bdc, cout_fifo, prix_unitaire, destination_type, destination_chantier_id, destination_libelle)
      SELECT now() - make_interval(hours => i), 'sortie', 'V', 'V', 1 + i % 7, 9, 0, $1, CASE i % 4 WHEN 0 THEN 'ÉTÉ-26' WHEN 1 THEN 'p1 ' ELSE '' END,
             CASE WHEN i % 11 = 0 THEN NULL WHEN i % 13 = 0 THEN 0 ELSE round(i * 0.37, 2) END, CASE WHEN i % 26 = 0 THEN 1.5 END,
             CASE WHEN i % 4 = 2 THEN 'chantier' END, CASE WHEN i % 4 = 2 THEN $2::uuid END, CASE WHEN i % 4 = 2 THEN 'Pont' END
        FROM generate_series(1, 5000) i`, [SITE, ch.pont])
    await base.sql(`INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id, reference, retour_de, cout_fifo)
      SELECT 'entree', 'V', 'V', 1, 0, 1, $1, 'RETOUR', m.id, CASE WHEN m.cout_fifo IS NOT NULL THEN round(m.cout_fifo / m.quantite, 2) END FROM public.mouvements m WHERE m.id % 5 = 0`, [SITE])
    const debut = Date.now()
    const recu = await couts(u.mag)
    assert.ok(Date.now() - debut < 2000, 'lecture trop lente')
    const nets = mouvementsNets(await base.sql('SELECT * FROM public.mouvements'))
    const chantiers = await base.sql('SELECT id, nom, code FROM public.chantiers WHERE site_id = $1', [SITE])
    for (const c of chantiers) {
      const siens = nets.filter(m => estPourChantier(m, c))
      if (c.id === ch.sansCode) { assert.deepEqual([siens.length, de(recu, c.id)], [0, undefined]); continue }
      const v = valeurMouvements(siens)
      assert.ok(siens.length > 1000)
      assert.deepEqual(de(recu, c.id), { chantier_id: c.id, nom: c.nom, quantite: siens.reduce((t, m) => t + m.quantite, 0), cout: arrondiCentimes(v.total), sorties_sans_prix: v.manquants })
    }
    assert.equal(recu.length, 2)
  })

  test('statut « annule » de l\'ecran accepte ; nouvelle sortie refusee ; retour arriere refuse sans changer le statut', async () => {
    const ecran = await lire('src/components/Chantiers.jsx')
    const statuts = [...ecran.slice(ecran.indexOf('const STATUTS'), ecran.indexOf('}\n', ecran.indexOf('const STATUTS')) + 1).matchAll(/^\s+(\w+):\s*\{ bg/gm)].map(m => m[1])
    assert.ok(statuts.includes('annule') && statuts.length >= 5, String(statuts))
    const id = await chantier('A annuler', 'ANN')
    const statut = async () => (await base.sql('SELECT statut FROM public.chantiers WHERE id = $1', [id]))[0].statut
    try {
      for (const s of statuts) await base.sql('UPDATE public.chantiers SET statut = $1 WHERE id = $2', [s, id])
      await assert.rejects(base.sql(`UPDATE public.chantiers SET statut = 'Annulé' WHERE id = $1`, [id]), e => e.code === '23514')
      await base.sql(`UPDATE public.chantiers SET statut = 'annule' WHERE id = $1`, [id])
      const sortir = () => base.commeUtilisateur(u.mag, c => c.query(`SELECT public.appliquer_mouvement(p_site => $1, p_article_id => 'ANN', p_article_name => 'x',
        p_type => 'sortie', p_quantite => 1, p_stock_initial => 5, p_destination => $2)`, [SITE, JSON.stringify({ type: 'chantier', id })]))
      await assert.rejects(sortir(), e => e.code === 'WMS05' && e.hint === 'CHANTIER_CLOS')
      const retour = await lire(`supabase/rollback/${NOM}.down.sql`)
      await assert.rejects(base.sql(retour), e => e.code === 'WMS09' && /1 chantier\(s\) annulé\(s\) \(A annuler\)/.test(e.message))
      await base.sql('ROLLBACK').catch(() => {})
      assert.equal(await statut(), 'annule')
      assert.ok(Array.isArray(await couts(u.mag)), 'rien n\'a ete retire')
      await base.sql(await lire(`supabase/migrations/${NOM}.sql`))
      assert.equal(await statut(), 'annule', 'rejouer la migration garde le statut')
    } finally { await base.sql('DELETE FROM public.chantiers WHERE id = $1', [id]) }
  })

  test('rejouable, retour arriere rejouable, puis re-application', async () => {
    const [migration, retour] = [await lire(`supabase/migrations/${NOM}.sql`), await lire(`supabase/rollback/${NOM}.down.sql`)]
    const nb = async () => (await base.sql(`SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'couts_chantiers'`))[0].n
    await base.sql(migration); await base.sql(migration)
    assert.equal(await nb(), 1)
    await base.sql(retour); await base.sql(retour)
    assert.equal(await nb(), 0)
    await assert.rejects(base.sql(`INSERT INTO public.chantiers (nom, code, site_id, statut) VALUES ('x', 'X', '${SITE}', 'annule')`), e => e.code === '23514')
    await base.sql(migration)
    assert.equal((await couts(u.mag)).length, 2)
    const nue = await demarrerBase({ migration: false })
    try { await assert.rejects(nue.sql(migration), e => e.code === 'WMS09') } finally { await nue.arreter() }
  })
})
