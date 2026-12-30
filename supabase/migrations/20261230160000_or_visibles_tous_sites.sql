-- Les OR et leurs heures se lisent depuis tous les sites (demande du 30/12/2026).
-- Lecture seulement : creer, modifier, supprimer, sortir une piece et saisir des heures restent reserves au site de l'OR.
DROP POLICY IF EXISTS ordres_reparation_select ON public.ordres_reparation;
CREATE POLICY ordres_reparation_select ON public.ordres_reparation FOR SELECT
  USING ((SELECT public.get_my_role()) IS NOT NULL);

DROP POLICY IF EXISTS or_temps_passe_select ON public.or_temps_passe;
CREATE POLICY or_temps_passe_select ON public.or_temps_passe FOR SELECT
  USING ((SELECT public.get_my_role()) IS NOT NULL
         AND EXISTS (SELECT 1 FROM public.ordres_reparation o WHERE o.id::text = or_temps_passe.or_id));
