-- Retour arriere de 20261231120000_comptes_desactives.sql. Rejouable.
-- Les comptes desactives entre-temps restent bloques dans auth.users (banned_until) : les reactiver AVANT ce retour.
-- Un acces supprime avec sa fiche ne revient pas.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DROP TRIGGER IF EXISTS trg_utilisateurs_acces_maj ON public.utilisateurs;
DROP TRIGGER IF EXISTS trg_utilisateurs_acces_sup ON public.utilisateurs;
DROP FUNCTION IF EXISTS public.wms_aligner_acces();
DROP FUNCTION IF EXISTS public.noter_connexion();

DO $regles$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['parc_categories', 'parc_vehicules', 'equivalences', 'vues_eclatees',
    'filtration_engins', 'equipements', 'fournisseurs', 'filtration_vehicules'] LOOP
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = v_table AND policyname = v_table || '_select') THEN
      EXECUTE format('ALTER POLICY %I ON public.%I TO public USING (auth.uid() IS NOT NULL)', v_table || '_select', v_table);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'vues_eclatees_read') THEN
    ALTER POLICY vues_eclatees_read ON storage.objects TO public USING (bucket_id = 'vues-eclatees' AND auth.uid() IS NOT NULL);
  END IF;
END $regles$;

COMMIT;
