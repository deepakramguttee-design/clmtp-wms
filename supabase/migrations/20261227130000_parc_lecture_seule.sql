-- ════════════════════════════════════════════════════════════════════════════
-- Parc de vehicules : ajout et modification reserves aux roles qui peuvent deja supprimer (admin, magasinier,
-- magasinier_preparateur). Technicien et preparateur passent en lecture seule. SELECT et DELETE inchanges.
-- Independante des autres migrations, rejouable. Retour arriere :
--   supabase/rollback/20261227130000_parc_lecture_seule.down.sql
-- ALTER POLICY et non DROP/CREATE : seules les conditions changent, les roles vises par la politique restent.
-- Effet cote client : INSERT refuse = erreur 42501 ; UPDATE refuse = 0 ligne modifiee, SANS erreur.
-- ════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- Les politiques s'additionnent : une autre politique d'ecriture rendrait celle-ci sans effet.
DO $$
DECLARE v_autres text;
BEGIN
  SELECT string_agg(policyname, ', ' ORDER BY policyname) INTO v_autres FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'parc_vehicules' AND permissive = 'PERMISSIVE' AND cmd <> 'SELECT'
     AND policyname NOT IN ('parc_vehicules_insert', 'parc_vehicules_update', 'parc_vehicules_delete');
  IF v_autres IS NOT NULL THEN
    RAISE EXCEPTION 'Migration refusée : autre politique d''écriture sur parc_vehicules (%)', v_autres USING ERRCODE = 'WMS09';
  END IF;
END $$;

ALTER POLICY parc_vehicules_insert ON public.parc_vehicules
  WITH CHECK ((auth.uid() IS NOT NULL) AND (public.is_admin() OR public.get_my_role() IN ('magasinier', 'magasinier_preparateur')));
ALTER POLICY parc_vehicules_update ON public.parc_vehicules
  USING ((auth.uid() IS NOT NULL) AND (public.is_admin() OR public.get_my_role() IN ('magasinier', 'magasinier_preparateur')))
  WITH CHECK ((auth.uid() IS NOT NULL) AND (public.is_admin() OR public.get_my_role() IN ('magasinier', 'magasinier_preparateur')));

COMMIT;
