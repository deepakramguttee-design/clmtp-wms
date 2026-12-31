-- Reproduction locale du schema de PRODUCTION (releve en lecture seule le 2026-12-26).
-- Sert de point de depart aux tests : la migration s'applique PAR-DESSUS ce fichier.
-- Ne jamais executer sur Supabase : auth.uid() et les roles y existent deja.

-- ── Emulation Supabase ──────────────────────────────────────────────────────
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
-- Ce que la gestion des comptes touche dans auth.* : colonnes utiles seulement, sans droit pour les roles client.
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, banned_until timestamptz);
CREATE TABLE auth.sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE);

-- ── Tables (colonnes, defauts et contraintes identiques a la production) ────
CREATE TABLE public.utilisateurs (
  id bigserial PRIMARY KEY, created_at timestamptz DEFAULT now(),
  nom text NOT NULL, prenom text NOT NULL, email text NOT NULL,
  role text DEFAULT 'lecteur' CHECK (role IN ('admin','technicien','magasinier','preparateur','magasinier_preparateur','lecteur')),
  actif boolean DEFAULT true, derniere_connexion timestamptz,
  site_id text DEFAULT 'clmtp_sable', permissions jsonb, auth_id uuid UNIQUE,
  CONSTRAINT utilisateurs_email_site_unique UNIQUE (email, site_id));

CREATE TABLE public.user_permissions (user_id bigint PRIMARY KEY, modules text[], updated_at timestamptz DEFAULT now());

CREATE TABLE public.stock_overrides (
  article_id text PRIMARY KEY,                      -- defaut de prod : cle sur l'article SEUL
  stock integer NOT NULL DEFAULT 0, updated_at timestamptz DEFAULT now(),
  site_id text DEFAULT 'clmtp_sable',
  seuil_min integer DEFAULT 2, seuil_min_equivalence integer DEFAULT 1,
  CONSTRAINT stock_overrides_article_site_unique UNIQUE (article_id, site_id));

CREATE TABLE public.mouvements (
  id bigserial PRIMARY KEY, created_at timestamptz DEFAULT now(),
  type text NOT NULL CHECK (type IN ('entree','sortie')),
  article_id text NOT NULL, article_name text NOT NULL, fournisseur text DEFAULT '',
  quantite integer NOT NULL, stock_avant integer NOT NULL, stock_apres integer NOT NULL,
  motif text DEFAULT '', reference text DEFAULT '', site_id text DEFAULT 'clmtp_sable',
  num_bdc text DEFAULT '', cout_fifo numeric(10,4) DEFAULT 0, prix_unitaire numeric(10,4));
CREATE INDEX idx_mouvements_article ON public.mouvements (article_id);
CREATE INDEX idx_mouvements_created ON public.mouvements (created_at DESC);

CREATE TABLE public.lots_achat (
  id bigserial PRIMARY KEY, created_at timestamptz DEFAULT now(),
  article_id text NOT NULL, article_name text NOT NULL, fournisseur text DEFAULT '',
  date_achat date NOT NULL, qty_initiale integer NOT NULL, qty_restante integer NOT NULL,
  prix_unitaire numeric(10,4) NOT NULL, devise text DEFAULT 'EUR', reference_bon text DEFAULT '',
  notes text DEFAULT '', clos boolean DEFAULT false, site_id text DEFAULT 'clmtp_sable');
CREATE INDEX idx_lots_article ON public.lots_achat (article_id);

CREATE TABLE public.ordres_reparation (
  id bigserial PRIMARY KEY, created_at timestamptz DEFAULT now(), date_cloture timestamptz,
  numero text NOT NULL UNIQUE,                       -- format observe : OR + AAAAMMJJ + 2 chiffres
  statut text DEFAULT 'ouvert' CHECK (statut IN ('ouvert','en_cours','en_attente','termine','annule')),
  machine text, immat text DEFAULT '', type_panne text, technicien text DEFAULT '',
  priorite text DEFAULT 'normale' CHECK (priorite IN ('urgente','haute','normale')),
  description text DEFAULT '', pieces jsonb DEFAULT '[]'::jsonb, notes text DEFAULT '',
  site_id text DEFAULT 'clmtp_sable', kilometrage integer, heures_moteur numeric(8,1),
  type_compteur text DEFAULT 'km', technicien2 text DEFAULT '');

CREATE TABLE public.catalogues (
  id bigserial PRIMARY KEY, created_at timestamptz DEFAULT now(),
  site_id text NOT NULL, article_id text NOT NULL, nom text NOT NULL, sku text DEFAULT '',
  categorie text DEFAULT '', fournisseur text DEFAULT '', stock integer DEFAULT 0,
  stock_min integer DEFAULT 0, location text DEFAULT '', prix_ht numeric(10,2) DEFAULT 0,
  unite text DEFAULT 'pcs', actif boolean DEFAULT true,
  CONSTRAINT catalogues_site_id_article_id_key UNIQUE (site_id, article_id));

CREATE TABLE public.or_temps_passe (
  id bigserial PRIMARY KEY, or_id text NOT NULL, type text NOT NULL DEFAULT 'Révision',
  technicien text, date date, duree_heures numeric(5,2), description text,
  created_at timestamptz DEFAULT now(), started_at timestamptz, ended_at timestamptz,
  statut text DEFAULT 'termine');
CREATE UNIQUE INDEX or_temps_passe_un_seul_en_cours ON public.or_temps_passe (or_id) WHERE statut = 'en_cours';

-- Colonnes de PARC_SETUP.sql (la production peut en avoir d'autres) ; politiques relevees en production le 2026-12-27.
CREATE TABLE public.parc_vehicules (
  id bigserial PRIMARY KEY, num text, name text NOT NULL, modele text, marque text, immat text,
  affectation text, chauffeur text, annee text, serie text, created_at timestamptz DEFAULT now());

CREATE TABLE public.chantiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), nom text NOT NULL, code text NOT NULL UNIQUE, client text, localisation text,
  date_debut date, date_fin date, statut text DEFAULT 'en_cours' CHECK (statut IN ('en_cours','termine','suspendu','planifie')),
  budget numeric(12,2), description text, created_at timestamptz DEFAULT now(), site_id text NOT NULL DEFAULT 'clmtp_sable');

-- ── Fonctions d'identite (identiques a la production) ───────────────────────
CREATE FUNCTION public.get_my_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS
$$ SELECT role FROM utilisateurs WHERE auth_id = auth.uid() AND actif = true LIMIT 1 $$;
CREATE FUNCTION public.get_my_site() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS
$$ SELECT COALESCE(site_id, 'clmtp_sable') FROM utilisateurs WHERE auth_id = auth.uid() AND actif = true LIMIT 1 $$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS
$$ SELECT EXISTS (SELECT 1 FROM utilisateurs WHERE auth_id = auth.uid() AND role = 'admin' AND actif = true) $$;
REVOKE ALL ON FUNCTION public.get_my_role(), public.get_my_site(), public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_role(), public.get_my_site(), public.is_admin() TO authenticated;

CREATE FUNCTION public.prevent_utilisateurs_priv_self_escalation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    IF NEW.role IS DISTINCT FROM OLD.role OR NEW.site_id IS DISTINCT FROM OLD.site_id
       OR NEW.permissions IS DISTINCT FROM OLD.permissions OR NEW.actif IS DISTINCT FROM OLD.actif THEN
      RAISE EXCEPTION 'Modification de champs privilégiés interdite (role, site_id, permissions, actif)' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_prevent_utilisateurs_priv_self_escalation BEFORE UPDATE ON public.utilisateurs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_utilisateurs_priv_self_escalation();

-- ── Droits de table : en production anon ET authenticated ont TOUT (TRUNCATE compris) ──
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;

-- ── RLS (politiques identiques a la production, roles = public) ─────────────
ALTER TABLE public.utilisateurs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mouvements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lots_achat ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ordres_reparation ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalogues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chantiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.or_temps_passe ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.user_permissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_permissions_select ON public.user_permissions FOR SELECT USING (user_id = (SELECT id FROM utilisateurs WHERE auth_id = auth.uid()) OR is_admin());
CREATE POLICY user_permissions_write ON public.user_permissions FOR ALL USING (is_admin()) WITH CHECK (is_admin());
CREATE POLICY utilisateurs_select ON public.utilisateurs FOR SELECT USING (auth_id = auth.uid() OR is_admin());
CREATE POLICY utilisateurs_insert ON public.utilisateurs FOR INSERT WITH CHECK (is_admin());
CREATE POLICY utilisateurs_update ON public.utilisateurs FOR UPDATE USING (auth_id = auth.uid() OR is_admin()) WITH CHECK (auth_id = auth.uid() OR is_admin());
CREATE POLICY utilisateurs_delete ON public.utilisateurs FOR DELETE USING (is_admin());

-- Meme forme pour stock_overrides, mouvements, ordres_reparation, catalogues :
-- lecture = connecte + (meme site ou admin) ; ecriture = idem + role different de lecteur.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['stock_overrides','mouvements','ordres_reparation','catalogues','chantiers'] LOOP
    EXECUTE format($f$CREATE POLICY %1$s_select ON public.%1$I FOR SELECT USING ((auth.uid() IS NOT NULL) AND ((COALESCE(site_id, 'clmtp_sable') = get_my_site()) OR is_admin()))$f$, t);
    EXECUTE format($f$CREATE POLICY %1$s_write ON public.%1$I FOR ALL USING ((auth.uid() IS NOT NULL) AND (get_my_role() <> 'lecteur') AND ((COALESCE(site_id, 'clmtp_sable') = get_my_site()) OR is_admin())) WITH CHECK ((auth.uid() IS NOT NULL) AND (get_my_role() <> 'lecteur') AND ((COALESCE(site_id, 'clmtp_sable') = get_my_site()) OR is_admin()))$f$, t);
  END LOOP;
END $$;

-- lots_achat : AUCUN cloisonnement par site en production
CREATE POLICY lots_achat_select ON public.lots_achat FOR SELECT USING (is_admin() OR get_my_role() IN ('magasinier','magasinier_preparateur'));
CREATE POLICY lots_achat_write ON public.lots_achat FOR ALL
  USING ((auth.uid() IS NOT NULL) AND get_my_role() IN ('admin','magasinier','magasinier_preparateur'))
  WITH CHECK ((auth.uid() IS NOT NULL) AND get_my_role() IN ('admin','magasinier','magasinier_preparateur'));

CREATE POLICY or_temps_passe_select ON public.or_temps_passe FOR SELECT USING ((auth.uid() IS NOT NULL) AND EXISTS (SELECT 1 FROM ordres_reparation o WHERE o.id::text = or_temps_passe.or_id AND (o.site_id = get_my_site() OR is_admin())));
CREATE POLICY or_temps_passe_write ON public.or_temps_passe FOR ALL
  USING ((auth.uid() IS NOT NULL) AND (get_my_role() <> 'lecteur') AND EXISTS (SELECT 1 FROM ordres_reparation o WHERE o.id::text = or_temps_passe.or_id AND (o.site_id = get_my_site() OR is_admin())))
  WITH CHECK ((auth.uid() IS NOT NULL) AND (get_my_role() <> 'lecteur') AND EXISTS (SELECT 1 FROM ordres_reparation o WHERE o.id::text = or_temps_passe.or_id AND (o.site_id = get_my_site() OR is_admin())));

-- parc_vehicules : pas de cloisonnement par site
ALTER TABLE public.parc_vehicules ENABLE ROW LEVEL SECURITY;
CREATE POLICY parc_vehicules_select ON public.parc_vehicules FOR SELECT USING (auth.uid() IS NOT NULL);
CREATE POLICY parc_vehicules_insert ON public.parc_vehicules FOR INSERT WITH CHECK ((auth.uid() IS NOT NULL) AND (get_my_role() <> 'lecteur'));
CREATE POLICY parc_vehicules_update ON public.parc_vehicules FOR UPDATE
  USING ((auth.uid() IS NOT NULL) AND (get_my_role() <> 'lecteur')) WITH CHECK ((auth.uid() IS NOT NULL) AND (get_my_role() <> 'lecteur'));
CREATE POLICY parc_vehicules_delete ON public.parc_vehicules FOR DELETE
  USING ((auth.uid() IS NOT NULL) AND (is_admin() OR get_my_role() IN ('magasinier', 'magasinier_preparateur')));
