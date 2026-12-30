-- Les responsables voient et modifient les taux horaires (demande du 30/12/2026). Ajouter ou supprimer une ligne reste a l'administrateur.
-- La base de test n'a pas cette table : rien a faire dans ce cas.
DO $migration$
BEGIN
  IF to_regclass('public.tarifs_techniciens') IS NULL THEN RETURN; END IF;
  ALTER POLICY tarifs_techniciens_select ON public.tarifs_techniciens
    USING (public.agit_tous_sites() OR public.get_my_role() IN ('magasinier', 'magasinier_preparateur'));
  DROP POLICY IF EXISTS tarifs_techniciens_responsables ON public.tarifs_techniciens;
  CREATE POLICY tarifs_techniciens_responsables ON public.tarifs_techniciens FOR UPDATE TO authenticated
    USING (public.agit_tous_sites()) WITH CHECK (public.agit_tous_sites() AND taux_horaire > 0 AND taux_horaire <= 1000);
END $migration$;
