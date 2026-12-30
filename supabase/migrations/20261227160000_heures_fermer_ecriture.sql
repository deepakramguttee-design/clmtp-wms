-- ════════════════════════════════════════════════════════════════════════════
-- NE PAS APPLIQUER AVANT LA MISE EN LIGNE DE LA NOUVELLE FICHE OR.
-- L'ecran d'avant ecrit directement dans or_temps_passe : avec cette migration, ses boutons d'heures (ajouter,
-- supprimer, demarrer, pause) echouent. « supabase db push » applique TOUT le dossier : sortir ce fichier du dossier,
-- ou n'appliquer les autres qu'une par une, tant que la nouvelle fiche n'est pas en ligne sur tous les postes.
--
-- Ferme l'ecriture directe des heures : un technicien pouvait changer celles d'un collegue. Restent les fonctions
-- demarrer_chrono, arreter_chrono, saisir_heures, corriger_heures, supprimer_heures et celles de la tablette.
-- La lecture ne change pas. Rejouable. Retour arriere : supabase/rollback/20261227160000_heures_fermer_ecriture.down.sql
-- ════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE v_autres text;
BEGIN
  IF to_regprocedure('public.supprimer_heures(bigint,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Migration refusée : appliquez d''abord 20261227140000_chrono_tablette.sql' USING ERRCODE = 'WMS09';
  END IF;
  SELECT string_agg(policyname, ', ' ORDER BY policyname) INTO v_autres FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'or_temps_passe' AND cmd <> 'SELECT' AND policyname <> 'or_temps_passe_write';
  IF v_autres IS NOT NULL THEN
    RAISE EXCEPTION 'Migration refusée : autre politique d''écriture sur or_temps_passe (%)', v_autres USING ERRCODE = 'WMS09';
  END IF;
END $$;

DROP POLICY IF EXISTS or_temps_passe_write ON public.or_temps_passe;
REVOKE INSERT, UPDATE, DELETE ON public.or_temps_passe FROM PUBLIC, anon, authenticated;

COMMIT;
