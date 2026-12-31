// Desactiver ou supprimer un compte coupe son acces ; derniere connexion.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { demarrerBase, DOSSIER_MIGRATIONS } from './harness.mjs'

const NOM = '20261231120000_comptes_desactives'
const MIGRATION = path.join(DOSSIER_MIGRATIONS, `${NOM}.sql`)
const RETOUR = path.resolve(DOSSIER_MIGRATIONS, '..', 'rollback', `${NOM}.down.sql`)
const REFUS = { code: '42501' }

describe('42 — comptes desactives', { timeout: 150_000 }, () => {
  let base, admin
  const executer = fichier => base.sql(fs.readFileSync(fichier, 'utf8'))
  /** Compte complet : fiche, acces, deux appareils connectes, droits personnalises. */
  async function compte(options) {
    const u = await base.creerUtilisateur(options)
    await base.sql('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [u.auth_id, u.email])
    await base.sql('INSERT INTO auth.sessions (user_id) VALUES ($1), ($1)', [u.auth_id])
    await base.sql(`INSERT INTO public.user_permissions (user_id, modules) VALUES ($1, '{stock}')`, [u.id])
    return u
  }
  const etat = async u => (await base.sql(`SELECT
    (SELECT count(*)::int FROM auth.users WHERE id = $1) AS acces,
    (SELECT COALESCE(banned_until > now() + interval '100 years', false) FROM auth.users WHERE id = $1) AS bloque,
    (SELECT count(*)::int FROM auth.sessions WHERE user_id = $1) AS sessions,
    (SELECT count(*)::int FROM public.user_permissions WHERE user_id = $2) AS droits`, [u.auth_id, u.id]))[0]
  const activer = (par, u, actif) => base.commeUtilisateur(par, c => c.query('UPDATE public.utilisateurs SET actif = $2 WHERE id = $1', [u.id, actif]))
  const supprimer = (par, u) => base.commeUtilisateur(par, c => c.query('DELETE FROM public.utilisateurs WHERE id = $1', [u.id]))
  const parc = u => base.commeUtilisateur(u, async c => (await c.query('SELECT * FROM public.parc_vehicules')).rowCount)

  before(async () => {
    base = await demarrerBase()
    admin = await compte({ role: 'admin' })
    await base.sql(`INSERT INTO public.parc_vehicules (num, name) VALUES ('P1', 'Pelle')`)
  })
  after(() => base?.arreter())

  test('desactiver bloque la connexion et ferme les sessions, reactiver rouvre ; les autres comptes ne bougent pas', async () => {
    const u = await compte({ role: 'magasinier' }), temoin = await compte({ role: 'magasinier' })
    await activer(admin, u, false)
    assert.deepEqual(await etat(u), { acces: 1, bloque: true, sessions: 0, droits: 1 })
    await activer(admin, u, true)
    assert.deepEqual(await etat(u), { acces: 1, bloque: false, sessions: 0, droits: 1 })
    assert.deepEqual(await etat(temoin), { acces: 1, bloque: false, sessions: 2, droits: 1 })
  })

  test('un jeton encore valable ne lit plus le parc une fois le compte desactive', async () => {
    const u = await compte({ role: 'technicien' })
    assert.equal(await parc(u), 1)
    await activer(admin, u, false)
    assert.equal(await parc(u), 0)
  })

  test('supprimer la fiche supprime l acces, les sessions et les droits', async () => {
    const u = await compte({ role: 'preparateur' })
    await supprimer(admin, u)
    assert.deepEqual(await etat(u), { acces: 0, bloque: null, sessions: 0, droits: 0 })
    const sansAcces = await base.creerUtilisateur({ role: 'technicien' })
    await base.sql('UPDATE public.utilisateurs SET auth_id = NULL WHERE id = $1', [sansAcces.id])
    assert.equal((await supprimer(admin, sansAcces)).rowCount, 1, 'fiche sans acces')
  })

  test('un admin ne se coupe pas lui-meme, un non-admin ne coupe personne', async () => {
    const u = await compte({ role: 'magasinier' })
    await assert.rejects(activer(admin, admin, false), REFUS)
    await assert.rejects(supprimer(admin, admin), REFUS)
    assert.equal((await activer(u, admin, false)).rowCount, 0)
    assert.equal((await supprimer(u, admin)).rowCount, 0)
    assert.deepEqual(await etat(admin), { acces: 1, bloque: false, sessions: 2, droits: 1 })
  })

  test('noter_connexion : son propre compte, actif, une fois par 10 minutes', async () => {
    const u = await compte({ role: 'technicien' }), autre = await compte({ role: 'technicien' })
    const noter = () => base.commeUtilisateur(u, c => c.query('SELECT public.noter_connexion()'))
    const date = async x => (await base.sql('SELECT derniere_connexion AS d FROM public.utilisateurs WHERE id = $1', [x.id]))[0].d
    await noter()
    const premiere = await date(u)
    assert.ok(premiere)
    await noter()
    assert.deepEqual(await date(u), premiere)
    assert.equal(await date(autre), null)
    await base.sql(`UPDATE public.utilisateurs SET derniere_connexion = NULL, actif = false WHERE id = $1`, [u.id])
    await noter()
    assert.equal(await date(u), null)
    await assert.rejects(base.commeAnonyme(c => c.query('SELECT public.noter_connexion()')), REFUS)
  })

  test('la fonction de creation de compte accepte exactement les roles de la base', async () => {
    const [{ regle }] = await base.sql(`SELECT pg_get_constraintdef(oid) AS regle FROM pg_constraint WHERE conname = 'utilisateurs_role_check'`)
    const source = fs.readFileSync(path.resolve(DOSSIER_MIGRATIONS, '..', 'functions', 'create-auth-user', 'index.ts'), 'utf8')
    const mots = texte => [...texte.matchAll(/'([a-z_]+)'/g)].map(m => m[1]).sort()
    assert.deepEqual(mots(source.match(/const VALID_ROLES = \[([^\]]*)\]/)[1]), mots(regle))
  })

  test('migration et retour arriere rejouables', async () => {
    const regle = async () => (await base.sql(`SELECT roles::text, qual FROM pg_policies WHERE policyname = 'parc_vehicules_select'`))[0]
    const migree = await regle()
    await executer(RETOUR); await executer(RETOUR)
    assert.deepEqual(await regle(), { roles: '{public}', qual: '(auth.uid() IS NOT NULL)' })
    await executer(MIGRATION); await executer(MIGRATION)
    assert.deepEqual(await regle(), migree)
  })
})
