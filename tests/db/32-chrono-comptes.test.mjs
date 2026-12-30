// Chronometre et liste des noms pour les comptes habituels (telephone, PC) : memes regles que la tablette.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { demarrerBase } from './harness.mjs'

const SITE = 'claisse_rail'
const CODE = '7391'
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

describe('32 — chronometre des comptes habituels', { timeout: 120_000 }, () => {
  let base
  const u = {}
  const appel = (qui, nom, args) => base.commeUtilisateur(qui, c => rpc(c, nom, args))
  const creerOr = (site = SITE) => appel(u.admin, 'creer_ordre_reparation', { p_site: site, p_donnees: { machine: 'Pelle' } })
  const demarrer = (qui, o, x = {}) => appel(qui, 'demarrer_chrono', { p_ordre_id: o.id, ...x })
  const arreter = (qui, id, x = {}) => appel(qui, 'arreter_chrono', { p_chrono_id: id, ...x })
  const jeton = async p => (await appel(u.t, 'ouvrir_session_tablette', { p_personne_id: p.id, p_code: CODE })).jeton
  const ancien = async (o, nom) => (await base.commeUtilisateur(u.lea, c => c.query(
    `INSERT INTO public.or_temps_passe (or_id, started_at, statut, technicien) VALUES ($1, now(), 'en_cours', $2) RETURNING id, personne_id`, [String(o.id), nom]))).rows[0]
  before(async () => {
    base = await demarrerBase({ sauf: ['_heures_fermer_ecriture.sql'] })   // l'ancien ecran, qui ecrit directement, est encore en service
    const compte = async (cle, o) => { u[cle] = await base.creerUtilisateur({ site: SITE, nom: 'Test', prenom: cle, ...o }) }
    await compte('admin', { role: 'admin', site: 'clmtp_sable' })
    for (const p of ['paul', 'lea']) await compte(p, { role: 'technicien' })
    await compte('prep', { role: 'preparateur' })
    await compte('mag', { role: 'magasinier' })
    await compte('lecteur', { role: 'lecteur' })
    await compte('inactif', { role: 'technicien', actif: false })
    await compte('stmf', { role: 'technicien', site: 'stmf' })
    await compte('t', { role: 'lecteur' })
    await appel(u.admin, 'definir_tablette', { p_compte_id: u.t.id, p_active: true })
    await appel(u.admin, 'definir_code_atelier', { p_personne_id: u.paul.id, p_code: CODE })
  })
  after(() => base?.arreter())

  test('deux personnes a la fois, un seul chrono chacune meme en parallele, noms lisibles, droits d\'arret', async () => {
    const o = await creerOr()
    const r = await Promise.all(Array.from({ length: 8 }, () => demarrer(u.paul, o)))
    assert.equal(new Set(r.map(x => x.chrono.id)).size, 1)
    assert.equal(r.filter(x => !x.deja_en_cours).length, 1)
    const l = (await demarrer(u.lea, o)).chrono
    const vus = async qui => (await appel(qui, 'chronos_ordre', { p_ordre_id: o.id })).map(c => [c.nom, c.a_moi, c.arretable])
    assert.deepEqual(await vus(u.paul), [['paul Test', true, true], ['lea Test', false, false]])
    assert.deepEqual(await vus(u.mag), [['paul Test', false, true], ['lea Test', false, true]])
    assert.deepEqual(await vus(u.lecteur), [['paul Test', false, false], ['lea Test', false, false]])
    await refuse(arreter(u.paul, l.id), '42501', 'ROLE_INTERDIT')
    assert.equal((await arreter(u.paul, r[0].chrono.id)).chrono.statut, 'pause')
    await refuse(arreter(u.paul, r[0].chrono.id), 'WMS08', 'CHRONO_DEJA_ARRETE')
    await arreter(u.mag, l.id)
    assert.deepEqual(await vus(u.admin), [])
  })

  test('lancer sur le telephone et arreter sur la tablette, et l\'inverse ; cloture : tout s\'arrete', async () => {
    const o = await creerOr()
    const j = await jeton(u.paul)
    const tab = (nom, x) => appel(u.t, nom, { p_jeton: j, p_cle: randomUUID(), ...x })
    const a = (await demarrer(u.paul, o)).chrono
    assert.equal((await tab('tablette_demarrer_chrono', { p_ordre_id: o.id })).chrono.id, a.id, 'pas de second chrono')
    assert.equal((await tab('tablette_arreter_chrono', { p_chrono_id: a.id })).chrono.statut, 'pause')
    const b = (await tab('tablette_demarrer_chrono', { p_ordre_id: o.id })).chrono
    assert.equal((await demarrer(u.paul, o)).deja_en_cours, true)
    await arreter(u.paul, b.id)
    for (const p of [u.paul, u.lea]) await demarrer(p, o)
    await appel(u.mag, 'maj_ordre_reparation', { p_id: o.id, p_version_attendue: o.version, p_modifs: { statut: 'termine' } })
    assert.deepEqual(await appel(u.paul, 'chronos_ordre', { p_ordre_id: o.id }), [])
    await refuse(demarrer(u.paul, o), 'WMS05', 'ORDRE_CLOS')
  })

  test('designer une autre personne : magasinier et admin seulement, personne active du site de l\'OR', async () => {
    const o = await creerOr()
    for (const qui of [u.paul, u.prep]) await refuse(demarrer(qui, o, { p_personne_id: u.lea.id }), '42501', 'ROLE_INTERDIT')
    assert.equal((await demarrer(u.mag, o, { p_personne_id: u.lea.id })).chrono.nom, 'lea Test')
    assert.equal((await demarrer(u.admin, o, { p_personne_id: u.paul.id })).chrono.nom, 'paul Test')
    assert.equal((await demarrer(u.lea, o, { p_personne_id: u.lea.id })).deja_en_cours, true)
    for (const p of [u.stmf, u.inactif, u.lecteur, { id: 999999 }]) await refuse(demarrer(u.mag, o, { p_personne_id: p.id }), 'WMS03', 'PERSONNE_INTROUVABLE')
  })

  test('refus : lecteur, tablette, inactif, anon, autre site ; cle renvoyee comptee une fois', async () => {
    const o = await creerOr()
    const cle = randomUUID()
    const depart = await demarrer(u.paul, o, { p_cle: cle })
    for (const qui of [u.lecteur, u.t]) {
      await refuse(demarrer(qui, o), '42501', 'ROLE_INTERDIT')
      await refuse(arreter(qui, depart.chrono.id), '42501', 'ROLE_INTERDIT')
    }
    for (const f of [() => demarrer(u.inactif, o), () => appel(u.inactif, 'chronos_ordre', { p_ordre_id: o.id })]) await refuse(f(), '42501', 'COMPTE_INACTIF')
    await refuse(demarrer(u.stmf, o), 'WMS03', 'ORDRE_INTROUVABLE')
    await refuse(appel(u.stmf, 'chronos_ordre', { p_ordre_id: o.id }), 'WMS03', 'ORDRE_INTROUVABLE')
    await refuse(arreter(u.stmf, depart.chrono.id), 'WMS03', 'CHRONO_INTROUVABLE')
    for (const [f, x] of [['demarrer_chrono', { p_ordre_id: o.id }], ['arreter_chrono', { p_chrono_id: 1 }], ['chronos_ordre', { p_ordre_id: o.id }], ['lister_personnes', { p_site: SITE }]]) {
      await refuse(base.commeAnonyme(c => rpc(c, f, x)), '42501')
    }
    await arreter(u.paul, depart.chrono.id)
    assert.deepEqual(await demarrer(u.paul, o, { p_cle: cle }), depart, 'le renvoi ne relance rien')
    assert.deepEqual(await appel(u.paul, 'chronos_ordre', { p_ordre_id: o.id }), [])
  })

  test('ancien chrono sans personne_id : lisible, arretable par tout compte du site, jamais double', async () => {
    const o = await creerOr()
    const a = await ancien(o, ' PAUL  test')
    assert.equal(a.personne_id, null)
    await refuse(demarrer(u.paul, o), 'WMS08', 'CHRONO_DEJA_ACTIF')
    const [vu] = await appel(u.prep, 'chronos_ordre', { p_ordre_id: o.id })
    assert.deepEqual([vu.id, vu.arretable, vu.a_moi], [Number(a.id), true, false])
    await arreter(u.prep, a.id)
    assert.equal((await demarrer(u.paul, o)).deja_en_cours, false)
  })

  test('liste des personnes : meme liste que la tablette, homonymes signales, ni e-mail ni role ; site controle', async () => {
    const h = await base.creerUtilisateur({ role: 'technicien', site: SITE, prenom: 'LEA', nom: 'test' })
    const liste = await appel(u.paul, 'lister_personnes', { p_site: SITE })
    for (const p of liste) assert.deepEqual(Object.keys(p).sort(), ['homonyme', 'id', 'nom'])
    assert.deepEqual(liste.map(({ id, nom }) => ({ id, nom })), await appel(u.t, 'lister_personnes_tablette'))
    assert.deepEqual(liste.filter(p => p.homonyme).map(p => p.id).sort(), [Number(u.lea.id), Number(h.id)].sort())
    for (const p of [u.inactif, u.lecteur, u.t, u.stmf]) assert.ok(!liste.some(x => x.id === Number(p.id)))
    for (const qui of [u.prep, u.mag, u.admin]) assert.deepEqual(await appel(qui, 'lister_personnes', { p_site: SITE }), liste)
    await refuse(appel(u.stmf, 'lister_personnes', { p_site: SITE }), '42501', 'SITE_INTERDIT')
    await refuse(appel(u.admin, 'lister_personnes', { p_site: 'inconnu' }), '42501', 'SITE_INTERDIT')
    for (const qui of [u.lecteur, u.t]) await refuse(appel(qui, 'lister_personnes', { p_site: SITE }), '42501', 'ROLE_INTERDIT')
    await refuse(appel(u.inactif, 'lister_personnes', { p_site: SITE }), '42501', 'COMPTE_INACTIF')
    assert.equal(await base.commeUtilisateur(u.paul, async c => (await c.query('SELECT * FROM public.utilisateurs')).rowCount), 1, 'la table reste fermee')
  })
})
