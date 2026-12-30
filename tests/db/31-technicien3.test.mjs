// 3e technicien facultatif : comptes ordinaires, tablette, chronometre, anciens appels, retour arriere.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { demarrerBase, listerMigrations } from './harness.mjs'

const SITE = 'claisse_rail'
const CODE = '7391'
const MIGRATION = listerMigrations().find(f => f.endsWith('_technicien3.sql'))
const RETOUR = MIGRATION?.replace(/migrations([\\/])/, 'rollback$1').replace(/\.sql$/, '.down.sql')
async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const { rows } = await client.query(`SELECT to_jsonb(r) AS r FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')}) r`,
    cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c])))
  return rows[0].r
}

describe('31 — 3e technicien', { timeout: 120_000 }, () => {
  let base
  const u = {}
  const appel = (qui, nom, args) => base.commeUtilisateur(qui, c => rpc(c, nom, args))
  const creer = d => appel(u.paul, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'Pelle', ...d } })
  const maj = (o, m) => appel(u.paul, 'maj_ordre_reparation', { p_id: o.id, p_version_attendue: o.version, p_modifs: m })
  before(async () => {
    base = await demarrerBase()
    const compte = async (cle, o) => { u[cle] = await base.creerUtilisateur({ site: SITE, ...o }) }
    await compte('admin', { role: 'admin' })
    for (const [cle, prenom] of [['paul', 'Paul'], ['lea', 'Lea'], ['zoe', 'Zoe']]) {
      await compte(cle, { role: 'technicien', prenom, nom: 'Test' })
      await appel(u.admin, 'definir_code_atelier', { p_personne_id: u[cle].id, p_code: CODE })
    }
    await compte('t', { role: 'lecteur' })
    await appel(u.admin, 'definir_tablette', { p_compte_id: u.t.id, p_active: true })
  })
  after(() => base?.arreter())

  test('comptes ordinaires : vide par defaut, cree, change, vide ; un ancien appel ne l\'efface pas', async () => {
    assert.equal((await creer()).technicien3, '')
    let o = await creer({ technicien3: 'Nom Libre' })
    assert.equal(o.technicien3, 'Nom Libre')
    o = await maj(o, { technicien2: 'Nom Libre', notes: 'x' })
    assert.deepEqual([o.technicien2, o.technicien3], ['Nom Libre', 'Nom Libre'], 'aucune restriction hors tablette')
    o = await maj(o, { technicien3: null })
    assert.equal(o.technicien3, '')
  })

  test('tablette : nom de la liste, doublon refuse entre les trois, chrono en meme temps que les autres, retrait signale', async () => {
    const jeton = async p => (await appel(u.t, 'ouvrir_session_tablette', { p_personne_id: p.id, p_code: CODE })).jeton
    let j = await jeton(u.paul)
    const donnees = { machine: 'M', technicien: 'Paul Test', technicien2: 'Lea Test' }
    const nouveau = d => appel(u.t, 'tablette_creer_ordre', { p_jeton: j, p_donnees: { ...donnees, ...d }, p_cle: randomUUID() })
    const modifier = (o, m) => appel(u.t, 'tablette_modifier_ordre', { p_jeton: j, p_id: o.id, p_version_attendue: o.version, p_modifs: m, p_cle: randomUUID() })
    for (const n of ['paul TEST', 'Lea  Test']) await assert.rejects(nouveau({ technicien3: n }), { code: '22023', hint: 'TECHNICIEN_EN_DOUBLE' })
    let o = await nouveau()
    await assert.rejects(modifier(o, { technicien3: 'lea test' }), { code: '22023', hint: 'TECHNICIEN_EN_DOUBLE' })
    await assert.rejects(modifier(o, { technicien3: 'Personne' }), { code: '22023', hint: 'TECHNICIEN_INCONNU' })
    o = await modifier(o, { technicien3: ' zoe test' })
    assert.equal(o.technicien3, 'Zoe Test')
    for (const p of [u.paul, u.lea, u.zoe]) {
      j = await jeton(p)
      assert.equal((await appel(u.t, 'tablette_demarrer_chrono', { p_jeton: j, p_ordre_id: o.id, p_cle: randomUUID() })).deja_en_cours, false)
    }
    assert.deepEqual((await appel(u.t, 'tablette_chronos_ordre', { p_jeton: j, p_ordre_id: o.id })).map(c => c.nom), ['Paul Test', 'Lea Test', 'Zoe Test'])
    o = await modifier(o, { technicien3: '' })
    assert.deepEqual(o.techniciens_retires, [{ nom: 'Zoe Test', chrono_en_cours: true, heures: 0 }])
  })

  test('retirer le 2e et y placer le 3e en un seul enregistrement : ni doublon, ni nom inconnu, ni retrait signale', async () => {
    const { jeton: j } = await appel(u.t, 'ouvrir_session_tablette', { p_personne_id: u.paul.id, p_code: CODE })
    for (const troisieme of ['Zoe Test', 'Ancien Interimaire']) {
      const depart = { technicien: 'Paul Test', technicien2: 'Lea Test', technicien3: troisieme }
      const m = { technicien: 'Paul Test', technicien2: troisieme, technicien3: '' }
      const a = await maj(await creer(depart), m)
      const o = await creer(depart)
      const b = await appel(u.t, 'tablette_modifier_ordre', { p_jeton: j, p_id: o.id, p_version_attendue: o.version, p_modifs: m, p_cle: randomUUID() })
      for (const x of [a, b]) assert.deepEqual([x.technicien2, x.technicien3], [troisieme, ''])
      assert.deepEqual(b.techniciens_retires, [])
    }
  })

  test('retour arriere : refuse si un 3e technicien existe, puis fonctions d\'origine ; rejouable et re-applicable', async () => {
    const executer = async f => {
      const c = await base.pool.connect()
      try { await c.query(fs.readFileSync(f, 'utf8')) } catch (e) { await c.query('ROLLBACK'); throw e } finally { c.release() }
    }
    await executer(MIGRATION)
    const o = await creer({ technicien3: 'Zoe Test' })
    await assert.rejects(executer(RETOUR), e => e.code === 'WMS09' && e.message.includes(o.numero))
    await maj(o, { technicien3: '' })
    await executer(RETOUR)
    await executer(RETOUR)
    const ancien = await creer({ technicien2: 'B' })
    assert.equal('technicien3' in ancien, false)
    await assert.rejects(maj(ancien, { technicien3: 'x' }), { code: '22023' })
    await assert.rejects(base.commeAnonyme(c => rpc(c, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'M' } })), { code: '42501' })
    await executer(MIGRATION)
    assert.equal((await creer({ technicien3: 'C' })).technicien3, 'C')
  })
})
