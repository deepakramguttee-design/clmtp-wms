// Heures passees : fonctions des comptes habituels, limites (31 jours, 24 h par jour), puis ecriture directe fermee.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { demarrerBase, listerMigrations } from './harness.mjs'

const SITE = 'claisse_rail'
const CODE = '7391'
const FERMETURE = listerMigrations().find(f => f.endsWith('_heures_fermer_ecriture.sql'))
const RETOUR = FERMETURE?.replace(/migrations([\\/])/, 'rollback$1').replace(/\.sql$/, '.down.sql')
const JOUR = n => new Date(Date.now() - n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' })
async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const { rows } = await client.query(`SELECT to_jsonb(r) AS r FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')}) r`, cles.map(c => args[c]))
  return rows[0].r
}
const refuse = (promesse, code, hint) => assert.rejects(promesse, e => {
  assert.equal(e.code, code, e.message)
  if (hint) assert.equal(e.hint, hint, e.message)
  return true
})

describe('33 — heures des comptes habituels', { timeout: 120_000 }, () => {
  let base
  const u = {}
  const appel = (qui, nom, args) => base.commeUtilisateur(qui, c => rpc(c, nom, args))
  const creerOr = (site = SITE) => appel(u.admin, 'creer_ordre_reparation', { p_site: site, p_donnees: JSON.stringify({ machine: 'Pelle' }) })
  const saisir = async (qui, o, x = {}) => (await appel(qui, 'saisir_heures', { p_ordre_id: o.id, p_date: JOUR(3), p_duree_heures: 2, ...x })).heures
  const corriger = (qui, id, x = {}) => appel(qui, 'corriger_heures', { p_id: id, p_duree_heures: 3, ...x })
  const supprimer = (qui, id, x = {}) => appel(qui, 'supprimer_heures', { p_id: id, ...x })
  const personne = async (prenom, role = 'technicien') => base.creerUtilisateur({ role, site: SITE, prenom, nom: 'Test' })
  const journal = id => base.sql('SELECT operation, auteur, avant, apres FROM public.wms_journal_heures WHERE temps_id = $1 ORDER BY id', [id])
  before(async () => {
    base = await demarrerBase()
    u.admin = await base.creerUtilisateur({ role: 'admin', site: 'clmtp_sable' })
    for (const p of ['paul', 'lea']) u[p] = await personne(p)
    u.mag = await personne('mag', 'magasinier')
    u.lecteur = await personne('lecteur', 'lecteur')
    u.t = await personne('tab', 'lecteur')
    u.stmf = await base.creerUtilisateur({ role: 'magasinier', site: 'stmf' })
    await appel(u.admin, 'definir_tablette', { p_compte_id: u.t.id, p_active: true })
  })
  after(() => base?.arreter())

  test('chacun les siennes, magasinier et admin celles du site ; ancienne valeur et auteur gardes', async () => {
    const o = await creerOr()
    const cle = randomUUID()
    const h = await saisir(u.paul, o, { p_note: ' Vidange ', p_type: 'Panne', p_cle: cle })
    assert.deepEqual(await saisir(u.paul, o, { p_note: ' Vidange ', p_type: 'Panne', p_cle: cle }), h)
    assert.deepEqual([h.nom, h.date, h.duree_heures, h.note, h.statut], ['paul Test', JOUR(3), 2, 'Vidange', 'termine'])
    for (const f of [() => corriger(u.lea, h.id), () => supprimer(u.lea, h.id), () => saisir(u.lea, o, { p_personne_id: u.paul.id })]) await refuse(f(), '42501', 'ROLE_INTERDIT')
    const r = await corriger(u.paul, h.id, { p_duree_heures: 1.5, p_date: JOUR(2) })
    assert.deepEqual([r.avant, r.heures], [h, { ...h, duree_heures: 1.5, date: JOUR(2) }])
    await corriger(u.mag, h.id, { p_duree_heures: 4 })
    const c2 = randomUUID()
    const s = await supprimer(u.admin, h.id, { p_cle: c2 })
    assert.equal(s.supprime.duree_heures, 4)
    assert.deepEqual(await supprimer(u.admin, h.id, { p_cle: c2 }), s)
    await refuse(supprimer(u.admin, h.id), 'WMS03', 'HEURES_INTROUVABLES')
    assert.deepEqual((await journal(h.id)).map(l => [l.operation, l.auteur, l.avant?.duree_heures, l.apres?.duree_heures]),
      [['saisir_heures', 'paul Test', undefined, 2], ['corriger_heures', 'paul Test', 2, 1.5], ['corriger_heures', 'mag Test', 1.5, 4], ['supprimer_heures', 'admin Test', 4, undefined]])
    assert.equal((await saisir(u.mag, o, { p_personne_id: u.lea.id })).nom, 'lea Test')
    // Ancienne ligne sans personne_id : reconnue par le nom.
    const [a] = await base.sql(`INSERT INTO public.or_temps_passe (or_id, technicien, duree_heures) VALUES ($1, ' PAUL test', 1) RETURNING id`, [String(o.id)])
    await refuse(corriger(u.lea, a.id), '42501', 'ROLE_INTERDIT')
    assert.equal((await corriger(u.paul, a.id)).heures.duree_heures, 3)
  })

  test('refus : lecteur, tablette, autre site, OR clos, valeurs et heures incoherentes ; journal ferme', async () => {
    const o = await creerOr()
    const h = await saisir(u.paul, o)
    for (const qui of [u.lecteur, u.t]) for (const f of [() => saisir(qui, o), () => corriger(qui, h.id), () => supprimer(qui, h.id)]) await refuse(f(), '42501', 'ROLE_INTERDIT')
    await refuse(saisir(u.stmf, o), 'WMS03', 'ORDRE_INTROUVABLE')
    for (const f of [corriger, supprimer]) await refuse(f(u.stmf, h.id), 'WMS03', 'HEURES_INTROUVABLES')
    for (const d of [0, -1, 24.01, null, 'NaN']) await refuse(saisir(u.paul, o, { p_duree_heures: d }), '22023', 'DUREE_INVALIDE')
    await refuse(saisir(u.paul, o, { p_date: JOUR(-2) }), '22023', 'DATE_INVALIDE')
    await refuse(saisir(u.paul, o, { p_type: 'x' }), '22023', 'PARAMETRE_INVALIDE')
    const debut = `${JOUR(3)}T10:00:00Z`
    for (const x of [{ p_fin: debut }, { p_debut: debut, p_fin: debut }, { p_debut: `${JOUR(5)}T10:00:00Z` }]) await refuse(saisir(u.paul, o, x), '22023', 'DATE_INVALIDE')
    assert.equal(new Date((await saisir(u.paul, o, { p_debut: debut, p_fin: `${JOUR(3)}T12:00:00Z` })).demarre_le).toISOString(), new Date(debut).toISOString())
    for (const qui of [u.paul, u.mag]) assert.equal(await base.commeUtilisateur(qui, async c => (await c.query('SELECT 1 FROM public.wms_journal_heures')).rowCount), 0)
    await refuse(base.commeUtilisateur(u.admin, c => c.query('DELETE FROM public.wms_journal_heures')), '42501')
    await base.sql(`UPDATE public.ordres_reparation SET statut = 'termine' WHERE id = $1`, [o.id])
    for (const f of [() => saisir(u.mag, o), () => corriger(u.mag, h.id), () => supprimer(u.mag, h.id)]) await refuse(f(), 'WMS05', 'ORDRE_CLOS')
  })

  test('31 jours : limite du technicien, sur telephone et tablette, ancienne date comprise ; magasinier libre', async () => {
    const o = await creerOr()
    const p = await personne('vieux')
    await appel(u.admin, 'definir_code_atelier', { p_personne_id: p.id, p_code: CODE })
    const { jeton } = await appel(u.t, 'ouvrir_session_tablette', { p_personne_id: p.id, p_code: CODE })
    const tablette = d => appel(u.t, 'tablette_saisir_heures', { p_jeton: jeton, p_ordre_id: o.id, p_date: d, p_duree_heures: 1, p_cle: randomUUID() })
    await saisir(p, o, { p_date: JOUR(31) })
    await tablette(JOUR(31))
    for (const d of [JOUR(32), '2001-01-01']) {
      await refuse(saisir(p, o, { p_date: d }), '22023', 'DATE_TROP_ANCIENNE')
      await refuse(tablette(d), '22023', 'DATE_TROP_ANCIENNE')
    }
    const h = await saisir(u.mag, o, { p_date: JOUR(60), p_personne_id: p.id })
    await refuse(corriger(p, h.id, { p_date: JOUR(1) }), '22023', 'DATE_TROP_ANCIENNE')
    await refuse(appel(u.t, 'tablette_corriger_heures', { p_jeton: jeton, p_id: h.id, p_duree_heures: 1, p_cle: randomUUID() }), '22023', 'DATE_TROP_ANCIENNE')
    await refuse(supprimer(p, h.id), '22023', 'DATE_TROP_ANCIENNE')
    await supprimer(u.mag, h.id)
  })

  test('24 h par personne et par jour : plusieurs OR, corrections, anciennes lignes, chrono, saisies simultanees', async () => {
    const [o1, o2] = [await creerOr(), await creerOr()]
    const p = await personne('jour')
    const h = await saisir(p, o1, { p_duree_heures: 20 })
    await refuse(saisir(p, o2, { p_duree_heures: 4.01 }), '22023', 'JOUR_DEPASSE')
    await refuse(saisir(u.mag, o2, { p_duree_heures: 5, p_personne_id: p.id }), '22023', 'JOUR_DEPASSE')
    await saisir(p, o2, { p_duree_heures: 4 })
    await refuse(corriger(p, h.id, { p_duree_heures: 20.5 }), '22023', 'JOUR_DEPASSE')
    assert.equal((await corriger(p, h.id, { p_duree_heures: 19 })).heures.duree_heures, 19)
    await saisir(p, o1, { p_date: JOUR(4), p_duree_heures: 24 })
    await base.sql(`INSERT INTO public.or_temps_passe (or_id, technicien, date, duree_heures) VALUES ($1, 'JOUR  test', $2, 20)`, [String(o1.id), JOUR(6)])
    await refuse(saisir(p, o1, { p_date: JOUR(6), p_duree_heures: 5 }), '22023', 'JOUR_DEPASSE')
    const { chrono } = await appel(p, 'demarrer_chrono', { p_ordre_id: o1.id })
    await saisir(p, o2, { p_date: JOUR(0), p_duree_heures: 24 })
    await appel(p, 'arreter_chrono', { p_chrono_id: chrono.id })
    // Deux chronos oublies le meme jour, 30 h chacun : reduire l'un puis l'autre reste possible, augmenter non.
    const oublis = await base.sql(`INSERT INTO public.or_temps_passe (or_id, technicien, date, duree_heures, statut) SELECT $1, 'jour Test', $2, 30, 'pause' FROM generate_series(1, 2) RETURNING id`, [String(o1.id), JOUR(9)])
    for (const l of oublis) assert.equal((await corriger(p, l.id, { p_duree_heures: 8 })).heures.duree_heures, 8)
    await refuse(corriger(p, oublis[0].id, { p_duree_heures: 17 }), '22023', 'JOUR_DEPASSE')
    const q = await personne('rafale')
    const ordres = await Promise.all(Array.from({ length: 10 }, () => creerOr()))
    const r = await Promise.allSettled(ordres.map(o => saisir(q, o, { p_duree_heures: 5 })))
    assert.equal(r.filter(x => x.status === 'fulfilled').length, 4)
    for (const x of r) if (x.status === 'rejected') assert.equal(x.reason.hint, 'JOUR_DEPASSE')
  })

  test('ecriture directe fermee, lecture et fonctions intactes ; retour arriere : politique d\'origine ; rejouable', async () => {
    const o = await creerOr()
    const h = await saisir(u.paul, o)
    const { chrono } = await appel(u.paul, 'demarrer_chrono', { p_ordre_id: o.id })
    const directes = [`UPDATE public.or_temps_passe SET duree_heures = 99 WHERE id = ${h.id}`, `DELETE FROM public.or_temps_passe WHERE id = ${h.id}`,
      `INSERT INTO public.or_temps_passe (or_id, duree_heures) VALUES ('${o.id}', 99)`]
    const verifierFermee = async () => { for (const qui of [u.paul, u.lea, u.mag, u.admin, u.t]) for (const q of directes) await refuse(base.commeUtilisateur(qui, c => c.query(q)), '42501') }
    await verifierFermee()
    assert.equal(await base.commeUtilisateur(u.lea, async c => (await c.query('SELECT 1 FROM public.or_temps_passe WHERE or_id = $1', [String(o.id)])).rowCount), 2)
    await appel(u.paul, 'arreter_chrono', { p_chrono_id: chrono.id })
    const executer = async f => {
      const c = await base.pool.connect()
      try { await c.query(fs.readFileSync(f, 'utf8')) } catch (e) { await c.query('ROLLBACK'); throw e } finally { c.release() }
    }
    await executer(FERMETURE)
    await executer(RETOUR)
    await executer(RETOUR)
    const politique = b => b.sql(`SELECT policyname, cmd, permissive, roles::text, qual, with_check FROM pg_policies WHERE tablename = 'or_temps_passe' ORDER BY 1`)
    const origine = await demarrerBase({ sauf: ['_heures_fermer_ecriture.sql'] })
    try { assert.deepEqual(await politique(base), await politique(origine)) } finally { await origine.arreter() }
    assert.equal(await base.commeUtilisateur(u.lea, async c => (await c.query(directes[0])).rowCount), 1)
    await executer(FERMETURE)
    await verifierFermee()
  })
})
