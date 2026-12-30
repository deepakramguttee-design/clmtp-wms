// Constats de la revue adverse : un test par defaut corrige dans la migration.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { demarrerBase, listerMigrations } from './harness.mjs'

const rpc = async (c, fn, args) => {
  const noms = Object.keys(args)
  const valeurs = noms.map(n => (args[n] !== null && typeof args[n] === 'object' ? JSON.stringify(args[n]) : args[n]))
  const { rows } = await c.query(`SELECT to_jsonb(public.${fn}(${noms.map((n, i) => `${n} => $${i + 1}`).join(', ')})) AS r`, valeurs)
  return rows[0].r
}
const issue = promesse => promesse.then(() => ({ ok: true }), e => ({ ok: false, code: e.code, hint: e.hint, message: e.message }))
const refuse = async (promesse, code, hint) => {
  const r = await issue(promesse)
  assert.deepEqual([r.ok, r.code, hint ? r.hint : undefined], [false, code, hint], r.message)
  return r
}

describe('revue adverse : schema migre', () => {
  let base, u
  const en = (qui, fn, args) => base.commeUtilisateur(qui, c => rpc(c, fn, args))
  const entree = (qui, site, article, quantite, plus = {}) => en(qui, 'appliquer_mouvement',
    { p_site: site, p_article_id: article, p_article_name: article, p_type: 'entree', p_quantite: quantite, ...plus })

  before(async () => {
    base = await demarrerBase()
    u = {}
    for (const [nom, role, site] of [['admin', 'admin', 'clmtp_sable'], ['magSable', 'magasinier', 'clmtp_sable'], ['techSable', 'technicien', 'clmtp_sable'],
      ['magCr', 'magasinier', 'claisse_rail'], ['techCr', 'technicien', 'claisse_rail'], ['lecteurCr', 'lecteur', 'claisse_rail'], ['magStmf', 'magasinier', 'stmf']]) {
      u[nom] = await base.creerUtilisateur({ role, site })
    }
  })
  after(() => base?.arreter())

  test('lots : un id choisi par un poste ne reserve rien, les receptions des autres sites passent ; id et date figes', async () => {
    const [{ suivant }] = await base.sql(`SELECT last_value + 1 AS suivant FROM public.lots_achat_id_seq`)
    const pirates = Array.from({ length: 20 }, (_, i) => Number(suivant) + i)
    const { rows } = await base.commeUtilisateur(u.magCr, c => c.query(
      `INSERT INTO public.lots_achat (id, article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id)
       SELECT g, 'PIRATE', 'x', current_date, 1, 1, 1, 'claisse_rail' FROM unnest($1::bigint[]) g RETURNING id`, [pirates]))
    for (let i = 0; i < 25; i++) {
      const r = await entree(u.magStmf, 'stmf', 'RECEP', 1, { p_prix_unitaire: 9.9 })
      assert.equal(r.stock, i + 1)
    }
    assert.equal((await base.sql(`SELECT count(*)::int AS n FROM public.lots_achat WHERE site_id = 'stmf'`))[0].n, 25)
    const id = rows[0].id
    await refuse(base.commeUtilisateur(u.magCr, c => c.query(`UPDATE public.lots_achat SET id = id + 100000 WHERE id = $1`, [id])), '42501', 'LOT_PROTEGE')
    await refuse(base.commeUtilisateur(u.magCr, c => c.query(`UPDATE public.lots_achat SET created_at = now() - interval '1 year' WHERE id = $1`, [id])), '42501', 'LOT_PROTEGE')
    // Les champs descriptifs restent modifiables par le magasinier du site.
    await base.commeUtilisateur(u.magCr, c => c.query(`UPDATE public.lots_achat SET notes = 'ok', prix_unitaire = 2 WHERE id = $1`, [id]))
  })

  test('lot cree par l\'ancien client (sans site_id) : refuse pour tous, admin compris, rien n\'est range sur clmtp_sable', async () => {
    const sansSite = `INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire) VALUES ('ANCIEN', 'x', current_date, 5, 5, 9.5)`
    for (const qui of [u.magSable, u.magStmf, u.admin]) {
      const r = await issue(base.commeUtilisateur(qui, c => c.query(sansSite)))
      assert.equal(r.ok, false)
      assert.ok(['23502', '42501'].includes(r.code), r.message)
    }
    assert.deepEqual(await base.sql(`SELECT 1 FROM public.lots_achat WHERE article_id = 'ANCIEN'`), [])
  })

  test('pieces d\'OR : objets uniquement, « sortie » booleen, jamais vraie hors sortie de stock', async () => {
    await entree(u.magCr, 'claisse_rail', 'ART-A', 100)
    const creer = pieces => en(u.techCr, 'creer_ordre_reparation', { p_site: 'claisse_rail', p_donnees: { machine: 'Loco', pieces } })
    await refuse(creer([{ id: 'ART-A', qte: 40, sortie: true, dateSortie: '2026-12-26T10:00:00Z' }]), 'WMS04', 'PIECE_DEJA_SORTIE')
    for (const pieces of [[null], [7], ['x'], [[]], [{ qte: 1 }], [{ id: '', qte: 1 }], [{ id: 5, qte: 1 }], [{ id: 'ART-A', sortie: 'oui' }]]) {
      await refuse(creer(pieces), '22023', 'PARAMETRE_INVALIDE')
    }
    const ordre = await creer([{ id: 'ART-A', qte: 3, sortie: false }])
    const maj = pieces => en(u.techCr, 'maj_ordre_reparation', { p_id: ordre.id, p_version_attendue: 1, p_modifs: { pieces } })
    for (const pieces of [[null, 7, 'x'], [null]]) await refuse(maj(pieces), '22023', 'PARAMETRE_INVALIDE')
    for (const v of ['oui', 1, 'true', {}, []]) await refuse(maj([{ id: 'ART-A', qte: 3, sortie: v }]), '22023', 'PARAMETRE_INVALIDE')
    await refuse(maj([{ id: 'ART-A', qte: 3, sortie: true }]), 'WMS04', 'PIECE_DEJA_SORTIE')
    assert.deepEqual(await base.sql(`SELECT stock FROM public.stock_overrides WHERE article_id = 'ART-A'`), [{ stock: 100 }])
    assert.deepEqual(await base.sql(`SELECT version, pieces FROM public.ordres_reparation WHERE id = $1`, [ordre.id]),
      [{ version: 1, pieces: [{ id: 'ART-A', qte: 3, sortie: false }] }])
    // Ligne heritee dont « sortie » est vraie sans etre booleenne : figee comme une piece sortie.
    const [herite] = await base.sql(`INSERT INTO public.ordres_reparation (numero, machine, pieces, site_id)
      VALUES ('HERITE-1', 'Loco', '[{"id":"ART-A","qte":2,"sortie":"oui"}]', 'claisse_rail') RETURNING id`)
    await refuse(en(u.techCr, 'sortir_piece_ordre', { p_ordre_id: herite.id, p_article_id: 'ART-A' }), 'WMS04', 'PIECE_DEJA_SORTIE')
    await refuse(en(u.techCr, 'maj_ordre_reparation', { p_id: herite.id, p_version_attendue: 1, p_modifs: { pieces: [] } }), 'WMS04', 'PIECE_DEJA_SORTIE')
  })

  test('OR d\'un autre site : meme reponse qu\'un id inexistant, sans nom de site', async () => {
    const ordre = await en(u.techSable, 'creer_ordre_reparation', { p_site: 'clmtp_sable', p_donnees: { machine: 'Pelle', pieces: [{ id: 'P-1', qte: 1 }] } })
    const neutre = r => [r.ok, r.code, r.hint, r.message.replace(/\d+/g, 'N')]
    for (const [fn, args] of [['maj_ordre_reparation', id => ({ p_id: id, p_version_attendue: 1, p_modifs: { notes: 'x' } })],
      ['sortir_piece_ordre', id => ({ p_ordre_id: id, p_article_id: 'P-1' })]]) {
      const etranger = await issue(en(u.techCr, fn, args(ordre.id)))
      const absent = await issue(en(u.techCr, fn, args(987654)))
      assert.deepEqual(neutre(etranger), neutre(absent), fn)
      assert.deepEqual([etranger.code, etranger.hint], ['WMS03', 'ORDRE_INTROUVABLE'])
      assert.doesNotMatch(etranger.message, /clmtp_sable/)
    }
    // L'admin, lui, atteint l'OR de tout site.
    assert.equal((await en(u.admin, 'maj_ordre_reparation', { p_id: ordre.id, p_version_attendue: 1, p_modifs: { notes: 'admin' } })).notes, 'admin')
  })

  test('MAINTAIN retire : un lecteur ne verrouille plus le stock de tous les sites', async () => {
    assert.deepEqual(await base.sql(`SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
      AND (has_table_privilege('authenticated', c.oid, 'MAINTAIN') OR has_table_privilege('anon', c.oid, 'MAINTAIN'))`), [])
    await refuse(base.commeUtilisateur(u.lecteurCr, c => c.query('LOCK TABLE public.stock_overrides IN ACCESS EXCLUSIVE MODE'), { transaction: true }), '42501')
  })

  test('references reservees au serveur : une entree ne se deguise pas en correction d\'inventaire', async () => {
    for (const reference of ['INVENTAIRE', ' inventaire ', 'REPRISE', 'INITIAL']) {
      await refuse(entree(u.techSable, 'clmtp_sable', 'DEGUISE', 900, { p_motif: 'Correction d\'inventaire', p_reference: reference }), '22023', 'PARAMETRE_INVALIDE')
    }
    await refuse(en(u.techSable, 'appliquer_mouvements', { p_site: 'clmtp_sable', p_type: 'entree', p_lignes: [{ article_id: 'DEGUISE', quantite: 1, reference: 'INVENTAIRE' }] }), '22023')
    assert.deepEqual(await base.sql(`SELECT 1 FROM public.stock_overrides WHERE article_id = 'DEGUISE'`), [])
    const r = await en(u.magSable, 'corriger_stock', { p_site: 'clmtp_sable', p_article_id: 'DEGUISE', p_nouveau_stock: 4 })
    assert.deepEqual([r.stock, r.mouvement.reference], [4, 'INVENTAIRE'])
  })

  test('seuils : la valeur de creation ne remplace jamais un seuil pose par un autre poste', async () => {
    const seuil = (min, equivalence, defautMin, defautEquivalence) => en(u.magCr, 'definir_seuil', { p_article_id: 'SEUIL-1', p_site_id: 'claisse_rail',
      p_seuil_min: min, p_seuil_min_equivalence: equivalence, p_defaut_seuil_min: defautMin, p_defaut_seuil_min_equivalence: defautEquivalence })
    await seuil(10, null, 3, 0)                                   // poste B : seuil mini 10, l'equivalence prend la valeur affichee (0)
    const apres = await seuil(null, 2, 3, 0)                      // poste A, liste perimee : ne touche que l'equivalence
    assert.deepEqual([apres.seuil_min, apres.seuil_min_equivalence], [10, 2])
    await refuse(seuil(null, null, -1, null), '22023', 'PARAMETRE_INVALIDE')
  })
})

describe('revue adverse : application de la migration', () => {
  let base
  before(async () => { base = await demarrerBase({ migration: false }) })
  after(() => base?.arreter())

  test('lock_timeout : derriere une transaction ouverte la migration abandonne proprement au lieu de figer les postes', async () => {
    const [fichier] = listerMigrations()
    const bloqueur = await base.pool.connect(), migrateur = await base.pool.connect()
    try {
      await bloqueur.query('BEGIN; SELECT count(*) FROM public.mouvements')
      const debut = Date.now()
      await assert.rejects(migrateur.query(fs.readFileSync(fichier, 'utf8')), e => e.code === '55P03')
      assert.ok(Date.now() - debut < 20000)
    } finally {
      await migrateur.query('ROLLBACK'); migrateur.release()
      await bloqueur.query('ROLLBACK'); bloqueur.release()
    }
    assert.deepEqual(await base.sql(`SELECT to_regclass('public.seuils_stock') AS t`), [{ t: null }])
    for (const chemin of [fichier, fichier.replace(/migrations([\\/])/, 'rollback$1').replace(/\.sql$/, '.down.sql')]) {
      assert.match(fs.readFileSync(chemin, 'utf8'), /BEGIN;\s*SET LOCAL lock_timeout = '5s';\s*SET LOCAL statement_timeout = '60s';/, chemin)
    }
  })

  test('section 0 : un lot achete par clmtp_sable n\'est pas donne au site qui tient la ligne de stock du meme identifiant', async () => {
    await base.sql(`
      INSERT INTO public.stock_overrides (article_id, stock, site_id) VALUES ('H-1', 4, 'stmf'), ('H-2', 4, 'stmf');
      INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire)
        VALUES ('H-1', 'x', current_date, 6, 6, 12), ('H-2', 'x', current_date, 6, 6, 12);
      INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id, prix_unitaire)
        VALUES ('entree', 'H-1', 'x', 6, 0, 6, 'clmtp_sable', 12), ('entree', 'H-2', 'x', 6, 0, 6, 'stmf', 12);`)
    await base.appliquerMigrations()
    assert.deepEqual(await base.sql(`SELECT article_id, site_id FROM public.lots_achat ORDER BY article_id`),
      [{ article_id: 'H-1', site_id: 'clmtp_sable' }, { article_id: 'H-2', site_id: 'stmf' }])
  })
})
