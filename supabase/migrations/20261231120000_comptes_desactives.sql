-- Desactiver ou supprimer un compte coupe vraiment son acces (audit du 31/12/2026).
-- Avant : la fiche passait a « inactif » mais la connexion Supabase restait ouverte, et les tables dont la lecture
-- demandait seulement « etre connecte » restaient lisibles. Supprimer une fiche laissait l'acces et les droits en place.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ── 1. L'acces (auth.users) suit la fiche ────────────────────────────────────
CREATE OR REPLACE FUNCTION public.wms_aligner_acces() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.auth_id IS NOT NULL AND OLD.auth_id = auth.uid() AND (TG_OP = 'DELETE' OR NEW.actif IS NOT TRUE) THEN
    RAISE EXCEPTION 'Impossible de désactiver ou de supprimer votre propre compte' USING ERRCODE = '42501', HINT = 'PROPRE_COMPTE';
  END IF;
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public.user_permissions WHERE user_id = OLD.id;
    DELETE FROM auth.users WHERE id = OLD.auth_id; -- sessions et identites suivent (ON DELETE CASCADE)
    RETURN NULL;
  END IF;
  IF NEW.actif IS NOT DISTINCT FROM OLD.actif THEN RETURN NULL; END IF;
  UPDATE auth.users SET banned_until = CASE WHEN NEW.actif THEN NULL ELSE timestamptz '2999-12-31 00:00:00+00' END WHERE id = NEW.auth_id;
  IF NEW.actif IS NOT TRUE THEN DELETE FROM auth.sessions WHERE user_id = NEW.auth_id; END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.wms_aligner_acces() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_utilisateurs_acces_maj ON public.utilisateurs;
CREATE TRIGGER trg_utilisateurs_acces_maj AFTER UPDATE OF actif ON public.utilisateurs
  FOR EACH ROW EXECUTE FUNCTION public.wms_aligner_acces();
DROP TRIGGER IF EXISTS trg_utilisateurs_acces_sup ON public.utilisateurs;
CREATE TRIGGER trg_utilisateurs_acces_sup AFTER DELETE ON public.utilisateurs
  FOR EACH ROW EXECUTE FUNCTION public.wms_aligner_acces();

-- ── 2. Derniere connexion : la colonne n'etait jamais remplie ────────────────
CREATE OR REPLACE FUNCTION public.noter_connexion() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.utilisateurs SET derniere_connexion = now()
   WHERE auth_id = auth.uid() AND actif AND (derniere_connexion IS NULL OR derniere_connexion < now() - interval '10 minutes');
END $$;
REVOKE ALL ON FUNCTION public.noter_connexion() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.noter_connexion() TO authenticated;

-- ── 3. Lecture : compte ACTIF, et plus seulement « connecte » ────────────────
-- Un jeton deja emis reste valable jusqu'a une heure apres la desactivation : c'est la regle de lecture qui le refuse.
DO $regles$
DECLARE p record;
BEGIN
  FOR p IN SELECT schemaname, tablename, policyname FROM pg_policies
            WHERE schemaname = 'public' AND cmd = 'SELECT' AND qual = '(auth.uid() IS NOT NULL)' LOOP
    EXECUTE format('ALTER POLICY %I ON %I.%I TO authenticated USING ((SELECT public.get_my_role()) IS NOT NULL)', p.policyname, p.schemaname, p.tablename);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'vues_eclatees_read') THEN
    ALTER POLICY vues_eclatees_read ON storage.objects TO authenticated
      USING (bucket_id = 'vues-eclatees' AND (SELECT public.get_my_role()) IS NOT NULL);
  END IF;
END $regles$;

COMMIT;
