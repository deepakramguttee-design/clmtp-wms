// Chronometre d'OR depuis la tablette : jeton et cle obligatoires, heure de la base, un chrono par personne et par OR.
// Heures saisies et corrigees par leur auteur seul. Cloture d'OR : tous les chronos s'arretent.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { demarrerBase, listerMigrations } from './harness.mjs'
import { heuresOuvreesEntre, secondesOuvreesEntre } from '../../src/tempsOuvre.js'

process.env.TZ = 'Europe/Paris' // tempsOuvre.js calcule dans le fuseau du poste
const SITE = 'claisse_rail'
const CODE = '7391'
const MIGRATION = listerMigrations().find(f => f.endsWith('_chrono_tablette.sql'))
const RETOUR = MIGRATION?.replace(/migrations([\\/])/, 'rollback$1').replace(/\.sql$/, '.down.sql')
async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const { rows } = await client.query(`SELECT to_jsonb(r) AS r FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')}) r`,
    cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c])))
  return rows[0].r
}
/** Il y a n jours, a Paris (AAAA-MM-JJ). */
const JOUR = n => new Date(Date.now() - n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' })
const refuse = (promesse, code, hint) => assert.rejects(promesse, e => {
  assert.equal(e.code, code, e.message)
  if (hint) assert.equal(e.hint, hint, e.message)
  return true
})

describe('29 — chronometre depuis la tablette', { timeout: 180_000 }, () => {
  let base
  const u = {}
  const appel = (qui, nom, args) => base.commeUtilisateur(qui, c => rpc(c, nom, args))
  const jetonDe = async (p, tablette = u.t1) => (await appel(tablette, 'ouvrir_session_tablette', { p_personne_id: p.id, p_code: CODE })).jeton
  const creerOr = async (site = SITE) => (await appel(u.admin, 'creer_ordre_reparation', { p_site: site, p_donnees: { machine: 'Bourreuse' } }))
  const demarrer = (jeton, ordre, { tablette = u.t1, cle = randomUUID() } = {}) => appel(tablette, 'tablette_demarrer_chrono', { p_jeton: jeton, p_ordre_id: ordre.id, p_cle: cle })
  const arreter = (jeton, id, { tablette = u.t1, cle = randomUUID() } = {}) => appel(tablette, 'tablette_arreter_chrono', { p_jeton: jeton, p_chrono_id: id, p_cle: cle })
  const lister = (jeton, tablette = u.t1) => appel(tablette, 'tablette_chronos_en_cours', { p_jeton: jeton })
  const lignes = ordre => base.sql('SELECT * FROM public.or_temps_passe WHERE or_id = $1 ORDER BY id', [String(ordre.id)])
  const expirer = t => base.sql(`UPDATE public.wms_sessions_tablette SET derniere_action = clock_timestamp() - interval '10 minutes' WHERE tablette_id = $1`, [t.id])
  /** Insertion faite aujourd'hui par FicheOR (App.jsx), au nom d'un compte ordinaire. */
  const telephone = (qui, ordre, technicien = 'Autre Nom') => base.commeUtilisateur(qui, async c => (await c.query(
    `INSERT INTO public.or_temps_passe (or_id, type, started_at, statut, technicien) VALUES ($1, 'Révision', now(), 'en_cours', $2) RETURNING *`, [String(ordre.id), technicien])).rows[0])

  before(async () => {
    base = await demarrerBase({ sauf: ['_heures_fermer_ecriture.sql'] })   // l'ancien ecran, qui ecrit directement, est encore en service
    const creer = async (cle, o) => { u[cle] = await base.creerUtilisateur({ site: SITE, ...o }) }
    await creer('admin', { role: 'admin', site: 'clmtp_sable' })
    await creer('paul', { role: 'technicien', prenom: 'Paul', nom: 'Martin' })
    await creer('lea', { role: 'magasinier', prenom: 'Lea', nom: 'Durand' })
    await creer('t1', { role: 'lecteur', prenom: 'Tablette', nom: 'Atelier' })
    await creer('t2', { role: 'lecteur', prenom: 'Tablette', nom: 'Quai' })
    for (const t of ['t1', 't2']) await appel(u.admin, 'definir_tablette', { p_compte_id: u[t].id, p_active: true })
    for (const p of ['paul', 'lea']) await appel(u.admin, 'definir_code_atelier', { p_personne_id: u[p].id, p_code: CODE })
  })
  after(() => base?.arreter())

  test('demarrer, laisser expirer la session, retaper son code, arreter : heure de la base, nom et tablette traces', async () => {
    const ordre = await creerOr()
    const cles = [randomUUID(), randomUUID()]
    const { chrono, deja_en_cours } = await demarrer(await jetonDe(u.paul), ordre, { cle: cles[0] })
    assert.equal(deja_en_cours, false)
    assert.deepEqual([chrono.ordre_id, chrono.numero, chrono.machine, chrono.statut, chrono.oublie], [Number(ordre.id), ordre.numero, 'Bourreuse', 'en_cours', false])
    const [l] = await lignes(ordre)
    assert.deepEqual([l.technicien, l.type, l.statut, Number(l.personne_id), l.ended_at], ['Paul Martin', 'Révision', 'en_cours', Number(u.paul.id), null])
    assert.ok(Math.abs(Date.now() - l.started_at) < 60_000)
    await expirer(u.t1)
    const jeton = await jetonDe(u.paul, u.t2)
    assert.deepEqual((await lister(jeton, u.t2)).map(c => c.id), [chrono.id])
    const fin = (await arreter(jeton, chrono.id, { tablette: u.t2, cle: cles[1] })).chrono
    assert.equal(fin.statut, 'pause', 'meme statut que le bouton Pause de l\'app')
    assert.ok((await lignes(ordre))[0].ended_at >= l.started_at)
    assert.deepEqual(await lister(jeton, u.t2), [])
    const j = await base.sql('SELECT operation, personne, tablette, objet FROM public.wms_journal_tablette WHERE cle = ANY($1) ORDER BY id', [cles])
    assert.deepEqual(j.map(x => [x.operation, x.personne, x.tablette, x.objet.chrono]),
      [['tablette_demarrer_chrono', 'Paul Martin', 'Tablette Atelier', chrono.id], ['tablette_arreter_chrono', 'Paul Martin', 'Tablette Quai', chrono.id]])
    await refuse(arreter(jeton, chrono.id, { tablette: u.t2 }), 'WMS08', 'CHRONO_DEJA_ARRETE')
  })

  test('session et compte : jeton expire, vole ou absent, compte ordinaire, cle absente', async () => {
    const ordre = await creerOr()
    const jeton = await jetonDe(u.paul)
    const { chrono } = await demarrer(jeton, ordre)
    await jetonDe(u.lea, u.t2)
    await refuse(demarrer(jeton, ordre, { cle: null }), '22023', 'PARAMETRE_INVALIDE')
    for (const f of [() => demarrer(jeton, ordre, { tablette: u.t2 }), () => arreter(jeton, chrono.id, { tablette: u.t2 }), () => lister(jeton, u.t2), () => lister(null)]) await refuse(f(), 'WMS07', 'SESSION_INVALIDE')
    for (const qui of [u.paul, u.admin]) for (const f of [() => demarrer(jeton, ordre, { tablette: qui }), () => arreter(jeton, chrono.id, { tablette: qui }), () => lister(jeton, qui)]) await refuse(f(), '42501', 'ROLE_INTERDIT')
    await expirer(u.t1)
    for (const f of [() => demarrer(jeton, ordre), () => arreter(jeton, chrono.id), () => lister(jeton)]) await refuse(f(), 'WMS07', 'SESSION_INVALIDE')
    await refuse(base.commeAnonyme(c => rpc(c, 'tablette_chronos_en_cours', { p_jeton: jeton })), '42501')
    assert.equal((await lignes(ordre))[0].statut, 'en_cours', 'le chrono survit a la session')
  })

  test('lire ses chronos ne prolonge pas la session', async () => {
    const jeton = await jetonDe(u.paul)
    await base.sql(`UPDATE public.wms_sessions_tablette SET derniere_action = clock_timestamp() - interval '60 seconds' WHERE tablette_id = $1`, [u.t1.id])
    await lister(jeton)
    assert.ok((await appel(u.t1, 'etat_tablette', { p_jeton: jeton })).session.expire_dans_s <= 60)
  })

  test('deux personnes sur le meme OR ; chacune n\'arrete que le sien', async () => {
    const ordre = await creerOr()
    const [jp, jl] = [await jetonDe(u.paul), await jetonDe(u.lea, u.t2)]
    const p = (await demarrer(jp, ordre)).chrono
    const l = (await demarrer(jl, ordre, { tablette: u.t2 })).chrono
    assert.equal((await lignes(ordre)).filter(x => x.statut === 'en_cours').length, 2)
    await refuse(arreter(jp, l.id), 'WMS03', 'CHRONO_INTROUVABLE')
    await refuse(arreter(jp, 999999), 'WMS03', 'CHRONO_INTROUVABLE')
    await arreter(jp, p.id)
    assert.deepEqual((await lignes(ordre)).map(x => x.statut), ['pause', 'en_cours'])
  })

  test('departs simultanes de la meme personne depuis deux tablettes : un seul chrono', async () => {
    const ordre = await creerOr()
    const [a, b] = [await jetonDe(u.paul), await jetonDe(u.paul, u.t2)]
    const r = await Promise.all(Array.from({ length: 12 }, (_, i) => demarrer(i % 2 ? a : b, ordre, { tablette: i % 2 ? u.t1 : u.t2 })))
    assert.equal(new Set(r.map(x => x.chrono.id)).size, 1)
    assert.equal(r.filter(x => !x.deja_en_cours).length, 1)
    assert.equal((await lignes(ordre)).length, 1)
  })

  test('renvoi de cle : un seul effet, meme session expiree', async () => {
    const ordre = await creerOr()
    const jeton = await jetonDe(u.paul)
    const [c1, c2] = [randomUUID(), randomUUID()]
    const depart = await demarrer(jeton, ordre, { cle: c1 })
    const fin = await arreter(jeton, depart.chrono.id, { cle: c2 })
    await expirer(u.t1)
    assert.deepEqual(await demarrer(jeton, ordre, { cle: c1 }), depart, 'le renvoi du depart ne relance pas un chrono arrete')
    assert.deepEqual(await arreter(jeton, depart.chrono.id, { cle: c2 }), fin)
    assert.equal((await lignes(ordre)).length, 1)
  })

  test('OR d\'un autre site, inconnu, termine ou annule : refus ; la cloture a deja arrete le chrono', async () => {
    const ordre = await creerOr()
    const jeton = await jetonDe(u.paul)
    const { chrono } = await demarrer(jeton, ordre)
    await refuse(demarrer(jeton, await creerOr('stmf')), 'WMS03', 'ORDRE_INTROUVABLE')
    await refuse(demarrer(jeton, { id: 999999 }), 'WMS03', 'ORDRE_INTROUVABLE')
    for (const statut of ['termine', 'annule']) {
      await base.sql('UPDATE public.ordres_reparation SET statut = $2 WHERE id = $1', [ordre.id, statut])
      await refuse(demarrer(jeton, ordre), 'WMS05', 'ORDRE_CLOS')
    }
    await refuse(arreter(jeton, chrono.id), 'WMS08', 'CHRONO_DEJA_ARRETE')
  })

  test('plusieurs OR a la fois pour une personne : permis, comme dans l\'app', async () => {
    const jeton = await jetonDe(u.lea)
    const avant = (await lister(jeton)).length
    for (const o of [await creerOr(), await creerOr()]) await demarrer(jeton, o)
    assert.equal((await lister(jeton)).length, avant + 2)
  })

  test('chrono oublie : signale, jamais corrige ; duree ouvree identique a celle de l\'app', async () => {
    const ordre = await creerOr()
    const jeton = await jetonDe(u.paul)
    const { chrono } = await demarrer(jeton, ordre)
    await base.sql(`UPDATE public.or_temps_passe SET started_at = now() - interval '6 days' WHERE id = $1`, [chrono.id])
    const vu = (await lister(jeton)).find(c => c.id === chrono.id)
    assert.equal(vu.oublie, true)
    assert.equal((await lignes(ordre))[0].statut, 'en_cours')
    assert.ok((await arreter(jeton, chrono.id)).chrono.duree_heures >= 8)
    const cas = [['2026-12-21T08:10:20', '2026-12-21T11:40:05'], ['2026-12-21T11:30:00', '2026-12-21T13:30:00'], ['2026-12-23T15:00:00', '2026-12-23T18:00:00'],
      ['2026-12-24T16:00:00', '2026-12-28T09:00:00'], ['2026-12-26T09:00:00', '2026-12-26T12:00:00'], ['2026-03-27T10:00:00', '2026-03-30T10:00:00'], ['2026-07-01T09:00:00', '2026-07-09T10:07:00']]
    const attendu = [3.5, 1, 1, 10, 0, 8, null]
    const enBase = (d, f) => base.sql(`SELECT public.wms_heures_ouvrees(d, f)::float8 AS h, floor(public.wms_minutes_ouvrees(d, f) * 60)::float8 AS s
      FROM unnest($1::timestamptz[], $2::timestamptz[]) WITH ORDINALITY x(d, f, n) ORDER BY n`, [d, f])
    const fixes = await enBase(cas.map(c => new Date(c[0])), cas.map(c => new Date(c[1])))
    attendu.forEach((h, i) => { if (h !== null) assert.equal(fixes[i].h, h, cas[i][0]) })
    // 4000 intervalles sur deux ans, dont les changements d'heure, a la seconde et au dixieme : egalite exacte.
    const debuts = Array.from({ length: 4000 }, (_, i) => new Date(Date.UTC(2026, 0, 1) + ((i * 7919 * 104729) % (2 * 365 * 86400)) * 1000 + (i % 10) * 100))
    const fins = debuts.map((d, i) => new Date(d.getTime() + ((i * 15485863) % ((i % 3 + 1) * 90000)) * 1000 - (i % 50 === 0 ? 5000 : 0)))
    const lus = await enBase(debuts, fins)
    lus.forEach((l, i) => assert.deepEqual([l.h, l.s], [heuresOuvreesEntre(debuts[i], fins[i]), secondesOuvreesEntre(debuts[i], fins[i])], `${debuts[i].toISOString()} ${fins[i].toISOString()}`))
  })

  test('telephone : un chrono par nom et par OR (23505, casse et espaces ignores), pause et suppression directes ; colonne personne_id infalsifiable', async () => {
    const ordre = await creerOr()
    const t = await telephone(u.lea, ordre)
    await refuse(telephone(u.paul, ordre, ' autre   NOM '), '23505')
    await base.commeUtilisateur(u.lea, async c => {
      const { rows: [m] } = await c.query(`UPDATE public.or_temps_passe SET statut = 'pause', ended_at = now(), duree_heures = 1, personne_id = $2 WHERE id = $1 RETURNING *`, [t.id, u.paul.id])
      assert.deepEqual([m.statut, m.personne_id], ['pause', null])
      const { rows: [n] } = await c.query(`INSERT INTO public.or_temps_passe (or_id, statut, personne_id) VALUES ($1, 'termine', $2) RETURNING *`, [String(ordre.id), u.paul.id])
      assert.equal(n.personne_id, null)
      assert.equal((await c.query('DELETE FROM public.or_temps_passe WHERE id = $1', [n.id])).rowCount, 1)
    })
    // Chrono lance sur la tablette : le telephone ne le double pas, et peut toujours l'arreter.
    const jeton = await jetonDe(u.paul)
    const { chrono } = await demarrer(jeton, ordre)
    await refuse(telephone(u.lea, ordre, 'PAUL martin'), '23505')
    await base.commeUtilisateur(u.lea, c => c.query(`UPDATE public.or_temps_passe SET statut = 'pause', ended_at = now() WHERE id = $1`, [chrono.id]))
    await telephone(u.lea, ordre, 'paul  martin')
    await refuse(demarrer(jeton, ordre), 'WMS08', 'CHRONO_DEJA_ACTIF')
    const autre = await demarrer(await jetonDe(u.lea), ordre)
    assert.equal(autre.deja_en_cours, false, 'une autre personne peut travailler en meme temps')
  })

  test('depart telephone et tablette au meme instant : jamais d\'erreur inattendue ni de doublon telephone', async () => {
    const jeton = await jetonDe(u.paul)
    for (let i = 0; i < 6; i++) {
      const ordre = await creerOr()
      const r = await Promise.allSettled([telephone(u.lea, ordre), demarrer(jeton, ordre), telephone(u.lea, ordre)])
      assert.equal(r[1].status, 'fulfilled')
      for (const x of [r[0], r[2]]) if (x.status === 'rejected') assert.equal(x.reason.code, '23505')
      assert.equal((await lignes(ordre)).length, 2)
    }
  })

  test('cloture (tablette, compte ordinaire, SQL direct) : tous les chronos de l\'OR s\'arretent, chacun avec sa duree', async () => {
    const clore = [
      async o => appel(u.t1, 'tablette_modifier_ordre', { p_jeton: await jetonDe(u.paul), p_id: o.id, p_version_attendue: o.version, p_modifs: { statut: 'termine' }, p_cle: randomUUID() }),
      o => appel(u.lea, 'maj_ordre_reparation', { p_id: o.id, p_version_attendue: o.version, p_modifs: { statut: 'annule' } }),
      o => base.sql(`UPDATE public.ordres_reparation SET statut = 'termine' WHERE id = $1`, [o.id])]
    for (const f of clore) {
      const [ordre, temoin] = [await creerOr(), await creerOr()]
      const j = await jetonDe(u.paul)
      for (const o of [ordre, temoin]) await demarrer(j, o)
      const l = await telephone(u.lea, ordre, 'Lea Durand')
      await base.sql(`UPDATE public.or_temps_passe SET started_at = '2026-12-21T08:00:00+01' WHERE id = $1`, [l.id])
      await f(ordre)
      const apres = await lignes(ordre)
      assert.deepEqual(apres.map(x => x.statut), ['termine', 'termine'])
      for (const x of apres) assert.equal(Number(x.duree_heures), heuresOuvreesEntre(x.started_at, x.ended_at))
      assert.notEqual(Number(apres[1].duree_heures), Number(apres[0].duree_heures))
      assert.equal((await lignes(temoin))[0].statut, 'en_cours')
    }
  })

  test('liste des chronos d\'un OR avec les noms, telephone compris', async () => {
    const ordre = await creerOr()
    const j = await jetonDe(u.paul)
    await demarrer(j, ordre)
    await telephone(u.lea, ordre, 'Lea Durand')
    const liste = await appel(u.t1, 'tablette_chronos_ordre', { p_jeton: j, p_ordre_id: ordre.id })
    assert.deepEqual(liste.map(c => [c.nom, c.a_moi]), [['Paul Martin', true], ['Lea Durand', false]])
    await refuse(appel(u.t1, 'tablette_chronos_ordre', { p_jeton: j, p_ordre_id: (await creerOr('stmf')).id }), 'WMS03', 'ORDRE_INTROUVABLE')
    await refuse(appel(u.t1, 'tablette_chronos_ordre', { p_jeton: null, p_ordre_id: ordre.id }), 'WMS07', 'SESSION_INVALIDE')
  })

  test('heures : saisir, relire, corriger les siennes seulement ; ancienne valeur et auteur au journal ; un renvoi compte une fois', async () => {
    const ordre = await creerOr()
    const [j, jl] = [await jetonDe(u.paul), await jetonDe(u.lea, u.t2)]
    const saisir = (x = {}, jeton = j) => appel(u.t1, 'tablette_saisir_heures', { p_jeton: jeton, p_ordre_id: ordre.id, p_date: JOUR(9), p_duree_heures: 2.5, p_note: ' Vidange ', p_cle: randomUUID(), ...x })
    const corriger = (id, x = {}, jeton = j, t = u.t1) => appel(t, 'tablette_corriger_heures', { p_jeton: jeton, p_id: id, p_duree_heures: 3, p_cle: randomUUID(), ...x })
    const cle = randomUUID()
    const { heures } = await saisir({ p_cle: cle })
    assert.deepEqual(await saisir({ p_cle: cle }), { heures })
    assert.deepEqual([heures.numero, heures.machine, heures.date, heures.duree_heures, heures.note, heures.nom, heures.statut],
      [ordre.numero, 'Bourreuse', JOUR(9), 2.5, 'Vidange', 'Paul Martin', 'termine'])
    for (const d of [0, -1, 24.01, 0.004, null, 'NaN']) {
      await refuse(saisir({ p_duree_heures: d }), '22023', 'DUREE_INVALIDE')
      await refuse(corriger(heures.id, { p_duree_heures: d }), '22023', 'DUREE_INVALIDE')
    }
    for (const d of ['2999-01-01', null]) await refuse(saisir({ p_date: d }), '22023', 'DATE_INVALIDE')
    await refuse(corriger(heures.id, { p_date: '2999-01-01' }), '22023', 'DATE_INVALIDE')
    await refuse(corriger(heures.id, {}, jl, u.t2), 'WMS03', 'HEURES_INTROUVABLES')
    const c2 = randomUUID()
    const r = await corriger(heures.id, { p_cle: c2, p_date: JOUR(10) })
    assert.deepEqual([r.avant, r.heures], [heures, { ...heures, duree_heures: 3, date: JOUR(10) }])
    const [t] = await base.sql('SELECT * FROM public.wms_journal_tablette WHERE cle = $1', [c2])
    assert.deepEqual([t.personne, t.objet.avant.duree_heures, t.objet.nouveau.duree_heures], ['Paul Martin', 2.5, 3])
    // Chrono oublie : arrete avec la duree reelle, a sa date de depart.
    const { chrono } = await demarrer(j, ordre)
    await base.sql(`UPDATE public.or_temps_passe SET started_at = now() - interval '12 days' WHERE id = $1`, [chrono.id])
    await refuse(corriger(chrono.id, { p_date: JOUR(2) }), '22023', 'DATE_INVALIDE')
    const oubli = await corriger(chrono.id, { p_duree_heures: 1.25, p_note: 'oubli' })
    assert.deepEqual([oubli.heures.statut, oubli.heures.duree_heures, oubli.heures.note, oubli.avant.statut, oubli.avant.oublie], ['pause', 1.25, 'oubli', 'en_cours', true])
    const miennes = await appel(u.t1, 'tablette_mes_heures', { p_jeton: j, p_depuis: JOUR(20) })
    assert.ok([heures.id, chrono.id].every(id => miennes.some(h => h.id === id)) && miennes.every(h => h.nom === 'Paul Martin'))
    assert.ok(!(await appel(u.t2, 'tablette_mes_heures', { p_jeton: jl, p_depuis: JOUR(20) })).some(h => h.id === heures.id))
    await base.sql(`UPDATE public.ordres_reparation SET statut = 'termine' WHERE id = $1`, [ordre.id])
    await refuse(saisir(), 'WMS05', 'ORDRE_CLOS')
    await refuse(corriger(heures.id), 'WMS05', 'ORDRE_CLOS')
  })

  test('retour arriere : refuse tant que deux chronos tournent sur un OR, puis schema d\'origine ; rejouable', async () => {
    const executer = async chemin => {
      const c = await base.pool.connect()
      try { await c.query(fs.readFileSync(chemin, 'utf8')) } catch (e) { await c.query('ROLLBACK'); throw e } finally { c.release() }
    }
    const index = async () => (await base.sql(`SELECT indexdef FROM pg_indexes WHERE tablename = 'or_temps_passe' AND indexname LIKE '%en_cours%' ORDER BY 1`)).map(l => l.indexdef)
    const migre = await index()
    await executer(MIGRATION)
    assert.deepEqual(await index(), migre)
    const ordre = await creerOr()
    await demarrer(await jetonDe(u.paul), ordre)
    await demarrer(await jetonDe(u.lea), ordre)
    await assert.rejects(executer(RETOUR), e => e.code === 'WMS09' && e.message.includes(ordre.numero))
    await base.sql(`UPDATE public.or_temps_passe SET statut = 'pause' WHERE statut = 'en_cours'`)
    const nb = (await base.sql('SELECT count(*)::int AS n FROM public.or_temps_passe'))[0].n
    await executer(RETOUR)
    await executer(RETOUR)
    assert.deepEqual(await index(), [`CREATE UNIQUE INDEX or_temps_passe_un_seul_en_cours ON public.or_temps_passe USING btree (or_id) WHERE (statut = 'en_cours'::text)`])
    assert.deepEqual(await base.sql(`SELECT 1 FROM information_schema.columns WHERE table_name = 'or_temps_passe' AND column_name = 'personne_id'`), [])
    assert.deepEqual(await base.sql(`SELECT proname FROM pg_proc WHERE proname ~ 'chrono|_ouvrees|_heures|lire_session|lister_personnes$|site_ordre|_ligne$|jour'`), [])
    assert.equal((await base.sql('SELECT count(*)::int AS n FROM public.or_temps_passe'))[0].n, nb)
    await telephone(u.lea, ordre)
    await refuse(telephone(u.paul, ordre), '23505')
    await executer(MIGRATION)
    assert.deepEqual(await index(), migre)
  })
})
