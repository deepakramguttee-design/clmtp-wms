// OR termine depuis 24 h : verrouille pour techniciens et magasiniers. OR avec heures : non supprimable. Colonnes des prix.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { demarrerBase, DOSSIER_MIGRATIONS } from './harness.mjs'

const NOM = '20261231180000_or_verrou_et_prix'
const MIGRATION = path.join(DOSSIER_MIGRATIONS, `${NOM}.sql`)
const RETOUR = path.resolve(DOSSIER_MIGRATIONS, '..', 'rollback', `${NOM}.down.sql`)
const SITE = 'clmtp_sable'
const VERROUILLES = ['technicien', 'magasinier', 'magasinier_preparateur']
const LIBRES = ['admin', 'responsable_atelier', 'responsable_materiel', 'preparateur']

describe('44 — verrou des OR termines', { timeout: 150_000 }, () => {
  let base, n = 0
  const comptes = {}
  const executer = fichier => base.sql(fs.readFileSync(fichier, 'utf8'))
  before(async () => {
    base = await demarrerBase()
    // Colonnes relevees en production le 31/12/2026.
    await base.sql(`CREATE TABLE public.prix_fournisseurs (id bigserial PRIMARY KEY, article_id text, fournisseur text, prix numeric, site_id text);
      CREATE TABLE public.historique_prix (id bigserial PRIMARY KEY, article_id text, prix numeric, fournisseur text, site_id text)`)
    await executer(MIGRATION) // rejouable
    for (const role of [...VERROUILLES, ...LIBRES]) comptes[role] = await base.creerUtilisateur({ role, site: SITE, nom: role })
  })
  after(() => base?.arreter())

  const creer = async (statut, cloture = null, cree = '0 hours') => (await base.sql(`INSERT INTO public.ordres_reparation (numero, machine, site_id, statut, date_cloture, created_at)
    VALUES ($1, 'Pelle', $2, $3, now() - $4::interval, now() - $5::interval) RETURNING *`, [`V-${++n}`, SITE, statut, cloture, cree]))[0]
  const lire = async id => (await base.sql('SELECT * FROM public.ordres_reparation WHERE id = $1', [id]))[0]
  const modifier = async (role, o, modifs) => {
    const { version } = await lire(o.id)
    return base.commeUtilisateur(comptes[role], c => c.query('SELECT * FROM public.maj_ordre_reparation($1, $2, $3)', [o.id, version, modifs]))
  }
  const verrouille = e => e.hint === 'ORDRE_VERROUILLE' && e.code === 'WMS15'

  test('avant 24 h : tous modifient ; apres : techniciens et magasiniers refuses, y compris pour rouvrir', async () => {
    const recent = await creer('termine', '23 hours 50 minutes'), ancien = await creer('termine', '24 hours 10 minutes')
    for (const role of [...VERROUILLES, ...LIBRES]) await modifier(role, recent, { notes: role })
    for (const role of VERROUILLES) for (const m of [{ notes: 'x' }, { statut: 'en_cours' }]) await assert.rejects(modifier(role, ancien, m), verrouille, role)
    for (const role of LIBRES) await modifier(role, ancien, { notes: role })
  })

  test('ancien OR sans date de cloture : la date de creation compte ; OR ouvert ancien : modifiable', async () => {
    const sansDate = await creer('termine', null, '3 days'), ouvert = await creer('en_cours', null, '30 days')
    await assert.rejects(modifier('technicien', sansDate, { notes: 'x' }), verrouille)
    await modifier('technicien', ouvert, { notes: 'x' })
  })

  test('la date de cloture vient du serveur et ne se repousse pas', async () => {
    const o = await creer('en_cours')
    await modifier('technicien', o, { statut: 'termine', date_cloture: '2030-01-01T00:00:00Z' })
    const cloture = (await lire(o.id)).date_cloture
    assert.ok(Math.abs(new Date(cloture) - Date.now()) < 60_000)
    await modifier('technicien', o, { date_cloture: '2030-01-01T00:00:00Z' })
    assert.deepEqual((await lire(o.id)).date_cloture, cloture)
  })

  test('suppression : refusee si verrouille ou avec des heures, sinon les chronos a 0 h partent avec l OR', async () => {
    const supprimer = (role, o) => base.commeUtilisateur(comptes[role], c => c.query('DELETE FROM public.ordres_reparation WHERE id = $1', [o.id]))
    const heures = (o, h, statut = 'termine') => base.sql(`INSERT INTO public.or_temps_passe (or_id, duree_heures, statut) VALUES ($1, $2, $3)`, [String(o.id), h, statut])
    const vieux = await creer('termine', '3 days'), avec = await creer('ouvert'), vide = await creer('ouvert')
    await heures(avec, 2); await heures(vide, 0, 'pause')
    await assert.rejects(supprimer('magasinier', vieux), verrouille)
    await assert.rejects(supprimer('admin', avec), e => e.hint === 'ORDRE_AVEC_HEURES')
    await supprimer('admin', vide)
    assert.equal((await base.sql('SELECT 1 FROM public.or_temps_passe WHERE or_id = $1', [String(vide.id)])).length, 0)
    await supprimer('admin', vieux)
    assert.equal(await lire(vieux.id), undefined)
  })

  test('prix fournisseurs : les colonnes que l app ecrit existent', async () => {
    await base.sql(`INSERT INTO public.prix_fournisseurs (article_id, article_name, fournisseur, prix_ht, devise, delai_livraison, quantite_min, notes, actif) VALUES ('A', 'A', 'F', 1.5, 'EUR', 2, 1, '', true);
      INSERT INTO public.historique_prix (article_id, article_name, fournisseur, ancien_prix, nouveau_prix, motif) VALUES ('A', 'A', 'F', NULL, 1.5, 'x')`)
  })

  test('retour arriere rejouable : le verrou disparait', async () => {
    const o = await creer('termine', '3 days')
    await executer(RETOUR); await executer(RETOUR)
    await modifier('technicien', o, { notes: 'x' })
    await executer(MIGRATION)
    await assert.rejects(modifier('technicien', o, { notes: 'y' }), verrouille)
  })
})
