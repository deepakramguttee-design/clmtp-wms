-- Retour arriere de 20261230200000_roles_responsables.sql. Rejouable.
-- Refuse tant qu'un compte porte un des deux roles : lui en donner un autre d'abord.
DO $retour$
DECLARE
  c_equipe CONSTANT text := 'IN (''admin'', ''magasinier'')';
  c_large CONSTANT text := 'IN (''admin'', ''magasinier'', ''responsable_atelier'', ''responsable_materiel'')';
  r record; v_def text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.utilisateurs WHERE role IN ('responsable_atelier', 'responsable_materiel')) THEN
    RAISE EXCEPTION 'Des comptes ont encore un role de responsable : changez leur role, puis relancez';
  END IF;
  FOR r IN SELECT p.oid, p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
      AND p.proname <> 'agit_tous_sites' AND (strpos(p.prosrc, 'agit_tous_sites()') > 0 OR strpos(p.prosrc, c_large) > 0) LOOP
    v_def := replace(pg_get_functiondef(r.oid), c_large, c_equipe);
    v_def := replace(v_def, 'WHEN NOT public.agit_tous_sites() THEN', 'WHEN v_role <> ''admin'' THEN');
    EXECUTE replace(v_def, 'agit_tous_sites()', 'is_admin()');
  END LOOP;
  FOR r IN SELECT * FROM pg_policies p WHERE p.schemaname = 'public' AND concat(p.qual, p.with_check) LIKE '%agit_tous_sites()%' LOOP
    EXECUTE format('ALTER POLICY %I ON public.%I', r.policyname, r.tablename)
      || CASE WHEN r.qual IS NOT NULL THEN format(' USING (%s)', replace(r.qual, 'agit_tous_sites()', 'is_admin()')) ELSE '' END
      || CASE WHEN r.with_check IS NOT NULL THEN format(' WITH CHECK (%s)', replace(r.with_check, 'agit_tous_sites()', 'is_admin()')) ELSE '' END;
  END LOOP;
END $retour$;

DO $retour$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND policyname = 'ordres_reparation_delete') THEN
    ALTER POLICY ordres_reparation_delete ON public.ordres_reparation USING (
      auth.uid() IS NOT NULL AND public.get_my_role() <> 'lecteur'
      AND (COALESCE(site_id, 'clmtp_sable') = public.get_my_site() OR public.is_admin()));
  END IF;
END $retour$;

ALTER TABLE public.utilisateurs DROP CONSTRAINT IF EXISTS utilisateurs_role_check;
ALTER TABLE public.utilisateurs ADD CONSTRAINT utilisateurs_role_check CHECK (role = ANY (ARRAY[
  'admin', 'technicien', 'magasinier', 'preparateur', 'magasinier_preparateur', 'lecteur']));

DROP FUNCTION IF EXISTS public.agit_tous_sites();
