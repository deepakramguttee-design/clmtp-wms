// Ecriture directe dans les tables : seuls les roles dont l'ecran la propose, sur leur site.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { demarrerBase, DOSSIER_MIGRATIONS } from './harness.mjs'

const NOM = '20261231150000_droits_ecriture'
const MIGRATION = path.join(DOSSIER_MIGRATIONS, `${NOM}.sql`)
const RETOUR = path.resolve(DOSSIER_MIGRATIONS, '..', 'rollback', `${NOM}.down.sql`)
const ICI = 'clmtp_sable', AILLEURS = 'stmf'
const ROLES = ['admin', 'responsable_atelier', 'responsable_materiel', 'magasinier', 'magasinier_preparateur', 'preparateur', 'technicien', 'lecteur']
const PARTOUT = ['admin', 'responsable_atelier', 'responsable_materiel']
const MAGASIN = ['admin', 'magasinier', 'magasinier_preparateur']
const CHANTIER = ['admin', 'preparateur', 'magasinier_preparateur']
const ACHATS = [...PARTOUT, 'magasinier', 'magasinier_preparateur']

// Tables absentes de baseline.sql : regles relevees en production le 31/12/2026.
const ECRIT = `auth.uid() IS NOT NULL AND get_my_role() <> 'lecteur'`
const parLien = (table, cle, parent, site, tous) => `CREATE TABLE public.${table} (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ${cle} uuid REFERENCES public.${parent}(id) ON DELETE CASCADE, notes text);
  CREATE POLICY ${table}_select ON public.${table} FOR SELECT USING (auth.uid() IS NOT NULL);
  CREATE POLICY ${table}_write ON public.${table} FOR ALL USING (${ECRIT} AND EXISTS (SELECT 1 FROM ${parent} p WHERE p.id = ${table}.${cle} AND (p.${site} = get_my_site() OR ${tous})))
    WITH CHECK (${ECRIT} AND EXISTS (SELECT 1 FROM ${parent} p WHERE p.id = ${table}.${cle} AND (p.${site} = get_my_site() OR ${tous})));`
const ENFANTS_CHANTIER = ['chantier_agents', 'chantier_depenses', 'chantier_materiels', 'chantier_stock']
const ENFANTS_DEVIS = ['bons_commande_lignes', 'ddv_fournisseurs']
const TABLES = `
  CREATE TABLE public.bons_commande (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site text, notes text);
  CREATE POLICY bons_commande_select ON public.bons_commande FOR SELECT USING (site = get_my_site() OR agit_tous_sites());
  CREATE POLICY bons_commande_write ON public.bons_commande FOR ALL USING (${ECRIT} AND (site = get_my_site() OR agit_tous_sites())) WITH CHECK (${ECRIT} AND (site = get_my_site() OR agit_tous_sites()));
  ${ENFANTS_CHANTIER.map(t => parLien(t, 'chantier_id', 'chantiers', 'site_id', 'is_admin()')).join('\n')}
  ${ENFANTS_DEVIS.map(t => parLien(t, 'bon_commande_id', 'bons_commande', 'site', 'agit_tous_sites()')).join('\n')}
  CREATE TABLE public.equipements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), nom text, valeur numeric, statut text, assigne_a text, localisation text, notes text);
  CREATE POLICY equipements_select ON public.equipements FOR SELECT USING (auth.uid() IS NOT NULL);
  CREATE POLICY equipements_insert ON public.equipements FOR INSERT WITH CHECK (${ECRIT});
  CREATE POLICY equipements_update ON public.equipements FOR UPDATE USING (${ECRIT}) WITH CHECK (${ECRIT});
  CREATE POLICY equipements_delete ON public.equipements FOR DELETE USING (agit_tous_sites() OR get_my_role() IN ('magasinier', 'magasinier_preparateur'));
  ${['bons_commande', ...ENFANTS_CHANTIER, ...ENFANTS_DEVIS, 'equipements'].map(t => `ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY; GRANT ALL ON public.${t} TO authenticated;`).join('\n')}`

describe('43 — droits d\'ecriture directe', { timeout: 150_000 }, () => {
  let base
  const comptes = {}, parents = {}
  const executer = fichier => base.sql(fs.readFileSync(fichier, 'utf8'))

  before(async () => {
    base = await demarrerBase()
    await base.sql(TABLES)
    await executer(MIGRATION) // rejouable
    for (const role of ROLES) comptes[role] = await base.creerUtilisateur({ role, site: ICI, nom: role })
    comptes.inactif = await base.creerUtilisateur({ role: 'admin', site: ICI, actif: false })
    for (const site of [ICI, AILLEURS]) {
      const [c] = await base.sql(`INSERT INTO public.chantiers (nom, code, site_id) VALUES ('Parent', $1, $2) RETURNING id`, [`P-${site}`, site])
      const [b] = await base.sql(`INSERT INTO public.bons_commande (site) VALUES ($1) RETURNING id`, [site])
      parents[site] = { chantier: c.id, devis: b.id }
    }
  })
  after(() => base?.arreter())

  /** 'oui' si la requete touche une ligne ; tout est annule ensuite. */
  const essai = (qui, sql, valeurs) => base.commeUtilisateur(comptes[qui], async c => {
    await c.query('BEGIN')
    try { return (await c.query(sql, valeurs)).rowCount > 0 ? 'oui' : 'non' } catch (e) { if (e.code !== '42501') throw e; return 'non' } finally { await c.query('ROLLBACK') }
  })

  // table -> insertion pour un site, colonne modifiable, roles sur leur site, roles sur un autre site
  const enfant = (table, cle, parent) => [table, site => [`INSERT INTO public.${table} (${cle}, notes) VALUES ($1, 'x')`, [parents[site][parent]]], 'notes']
  const CAS = [
    ['catalogues', site => [`INSERT INTO public.catalogues (site_id, article_id, nom) VALUES ($1, $2, 'x')`, [site, randomUUID()]], 'nom', MAGASIN, ['admin']],
    ['lots_achat', site => [`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id) VALUES ('A', 'x', '2026-01-01', 1, 1, 1, $1)`, [site]], 'article_name', ['admin'], ['admin']],
    ['chantiers', site => [`INSERT INTO public.chantiers (nom, code, site_id) VALUES ('x', $2, $1)`, [site, randomUUID()]], 'nom', CHANTIER, ['admin']],
    ...ENFANTS_CHANTIER.map(t => [...enfant(t, 'chantier_id', 'chantier'), CHANTIER, ['admin']]),
    ['bons_commande', site => [`INSERT INTO public.bons_commande (site, notes) VALUES ($1, 'x')`, [site]], 'notes', ACHATS, PARTOUT],
    ...ENFANTS_DEVIS.map(t => [...enfant(t, 'bon_commande_id', 'devis'), ACHATS, PARTOUT]),
  ]
  for (const [table, inserer, colonne, chezSoi, ailleurs] of CAS) {
    test(`${table} : creer, modifier, supprimer`, async () => {
      const ecarts = []
      for (const site of [ICI, AILLEURS]) {
        const [texte, valeurs] = inserer(site)
        const [{ id }] = await base.sql(`${texte} RETURNING id`, valeurs)
        for (const qui of Object.keys(comptes)) {
          const attendu = (site === ICI ? chezSoi : ailleurs).includes(qui) ? 'oui' : 'non'
          const obtenu = [await essai(qui, ...inserer(site)), await essai(qui, `UPDATE public.${table} SET ${colonne} = 'y' WHERE id = $1`, [id]), await essai(qui, `DELETE FROM public.${table} WHERE id = $1`, [id])]
          if (obtenu.some(o => o !== attendu)) ecarts.push(`${qui} sur ${site} : attendu ${attendu}, obtenu ${obtenu}`)
        }
      }
      assert.deepEqual(ecarts, [])
    })
  }

  test('supprimer un OR : administrateur partout, magasinier sur son site', async () => {
    for (const site of [ICI, AILLEURS]) {
      const [{ id }] = await base.sql(`INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Pelle', $2) RETURNING id`, [randomUUID().slice(0, 12), site])
      const permis = []
      for (const qui of Object.keys(comptes)) if (await essai(qui, 'DELETE FROM public.ordres_reparation WHERE id = $1', [id]) === 'oui') permis.push(qui)
      assert.deepEqual(permis, site === ICI ? ['admin', 'magasinier'] : ['admin'], site)
    }
  })

  test('outillage : chacun change l\'etat d\'un outil, personne ne change sa fiche en direct, le magasin en cree', async () => {
    const [{ id }] = await base.sql(`INSERT INTO public.equipements (nom, valeur) VALUES ('Cric', 100) RETURNING id`)
    for (const qui of ROLES) {
      const actif = qui === 'lecteur' ? 'non' : 'oui'
      assert.equal(await essai(qui, `UPDATE public.equipements SET statut = 'Disponible', assigne_a = 'L', localisation = 'A', notes = 'n' WHERE id = $1`, [id]), actif, qui)
      assert.equal(await essai(qui, 'UPDATE public.equipements SET valeur = 0 WHERE id = $1', [id]), 'non', qui)
      assert.equal(await essai(qui, `INSERT INTO public.equipements (nom) VALUES ('x')`), ACHATS.includes(qui) ? 'oui' : 'non', qui)
    }
  })

  test('les sorties de piece et les OR d\'un technicien passent toujours, lots compris', async () => {
    await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('T-1', $1, 10)`, [ICI])
    const [{ id }] = await base.sql(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id) VALUES ('T-1', 'x', '2026-01-01', 10, 10, 2, $1) RETURNING id`, [ICI])
    await base.commeUtilisateur(comptes.technicien, async c => {
      await c.query(`SELECT public.appliquer_mouvement(p_site => $1, p_article_id => 'T-1', p_article_name => 'x', p_type => 'sortie', p_quantite => 3)`, [ICI])
      await c.query('SELECT public.creer_ordre_reparation(p_site => $1, p_donnees => $2)', [ICI, JSON.stringify({ machine: 'Grue' })])
    })
    assert.equal(Number((await base.sql('SELECT qty_restante FROM public.lots_achat WHERE id = $1', [id]))[0].qty_restante), 7)
  })

  test('retour arriere puis migration, deux fois : rouvre puis referme', async () => {
    const technicien = () => essai('technicien', `INSERT INTO public.catalogues (site_id, article_id, nom) VALUES ($1, $2, 'x')`, [ICI, randomUUID()])
    const fiche = () => essai('technicien', 'UPDATE public.equipements SET valeur = 0')
    for (const fichier of [RETOUR, RETOUR]) await executer(fichier)
    assert.deepEqual([await technicien(), await fiche()], ['oui', 'oui'])
    for (const fichier of [MIGRATION, MIGRATION]) await executer(fichier)
    assert.deepEqual([await technicien(), await fiche()], ['non', 'non'])
  })
})
