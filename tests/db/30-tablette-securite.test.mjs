// Suites de la relecture de securite de la tablette : essais de code bornes, sorties sans stock invente,
// duree absolue de session, garde contre « Prefer: tx=rollback », techniciens choisis dans la liste.
import { test, describe, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { demarrerBase } from './harness.mjs'

const SITE = 'claisse_rail'
const CODE = '7391'
const FAUX = '8462'
const PLAFOND = 40
async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const { rows } = await client.query(`SELECT to_jsonb(r) AS r FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')}) r`,
    cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c])))
  return rows[0].r
}
const refuse = (promesse, code, hint) => assert.rejects(promesse, e => {
  assert.equal(e.code, code, e.message)
  if (hint) assert.equal(e.hint, hint, e.message)
  return true
})

describe('30 — tablette : relecture de securite', { timeout: 240_000 }, () => {
  let base
  const u = {}
  const appel = (qui, nom, args) => base.commeUtilisateur(qui, c => rpc(c, nom, args))
  const ouvrir = (id, code = CODE, t = u.t1) => appel(t, 'ouvrir_session_tablette', { p_personne_id: id, p_code: code })
  const jeton = async (p = u.paul, t = u.t1) => (await ouvrir(p.id, CODE, t)).jeton
  const finBlocage = p => base.sql(`UPDATE public.wms_codes_atelier SET bloque_jusqua = clock_timestamp() - interval '1 second' WHERE personne_id = $1`, [p.id])
  const creerOr = donnees => appel(u.mag, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'Pelle', ...donnees } })
  const modifier = (j, o, p_modifs, version = o.version, t = u.t1) => appel(t, 'tablette_modifier_ordre',
    { p_jeton: j, p_id: o.id, p_version_attendue: version, p_modifs, p_cle: randomUUID() })
  before(async () => {
    base = await demarrerBase()
    const creer = async (cle, o) => { u[cle] = await base.creerUtilisateur({ site: SITE, ...o }) }
    await creer('admin', { role: 'admin', site: 'clmtp_sable' })
    await creer('paul', { role: 'technicien', prenom: 'Paul', nom: 'Martin' })
    await creer('lea', { role: 'technicien', prenom: 'Lea', nom: 'Durand' })
    await creer('mag', { role: 'magasinier', prenom: 'Max', nom: 'Magasin' })
    await creer('t1', { role: 'lecteur' })
    await creer('t2', { role: 'lecteur' })
    for (const t of ['t1', 't2']) await appel(u.admin, 'definir_tablette', { p_compte_id: u[t].id, p_active: true })
    for (const p of ['paul', 'lea']) await appel(u.admin, 'definir_code_atelier', { p_personne_id: u[p].id, p_code: CODE })
  })
  beforeEach(() => base.sql(`UPDATE public.wms_tablettes SET echecs = '{}'`))
  after(() => base?.arreter())

  test('le blocage d\'une personne double a chaque serie, jusqu\'a 4 h ; code juste ou admin : retour a 15 min', async () => {
    const serie = async () => { let r; for (let i = 0; i < 5; i++) r = await ouvrir(u.lea.id, FAUX); return Math.round(r.attendre_s / 60) }
    const durees = []
    for (let i = 0; i < 6; i++) {
      await base.sql(`UPDATE public.wms_tablettes SET echecs = '{}'`)
      durees.push(await serie())
      await finBlocage(u.lea)
    }
    assert.deepEqual(durees, [15, 30, 60, 120, 240, 240])
    assert.equal((await ouvrir(u.lea.id)).ok, true)
    assert.equal(await serie(), 15)
    await finBlocage(u.lea)
    assert.equal(await serie(), 30)
    await appel(u.admin, 'debloquer_code_atelier', { p_personne_id: u.lea.id })
    assert.equal(await serie(), 15)
    await appel(u.admin, 'debloquer_code_atelier', { p_personne_id: u.lea.id })
  })

  test('plafond par tablette : inconnus compris, code juste sans effet dessus, essais simultanes, autre tablette libre, deblocage admin', async () => {
    for (let i = 0; i < 30; i++) assert.equal((await ouvrir(900000 + i, FAUX)).motif, 'CODE_REFUSE')
    assert.equal((await ouvrir(u.paul.id)).ok, true)
    const r = await Promise.all(Array.from({ length: 20 }, (_, i) => ouvrir(910000 + i, FAUX)))
    assert.equal(r.filter(x => x.motif === 'CODE_REFUSE').length, 10, '40 codes compares, pas un de plus')
    assert.equal(r.filter(x => x.motif === 'TABLETTE_BLOQUEE').length, 10)
    const bloque = await ouvrir(u.paul.id)
    assert.deepEqual([bloque.ok, bloque.motif], [false, 'TABLETTE_BLOQUEE'])
    assert.ok(bloque.attendre_s > 86000 && bloque.attendre_s <= 86400)
    assert.equal((await ouvrir(u.paul.id, CODE, u.t2)).ok, true)
    const etat = (await appel(u.admin, 'etat_codes_atelier', { p_site: SITE })).tablettes.find(t => t.id === Number(u.t1.id))
    assert.equal(etat.echecs_24h, PLAFOND)
    assert.ok(etat.bloque_jusqua)
    for (const qui of [u.paul, u.t1]) await refuse(appel(qui, 'debloquer_tablette', { p_compte_id: u.t1.id }), '42501', 'ROLE_INTERDIT')
    assert.equal(await appel(u.admin, 'debloquer_tablette', { p_compte_id: u.t1.id }), true)
    assert.equal(await appel(u.admin, 'debloquer_tablette', { p_compte_id: u.t1.id }), false)
    assert.equal((await ouvrir(u.paul.id)).ok, true)
  })

  test('plafond sur 24 h glissantes : les echecs anciens ne comptent plus', async () => {
    await base.sql(`UPDATE public.wms_tablettes SET echecs = array_fill(clock_timestamp() - interval '25 hours', ARRAY[$2::int]) WHERE compte_id = $1`, [u.t1.id, PLAFOND])
    assert.equal((await ouvrir(900001, FAUX)).motif, 'CODE_REFUSE')
    assert.equal((await base.sql('SELECT cardinality(echecs) AS n FROM public.wms_tablettes WHERE compte_id = $1', [u.t1.id]))[0].n, 1)
  })

  test('en-tete Prefer tx= : refuse avant tout controle ; reglage absent, vide ou illisible accepte', async () => {
    const avec = entetes => base.commeUtilisateur(u.t1, async c => {
      await c.query(`SELECT set_config('request.headers', $1, false)`, [entetes])
      try { return await rpc(c, 'ouvrir_session_tablette', { p_personne_id: u.paul.id, p_code: CODE }) }
      finally { await c.query(`SELECT set_config('request.headers', '', false)`) }
    })
    for (const p of ['tx=rollback', 'return=minimal, TX = Rollback', 'tx=commit', 'count=exact;tx\t=x']) {
      for (const cle of ['prefer', 'Prefer']) {
        await assert.rejects(avec(JSON.stringify({ [cle]: p })), e => e.hint === 'PREFERENCE_REFUSEE' && e.code === '22023' && !/Paul|7391/.test(e.message + e.detail))
      }
    }
    await refuse(avec('{"prefer":"tx=rollback","prefer":"return=minimal"}'), '22023', 'PREFERENCE_REFUSEE')
    for (const e of ['', '{', '[]', '3', 'null', '{}', '{"prefer":null}', '{"prefer":"return=representation"}', '{"x":"tx=rollback"}']) assert.equal((await avec(e)).ok, true, e)
  })

  test('session : une heure au plus depuis l\'ouverture, meme active', async () => {
    const j = await jeton()
    const age = min => base.sql(`UPDATE public.wms_sessions_tablette SET ouverte_le = clock_timestamp() - make_interval(mins => $2), derniere_action = clock_timestamp() WHERE tablette_id = $1`, [u.t1.id, min])
    await age(59)
    const { expire_dans_s: reste } = await appel(u.t1, 'prolonger_session_tablette', { p_jeton: j })
    assert.ok(reste > 50 && reste <= 60, String(reste))
    assert.ok((await appel(u.t1, 'etat_tablette', { p_jeton: j })).session.expire_dans_s <= 60)
    await age(60)
    assert.equal((await appel(u.t1, 'etat_tablette', { p_jeton: j })).session, null)
    await refuse(appel(u.t1, 'prolonger_session_tablette', { p_jeton: j }), 'WMS07', 'SESSION_INVALIDE')
  })

  test('sortie : champs hors liste refuses, article inconnu de la base refuse, rien n\'est cree', async () => {
    const j = await jeton()
    const sortir = l => appel(u.t1, 'tablette_sortir', { p_destination: '{"type":"autre","texte":"Atelier"}', p_jeton: j,p_cle: randomUUID(), p_lignes: [l] })
    for (const c of [{ stock_initial: 100000 }, { consommer_fifo: false }, { prix_unitaire: 1 }, { num_bl: 'B' }, { n_importe: 1 }]) {
      await refuse(sortir({ article_id: 'INCONNU', quantite: 1, ...c }), '22023', 'PARAMETRE_INVALIDE')
    }
    await refuse(sortir({ article_id: 'INCONNU', quantite: 1 }), 'WMS03', 'ARTICLE_INCONNU')
    const o = await creerOr({ pieces: [{ id: 'INCONNU', name: 'x', qte: 1 }] })
    const piece = { p_jeton: j, p_ordre_id: o.id, p_article_id: 'INCONNU', p_cle: randomUUID() }
    await refuse(appel(u.t1, 'tablette_sortir_piece', piece), 'WMS03', 'ARTICLE_INCONNU')
    await refuse(appel(u.t1, 'tablette_sortir_piece', { ...piece, p_stock_initial: 5 }), '42883')
    assert.deepEqual(await base.sql(`SELECT 1 FROM public.stock_overrides WHERE article_id = 'INCONNU'`), [])
    await base.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, stock) VALUES ($1, 'CATA', 'Filtre', 7), ('stmf', 'AILLEURS', 'x', 7)`, [SITE])
    assert.deepEqual((await sortir({ article_id: 'CATA', article_name: 'Filtre', quantite: 2, fournisseur: 'F', type: 'sortie' })).stocks, { CATA: 5 })
    await refuse(sortir({ article_id: 'AILLEURS', quantite: 1 }), 'WMS03', 'ARTICLE_INCONNU')
  })

  test('2e technicien : ajoute, change, retire par le principal ; nom de la liste, jamais deux fois le meme, versions protegees', async () => {
    const j = await jeton()
    let o = await creerOr({ technicien: 'Paul Martin' })
    const suivant = await modifier(j, o, { technicien2: ' lea   DURAND ' })
    assert.deepEqual([suivant.technicien2, suivant.techniciens_retires], ['Lea Durand', []], 'ecriture de la liste')
    await refuse(modifier(j, o, { technicien2: 'Max Magasin' }), 'WMS02', 'CONFLIT_VERSION')
    o = suivant
    await refuse(modifier(j, o, { technicien2: 'paul martin' }), '22023', 'TECHNICIEN_EN_DOUBLE')
    await refuse(modifier(j, o, { technicien2: 'Jean Inconnu' }), '22023', 'TECHNICIEN_INCONNU')
    o = await modifier(j, o, { technicien2: 'Max Magasin' })
    assert.equal(o.technicien2, 'Max Magasin')
    await base.sql(`INSERT INTO public.or_temps_passe (or_id, technicien, duree_heures, statut) VALUES ($1, 'max magasin', 1.5, 'termine')`, [String(o.id)])
    await base.sql(`INSERT INTO public.or_temps_passe (or_id, technicien, started_at, statut) VALUES ($1, 'Max Magasin', now(), 'en_cours')`, [String(o.id)])
    o = await modifier(j, o, { technicien2: '' })
    assert.equal(o.technicien2, '')
    assert.deepEqual(o.techniciens_retires, [{ nom: 'Max Magasin', chrono_en_cours: true, heures: 1.5 }])
    assert.equal((await base.sql('SELECT count(*)::int AS n FROM public.or_temps_passe WHERE or_id = $1', [String(o.id)]))[0].n, 2)
    const j2 = await jeton(u.lea, u.t2)
    const r = await Promise.allSettled([modifier(j, o, { technicien2: 'Lea Durand' }), modifier(j2, o, { technicien2: 'Max Magasin' }, o.version, u.t2)])
    assert.deepEqual(r.map(x => x.status).sort(), ['fulfilled', 'rejected'])
    assert.equal(r.find(x => x.status === 'rejected').reason.code, 'WMS02')
  })

  test('techniciens : un ancien nom hors liste reste modifiable ailleurs ; creation controlee ; comptes ordinaires libres', async () => {
    const j = await jeton()
    const o = await creerOr({ technicien: 'Ancien Interimaire', technicien2: 'Ancien Interimaire' })
    const m = await modifier(j, o, { notes: 'vu' })
    assert.equal(m.technicien, 'Ancien Interimaire')
    assert.equal((await modifier(j, m, { technicien: 'Ancien Interimaire', technicien2: 'Lea Durand' })).technicien, 'Ancien Interimaire')
    const creer = d => appel(u.t1, 'tablette_creer_ordre', { p_jeton: j, p_cle: randomUUID(), p_donnees: { machine: 'M', ...d } })
    await refuse(creer({ technicien: 'Paul Martin', technicien2: 'PAUL MARTIN' }), '22023', 'TECHNICIEN_EN_DOUBLE')
    await refuse(creer({ technicien: 'Jean Inconnu' }), '22023', 'TECHNICIEN_INCONNU')
    assert.equal((await creer({ technicien: 'paul martin' })).technicien, 'Paul Martin')
    const km = await modifier(j, await creerOr(), { kilometrage: 1234, heures_moteur: 56.5 })
    assert.deepEqual([km.kilometrage, km.heures_moteur], [1234, 56.5])
  })
})
