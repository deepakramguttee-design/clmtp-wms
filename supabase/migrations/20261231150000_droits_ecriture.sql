-- Ecriture directe reservee aux roles dont l'ecran la propose (audit du 31/12/2026).
-- Avant : tout compte sauf « lecteur » pouvait, sans passer par l'app, changer le prix et le stock d'un article, effacer
-- un chantier ou une demande de devis. Les fonctions de stock, d'OR et d'heures ne changent pas : elles controlent deja le role.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ── Articles : administrateur (3 sites), magasiniers sur leur site ───────────
ALTER POLICY catalogues_write ON public.catalogues TO authenticated
  USING (public.is_admin() OR (public.get_my_role() IN ('magasinier', 'magasinier_preparateur') AND COALESCE(site_id, 'clmtp_sable') = public.get_my_site()))
  WITH CHECK (public.is_admin() OR (public.get_my_role() IN ('magasinier', 'magasinier_preparateur') AND COALESCE(site_id, 'clmtp_sable') = public.get_my_site()));

-- ── Lots d'achat : crees et consommes par les fonctions de stock ; en direct, administrateur seul ─
ALTER POLICY lots_achat_write ON public.lots_achat TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

-- ── Supprimer un OR : comme le bouton de la page ─────────────────────────────
ALTER POLICY ordres_reparation_delete ON public.ordres_reparation TO authenticated
  USING (public.is_admin() OR (public.get_my_role() = 'magasinier' AND COALESCE(site_id, 'clmtp_sable') = public.get_my_site()));

-- ── Chantiers : administrateur, preparateurs sur leur site ───────────────────
ALTER POLICY chantiers_write ON public.chantiers TO authenticated
  USING (public.is_admin() OR (public.get_my_role() IN ('preparateur', 'magasinier_preparateur') AND site_id = public.get_my_site()))
  WITH CHECK (public.is_admin() OR (public.get_my_role() IN ('preparateur', 'magasinier_preparateur') AND site_id = public.get_my_site()));

DO $droits$
DECLARE
  t text;
  c_chantier CONSTANT text := $r$public.is_admin() OR (public.get_my_role() IN ('preparateur', 'magasinier_preparateur')
    AND EXISTS (SELECT 1 FROM public.chantiers c WHERE c.id = chantier_id AND c.site_id = public.get_my_site()))$r$;
  c_achats CONSTANT text := $r$public.agit_tous_sites() OR (public.get_my_role() IN ('magasinier', 'magasinier_preparateur') AND %s)$r$;
  c_devis CONSTANT text := format(c_achats, 'EXISTS (SELECT 1 FROM public.bons_commande bc WHERE bc.id = bon_commande_id AND bc.site = public.get_my_site())');
  v_regle text;
BEGIN
  -- La base de test n'a pas toutes les tables ; une table presente sans sa regle arrete tout.
  FOREACH t IN ARRAY ARRAY['chantier_agents', 'chantier_depenses', 'chantier_materiels', 'chantier_stock',
                           'bons_commande', 'bons_commande_lignes', 'ddv_fournisseurs'] LOOP
    CONTINUE WHEN to_regclass('public.' || t) IS NULL;
    v_regle := CASE WHEN t LIKE 'chantier%' THEN c_chantier
                    WHEN t = 'bons_commande' THEN format(c_achats, 'site = public.get_my_site()')
                    ELSE c_devis END;
    EXECUTE format('ALTER POLICY %I ON public.%I TO authenticated USING (%s) WITH CHECK (%s)', t || '_write', t, v_regle, v_regle);
  END LOOP;

  -- Outillage : chacun met a jour l'etat d'un outil (pret, retour, emplacement) ; sa fiche et sa creation restent au magasin.
  IF to_regclass('public.equipements') IS NOT NULL THEN
    ALTER POLICY equipements_insert ON public.equipements TO authenticated
      WITH CHECK (public.agit_tous_sites() OR public.get_my_role() IN ('magasinier', 'magasinier_preparateur'));
    REVOKE UPDATE ON public.equipements FROM authenticated;
    GRANT UPDATE (statut, assigne_a, localisation, notes) ON public.equipements TO authenticated;
  END IF;
END $droits$;

COMMIT;
