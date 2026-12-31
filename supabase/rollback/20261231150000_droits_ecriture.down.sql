-- Retour arriere de 20261231150000_droits_ecriture.sql. Rejouable. Rouvre l'ecriture directe : a n'utiliser qu'en depannage.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $retour$
DECLARE
  t text; v_regle text;
  c_base CONSTANT text := $r$auth.uid() IS NOT NULL AND public.get_my_role() <> 'lecteur' AND %s$r$;
  c_lots CONSTANT text := $r$auth.uid() IS NOT NULL AND (public.is_admin() OR (public.get_my_role() IN ('magasinier', 'magasinier_preparateur') AND site_id = public.get_my_site()))$r$;
BEGIN
  FOREACH t IN ARRAY ARRAY['catalogues', 'lots_achat', 'chantiers', 'chantier_agents', 'chantier_depenses', 'chantier_materiels',
                           'chantier_stock', 'bons_commande', 'bons_commande_lignes', 'ddv_fournisseurs'] LOOP
    CONTINUE WHEN to_regclass('public.' || t) IS NULL;
    v_regle := CASE
      WHEN t = 'lots_achat' THEN c_lots
      WHEN t = 'catalogues' THEN format(c_base, $r$(COALESCE(site_id, 'clmtp_sable') = public.get_my_site() OR public.is_admin())$r$)
      WHEN t = 'chantiers' THEN format(c_base, '(site_id = public.get_my_site() OR public.is_admin())')
      WHEN t LIKE 'chantier%' THEN format(c_base, 'EXISTS (SELECT 1 FROM public.chantiers c WHERE c.id = chantier_id AND (c.site_id = public.get_my_site() OR public.is_admin()))')
      WHEN t = 'bons_commande' THEN format(c_base, '(site = public.get_my_site() OR public.agit_tous_sites())')
      ELSE format(c_base, 'EXISTS (SELECT 1 FROM public.bons_commande bc WHERE bc.id = bon_commande_id AND (bc.site = public.get_my_site() OR public.agit_tous_sites()))') END;
    EXECUTE format('ALTER POLICY %I ON public.%I TO public USING (%s) WITH CHECK (%s)', t || '_write', t, v_regle, v_regle);
  END LOOP;
  IF to_regclass('public.equipements') IS NOT NULL THEN
    ALTER POLICY equipements_insert ON public.equipements TO public WITH CHECK (auth.uid() IS NOT NULL AND public.get_my_role() <> 'lecteur');
    REVOKE UPDATE (statut, assigne_a, localisation, notes) ON public.equipements FROM authenticated;
    GRANT UPDATE ON public.equipements TO authenticated;
  END IF;
  -- Regle absente si le retour arriere de fiabilite_stock est deja passe.
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ordres_reparation' AND policyname = 'ordres_reparation_delete') THEN
    ALTER POLICY ordres_reparation_delete ON public.ordres_reparation TO public USING (
      auth.uid() IS NOT NULL AND public.get_my_role() NOT IN ('lecteur', 'responsable_atelier', 'responsable_materiel')
      AND (COALESCE(site_id, 'clmtp_sable') = public.get_my_site() OR public.is_admin()));
  END IF;
END $retour$;

COMMIT;
