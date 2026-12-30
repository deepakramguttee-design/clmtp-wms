-- Retour arriere de 20261227160000_heures_fermer_ecriture.sql. Rejouable, sans perte de donnees. A lancer si l'ancienne
-- fiche OR doit revenir en ligne. Remet la politique et les droits d'origine : tout compte non lecteur du site ecrit
-- de nouveau directement dans or_temps_passe, heures des collegues comprises.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DROP POLICY IF EXISTS or_temps_passe_write ON public.or_temps_passe;
CREATE POLICY or_temps_passe_write ON public.or_temps_passe FOR ALL
  USING ((auth.uid() IS NOT NULL) AND (public.get_my_role() <> 'lecteur') AND EXISTS (SELECT 1 FROM public.ordres_reparation o WHERE o.id::text = or_temps_passe.or_id AND (o.site_id = public.get_my_site() OR public.is_admin())))
  WITH CHECK ((auth.uid() IS NOT NULL) AND (public.get_my_role() <> 'lecteur') AND EXISTS (SELECT 1 FROM public.ordres_reparation o WHERE o.id::text = or_temps_passe.or_id AND (o.site_id = public.get_my_site() OR public.is_admin())));
GRANT INSERT, UPDATE, DELETE ON public.or_temps_passe TO authenticated;

COMMIT;
