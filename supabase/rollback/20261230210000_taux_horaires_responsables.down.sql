-- Retour arriere de 20261230210000_taux_horaires_responsables.sql. A jouer avant celui des roles. Rejouable.
DO $retour$
BEGIN
  IF to_regclass('public.tarifs_techniciens') IS NULL THEN RETURN; END IF;
  DROP POLICY IF EXISTS tarifs_techniciens_responsables ON public.tarifs_techniciens;
  ALTER POLICY tarifs_techniciens_select ON public.tarifs_techniciens
    USING (public.is_admin() OR public.get_my_role() IN ('magasinier', 'magasinier_preparateur'));
END $retour$;
