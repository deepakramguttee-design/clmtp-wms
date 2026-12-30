// Responsable d'atelier, responsable materiel et des ateliers : ce qui leur est ouvert et ferme, sur un site qui n'est pas le leur.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { demarrerBase, DOSSIER_MIGRATIONS } from './harness.mjs'

const ROLES = ['responsable_atelier', 'responsable_materiel']
const AILLEURS = 'stmf'

// Tables absentes de baseline.sql, avec les regles relevees en production le 30/12/2026.
const SITE = "((COALESCE(site_id, 'clmtp_sable') = get_my_site()) OR is_admin())"
const MAGASIN = "(is_admin() OR (get_my_role() = ANY (ARRAY['magasinier', 'magasinier_preparateur'])))"
const TABLES = `
  ${['locations', 'prets'].map(t => `CREATE TABLE public.${t} (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, site_id text, nom text);
    CREATE POLICY ${t}_select ON public.${t} FOR SELECT USING (auth.uid() IS NOT NULL AND ${SITE});
    CREATE POLICY ${t}_write ON public.${t} FOR ALL USING (auth.uid() IS NOT NULL AND get_my_role() <> 'lecteur' AND ${SITE}) WITH CHECK (auth.uid() IS NOT NULL AND get_my_role() <> 'lecteur' AND ${SITE});`).join('')}
  CREATE TABLE public.bons_commande (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, site text, nom text);
  CREATE POLICY bons_commande_select ON public.bons_commande FOR SELECT USING (site = get_my_site() OR is_admin());
  CREATE POLICY bons_commande_write ON public.bons_commande FOR ALL USING (get_my_role() <> 'lecteur' AND (site = get_my_site() OR is_admin())) WITH CHECK (get_my_role() <> 'lecteur' AND (site = get_my_site() OR is_admin()));
  CREATE TABLE public.equipements (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, nom text);
  CREATE POLICY equipements_select ON public.equipements FOR SELECT USING (auth.uid() IS NOT NULL);
  CREATE POLICY equipements_delete ON public.equipements FOR DELETE USING ${MAGASIN};
  ${['tarifs_techniciens', 'prix_fournisseurs', 'historique_prix'].map(t => `CREATE TABLE public.${t} (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, valeur numeric, taux_horaire numeric);
    CREATE POLICY ${t}_select ON public.${t} FOR SELECT USING ${MAGASIN}; INSERT INTO public.${t} (valeur) VALUES (80);`).join('')}
  ${['locations', 'prets', 'bons_commande', 'equipements', 'tarifs_techniciens', 'prix_fournisseurs', 'historique_prix'].map(t => `ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY; GRANT ALL ON public.${t} TO authenticated;`).join('')}`

describe('roles responsables', { timeout: 150_000 }, () => {
  let base
  const comptes = {}
  before(async () => {
    base = await demarrerBase()
    await base.sql(TABLES)
    for (const nom of ['20261230200000_roles_responsables.sql', '20261230210000_taux_horaires_responsables.sql']) await base.sql(fs.readFileSync(path.join(DOSSIER_MIGRATIONS, nom), 'utf8')) // rejouables
    for (const role of ROLES) comptes[role] = await base.creerUtilisateur({ role, site: 'clmtp_sable', nom: role })
    comptes.technicien = await base.creerUtilisateur({ role: 'technicien', site: 'clmtp_sable', nom: 'tech' })
    comptes.collegue = await base.creerUtilisateur({ role: 'technicien', site: AILLEURS, nom: 'collegue' })
    await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('RES-1', '${AILLEURS}', 100);
      INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id)
        VALUES ('RES-1', 'Lot', '2026-01-10', 100, 100, 5, '${AILLEURS}');`)
  })
  after(() => base?.arreter())

  const agir = (qui, sql, valeurs) => base.commeUtilisateur(comptes[qui], async c => (await c.query(sql, valeurs)))
  const nouvelOr = async () => (await base.sql(`INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Pelle', $2) RETURNING id`, [`OR${randomUUID().slice(0, 8)}`, AILLEURS]))[0].id

  for (const role of ROLES) {
    test(`${role} : OR, sorties et heures d'un collegue sur un autre site`, async () => {
      const id = await nouvelOr()
      await agir(role, 'SELECT public.creer_ordre_reparation(p_site => $1, p_donnees => $2)', [AILLEURS, JSON.stringify({ machine: 'Grue' })])
      const { rows: [{ m }] } = await agir(role, `SELECT to_jsonb(public.appliquer_mouvement(p_site => $1, p_article_id => 'RES-1', p_article_name => 'A', p_type => 'sortie', p_quantite => 2)) m`, [AILLEURS])
      assert.ok(m)
      await agir(role, 'SELECT public.demarrer_chrono($1, $2)', [id, comptes.collegue.id])
      const [chrono] = await base.sql(`SELECT id, personne_id FROM public.or_temps_passe WHERE or_id = $1`, [String(id)])
      assert.equal(String(chrono.personne_id), String(comptes.collegue.id))
      await agir(role, 'SELECT public.arreter_chrono(p_chrono_id => $1)', [chrono.id])
      await assert.rejects(agir('technicien', 'SELECT public.demarrer_chrono($1)', [id]), 'un technicien reste sur son site')
    })

    test(`${role} : location, pret et demande de devis d'un autre site, parc et outillage`, async () => {
      for (const [table, colonne] of [['locations', 'site_id'], ['prets', 'site_id'], ['bons_commande', 'site']]) {
        const ajout = `INSERT INTO public.${table} (${colonne}, nom) VALUES ('${AILLEURS}', 'x') RETURNING id`
        const { rows: [{ id }] } = await agir(role, ajout)
        assert.equal((await agir(role, `UPDATE public.${table} SET nom = 'y' WHERE id = $1`, [id])).rowCount, 1, table)
        await assert.rejects(agir('technicien', ajout), { code: '42501' }, table)
        assert.equal((await agir('technicien', `SELECT * FROM public.${table}`)).rows.length, 0, table)
      }
      const [{ id }] = await base.sql(`INSERT INTO public.equipements (nom) VALUES ('cric') RETURNING id`)
      assert.equal((await agir('technicien', 'DELETE FROM public.equipements WHERE id = $1', [id])).rowCount, 0)
      assert.equal((await agir(role, 'DELETE FROM public.equipements WHERE id = $1', [id])).rowCount, 1)
      const [{ n }] = await base.sql(`SELECT count(*)::int n FROM pg_policies WHERE tablename = 'parc_vehicules' AND concat(qual, with_check) LIKE '%agit_tous_sites()%'`)
      assert.equal(n, 3)
    })

    test(`${role} : voit et modifie les taux horaires, sans en ajouter ni en supprimer`, async () => {
      assert.equal((await agir(role, 'SELECT * FROM public.tarifs_techniciens')).rows.length, 1)
      assert.equal((await agir(role, 'UPDATE public.tarifs_techniciens SET taux_horaire = 81')).rowCount, 1)
      await assert.rejects(agir(role, 'UPDATE public.tarifs_techniciens SET taux_horaire = -1'), { code: '42501' })
      await assert.rejects(agir(role, 'INSERT INTO public.tarifs_techniciens (taux_horaire) VALUES (5)'), { code: '42501' })
      assert.equal((await agir(role, 'DELETE FROM public.tarifs_techniciens')).rowCount, 0)
      assert.equal((await agir('technicien', 'UPDATE public.tarifs_techniciens SET taux_horaire = 1')).rowCount, 0)
    })

    test(`${role} : ni couts, ni correction de stock, ni comptes, ni suppression d'OR`, async () => {
      for (const table of ['lots_achat', 'prix_fournisseurs', 'historique_prix']) {
        assert.equal((await agir(role, `SELECT * FROM public.${table}`)).rows.length, 0, table)
      }
      await assert.rejects(agir(role, `SELECT public.corriger_stock(p_site => $1, p_article_id => 'RES-1', p_nouveau_stock => 0)`, [AILLEURS]), { hint: 'ROLE_INTERDIT' })
      assert.equal((await agir(role, 'SELECT public.is_admin() a')).rows[0].a, false) // les statistiques exigent is_admin()
      await assert.rejects(agir(role, `UPDATE public.utilisateurs SET role = 'admin' WHERE id = $1`, [comptes[role].id]))
      const [{ id }] = await base.sql(`INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Pelle', 'clmtp_sable') RETURNING id`, [`ORD${randomUUID().slice(0, 8)}`])
      assert.equal((await agir(role, 'DELETE FROM public.ordres_reparation WHERE id = $1', [id])).rowCount, 0)
    })
  }

  test('un role inconnu est refuse', async () => {
    await assert.rejects(base.sql(`UPDATE public.utilisateurs SET role = 'chef' WHERE id = $1`, [comptes.technicien.id]), { code: '23514' })
  })
})
