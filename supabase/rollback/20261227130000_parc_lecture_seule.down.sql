-- Retour arriere de 20261227130000_parc_lecture_seule.sql. Rejouable, sans perte de donnees.
-- Remet les regles relevees en production le 2026-12-27 : ajout et modification du parc ouverts a tout compte
-- connecte autre que lecteur (technicien et preparateur compris). SELECT et DELETE n'ont pas change.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER POLICY parc_vehicules_insert ON public.parc_vehicules
  WITH CHECK ((auth.uid() IS NOT NULL) AND (public.get_my_role() <> 'lecteur'));
ALTER POLICY parc_vehicules_update ON public.parc_vehicules
  USING ((auth.uid() IS NOT NULL) AND (public.get_my_role() <> 'lecteur'))
  WITH CHECK ((auth.uid() IS NOT NULL) AND (public.get_my_role() <> 'lecteur'));

COMMIT;
