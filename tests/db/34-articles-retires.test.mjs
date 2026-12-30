// Article retiré (catalogues.actif = false) : refusé pour une sortie, une réception ou un ajout sur un OR, tablette
// comprise ; retour de pièce, retrait, clôture, suppression d'un mouvement et renvoi d'une clé restent permis.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { demarrerBase } from './harness.mjs'

const RETOUR = new URL('../../supabase/rollback/20261227180000_articles_retires.down.sql', import.meta.url)
const MIGRATION = new URL('../../supabase/migrations/20261227180000_articles_retires.sql', import.meta.url)
const SITE = 'claisse_rail'
const CODE = '7391'

describe('34 — articles retires', () => {
  let base, admin, mag, tech, tablette, jeton
  const rpc = (u, nom, args) => base.commeUtilisateur(u, async c => {
    const cles = Object.keys(args)
    const valeurs = cles.map(k => (args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k]))
    return (await c.query(`SELECT to_jsonb(r) AS r FROM public.${nom}(${cles.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, valeurs)).rows[0].r
  })
  const refuse = (promesse, hint, code) => assert.rejects(promesse, e => {
    assert.equal(e.hint, hint, e.message)
    if (code) assert.equal(e.code, code)
    return true
  })
  const retire = promesse => refuse(promesse, 'ARTICLE_RETIRE', 'WMS11')
  const mouvement = (type, id, q, extra = {}, u = mag) => rpc(u, 'appliquer_mouvement', {
    p_site: SITE, p_article_id: id, p_article_name: id, p_type: type, p_quantite: q, ...extra })
  const stock = async id => (await base.sql('SELECT stock FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2', [id, SITE]))[0]?.stock
  const nbMouvements = async id => (await base.sql('SELECT count(*)::int AS n FROM public.mouvements WHERE article_id = $1', [id]))[0].n
  const article = async (id, q = 10) => {
    await base.sql('INSERT INTO public.catalogues (site_id, article_id, nom, stock) VALUES ($1, $2, $2, $3)', [SITE, id, q])
    await base.sql('INSERT INTO public.stock_overrides (site_id, article_id, stock) VALUES ($1, $2, $3)', [SITE, id, q])
    return id
  }
  // Remis à 0 par défaut, comme le fait un remplacement.
  const retirer = async (id, q = 0) => {
    await base.sql('UPDATE public.catalogues SET actif = false WHERE site_id = $1 AND article_id = $2', [SITE, id])
    await base.sql('UPDATE public.stock_overrides SET stock = $3 WHERE site_id = $1 AND article_id = $2', [SITE, id, q])
  }
  const ordre = (pieces, extra = {}) => rpc(mag, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'Loco', pieces }, ...extra })
  const modifier = (o, modifs) => rpc(mag, 'maj_ordre_reparation', { p_id: o.id, p_version_attendue: o.version, p_modifs: modifs })
  const relire = async o => (await base.sql('SELECT id, version, pieces FROM public.ordres_reparation WHERE id = $1', [o.id]))[0]

  before(async () => {
    base = await demarrerBase()
    admin = await base.creerUtilisateur({ role: 'admin', site: SITE })
    mag = await base.creerUtilisateur({ role: 'magasinier', site: SITE })
    tech = await base.creerUtilisateur({ role: 'technicien', site: SITE, prenom: 'Paul', nom: 'Martin' })
    tablette = await base.creerUtilisateur({ role: 'lecteur', site: SITE })
    await rpc(admin, 'definir_code_atelier', { p_personne_id: tech.id, p_code: CODE })
    await rpc(admin, 'definir_tablette', { p_compte_id: tablette.id, p_active: true })
    jeton = (await rpc(tablette, 'ouvrir_session_tablette', { p_personne_id: tech.id, p_code: CODE })).jeton
    assert.ok(jeton)
  })
  after(() => base?.arreter())

  test('sortie et reception refusees, a stock 0 comme a stock positif, seules ou dans un lot ; rien d\'ecrit', async () => {
    for (const [id, reste] of [['R-ZERO', 0], ['R-RESTE', 6]]) {
      await article(id); await retirer(id, reste)
      await retire(mouvement('sortie', id, 1))
      await retire(mouvement('entree', id, 1))
      await retire(mouvement('entree', id, 1, { p_num_bl: 'BL-1', p_prix_unitaire: 3 }))
      assert.equal(await stock(id), reste); assert.equal(await nbMouvements(id), 0)
    }
    await article('ACTIF')
    await retire(rpc(mag, 'appliquer_mouvements', { p_site: SITE, p_type: 'sortie', p_lignes: [
      { article_id: 'ACTIF', article_name: 'a', quantite: 1 }, { article_id: 'R-RESTE', article_name: 'r', quantite: 1 }] }))
    assert.equal(await stock('ACTIF'), 10, 'tout ou rien')
  })

  test('actif, actif NULL, absent du catalogue, ou retire sur un AUTRE site : acceptes', async () => {
    await article('A-NULL'); await base.sql(`UPDATE public.catalogues SET actif = NULL WHERE article_id = 'A-NULL'`)
    assert.equal((await mouvement('sortie', 'A-NULL', 1)).stock, 9)
    assert.equal((await mouvement('entree', 'HORS-CATALOGUE', 4)).stock, 4)
    assert.equal((await mouvement('sortie', 'HORS-CATALOGUE', 1)).stock, 3)
    await base.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, actif) VALUES ('stmf', 'HORS-CATALOGUE', 'x', false)`)
    assert.equal((await mouvement('sortie', 'HORS-CATALOGUE', 1)).stock, 2)
    const o = await ordre([{ id: 'HORS-CATALOGUE', qte: 1 }])
    assert.equal((await rpc(mag, 'sortir_piece_ordre', { p_ordre_id: o.id, p_article_id: 'HORS-CATALOGUE' })).stock, 1)
  })

  test('OR : ajout et sortie refuses ; retrait, autres champs et cloture permis', async () => {
    await article('OR-R'); await article('OR-A')
    const o = await ordre([{ id: 'OR-R', qte: 2 }, { id: 'OR-A', qte: 1 }])
    await retirer('OR-R')
    await retire(ordre([{ id: 'OR-R', qte: 1 }]))
    await retire(modifier(await ordre([]), { pieces: [{ id: 'OR-R', qte: 1 }] }))
    await retire(modifier(o, { pieces: [...o.pieces, { id: 'OR-R', qte: 1 }] }))
    await retire(rpc(mag, 'sortir_piece_ordre', { p_ordre_id: o.id, p_article_id: 'OR-R' }))
    const garde = await modifier(o, { pieces: [...o.pieces, { id: 'OR-A', qte: 3 }], notes: 'n' })
    assert.equal(garde.pieces.length, 3, 'la piece retiree deja inscrite reste, une autre s\'ajoute')
    const clos = await modifier(garde, { statut: 'termine' })
    assert.equal(clos.statut, 'termine')
    const sans = await modifier(clos, { pieces: garde.pieces.filter(p => p.id !== 'OR-R') })
    assert.deepEqual(sans.pieces.map(p => p.id), ['OR-A', 'OR-A'])
    await retire(modifier(sans, { pieces: garde.pieces }))
  })

  test('rendre une piece sortie : entree a la reference de l\'OR, dans la limite de ce qui est sorti, meme en parallele', async () => {
    await article('RENDU')
    const o = await ordre([{ id: 'RENDU', qte: 5 }])
    await rpc(mag, 'sortir_piece_ordre', { p_ordre_id: o.id, p_article_id: 'RENDU' })
    await mouvement('sortie', 'RENDU', 1)   // sans référence : une réception sans référence ne passe pas pour autant
    await retirer('RENDU')
    const rendre = (q, extra = {}) => mouvement('entree', 'RENDU', q, { p_reference: o.numero, ...extra })
    await retire(mouvement('entree', 'RENDU', 1))
    await retire(rendre(6))
    await retire(rendre(1, { p_num_bl: 'BL-9' }))
    assert.equal((await rendre(2)).stock, 2)
    const deux = await Promise.allSettled([rendre(3), rendre(3)])
    assert.deepEqual(deux.map(d => d.status).sort(), ['fulfilled', 'rejected'])
    assert.equal(deux.find(d => d.status === 'rejected').reason.hint, 'ARTICLE_RETIRE')
    assert.equal(await stock('RENDU'), 5)
    await retire(mouvement('sortie', 'RENDU', 1, { p_reference: o.numero }))
    assert.equal((await modifier(await relire(o), { statut: 'termine' })).statut, 'termine')
  })

  test('historique lisible, mouvement ancien supprimable par un admin, inventaire et seuil toujours possibles', async () => {
    await article('HISTO'); await mouvement('sortie', 'HISTO', 2); await retirer('HISTO')
    const lus = await base.commeUtilisateur(mag, async c => (await c.query(`SELECT id FROM public.mouvements WHERE article_id = 'HISTO'`)).rows)
    assert.equal(lus.length, 1)
    const efface = await base.commeUtilisateur(admin, c => c.query('DELETE FROM public.mouvements WHERE id = $1', [lus[0].id]))
    assert.equal(efface.rowCount, 1)
    for (const q of [3, 0]) assert.equal((await rpc(mag, 'corriger_stock', { p_site: SITE, p_article_id: 'HISTO', p_nouveau_stock: q })).stock, q)
    await rpc(mag, 'definir_seuil', { p_article_id: 'HISTO', p_site_id: SITE, p_seuil_min: 1, p_seuil_min_equivalence: 1 })
  })

  test('cle deja enregistree : ancien resultat rendu apres le retrait, sans nouvelle ecriture ; cle neuve refusee', async () => {
    await article('CLE'); await article('CLE-OR')
    const cles = Array.from({ length: 6 }, () => randomUUID())
    const o = await ordre([{ id: 'CLE-OR', qte: 1 }]), o2 = await ordre([{ id: 'CLE-OR', qte: 1 }])
    const envois = [
      () => mouvement('sortie', 'CLE', 1, { p_cle: cles[0] }),
      () => rpc(mag, 'appliquer_mouvements', { p_site: SITE, p_type: 'entree', p_cle: cles[1], p_lignes: [{ article_id: 'CLE', article_name: 'c', quantite: 2 }] }),
      () => ordre([{ id: 'CLE-OR', qte: 1 }], { p_cle: cles[2] }),
      () => rpc(mag, 'sortir_piece_ordre', { p_ordre_id: o.id, p_article_id: 'CLE-OR', p_cle: cles[3] }),
      () => rpc(tablette, 'tablette_sortir', { p_destination: '{"type":"autre","texte":"Atelier"}', p_jeton: jeton,p_cle: cles[4], p_lignes: [{ article_id: 'CLE', article_name: 'c', quantite: 1 }] }),
      () => rpc(tablette, 'tablette_modifier_ordre', { p_jeton: jeton, p_id: o2.id, p_version_attendue: o2.version, p_cle: cles[5],
        p_modifs: { pieces: [{ id: 'CLE-OR', qte: 1 }, { id: 'CLE', qte: 1 }] } }),
    ]
    const premiers = []
    for (const envoi of envois) premiers.push(await envoi())
    await retirer('CLE'); await retirer('CLE-OR')
    const compter = async () => [await nbMouvements('CLE'), await nbMouvements('CLE-OR')]
    const avant = await compter()
    for (const [i, envoi] of envois.entries()) assert.deepEqual(await envoi(), premiers[i], `envoi ${i}`)
    assert.deepEqual(await compter(), avant)
    const neuve = randomUUID()
    await retire(mouvement('sortie', 'CLE', 1, { p_cle: neuve }))
    await base.sql(`UPDATE public.catalogues SET actif = true WHERE article_id = 'CLE'`)
    await base.sql(`UPDATE public.stock_overrides SET stock = 4 WHERE article_id = 'CLE'`)
    assert.equal((await mouvement('sortie', 'CLE', 1, { p_cle: neuve })).stock, 3, 'un refus ne consomme pas la cle')
  })

  test('tablette : sortie, piece d\'OR, creation et modification d\'OR refusees ; cloture permise', async () => {
    await article('TAB')
    const o = await ordre([{ id: 'TAB', qte: 1 }]), vide = await ordre([])
    await retirer('TAB')
    const t = (nom, args) => rpc(tablette, nom, { p_jeton: jeton, p_cle: randomUUID(), ...args })
    await retire(t('tablette_sortir', { p_destination: '{"type":"autre","texte":"Atelier"}', p_lignes:[{ article_id: 'TAB', article_name: 't', quantite: 1 }] }))
    await retire(t('tablette_sortir_piece', { p_ordre_id: o.id, p_article_id: 'TAB' }))
    await retire(t('tablette_creer_ordre', { p_donnees: { machine: 'Loco', pieces: [{ id: 'TAB', qte: 1 }] } }))
    await retire(t('tablette_modifier_ordre', { p_id: vide.id, p_version_attendue: vide.version, p_modifs: { pieces: [{ id: 'TAB', qte: 1 }] } }))
    assert.equal((await t('tablette_modifier_ordre', { p_id: o.id, p_version_attendue: o.version, p_modifs: { statut: 'termine' } })).statut, 'termine')
  })

  test('remplacement en cours : reception et sortie qui attendaient le verrou voient l\'article retire', async () => {
    await article('COURSE')
    const lignes = JSON.stringify([{ id: 'AUTRE-FICHIER', nom: 'x', stock: 1 }])
    const { empreinte } = await rpc(admin, 'apercu_remplacement_stock', { p_site: SITE, p_lignes: lignes })
    const c = await base.pool.connect()
    let attentes
    try {
      await c.query('BEGIN')
      await c.query(`SELECT set_config('role', 'authenticated', true), set_config('request.jwt.claim.sub', $1, true)`, [admin.auth_id])
      await c.query('SELECT public.remplacer_stock(p_site => $1, p_lignes => $2::jsonb, p_empreinte => $3, p_cle => $4)', [SITE, lignes, empreinte, randomUUID()])
      attentes = Promise.allSettled([mouvement('entree', 'COURSE', 5), mouvement('sortie', 'COURSE', 5)])
      await new Promise(r => setTimeout(r, 400))
      await c.query('COMMIT')
    } finally { await c.query('ROLLBACK'); await c.query('DISCARD ALL'); c.release() }
    for (const a of await attentes) { assert.equal(a.status, 'rejected'); assert.equal(a.reason.hint, 'ARTICLE_RETIRE') }
    assert.equal(await stock('COURSE'), 0)
  })

  test('migration rejouee seule, retour arriere rejouable, puis re-application', async () => {
    const [migration, retour] = [await readFile(MIGRATION, 'utf8'), await readFile(RETOUR, 'utf8')]
    await article('FIN'); await retirer('FIN', 5)
    await base.sql(migration); await base.sql(migration)
    await retire(mouvement('sortie', 'FIN', 1))
    await base.sql(retour); await base.sql(retour)
    assert.equal((await mouvement('sortie', 'FIN', 1)).stock, 4, 'comportement d\'origine')
    assert.deepEqual(await base.sql(`SELECT proname::text AS nom FROM pg_proc
      WHERE proname IN ('wms_mouvement', 'wms_mouvement_interne', 'wms_refuser_article_retire', 'wms_refuser_pieces_retirees')`), [{ nom: 'wms_mouvement' }])
    await base.appliquerMigrations(); await base.appliquerMigrations()
    await retire(mouvement('sortie', 'FIN', 1))
    assert.equal((await mouvement('entree', 'FIN-ABSENT', 1)).stock, 1)
  })
})
