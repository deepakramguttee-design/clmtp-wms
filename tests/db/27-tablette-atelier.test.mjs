// Tablette partagee de l'atelier : code a 4 chiffres, session courte, ecritures au nom de la personne.
// Les delais (2 min de session, 15 min de blocage) sont simules en reculant les dates en base, jamais attendus.
import { test, describe, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { demarrerBase, listerMigrations } from './harness.mjs'

const SITE = 'claisse_rail'
const CODE = '7391'
const FAUX = '8462'
const NB_SIMULTANES = 20
const DESTINATION = '{"type":"autre","texte":"Atelier"}'   // obligatoire sur la tablette (20261227190000)
const lire = chemin => fs.readFileSync(chemin, 'utf8')
const MIGRATION = listerMigrations().find(f => f.endsWith('_codes_atelier.sql'))
const RETOUR = MIGRATION?.replace(/migrations([\\/])/, 'rollback$1').replace(/\.sql$/, '.down.sql')
const RPC_TABLETTE = ['lister_personnes_tablette', 'ouvrir_session_tablette', 'prolonger_session_tablette', 'fermer_session_tablette',
  'tablette_sortir', 'tablette_sortir_piece', 'tablette_creer_ordre', 'tablette_modifier_ordre']
const RPC_ADMIN = ['definir_code_atelier', 'debloquer_code_atelier', 'definir_tablette', 'etat_codes_atelier']

/** Appel RPC en notation nommee, comme PostgREST. */
async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(
    `SELECT to_jsonb(r) AS r FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')}) r`, valeurs)
  return rows[0].r
}
const refuse = (promesse, code, hint) => assert.rejects(promesse, e => {
  assert.equal(e.code, code, e.message)
  if (hint) assert.equal(e.hint, hint, e.message)
  return true
})

describe('27 — tablette d\'atelier', { timeout: 240_000 }, () => {
  let base
  const u = {}
  const appel = (qui, nom, args) => base.commeUtilisateur(qui, c => rpc(c, nom, args))
  const ouvrir = (personne, code = CODE, tablette = u.tablette) =>
    appel(tablette, 'ouvrir_session_tablette', { p_personne_id: personne.id, p_code: code })
  const jetonDe = async (personne = u.tech, tablette = u.tablette) => {
    const r = await ouvrir(personne, CODE, tablette)
    assert.equal(r.ok, true, JSON.stringify(r))
    return r.jeton
  }
  const article = async (id, stock = 20, site = SITE) => {
    await base.sql('INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ($1, $2, $3)', [id, site, stock])
    return id
  }
  const stock = async (id, site = SITE) => (await base.sql(
    'SELECT stock FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2', [id, site]))[0]?.stock
  const mouvements = id => base.sql('SELECT * FROM public.mouvements WHERE article_id = $1 ORDER BY id', [id])
  const vieillirSession = (secondes, tablette = u.tablette) => base.sql(
    `UPDATE public.wms_sessions_tablette SET derniere_action = clock_timestamp() - make_interval(secs => $1) WHERE tablette_id = $2`,
    [secondes, tablette.id])
  const personne = async (options = {}) => {
    const p = await base.creerUtilisateur({ role: 'technicien', site: SITE, ...options })
    await appel(u.admin, 'definir_code_atelier', { p_personne_id: p.id, p_code: CODE })
    return p
  }
  const sortir = (jeton, id, { cle = randomUUID(), quantite = 2, tablette = u.tablette, ...reste } = {}) =>
    appel(tablette, 'tablette_sortir', { p_destination: DESTINATION, p_jeton: jeton, p_cle: cle, p_lignes: [{ article_id: id, article_name: 'Piece', quantite }], ...reste })

  before(async () => {
    base = await demarrerBase()
    const creer = async (cle, options) => { u[cle] = await base.creerUtilisateur({ site: SITE, ...options }) }
    await creer('admin', { role: 'admin', site: 'clmtp_sable' })
    await creer('tech', { role: 'technicien', prenom: 'Paul', nom: 'Martin' })
    await creer('mag', { role: 'magasinier', prenom: 'Lea', nom: 'Durand' })
    await creer('sansCode', { role: 'technicien', prenom: 'Sans', nom: 'Code' })
    await creer('adminSite', { role: 'admin', prenom: 'Ada', nom: 'Chef' })
    await creer('lecteur', { role: 'lecteur' })
    await creer('inactif', { role: 'technicien', actif: false })
    await creer('techStmf', { role: 'technicien', site: 'stmf' })
    await creer('tablette', { role: 'lecteur', prenom: 'Tablette', nom: 'Atelier' })
    await creer('tablette2', { role: 'lecteur', prenom: 'Tablette', nom: 'Quai' })
    await creer('tabletteStmf', { role: 'lecteur', site: 'stmf', prenom: 'Tablette', nom: 'STMF' })
    for (const t of ['tablette', 'tablette2', 'tabletteStmf']) await appel(u.admin, 'definir_tablette', { p_compte_id: u[t].id, p_active: true })
    for (const p of ['tech', 'mag', 'adminSite', 'techStmf']) await appel(u.admin, 'definir_code_atelier', { p_personne_id: u[p].id, p_code: CODE })
  })
  // Plafond d'echecs par tablette : teste dans le fichier 30, remis a zero ici entre deux tests.
  beforeEach(() => base.sql(`UPDATE public.wms_tablettes SET echecs = '{}'`))
  after(() => base?.arreter())

  // ── Code ────────────────────────────────────────────────────────────────────
  test('code : hache en bcrypt, ni lisible, ni renvoye, ni dans une erreur ou le journal du serveur', async () => {
    const [l] = await base.sql('SELECT * FROM public.wms_codes_atelier WHERE personne_id = $1', [u.tech.id])
    assert.match(l.code_hash, /^\$2[abxy]\$1\d\$/)
    const rendu = await appel(u.admin, 'definir_code_atelier', { p_personne_id: u.tech.id, p_code: CODE })
    assert.deepEqual(rendu, { id: u.tech.id * 1, nom: 'Paul Martin', code_defini: true })
    const etat = JSON.stringify(await appel(u.admin, 'etat_codes_atelier', { p_site: SITE }))
    assert.ok(!etat.includes('$2') && !etat.includes(CODE))
    const jeton = await jetonDe()
    const [s] = await base.sql('SELECT to_jsonb(s) AS s FROM public.wms_sessions_tablette s WHERE tablette_id = $1', [u.tablette.id])
    assert.ok(jeton.length >= 43 && !JSON.stringify(s).includes(jeton), 'le jeton est stocke hache')
    await assert.rejects(appel(u.admin, 'definir_code_atelier', { p_personne_id: u.tech.id, p_code: '98765' }), e => {
      assert.ok(![e.message, e.detail, e.hint, e.where].join(' ').includes('98765'))
      return true
    })
    const journal = base.journal.join('\n')
    for (const secret of ['98765', jeton, '$2a$']) assert.ok(!journal.includes(secret), 'secret dans le journal du serveur')
  })

  test('code : exactement 4 chiffres, codes trop simples refuses', async () => {
    const mauvais = [null, '', '123', '12345', 'abcd', '12a4', ' 739', '7391\n', '٧٣٩١', '0000', '7777', '1234', '0123', '6789', '7890', '4321', '9876', '3210',
      '1212', '9090', '2580', '0852']
    for (const c of mauvais) {
      const hint = /^[0-9]{4}$/.test(c ?? '') && !c.includes('\n') ? 'CODE_TROP_SIMPLE' : 'PARAMETRE_INVALIDE'
      await refuse(appel(u.admin, 'definir_code_atelier', { p_personne_id: u.sansCode.id, p_code: c }), '22023', hint)
    }
    assert.deepEqual(await base.sql('SELECT 1 FROM public.wms_codes_atelier WHERE personne_id = $1 AND code_hash IS NOT NULL', [u.sansCode.id]), [])
  })

  test('code : admin seul ; ni lecteur, ni compte inactif, ni tablette, ni inconnu ne recoit de code', async () => {
    for (const qui of [u.tech, u.mag, u.lecteur, u.tablette]) {
      for (const [f, args] of [['definir_code_atelier', { p_personne_id: u.tech.id, p_code: CODE }], ['debloquer_code_atelier', { p_personne_id: u.tech.id }],
        ['definir_tablette', { p_compte_id: u.lecteur.id, p_active: true }], ['etat_codes_atelier', { p_site: SITE }]]) {
        await refuse(appel(qui, f, args), '42501', 'ROLE_INTERDIT')
      }
    }
    for (const cible of [u.lecteur, u.inactif, u.tablette]) {
      await refuse(appel(u.admin, 'definir_code_atelier', { p_personne_id: cible.id, p_code: CODE }), '22023', 'PERSONNE_NON_ELIGIBLE')
    }
    await refuse(appel(u.admin, 'definir_code_atelier', { p_personne_id: 999999, p_code: CODE }), 'WMS03', 'PERSONNE_INTROUVABLE')
    await refuse(appel(u.admin, 'etat_codes_atelier', { p_site: 'inconnu' }), '42501', 'SITE_INTERDIT')
  })

  test('changer le code ferme la session ouverte et invalide l\'ancien code', async () => {
    const p = await personne()
    const jeton = await jetonDe(p)
    await appel(u.admin, 'definir_code_atelier', { p_personne_id: p.id, p_code: FAUX })
    await refuse(appel(u.tablette, 'prolonger_session_tablette', { p_jeton: jeton }), 'WMS07', 'SESSION_INVALIDE')
    assert.equal((await ouvrir(p, CODE)).ok, false)
    assert.equal((await ouvrir(p, FAUX)).ok, true)
  })

  // ── Droits ──────────────────────────────────────────────────────────────────
  test('tables : aucun acces direct ; le journal n\'est lu que par un admin et n\'est ecrit par personne', async () => {
    const tables = ['wms_codes_atelier', 'wms_sessions_tablette', 'wms_tablettes']
    const essayer = async c => {
      for (const t of tables) {
        for (const q of [`SELECT * FROM public.${t}`, `DELETE FROM public.${t}`, `INSERT INTO public.${t} DEFAULT VALUES`]) await refuse(c.query(q), '42501')
      }
      for (const q of ['DELETE FROM public.wms_journal_tablette', 'INSERT INTO public.wms_journal_tablette DEFAULT VALUES',
        'UPDATE public.wms_journal_tablette SET personne = NULL']) await refuse(c.query(q), '42501')
    }
    await base.commeAnonyme(essayer)
    for (const qui of [u.admin, u.mag, u.tablette]) await base.commeUtilisateur(qui, essayer)
    await sortir(await jetonDe(), await article('JOURNAL-LU'))
    const lignes = qui => base.commeUtilisateur(qui, async c => (await c.query('SELECT * FROM public.wms_journal_tablette')).rowCount)
    assert.ok(await lignes(u.admin) > 0)
    assert.equal(await lignes(u.mag), 0)
    assert.equal(await lignes(u.tablette), 0)
  })

  test('fonctions tablette : refusees a tout compte ordinaire et a anon', async () => {
    const jeton = await jetonDe()
    const args = { lister_personnes_tablette: {}, ouvrir_session_tablette: { p_personne_id: u.tech.id, p_code: CODE },
      prolonger_session_tablette: { p_jeton: jeton }, fermer_session_tablette: { p_jeton: jeton },
      tablette_sortir: { p_jeton: jeton, p_cle: randomUUID(), p_lignes: [{ article_id: 'X', quantite: 1 }] },
      tablette_sortir_piece: { p_jeton: jeton, p_cle: randomUUID(), p_ordre_id: 1, p_article_id: 'X' },
      tablette_creer_ordre: { p_jeton: jeton, p_cle: randomUUID(), p_donnees: { machine: 'M' } },
      tablette_modifier_ordre: { p_jeton: jeton, p_cle: randomUUID(), p_id: 1, p_version_attendue: 1, p_modifs: {} } }
    for (const f of RPC_TABLETTE) {
      for (const qui of [u.admin, u.tech, u.mag, u.lecteur]) await refuse(appel(qui, f, args[f]), '42501', 'ROLE_INTERDIT')
      await refuse(appel(u.inactif, f, args[f]), '42501', 'COMPTE_INACTIF')
    }
    for (const f of [...RPC_TABLETTE, ...RPC_ADMIN, 'etat_tablette']) {
      const [d] = await base.sql(`SELECT has_function_privilege('anon', oid, 'EXECUTE') AS anon, has_function_privilege('authenticated', oid, 'EXECUTE') AS auth
                                    FROM pg_proc WHERE proname = $1`, [f])
      assert.deepEqual(d, { anon: false, auth: true }, f)
    }
    assert.equal((await appel(u.tablette, 'etat_tablette', { p_jeton: jeton })).session.personne.id, Number(u.tech.id), 'la session n\'a pas ete touchee')
  })

  test('liste des noms : personnes actives du site, id et nom seulement', async () => {
    const liste = await appel(u.tablette, 'lister_personnes_tablette')
    const ids = liste.map(p => p.id)
    for (const p of [u.tech, u.mag, u.sansCode, u.adminSite]) assert.ok(ids.includes(Number(p.id)))
    for (const p of [u.lecteur, u.inactif, u.techStmf, u.tablette, u.admin]) assert.ok(!ids.includes(Number(p.id)))
    for (const p of liste) assert.deepEqual(Object.keys(p).sort(), ['id', 'nom'])
    assert.ok(!JSON.stringify(liste).includes('@'))
    assert.deepEqual((await appel(u.tabletteStmf, 'lister_personnes_tablette')).map(p => p.id), [Number(u.techStmf.id)])
  })

  test('compte tablette : lit le stock et les prix, n\'ecrit rien par les voies ordinaires, meme session ouverte', async () => {
    await jetonDe()
    const id = await article('VOIES')
    await base.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, prix_ht) VALUES ($1, 'VOIES', 'Piece', 12.5)`, [SITE])
    const ordre = await appel(u.mag, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'M', pieces: [{ id, qte: 1 }] } })
    await base.commeUtilisateur(u.tablette, async c => {
      assert.equal((await c.query(`SELECT prix_ht FROM public.catalogues WHERE article_id = 'VOIES'`)).rows[0].prix_ht, 12.5)
      assert.equal((await c.query(`SELECT stock FROM public.stock_overrides WHERE article_id = 'VOIES'`)).rows[0].stock, 20)
      for (const [f, args] of [
        ['appliquer_mouvement', { p_site: SITE, p_article_id: id, p_article_name: 'x', p_type: 'sortie', p_quantite: 1 }],
        ['appliquer_mouvements', { p_site: SITE, p_type: 'entree', p_lignes: [{ article_id: id, quantite: 1 }] }],
        ['corriger_stock', { p_site: SITE, p_article_id: id, p_nouveau_stock: 1 }], ['supprimer_stock', { p_site: SITE, p_article_id: id }],
        ['definir_seuil', { p_article_id: id, p_site_id: SITE, p_seuil_min: 1, p_seuil_min_equivalence: 1 }],
        ['creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'M' } }],
        ['maj_ordre_reparation', { p_id: ordre.id, p_version_attendue: 1, p_modifs: { notes: 'x' } }],
        ['sortir_piece_ordre', { p_ordre_id: ordre.id, p_article_id: id }]]) await refuse(rpc(c, f, args), '42501', 'ROLE_INTERDIT')
      assert.equal((await c.query(`UPDATE public.catalogues SET prix_ht = 1`)).rowCount, 0)
      assert.equal((await c.query(`DELETE FROM public.ordres_reparation`)).rowCount, 0)
      await refuse(c.query(`INSERT INTO public.or_temps_passe (or_id) VALUES ($1)`, [String(ordre.id)]), '42501')
      await refuse(c.query(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id)
                            VALUES ('VOIES', 'x', current_date, 1, 1, 1, $1)`, [SITE]), '42501')
    })
    assert.equal(await stock(id), 20)
  })

  test('declaration de tablette : compte lecteur seulement, role fige ensuite, desactivation immediate', async () => {
    await refuse(appel(u.admin, 'definir_tablette', { p_compte_id: u.mag.id, p_active: true }), '22023', 'COMPTE_NON_ELIGIBLE')
    const t = await base.creerUtilisateur({ role: 'lecteur', site: SITE })
    assert.equal((await appel(t, 'etat_tablette')).tablette, false)
    await appel(u.admin, 'definir_tablette', { p_compte_id: t.id, p_active: true })
    assert.deepEqual(await appel(t, 'etat_tablette'), { tablette: true, site: SITE, nom: 'lecteur Test', session: null })
    await refuse(base.commeUtilisateur(u.admin, c => c.query(`UPDATE public.utilisateurs SET role = 'magasinier' WHERE id = $1`, [t.id])), '42501', 'TABLETTE_ROLE_FIGE')
    const jeton = await jetonDe(u.tech, t)
    await appel(u.admin, 'definir_tablette', { p_compte_id: t.id, p_active: false })
    await refuse(appel(t, 'prolonger_session_tablette', { p_jeton: jeton }), '42501', 'ROLE_INTERDIT')
    await base.commeUtilisateur(u.admin, c => c.query(`UPDATE public.utilisateurs SET role = 'magasinier' WHERE id = $1`, [t.id]))
    for (const qui of [u.tech, u.admin, u.lecteur]) assert.deepEqual(await appel(qui, 'etat_tablette'), { tablette: false })
  })

  // ── Blocage ─────────────────────────────────────────────────────────────────
  test('blocage : meme suite de reponses avec ou sans code ; bon code refuse pendant le blocage ; deblocage par admin', async () => {
    const avec = await personne()
    const sans = await base.creerUtilisateur({ role: 'technicien', site: SITE })
    const suite = async p => { const r = []; for (let i = 0; i < 6; i++) r.push(await ouvrir(p, FAUX)); return r.map(x => ({ ...x, attendre_s: x.attendre_s && 'n' })) }
    const [a, b] = [await suite(avec), await suite(sans)]
    assert.deepEqual(a, b)
    assert.deepEqual(a.map(x => x.motif), [...Array(4).fill('CODE_REFUSE'), 'PERSONNE_BLOQUEE', 'PERSONNE_BLOQUEE'])
    const bloque = await ouvrir(avec)
    assert.equal(bloque.ok, false)
    assert.ok(bloque.attendre_s > 880 && bloque.attendre_s <= 900 && !('jeton' in bloque))
    const etat = (await appel(u.admin, 'etat_codes_atelier', { p_site: SITE })).personnes
    assert.ok(etat.find(p => p.id === Number(avec.id)).bloque_jusqua)
    assert.deepEqual(etat.filter(p => [Number(avec.id), Number(sans.id)].includes(p.id)).map(p => p.code_defini).sort(), [false, true])
    await appel(u.admin, 'debloquer_code_atelier', { p_personne_id: avec.id })
    assert.equal((await ouvrir(avec)).ok, true)
  })

  test('blocage : temporaire, puis compteur remis a zero ; un succes remet aussi a zero', async () => {
    const p = await personne()
    for (let i = 0; i < 5; i++) await ouvrir(p, FAUX)
    await base.sql(`UPDATE public.wms_codes_atelier SET bloque_jusqua = clock_timestamp() - interval '1 second' WHERE personne_id = $1`, [p.id])
    assert.equal((await ouvrir(p, FAUX)).motif, 'CODE_REFUSE', 'nouvelle serie de 5 essais')
    assert.equal((await ouvrir(p)).ok, true)
    for (let i = 0; i < 4; i++) assert.equal((await ouvrir(p, FAUX)).motif, 'CODE_REFUSE')
    assert.equal((await ouvrir(p)).ok, true)
  })

  test('blocage : essais simultanes, depuis deux tablettes : jamais plus de 5 codes compares', async () => {
    const p = await personne()
    const r = await Promise.all(Array.from({ length: NB_SIMULTANES }, (_, i) => ouvrir(p, FAUX, i % 2 ? u.tablette : u.tablette2)))
    assert.equal(r.filter(x => x.motif === 'CODE_REFUSE').length, 4)
    assert.equal(r.filter(x => x.motif === 'PERSONNE_BLOQUEE').length, NB_SIMULTANES - 4)
    assert.deepEqual(await base.sql('SELECT echecs FROM public.wms_codes_atelier WHERE personne_id = $1', [p.id]), [{ echecs: 5 }])
    assert.equal((await ouvrir(p)).ok, false)
  })

  test('personne d\'un autre site, inactive, lecteur ou inconnue : refus ordinaire, sans trace', async () => {
    for (const id of [u.techStmf.id, u.inactif.id, u.lecteur.id, 999999, null]) {
      const r = await ouvrir({ id })
      assert.deepEqual([r.ok, r.motif], [false, 'CODE_REFUSE'])
    }
    assert.deepEqual(await base.sql('SELECT echecs FROM public.wms_codes_atelier WHERE personne_id = $1', [u.techStmf.id]), [{ echecs: 0 }])
    for (const c of [null, '', 'x'.repeat(5000)]) assert.equal((await ouvrir(u.sansCode, c)).ok, false)
    await appel(u.admin, 'debloquer_code_atelier', { p_personne_id: u.sansCode.id })
  })

  test('codes changes pendant des ouvertures de session et des sorties : aucun interblocage, stock exact', async () => {
    const p = await personne()
    const id = await article('CROISE', 100)
    const r = await Promise.allSettled(Array.from({ length: 24 }, async (_, i) => {
      const tablette = i % 2 ? u.tablette : u.tablette2
      if (i % 4 === 0) return appel(u.admin, 'definir_code_atelier', { p_personne_id: p.id, p_code: CODE })
      const { jeton } = await ouvrir(p, CODE, tablette)
      return sortir(jeton, id, { tablette, quantite: 1 })
    }))
    assert.deepEqual([...new Set(r.filter(x => x.status === 'rejected').map(x => x.reason.code))].filter(c => c !== 'WMS07'), [])
    const faites = r.filter(x => x.status === 'fulfilled' && x.value.stocks).length
    assert.ok(faites > 0)
    assert.equal(await stock(id), 100 - faites)
  })

  // ── Session ─────────────────────────────────────────────────────────────────
  test('session : 2 minutes sans action, prolongee par une action, fin manuelle', async () => {
    const id = await article('SESSION')
    const jeton = await jetonDe()
    await vieillirSession(110)
    await sortir(jeton, id)
    await vieillirSession(110)
    assert.equal((await appel(u.tablette, 'prolonger_session_tablette', { p_jeton: jeton })).expire_dans_s, 120)
    await vieillirSession(121)
    assert.equal((await appel(u.tablette, 'etat_tablette', { p_jeton: jeton })).session, null)
    await refuse(appel(u.tablette, 'prolonger_session_tablette', { p_jeton: jeton }), 'WMS07', 'SESSION_INVALIDE')
    await refuse(sortir(jeton, id), 'WMS07', 'SESSION_INVALIDE')
    const suivant = await jetonDe()
    assert.equal(await appel(u.tablette, 'fermer_session_tablette', { p_jeton: jeton }), false, 'un ancien jeton ne ferme pas la session suivante')
    assert.equal(await appel(u.tablette, 'fermer_session_tablette', { p_jeton: suivant }), true)
    await refuse(sortir(suivant, id), 'WMS07', 'SESSION_INVALIDE')
    assert.equal(await stock(id), 18)
  })

  test('session : etat_tablette ne la prolonge pas', async () => {
    const jeton = await jetonDe()
    await vieillirSession(60)
    const { session } = await appel(u.tablette, 'etat_tablette', { p_jeton: jeton })
    assert.ok(session.expire_dans_s >= 55 && session.expire_dans_s <= 60)
    assert.deepEqual(session.personne, { id: Number(u.tech.id), nom: 'Paul Martin' })
  })

  test('jeton vole, absent ou invente : inutilisable depuis une autre tablette ou un autre compte', async () => {
    const id = await article('VOL')
    const jeton = await jetonDe()
    await jetonDe(u.mag, u.tablette2)
    for (const tablette of [u.tablette2, u.tabletteStmf]) await refuse(sortir(jeton, id, { tablette }), 'WMS07', 'SESSION_INVALIDE')
    await refuse(sortir(jeton, id, { tablette: u.mag }), '42501', 'ROLE_INTERDIT')
    for (const faux of [null, '', 'x', jeton.slice(1), jeton.toUpperCase() + 'A']) await refuse(sortir(faux, id), 'WMS07', 'SESSION_INVALIDE')
    assert.equal(await stock(id), 20)
    await sortir(jeton, id)
  })

  test('ouvrir une session remplace la precedente sur la meme tablette', async () => {
    const id = await article('REMPLACE')
    const ancien = await jetonDe(u.tech)
    const nouveau = await jetonDe(u.mag)
    await refuse(sortir(ancien, id), 'WMS07', 'SESSION_INVALIDE')
    await sortir(nouveau, id)
    assert.equal((await mouvements(id))[0].auteur, 'Lea Durand')
  })

  test('personne desactivee, passee lecteur ou changee de site, tablette changee de site : session coupee aussitot', async () => {
    const id = await article('COUPE')
    for (const modif of [`actif = false`, `role = 'lecteur'`, `site_id = 'stmf'`]) {
      const p = await personne()
      const jeton = await jetonDe(p)
      await base.sql(`UPDATE public.utilisateurs SET ${modif} WHERE id = $1`, [p.id])
      await refuse(sortir(jeton, id), 'WMS07', 'SESSION_INVALIDE')
    }
    const jeton = await jetonDe()
    await base.sql(`UPDATE public.utilisateurs SET site_id = 'stmf' WHERE id = $1`, [u.tablette.id])
    try { await refuse(sortir(jeton, id), 'WMS07', 'SESSION_INVALIDE') } finally {
      await base.sql(`UPDATE public.utilisateurs SET site_id = $2 WHERE id = $1`, [u.tablette.id, SITE])
    }
    assert.equal(await stock(id), 20)
  })

  // ── Ecritures ───────────────────────────────────────────────────────────────
  test('sortie : au nom de la personne, tablette tracee, identite de la tablette rendue ensuite', async () => {
    const id = await article('ATTRIB')
    const jeton = await jetonDe()
    const cle = randomUUID()
    await base.commeUtilisateur(u.tablette, async c => {
      const r = await rpc(c, 'tablette_sortir', { p_destination: DESTINATION, p_jeton: jeton, p_cle: cle, p_motif: 'Atelier', p_lignes: [{ article_id: id, article_name: 'Piece', quantite: 1.5 }] })
      assert.deepEqual(r.stocks, { ATTRIB: 18.5 })
      assert.equal((await c.query('SELECT auth.uid() AS id')).rows[0].id, u.tablette.auth_id)
      await c.query('BEGIN')
      await rpc(c, 'tablette_sortir', { p_destination: DESTINATION, p_jeton: jeton, p_cle: randomUUID(), p_lignes: [{ article_id: id, quantite: 1 }] })
      assert.equal((await c.query('SELECT auth.uid() AS id, public.get_my_role() AS role')).rows[0].role, 'lecteur', 'dans la meme transaction')
      await refuse(rpc(c, 'appliquer_mouvement', { p_site: SITE, p_article_id: id, p_article_name: 'x', p_type: 'sortie', p_quantite: 1 }), '42501', 'ROLE_INTERDIT')
      await c.query('ROLLBACK')
    })
    const [m, ...autres] = await mouvements(id)
    assert.equal(autres.length, 0)
    assert.deepEqual([m.type, m.auteur, m.motif, m.site_id, m.prix_unitaire], ['sortie', 'Paul Martin', 'Atelier', SITE, null])
    const [j] = await base.sql('SELECT * FROM public.wms_journal_tablette WHERE cle = $1', [cle])
    assert.deepEqual([j.operation, j.personne, Number(j.personne_id), j.tablette, Number(j.tablette_id), j.site_id, j.objet],
      ['tablette_sortir', 'Paul Martin', Number(u.tech.id), 'Tablette Atelier', Number(u.tablette.id), SITE, { mouvements: [Number(m.id)] }])
  })

  test('sortie : jamais une entree, une reference reservee ou un stock negatif ; un refus n\'ecrit rien', async () => {
    const id = await article('REFUS')
    const jeton = await jetonDe()
    const avec = ligne => appel(u.tablette, 'tablette_sortir', { p_destination: DESTINATION, p_jeton: jeton, p_cle: randomUUID(), p_lignes: [{ article_id: id, quantite: 1 }, { article_id: id, quantite: 1, ...ligne }] })
    await refuse(avec({ type: 'entree' }), '42501', 'ROLE_INTERDIT')
    await refuse(avec({ num_bl: 'BL1' }), '22023', 'PARAMETRE_INVALIDE')
    await refuse(avec({ reference: 'INVENTAIRE' }), '22023', 'PARAMETRE_INVALIDE')
    await refuse(avec({ quantite: -5 }), '22023', 'PARAMETRE_INVALIDE')
    await refuse(avec({ quantite: 50 }), 'WMS01', 'STOCK_INSUFFISANT')
    for (const p_lignes of [null, {}, [], 3]) {
      await refuse(appel(u.tablette, 'tablette_sortir', { p_destination: DESTINATION, p_jeton: jeton, p_cle: randomUUID(), p_lignes: p_lignes === null ? null : JSON.stringify(p_lignes) }), '22023')
    }
    await refuse(sortir(jeton, id, { cle: null }), '22023', 'PARAMETRE_INVALIDE')
    assert.equal(await stock(id), 20)
    assert.deepEqual(await mouvements(id), [])
  })

  test('OR : creer, modifier, sortir une piece, avec trace ; un OR d\'un autre site est introuvable, meme pour un admin', async () => {
    const id = await article('OR-PIECE')
    const jeton = await jetonDe(u.adminSite)
    const cles = [randomUUID(), randomUUID(), randomUUID()]
    const ordre = await appel(u.tablette, 'tablette_creer_ordre', { p_jeton: jeton, p_cle: cles[0], p_donnees: { machine: 'Bourreuse', pieces: [{ id, name: 'Piece', qte: 3 }] } })
    assert.match(ordre.numero, /^OR\d{10}$/)
    assert.equal(ordre.site_id, SITE)
    const maj = await appel(u.tablette, 'tablette_modifier_ordre', { p_jeton: jeton, p_cle: cles[1], p_id: ordre.id, p_version_attendue: ordre.version, p_modifs: { statut: 'en_cours' } })
    assert.equal(maj.statut, 'en_cours')
    const sortie = await appel(u.tablette, 'tablette_sortir_piece', { p_jeton: jeton, p_cle: cles[2], p_ordre_id: ordre.id, p_article_id: id })
    assert.deepEqual([sortie.stock, sortie.mouvement.auteur, sortie.ordre.pieces[0].sortie], [17, 'Ada Chef', true])
    const j = await base.sql('SELECT operation, personne, objet FROM public.wms_journal_tablette WHERE cle = ANY($1) ORDER BY id', [cles])
    assert.deepEqual(j.map(l => [l.operation, l.personne, l.objet.ordre]),
      ['tablette_creer_ordre', 'tablette_modifier_ordre', 'tablette_sortir_piece'].map(o => [o, 'Ada Chef', ordre.id]))
    assert.deepEqual(j[1].objet.champs, ['statut'])
    await refuse(appel(u.tablette, 'tablette_modifier_ordre', { p_jeton: jeton, p_cle: randomUUID(), p_id: ordre.id, p_version_attendue: 1, p_modifs: { notes: 'x' } }), 'WMS02', 'CONFLIT_VERSION')

    await article(id, 9, 'stmf')
    const ailleurs = await appel(u.admin, 'creer_ordre_reparation', { p_site: 'stmf', p_donnees: { machine: 'M', pieces: [{ id, qte: 1 }] } })
    await refuse(appel(u.tablette, 'tablette_modifier_ordre', { p_jeton: jeton, p_cle: randomUUID(), p_id: ailleurs.id, p_version_attendue: 1, p_modifs: { notes: 'x' } }), 'WMS03', 'ORDRE_INTROUVABLE')
    await refuse(appel(u.tablette, 'tablette_sortir_piece', { p_jeton: jeton, p_cle: randomUUID(), p_ordre_id: ailleurs.id, p_article_id: id }), 'WMS03', 'ORDRE_INTROUVABLE')
    assert.equal(await stock(id, 'stmf'), 9)
  })

  test('identite lue dans request.jwt.claims seul (forme de Supabase) : meme attribution', async () => {
    const id = await article('CLAIMS')
    const jeton = await jetonDe()
    const [{ def }] = await base.sql(`SELECT pg_get_functiondef('auth.uid()'::regprocedure) AS def`)
    await base.sql(`CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT COALESCE(
      NULLIF(current_setting('request.jwt.claim.sub', true), ''), NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $f$`)
    try {
      await base.commeUtilisateur(u.tablette, async c => {
        await c.query(`SELECT set_config('request.jwt.claim.sub', '', false)`)
        await rpc(c, 'tablette_sortir', { p_destination: DESTINATION, p_jeton: jeton, p_cle: randomUUID(), p_lignes: [{ article_id: id, quantite: 1 }] })
        assert.equal((await c.query('SELECT auth.uid() AS id')).rows[0].id, u.tablette.auth_id)
      })
    } finally { await base.sql(def) }
    assert.equal((await mouvements(id))[0].auteur, 'Paul Martin')
  })

  // ── Renvois ─────────────────────────────────────────────────────────────────
  test('renvoi : compte une fois, session expiree, fermee ou reprise par une autre personne', async () => {
    const id = await article('RENVOI')
    const jeton = await jetonDe()
    const cle = randomUUID()
    const premier = await sortir(jeton, id, { cle })
    await vieillirSession(600)
    assert.deepEqual(await sortir(jeton, id, { cle }), premier, 'session expiree')
    const autre = await jetonDe(u.mag)
    assert.deepEqual(await sortir(autre, id, { cle }), premier, 'autre personne')
    await appel(u.tablette, 'fermer_session_tablette', { p_jeton: autre })
    assert.deepEqual(await sortir(null, id, { cle }), premier, 'sans session')
    await refuse(sortir(jeton, id, { cle, quantite: 3 }), 'WMS06', 'CLE_REUTILISEE')
    assert.equal(await stock(id), 18)
    assert.equal((await mouvements(id)).length, 1)
    assert.equal((await base.sql('SELECT count(*)::int AS n FROM public.wms_journal_tablette WHERE cle = $1', [cle]))[0].n, 1)
  })

  test('renvoi : refuse faute de session, la cle reste libre et sert une fois apres reconnexion', async () => {
    const id = await article('LIBRE')
    const cle = randomUUID()
    const jeton = await jetonDe()
    await vieillirSession(600)
    await refuse(sortir(jeton, id, { cle }), 'WMS07', 'SESSION_INVALIDE')
    await sortir(await jetonDe(), id, { cle })
    await sortir(jeton, id, { cle })
    assert.equal(await stock(id), 18)
  })

  test('renvoi : meme cle envoyee en parallele, et creation / modification d\'OR renvoyees apres expiration', async () => {
    const id = await article('PARALLELE')
    const jeton = await jetonDe()
    const cle = randomUUID()
    const r = await Promise.all(Array.from({ length: 8 }, () => sortir(jeton, id, { cle })))
    for (const x of r) assert.deepEqual(x, r[0])
    assert.equal(await stock(id), 18)
    const creation = { p_jeton: jeton, p_cle: randomUUID(), p_donnees: { machine: 'RENVOI-OR', pieces: [{ id, qte: 1 }] } }
    const ordre = await appel(u.tablette, 'tablette_creer_ordre', creation)
    const modif = { p_jeton: jeton, p_cle: randomUUID(), p_id: ordre.id, p_version_attendue: 1, p_modifs: { notes: 'vu' } }
    const maj = await appel(u.tablette, 'tablette_modifier_ordre', modif)
    const piece = { p_jeton: jeton, p_cle: randomUUID(), p_ordre_id: ordre.id, p_article_id: id }
    const sortie = await appel(u.tablette, 'tablette_sortir_piece', piece)
    await vieillirSession(600)
    assert.deepEqual(await appel(u.tablette, 'tablette_creer_ordre', creation), ordre)
    assert.deepEqual(await appel(u.tablette, 'tablette_modifier_ordre', modif), maj)
    assert.deepEqual(await appel(u.tablette, 'tablette_sortir_piece', piece), sortie)
    assert.equal(await stock(id), 17)
    assert.equal((await base.sql(`SELECT count(*)::int AS n FROM public.ordres_reparation WHERE machine = 'RENVOI-OR'`))[0].n, 1)
  })

  test('OR termine depuis plus de 24 h : la tablette ne le modifie plus', async () => {
    const [o] = await base.sql(`INSERT INTO public.ordres_reparation (numero, machine, site_id, statut, date_cloture)
      VALUES ('TAB-VERROU', 'Pelle', $1, 'termine', now() - interval '25 hours') RETURNING id, version`, [SITE])
    await assert.rejects(appel(u.tablette, 'tablette_modifier_ordre', { p_jeton: await jetonDe(), p_id: o.id, p_version_attendue: o.version, p_modifs: { statut: 'en_cours' }, p_cle: randomUUID() }),
      e => e.hint === 'ORDRE_VERROUILLE')
  })
})

describe('27 — tablette : application, rejeu et retour arriere', { timeout: 120_000 }, () => {
  let base
  before(async () => { base = await demarrerBase({ migration: false }) })
  after(() => base?.arreter())

  const schema = async () => ({
    fonctions: await base.sql(`SELECT p.oid::regprocedure::text AS f, md5(pg_get_functiondef(p.oid)) AS h, p.proacl::text AS acl FROM pg_proc p
                                WHERE p.pronamespace = 'public'::regnamespace ORDER BY 1`),
    colonnes: await base.sql(`SELECT table_name, column_name, data_type FROM information_schema.columns
                               WHERE table_schema = 'public' AND table_name <> 'wms_journal_tablette' ORDER BY 1, 2`),
    droits: await base.sql(`SELECT relname, relacl::text AS acl FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname NOT LIKE 'wms_journal_tablette%' ORDER BY 1`),
    politiques: await base.sql(`SELECT tablename, policyname, cmd, qual, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename <> 'wms_journal_tablette' ORDER BY 1, 2`),
    declencheurs: await base.sql(`SELECT tgrelid::regclass::text AS t, tgname::text AS nom FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1, 2`),
  })

  test('refusee sans la migration precedente ; ne change aucun objet existant ; retour arriere exact, journal garde ; rejouable', async () => {
    const executer = async chemin => {
      const c = await base.pool.connect()
      try { await c.query(lire(chemin)) } catch (e) { await c.query('ROLLBACK'); throw e } finally { c.release() }
    }
    await refuse(executer(MIGRATION), 'WMS09')
    // Conditions de Supabase : tout objet cree dans public est ouvert par defaut a anon et authenticated.
    await base.sql(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
                    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
                    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;`)
    for (const f of listerMigrations().filter(f => f < MIGRATION)) await executer(f)
    const avant = await schema()
    await executer(MIGRATION)
    const apres = await schema()
    for (const f of avant.fonctions) assert.deepEqual(apres.fonctions.find(x => x.f === f.f), f, 'fonction existante modifiee')
    assert.deepEqual(await base.sql(`SELECT relname::text FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname LIKE 'wms\\_%' AND relkind IN ('r', 'S')
      AND (CASE relkind WHEN 'r' THEN has_table_privilege('anon', oid, 'SELECT, INSERT, UPDATE, DELETE') OR has_table_privilege('authenticated', oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
                        ELSE has_sequence_privilege('authenticated', oid, 'USAGE, SELECT, UPDATE') OR has_sequence_privilege('anon', oid, 'USAGE, SELECT, UPDATE') END)`), [])

    const admin = await base.creerUtilisateur({ role: 'admin', site: SITE })
    const tech = await base.creerUtilisateur({ role: 'technicien', site: SITE })
    const tablette = await base.creerUtilisateur({ role: 'lecteur', site: SITE })
    await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('RET', $1, 5)`, [SITE])
    await base.commeUtilisateur(admin, async c => {
      await rpc(c, 'definir_tablette', { p_compte_id: tablette.id, p_active: true })
      await rpc(c, 'definir_code_atelier', { p_personne_id: tech.id, p_code: CODE })
    })
    await executer(MIGRATION)   // rejeu : codes et tablettes conserves
    await base.commeUtilisateur(tablette, async c => {
      const { jeton } = await rpc(c, 'ouvrir_session_tablette', { p_personne_id: tech.id, p_code: CODE })
      await rpc(c, 'tablette_sortir', { p_jeton: jeton, p_cle: randomUUID(), p_lignes: [{ article_id: 'RET', quantite: 1 }] })
    })

    await executer(RETOUR)
    assert.deepEqual(await schema(), avant)
    assert.equal((await base.sql('SELECT count(*)::int AS n FROM public.wms_journal_tablette'))[0].n, 1)
    await refuse(base.commeUtilisateur(tablette, c => rpc(c, 'appliquer_mouvement',
      { p_site: SITE, p_article_id: 'RET', p_article_name: 'x', p_type: 'sortie', p_quantite: 1 })), '42501', 'ROLE_INTERDIT')
    await executer(RETOUR)      // rejouable
    await executer(MIGRATION)
    assert.equal((await base.sql('SELECT count(*)::int AS n FROM public.wms_journal_tablette'))[0].n, 1)
    assert.deepEqual((await schema()).fonctions, apres.fonctions)
    for (const chemin of [MIGRATION, RETOUR]) assert.match(lire(chemin), /BEGIN;\s*SET LOCAL lock_timeout = '5s';\s*SET LOCAL statement_timeout = '60s';/)
  })
})
