// Parc de vehicules : lecture pour tout compte connecte, ecriture reservee a admin, magasinier et magasinier_preparateur.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { demarrerBase, listerMigrations } from './harness.mjs'

const MIGRATION = listerMigrations().find(f => f.endsWith('_parc_lecture_seule.sql'))
const RETOUR = MIGRATION?.replace(/migrations([\\/])/, 'rollback$1').replace(/\.sql$/, '.down.sql')
const TOUT = { lire: true, ajouter: true, modifier: true, supprimer: true }
const LECTURE = { lire: true, ajouter: false, modifier: false, supprimer: false }
const RIEN = { lire: false, ajouter: false, modifier: false, supprimer: false }

describe('28 — parc en lecture seule', { timeout: 120_000 }, () => {
  let base
  const u = {}
  before(async () => {
    base = await demarrerBase({ migration: false, sauf: ['20261230200000_roles_responsables.sql', '20261231120000_comptes_desactives.sql'] })   // elles changent ces memes regles : voir 41 et 42
    for (const role of ['admin', 'magasinier', 'magasinier_preparateur', 'technicien', 'preparateur', 'lecteur', 'tablette']) {
      u[role] = await base.creerUtilisateur({ role: role === 'tablette' ? 'lecteur' : role, site: 'claisse_rail' })
    }
    u.inactif = await base.creerUtilisateur({ role: 'magasinier', actif: false })
  })
  after(() => base?.arreter())

  const executer = async chemin => {
    const c = await base.pool.connect()
    try { await c.query(fs.readFileSync(chemin, 'utf8')) } catch (e) { await c.query('ROLLBACK'); throw e } finally { c.release() }
  }
  /** Ce que chaque compte peut reellement faire, chaque essai etant annule. */
  async function droits() {
    const [{ id }] = await base.sql(`INSERT INTO public.parc_vehicules (num, name) VALUES ('P1', 'Pelle') RETURNING id`)
    const essayer = async (c, texte, params = []) => {
      await c.query('BEGIN')
      try { return (await c.query(texte, params)).rowCount === 1 } catch (e) { assert.equal(e.code, '42501', e.message); return false } finally { await c.query('ROLLBACK') }
    }
    const sonder = async c => ({
      lire: await essayer(c, 'SELECT id FROM public.parc_vehicules WHERE id = $1', [id]),
      ajouter: await essayer(c, `INSERT INTO public.parc_vehicules (name) VALUES ('Neuf')`),
      modifier: await essayer(c, `UPDATE public.parc_vehicules SET chauffeur = 'X' WHERE id = $1`, [id]),
      supprimer: await essayer(c, 'DELETE FROM public.parc_vehicules WHERE id = $1', [id]),
    })
    const r = {}
    for (const [nom, compte] of Object.entries(u)) r[nom] = await base.commeUtilisateur(compte, sonder)
    r.anon = await base.commeAnonyme(sonder)
    return r
  }
  const politiques = () => base.sql(`SELECT policyname, permissive, roles::text, cmd, qual, with_check FROM pg_policies WHERE tablename = 'parc_vehicules' ORDER BY 1`)
  const FERME = { admin: TOUT, magasinier: TOUT, magasinier_preparateur: TOUT, technicien: LECTURE, preparateur: LECTURE,
    lecteur: LECTURE, tablette: LECTURE, inactif: { ...LECTURE }, anon: RIEN }

  test('chaque role, avant, apres, apres rejeu et apres retour arriere', async () => {
    const depart = await politiques()
    const avant = await droits()
    assert.deepEqual([avant.technicien, avant.preparateur], [{ ...TOUT, supprimer: false }, { ...TOUT, supprimer: false }], 'constat de depart')

    await base.appliquerMigrations()
    await base.commeUtilisateur(u.admin, c => c.query('SELECT public.definir_tablette($1, true)', [u.tablette.id]))
    const migrees = await politiques()
    assert.deepEqual(await droits(), FERME)
    const de = (liste, nom) => liste.find(p => p.policyname === nom)
    for (const nom of ['parc_vehicules_select', 'parc_vehicules_delete']) assert.deepEqual(de(migrees, nom), de(depart, nom))
    const regle = de(migrees, 'parc_vehicules_delete').qual
    assert.deepEqual([de(migrees, 'parc_vehicules_insert').with_check, de(migrees, 'parc_vehicules_update').qual, de(migrees, 'parc_vehicules_update').with_check],
      [regle, regle, regle], 'meme regle que DELETE')

    await executer(MIGRATION)
    assert.deepEqual(await politiques(), migrees)
    await executer(RETOUR)
    await executer(RETOUR)
    assert.deepEqual(await politiques(), depart)
    const retour = await droits()
    assert.deepEqual([retour.technicien, retour.preparateur, retour.lecteur], [avant.technicien, avant.preparateur, LECTURE])
    await executer(MIGRATION)
    assert.deepEqual(await droits(), FERME)
  })

  test('refusee si une autre politique d\'ecriture la rendrait sans effet', async () => {
    await base.sql(`CREATE POLICY "open" ON public.parc_vehicules FOR ALL USING (true) WITH CHECK (true)`)
    try { await assert.rejects(executer(MIGRATION), e => e.code === 'WMS09' && /open/.test(e.message)) } finally {
      await base.sql(`DROP POLICY "open" ON public.parc_vehicules`)
    }
  })
})
