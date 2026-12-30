-- ════════════════════════════════════════════════════════════════════════════
-- Tablette partagee de l'atelier : code a 4 chiffres par personne, session courte,
-- ecritures attribuees a la personne et tracees avec la tablette.
-- S'applique APRES 20261226120000_fiabilite_stock.sql, dont elle ne remplace AUCUNE fonction.
-- Idempotente et transactionnelle. Retour arriere :
--   supabase/rollback/20261227120000_codes_atelier.down.sql (a lancer AVANT celui de la migration precedente)
--
-- COMPTE TABLETTE : un compte « lecteur » inscrit dans wms_tablettes par un admin. Le role lecteur est deja
-- refuse en ecriture par toutes les politiques et toutes les fonctions existantes : une table ou une fonction
-- oubliee ici reste donc fermee. Un nouveau role « tablette » aurait au contraire passe tous les controles
-- « role <> 'lecteur' » (catalogue et prix, temps passes, suppression d'OR...).
--
-- JETON : parametre explicite (p_jeton) des seules fonctions de la tablette, envoye dans le corps de la requete.
-- Pas d'en-tete HTTP : il faudrait toucher aux fonctions d'identite dont dependent toutes les politiques.
--
-- ECRITURE : cle d'operation (au nom de la TABLETTE), puis session, puis appel de la fonction existante sous
-- l'identite de la personne, le temps de cet appel. Role, site, auteur et regles de stock sont donc ceux de
-- son propre compte. La cle est lue AVANT la session : un renvoi rend le resultat d'origine meme si la
-- session a expire ou si une autre personne a pris la tablette.
--
-- ARTICLES : la tablette ne sort que des articles connus de la base (stock ou catalogue du site). Le catalogue de
-- clmtp_sable est encore dans src/data/products.js : la tablette ne sera utilisable a Sable qu'apres le passage de
-- ces articles en base. D'ici la, un article absent est refuse (ARTICLE_INCONNU), jamais cree avec un stock invente.
--
-- ESSAIS DE CODE : 5 echecs bloquent la personne 15 min, puis 30, 60, 120 et 240 min (retour a 15 min apres un code
-- juste ou un deblocage). 40 echecs sur 24 h glissantes, toutes personnes confondues, bloquent la tablette ; un code
-- juste n'y change rien. Maximum : 40 essais faux par jour et par tablette, pour environ 10 000 codes.
--
-- ERREURS (en plus de celles de la migration precedente) :
--   WMS07 SESSION_INVALIDE       (jeton expire, ferme, remplace ou d'une autre tablette) : rien n'est ecrit
--   WMS03 PERSONNE_INTROUVABLE | ARTICLE_INCONNU
--   22023 PREFERENCE_REFUSEE | TECHNICIEN_INCONNU | TECHNICIEN_EN_DOUBLE
--   22023 CODE_TROP_SIMPLE | PERSONNE_NON_ELIGIBLE | COMPTE_NON_ELIGIBLE
--   42501 TABLETTE_ROLE_FIGE     (changement de role d'un compte declare tablette)
-- Un code refuse n'est PAS une erreur : ouvrir_session_tablette rend {"ok": false, ...}. Une exception
-- annulerait la transaction, donc le compteur d'echecs.
-- ════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$ BEGIN
  IF to_regprocedure('public.wms_verifier_acces(text,text[],boolean)') IS NULL OR to_regclass('public.wms_cles_operation') IS NULL THEN
    RAISE EXCEPTION 'Migration refusée : appliquez d''abord 20261226120000_fiabilite_stock.sql' USING ERRCODE = 'WMS09';
  END IF;
END $$;

-- pgcrypto est deja dans « extensions » sur Supabase ; ses fonctions sont toujours appelees avec ce schema.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
DO $$ BEGIN
  IF to_regprocedure('extensions.crypt(text,text)') IS NULL THEN
    RAISE EXCEPTION 'Migration refusée : pgcrypto est installée hors du schéma extensions' USING ERRCODE = 'WMS09',
      HINT = 'ALTER EXTENSION pgcrypto SET SCHEMA extensions, puis relancer.';
  END IF;
END $$;

-- ── 1. Tables ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.wms_tablettes (
  compte_id bigint PRIMARY KEY REFERENCES public.utilisateurs (id) ON DELETE CASCADE,
  cree_le timestamptz NOT NULL DEFAULT now(),
  echecs timestamptz[] NOT NULL DEFAULT '{}');   -- codes refuses des dernieres 24 h, du plus ancien au plus recent

-- La ligne existe aussi pour une personne SANS code (code_hash NULL) des le premier essai : elle se bloque
-- comme les autres, la tablette ne peut pas savoir qui a un code.
CREATE TABLE IF NOT EXISTS public.wms_codes_atelier (
  personne_id bigint PRIMARY KEY REFERENCES public.utilisateurs (id) ON DELETE CASCADE,
  code_hash text,
  echecs integer NOT NULL DEFAULT 0,
  series integer NOT NULL DEFAULT 0,   -- blocages successifs : allonge le suivant
  bloque_jusqua timestamptz,
  maj_le timestamptz);

-- Une session au plus par tablette : en ouvrir une remplace la precedente. Seul le sha256 du jeton est garde
-- (256 bits aleatoires : un hachage lent n'apporterait rien).
CREATE TABLE IF NOT EXISTS public.wms_sessions_tablette (
  tablette_id bigint PRIMARY KEY REFERENCES public.wms_tablettes (compte_id) ON DELETE CASCADE,
  personne_id bigint NOT NULL REFERENCES public.utilisateurs (id) ON DELETE CASCADE,
  site_id text NOT NULL,
  jeton_hash bytea NOT NULL,
  ouverte_le timestamptz NOT NULL,
  derniere_action timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS wms_sessions_tablette_personne ON public.wms_sessions_tablette (personne_id);

-- Une ligne par ecriture faite depuis une tablette (un renvoi n'en ajoute pas). Noms recopies et pas de cle
-- etrangere : la trace survit a la suppression des comptes. Lecture : admin.
CREATE TABLE IF NOT EXISTS public.wms_journal_tablette (
  id bigserial PRIMARY KEY,
  cree_le timestamptz NOT NULL DEFAULT clock_timestamp(),
  site_id text NOT NULL,
  operation text NOT NULL,
  personne_id bigint NOT NULL,
  personne text NOT NULL,
  tablette_id bigint NOT NULL,
  tablette text NOT NULL,
  cle uuid NOT NULL,
  objet jsonb NOT NULL);   -- {"mouvements": [id]} et/ou {"ordre": id, "numero": ..., "champs": [...]}

ALTER TABLE public.wms_tablettes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_codes_atelier ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_sessions_tablette ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wms_journal_tablette ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_tablettes, public.wms_codes_atelier, public.wms_sessions_tablette, public.wms_journal_tablette FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.wms_journal_tablette_id_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.wms_tablettes, public.wms_codes_atelier, public.wms_sessions_tablette, public.wms_journal_tablette TO service_role;
GRANT SELECT ON public.wms_journal_tablette TO authenticated;
DROP POLICY IF EXISTS wms_journal_tablette_select ON public.wms_journal_tablette;
CREATE POLICY wms_journal_tablette_select ON public.wms_journal_tablette FOR SELECT USING ((auth.uid() IS NOT NULL) AND public.is_admin());

-- ── 2. Fonctions internes (aucun GRANT) ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.wms_nom_compte(p_compte public.utilisateurs)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(NULLIF(btrim(COALESCE(p_compte.prenom, '') || ' ' || COALESCE(p_compte.nom, '')), ''), 'Compte ' || p_compte.id)
$$;

-- Personnes qui peuvent travailler sur une tablette du site : comptes actifs, non lecteurs (une tablette est
-- « lecteur »), avec un identifiant de connexion (l'ecriture se fait sous cette identite).
CREATE OR REPLACE FUNCTION public.wms_personnes_atelier(p_site text)
RETURNS SETOF public.utilisateurs LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT u.* FROM public.utilisateurs u
   WHERE u.actif AND u.role <> 'lecteur' AND u.auth_id IS NOT NULL AND COALESCE(u.site_id, 'clmtp_sable') = p_site
$$;

-- Compte tablette de l'appelant ; refuse tout autre compte.
CREATE OR REPLACE FUNCTION public.wms_tablette_appelante()
RETURNS public.utilisateurs LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE v_compte public.utilisateurs;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentification requise' USING ERRCODE = '42501', HINT = 'NON_AUTHENTIFIE';
  END IF;
  SELECT u.* INTO v_compte FROM public.utilisateurs u JOIN public.wms_tablettes t ON t.compte_id = u.id
   WHERE u.auth_id = auth.uid() AND u.actif AND u.role = 'lecteur';
  IF FOUND THEN RETURN v_compte; END IF;
  IF public.get_my_role() IS NULL THEN
    RAISE EXCEPTION 'Compte inconnu ou désactivé' USING ERRCODE = '42501', HINT = 'COMPTE_INACTIF';
  END IF;
  RAISE EXCEPTION 'Réservé à une tablette d''atelier' USING ERRCODE = '42501', HINT = 'ROLE_INTERDIT';
END $$;

-- Duree d'inactivite apres laquelle une session est finie.
CREATE OR REPLACE FUNCTION public.wms_duree_session() RETURNS interval
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$ SELECT interval '2 minutes' $$;

-- Fin prevue : 2 minutes apres la derniere action, et une heure au plus apres l'ouverture.
CREATE OR REPLACE FUNCTION public.wms_fin_session(p_session public.wms_sessions_tablette) RETURNS timestamptz
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT LEAST(p_session.derniere_action + public.wms_duree_session(), p_session.ouverte_le + interval '1 hour')
$$;

-- Echecs qui comptent encore pour le plafond de la tablette, et fin de son blocage (NULL : pas bloquee).
CREATE OR REPLACE FUNCTION public.wms_echecs_tablette(p_echecs timestamptz[], OUT recents timestamptz[], OUT bloque_jusqua timestamptz)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT x.r, CASE WHEN cardinality(x.r) >= 40 THEN x.r[cardinality(x.r) - 39] + interval '24 hours' END
    FROM (SELECT COALESCE(array_agg(e ORDER BY e), '{}') AS r FROM unnest(p_echecs) e WHERE e > clock_timestamp() - interval '24 hours') x
$$;

-- « Prefer: tx=rollback » ferait oublier un echec si le serveur l'autorisait. Garde en plus : la vraie barriere est
-- le reglage db-tx-end de PostgREST. json et non jsonb : un en-tete en double reste visible.
CREATE OR REPLACE FUNCTION public.wms_refuser_preference_tx() RETURNS void
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE v_entetes json; v_refus boolean;
BEGIN
  BEGIN
    v_entetes := NULLIF(current_setting('request.headers', true), '')::json;
  EXCEPTION WHEN invalid_text_representation THEN RETURN;   -- illisible : appel hors PostgREST
  END;
  IF json_typeof(v_entetes) IS DISTINCT FROM 'object' THEN RETURN; END IF;
  SELECT bool_or(e.value ~* '(^|[^a-z0-9_-])tx\s*=') INTO v_refus FROM json_each_text(v_entetes) e WHERE lower(btrim(e.key)) = 'prefer';
  IF v_refus THEN
    RAISE EXCEPTION 'Préférence de transaction refusée' USING ERRCODE = '22023', HINT = 'PREFERENCE_REFUSEE';
  END IF;
END $$;

-- Forme de comparaison d'un nom : casse et espaces ignores.
CREATE OR REPLACE FUNCTION public.wms_nom_normalise(p_nom text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$ SELECT lower(btrim(regexp_replace(COALESCE(p_nom, ''), '\s+', ' ', 'g'))) $$;

-- Techniciens d'un OR saisis sur la tablette : chaque nom nouveau vient de lister_personnes_tablette et en prend
-- l'ecriture exacte ; un nom deja sur l'OR est garde tel quel, meme deplace (le 3e qui passe 2e) ; la meme personne n'y figure pas deux fois.
CREATE OR REPLACE FUNCTION public.wms_techniciens_tablette(p_site text, p_actuel jsonb, p_modifs jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  c_champs CONSTANT text[] := ARRAY['technicien', 'technicien2', 'technicien3'];
  m jsonb := p_modifs; v_champ text; v_nom text;
BEGIN
  IF jsonb_typeof(m) IS DISTINCT FROM 'object' OR NOT m ?| c_champs THEN RETURN m; END IF;
  FOREACH v_champ IN ARRAY c_champs LOOP
    CONTINUE WHEN NOT m ? v_champ OR public.wms_nom_normalise(m ->> v_champ) = '';
    SELECT p_actuel ->> c INTO v_nom FROM unnest(c_champs) c
     WHERE public.wms_nom_normalise(p_actuel ->> c) = public.wms_nom_normalise(m ->> v_champ) ORDER BY c <> v_champ, c LIMIT 1;
    IF NOT FOUND THEN
      SELECT public.wms_nom_compte(p) INTO v_nom FROM public.wms_personnes_atelier(p_site) p
       WHERE public.wms_nom_normalise(public.wms_nom_compte(p)) = public.wms_nom_normalise(m ->> v_champ) ORDER BY p.id LIMIT 1;
      IF NOT FOUND THEN
        RAISE EXCEPTION '« % » n''est pas dans la liste des personnes de l''atelier', left(m ->> v_champ, 60) USING ERRCODE = '22023', HINT = 'TECHNICIEN_INCONNU';
      END IF;
    END IF;
    m := m || jsonb_build_object(v_champ, v_nom);
  END LOOP;
  IF EXISTS (SELECT 1 FROM unnest(c_champs) c WHERE public.wms_nom_normalise((p_actuel || m) ->> c) <> ''
              GROUP BY public.wms_nom_normalise((p_actuel || m) ->> c) HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'La même personne figure deux fois parmi les techniciens de cet ordre' USING ERRCODE = '22023', HINT = 'TECHNICIEN_EN_DOUBLE';
  END IF;
  RETURN m;
END $$;

-- Refuse un article que la base ne connait pas sur ce site : son stock reel est inconnu du serveur.
CREATE OR REPLACE FUNCTION public.wms_exiger_articles(p_site text, p_articles text[])
RETURNS void LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE v_inconnu text;
BEGIN
  SELECT a INTO v_inconnu FROM unnest(p_articles) a
   WHERE NOT EXISTS (SELECT 1 FROM public.stock_overrides s WHERE s.article_id = a AND s.site_id = p_site)
     AND NOT EXISTS (SELECT 1 FROM public.catalogues c WHERE c.article_id = a AND c.site_id = p_site) LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Article % inconnu de la base sur ce site : aucune sortie possible depuis la tablette, voyez le magasin', left(v_inconnu, 60)
      USING ERRCODE = 'WMS03', HINT = 'ARTICLE_INCONNU';
  END IF;
END $$;

-- Prolonge la session et rend la personne. Tout est reverifie a chaque action : tablette, jeton, delai, site,
-- et droits actuels de la personne. Un seul message : le motif exact n'est pas revele.
CREATE OR REPLACE FUNCTION public.wms_exiger_session(p_tablette public.utilisateurs, p_jeton text)
RETURNS public.utilisateurs LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_site CONSTANT text := COALESCE(p_tablette.site_id, 'clmtp_sable');
  v_personne_id bigint; v_personne public.utilisateurs;
BEGIN
  UPDATE public.wms_sessions_tablette s SET derniere_action = clock_timestamp()
   WHERE s.tablette_id = p_tablette.id AND s.jeton_hash = sha256(convert_to(p_jeton, 'UTF8')) AND s.site_id = v_site
     AND public.wms_fin_session(s) > clock_timestamp()
  RETURNING s.personne_id INTO v_personne_id;
  SELECT p.* INTO v_personne FROM public.wms_personnes_atelier(v_site) p WHERE p.id = v_personne_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session terminée : touchez votre nom et tapez votre code' USING ERRCODE = 'WMS07', HINT = 'SESSION_INVALIDE';
  END IF;
  RETURN v_personne;
END $$;

-- Change l'identite lue par auth.uid(), jusqu'a la fin de la transaction au plus (une erreur l'annule aussi).
-- Les deux formes sont posees : selon la version, auth.uid() lit l'une ou l'autre. Controle final : si aucune
-- n'est lue, on s'arrete au lieu d'ecrire sous une autre identite.
CREATE OR REPLACE FUNCTION public.wms_prendre_identite(p_auth_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',
    (COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb || jsonb_build_object('sub', p_auth_id))::text, true);
  PERFORM set_config('request.jwt.claim.sub', p_auth_id::text, true);
  IF auth.uid() IS DISTINCT FROM p_auth_id THEN
    RAISE EXCEPTION 'Identité de la personne non appliquée : rien n''a été enregistré' USING ERRCODE = '42501', HINT = 'NON_AUTHENTIFIE';
  END IF;
END $$;

-- Debut commun de toute ecriture depuis une tablette. « deja » non NULL : renvoi, resultat a rendre tel quel.
-- Sinon l'appelant agit sous l'identite de la personne jusqu'a wms_conclure_tablette.
CREATE OR REPLACE FUNCTION public.wms_debuter_tablette(
  p_jeton text, p_fonction text, p_cle uuid, p_donnees jsonb,
  OUT deja jsonb, OUT tablette public.utilisateurs, OUT personne public.utilisateurs, OUT site text)
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  tablette := public.wms_tablette_appelante();
  site := COALESCE(tablette.site_id, 'clmtp_sable');
  IF p_cle IS NULL THEN
    RAISE EXCEPTION 'Clé d''opération obligatoire depuis une tablette' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  deja := public.wms_reserver_cle(p_fonction, p_cle, p_donnees);
  IF deja IS NOT NULL THEN RETURN; END IF;
  personne := public.wms_exiger_session(tablette, p_jeton);
  PERFORM public.wms_prendre_identite(personne.auth_id);
END $$;

-- Fin commune : rend son identite a la tablette, ecrit la trace, enregistre le resultat de la cle.
CREATE OR REPLACE FUNCTION public.wms_conclure_tablette(
  p_tablette public.utilisateurs, p_personne public.utilisateurs, p_site text, p_fonction text, p_cle uuid, p_objet jsonb, p_resultat jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.wms_prendre_identite(p_tablette.auth_id);
  INSERT INTO public.wms_journal_tablette (site_id, operation, personne_id, personne, tablette_id, tablette, cle, objet)
  VALUES (p_site, p_fonction, p_personne.id, public.wms_nom_compte(p_personne), p_tablette.id, public.wms_nom_compte(p_tablette), p_cle, p_objet);
  RETURN public.wms_conclure_cle(p_cle, p_resultat);
END $$;

-- L'OR doit etre du site de la tablette, meme si la personne est admin (acces a tous les sites sur son compte).
CREATE OR REPLACE FUNCTION public.wms_exiger_ordre_du_site(p_id bigint, p_site text)
RETURNS void LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ordres_reparation o WHERE o.id = p_id AND COALESCE(o.site_id, 'clmtp_sable') = p_site) THEN
    RAISE EXCEPTION 'Ordre de réparation % introuvable', COALESCE(p_id::text, 'NULL') USING ERRCODE = 'WMS03', HINT = 'ORDRE_INTROUVABLE';
  END IF;
END $$;

-- Compte designe par un admin, dans son perimetre (celui de wms_verifier_acces). La ligne est verrouillee sans
-- gener les cles etrangeres (NO KEY) : une ouverture de session simultanee ne s'interbloque pas avec elle.
CREATE OR REPLACE FUNCTION public.wms_compte_administre(p_id bigint)
RETURNS public.utilisateurs LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_compte public.utilisateurs;
BEGIN
  PERFORM public.wms_verifier_acces(NULL, ARRAY['admin'], false);
  SELECT * INTO v_compte FROM public.utilisateurs u WHERE u.id = p_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Personne introuvable' USING ERRCODE = 'WMS03', HINT = 'PERSONNE_INTROUVABLE';
  END IF;
  PERFORM public.wms_verifier_acces(COALESCE(v_compte.site_id, 'clmtp_sable'), ARRAY['admin']);
  RETURN v_compte;
END $$;

-- Un compte tablette reste lecteur : avec un autre role il ecrirait sans session. SECURITY DEFINER : un poste
-- ne lit pas wms_tablettes.
CREATE OR REPLACE FUNCTION public.wms_garder_role_tablette() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.wms_tablettes t WHERE t.compte_id = OLD.id) THEN
    RAISE EXCEPTION 'Ce compte est une tablette d''atelier : retirez-le des tablettes avant de changer son rôle' USING ERRCODE = '42501', HINT = 'TABLETTE_ROLE_FIGE';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_utilisateurs_role_tablette ON public.utilisateurs;
CREATE TRIGGER trg_utilisateurs_role_tablette BEFORE UPDATE ON public.utilisateurs
  FOR EACH ROW WHEN (OLD.role IS DISTINCT FROM NEW.role) EXECUTE FUNCTION public.wms_garder_role_tablette();

-- ── 3. Administration ────────────────────────────────────────────────────────
-- Definit ou remplace le code d'une personne : leve son blocage et ferme ses sessions.
-- Renvoie {"id", "nom", "code_defini": true}.
CREATE OR REPLACE FUNCTION public.definir_code_atelier(p_personne_id bigint, p_code text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_cout_bcrypt CONSTANT integer := 10;   -- meme cout que dans ouvrir_session_tablette
  v_personne public.utilisateurs;
BEGIN
  v_personne := public.wms_compte_administre(p_personne_id);
  IF NOT EXISTS (SELECT 1 FROM public.wms_personnes_atelier(COALESCE(v_personne.site_id, 'clmtp_sable')) p WHERE p.id = v_personne.id) THEN
    RAISE EXCEPTION 'Code impossible pour % : il faut un compte actif, avec un identifiant de connexion et un rôle autre que lecteur', public.wms_nom_compte(v_personne)
      USING ERRCODE = '22023', HINT = 'PERSONNE_NON_ELIGIBLE';
  END IF;
  -- Aucun de ces messages ne reprend le code recu.
  IF p_code IS NULL OR p_code !~ '^[0-9]{4}$' THEN
    RAISE EXCEPTION 'Le code doit comporter exactement 4 chiffres' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  -- Chiffre ou paire repetes, suite montante ou descendante (7890 et 2109 compris), colonne du clavier.
  IF p_code ~ '^([0-9])\1{3}$' OR p_code ~ '^([0-9]{2})\1$' OR p_code IN ('2580', '0852')
     OR strpos('0123456789012', p_code) > 0 OR strpos('2109876543210', p_code) > 0 THEN
    RAISE EXCEPTION 'Code trop simple : choisissez-en un autre' USING ERRCODE = '22023', HINT = 'CODE_TROP_SIMPLE';
  END IF;
  INSERT INTO public.wms_codes_atelier (personne_id, code_hash, maj_le)
  VALUES (v_personne.id, extensions.crypt(p_code, extensions.gen_salt('bf', c_cout_bcrypt)), clock_timestamp())
  ON CONFLICT (personne_id) DO UPDATE SET code_hash = EXCLUDED.code_hash, echecs = 0, series = 0, bloque_jusqua = NULL, maj_le = EXCLUDED.maj_le;
  DELETE FROM public.wms_sessions_tablette s WHERE s.personne_id = v_personne.id;
  RETURN jsonb_build_object('id', v_personne.id, 'nom', public.wms_nom_compte(v_personne), 'code_defini', true);
END $$;

-- Leve le blocage. Renvoie true si la personne avait des echecs en cours.
CREATE OR REPLACE FUNCTION public.debloquer_code_atelier(p_personne_id bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.wms_compte_administre(p_personne_id);
  UPDATE public.wms_codes_atelier c SET echecs = 0, series = 0, bloque_jusqua = NULL
   WHERE c.personne_id = p_personne_id AND (c.echecs > 0 OR c.series > 0 OR c.bloque_jusqua IS NOT NULL);
  RETURN FOUND;
END $$;

-- Remet a zero les echecs d'une tablette. Renvoie true si elle en avait.
CREATE OR REPLACE FUNCTION public.debloquer_tablette(p_compte_id bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.wms_compte_administre(p_compte_id);
  UPDATE public.wms_tablettes t SET echecs = '{}' WHERE t.compte_id = p_compte_id AND t.echecs <> '{}';
  RETURN FOUND;
END $$;

-- Declare (true) ou retire (false) un compte tablette. Le retrait ferme sa session. Renvoie p_active.
CREATE OR REPLACE FUNCTION public.definir_tablette(p_compte_id bigint, p_active boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_compte public.utilisateurs;
BEGIN
  v_compte := public.wms_compte_administre(p_compte_id);
  IF p_active IS NULL THEN
    RAISE EXCEPTION 'p_active est obligatoire' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF NOT p_active THEN
    DELETE FROM public.wms_tablettes t WHERE t.compte_id = v_compte.id;
    RETURN false;
  END IF;
  IF v_compte.role IS DISTINCT FROM 'lecteur' OR v_compte.auth_id IS NULL THEN
    RAISE EXCEPTION 'Une tablette doit être un compte dédié, avec un identifiant de connexion et le rôle lecteur' USING ERRCODE = '22023', HINT = 'COMPTE_NON_ELIGIBLE';
  END IF;
  INSERT INTO public.wms_tablettes (compte_id) VALUES (v_compte.id) ON CONFLICT (compte_id) DO NOTHING;
  RETURN true;
END $$;

-- Ecran d'administration. {"personnes": [{id, nom, code_defini, bloque_jusqua}], "tablettes": [{id, nom, actif, echecs_24h, bloque_jusqua}]}.
CREATE OR REPLACE FUNCTION public.etat_codes_atelier(p_site text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.wms_verifier_acces(p_site, ARRAY['admin']);
  RETURN jsonb_build_object(
    'personnes', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', p.id, 'nom', public.wms_nom_compte(p), 'code_defini', c.code_hash IS NOT NULL,
                                          'bloque_jusqua', CASE WHEN c.bloque_jusqua > clock_timestamp() THEN c.bloque_jusqua END) ORDER BY public.wms_nom_compte(p), p.id)
        FROM public.wms_personnes_atelier(p_site) p LEFT JOIN public.wms_codes_atelier c ON c.personne_id = p.id), '[]'::jsonb),
    'tablettes', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', u.id, 'nom', public.wms_nom_compte(u), 'actif', COALESCE(u.actif, false),
                                          'echecs_24h', cardinality(e.recents), 'bloque_jusqua', e.bloque_jusqua) ORDER BY public.wms_nom_compte(u), u.id)
        FROM public.wms_tablettes t JOIN public.utilisateurs u ON u.id = t.compte_id
       CROSS JOIN LATERAL public.wms_echecs_tablette(t.echecs) e
       WHERE COALESCE(u.site_id, 'clmtp_sable') = p_site), '[]'::jsonb));
END $$;

-- ── 4. Tablette : noms, code, session ────────────────────────────────────────
-- [{id, nom}] des personnes du site. Ni e-mail, ni role, ni presence d'un code.
CREATE OR REPLACE FUNCTION public.lister_personnes_tablette()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tablette public.utilisateurs;
BEGIN
  v_tablette := public.wms_tablette_appelante();
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'nom', public.wms_nom_compte(p)) ORDER BY public.wms_nom_compte(p), p.id)
                     FROM public.wms_personnes_atelier(COALESCE(v_tablette.site_id, 'clmtp_sable')) p), '[]'::jsonb);
END $$;

-- Verifie le code et ouvre la session. Rend TOUJOURS un objet (jamais d'exception pour un mauvais code) :
--   {"ok": true, "jeton", "personne": {id, nom}, "expire_dans_s"}
--   {"ok": false, "motif": "CODE_REFUSE" | "PERSONNE_BLOQUEE" | "TABLETTE_BLOQUEE", "message", "attendre_s"}
-- La tablette puis la personne sont verrouillees AVANT la comparaison : les essais simultanes passent un par un.
CREATE OR REPLACE FUNCTION public.ouvrir_session_tablette(p_personne_id bigint, p_code text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_echecs_max CONSTANT integer := 5;
  c_blocage CONSTANT interval := interval '15 minutes';   -- double a chaque serie
  c_doublements_max CONSTANT integer := 4;                -- 240 minutes au plus
  c_cout_bcrypt CONSTANT integer := 10;
  v_tablette public.utilisateurs; v_site text; v_personne public.utilisateurs;
  v_code public.wms_codes_atelier; v_jeton text; v_calcul text; v_essais record;
BEGIN
  PERFORM public.wms_refuser_preference_tx();
  v_tablette := public.wms_tablette_appelante();
  v_site := COALESCE(v_tablette.site_id, 'clmtp_sable');
  PERFORM 1 FROM public.wms_tablettes t WHERE t.compte_id = v_tablette.id FOR NO KEY UPDATE;
  SELECT e.* INTO v_essais FROM public.wms_tablettes t CROSS JOIN LATERAL public.wms_echecs_tablette(t.echecs) e WHERE t.compte_id = v_tablette.id;
  IF v_essais.bloque_jusqua IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'motif', 'TABLETTE_BLOQUEE',
      'message', 'Trop de codes refusés sur cette tablette : demandez à un administrateur de la débloquer',
      'attendre_s', GREATEST(ceil(extract(epoch FROM v_essais.bloque_jusqua - clock_timestamp())), 1)::integer);
  END IF;
  SELECT p.* INTO v_personne FROM public.wms_personnes_atelier(v_site) p WHERE p.id = p_personne_id;
  IF FOUND THEN
    INSERT INTO public.wms_codes_atelier (personne_id) VALUES (v_personne.id) ON CONFLICT (personne_id) DO NOTHING;
    SELECT * INTO v_code FROM public.wms_codes_atelier c WHERE c.personne_id = v_personne.id FOR UPDATE;
    IF v_code.bloque_jusqua <= clock_timestamp() THEN   -- blocage termine : nouvelle serie d'essais
      v_code.echecs := 0;
      v_code.bloque_jusqua := NULL;
    END IF;
  END IF;

  IF v_code.bloque_jusqua IS NULL THEN
    -- Sans code, un calcul de meme cout est fait quand meme : le temps de reponse ne revele rien.
    v_calcul := extensions.crypt(COALESCE(p_code, ''), COALESCE(v_code.code_hash, extensions.gen_salt('bf', c_cout_bcrypt)));
    IF v_calcul = v_code.code_hash THEN
      UPDATE public.wms_codes_atelier c SET echecs = 0, series = 0, bloque_jusqua = NULL WHERE c.personne_id = v_personne.id;
      v_jeton := encode(extensions.gen_random_bytes(32), 'hex');
      INSERT INTO public.wms_sessions_tablette AS s (tablette_id, personne_id, site_id, jeton_hash, ouverte_le, derniere_action)
      VALUES (v_tablette.id, v_personne.id, v_site, sha256(convert_to(v_jeton, 'UTF8')), clock_timestamp(), clock_timestamp())
      ON CONFLICT (tablette_id) DO UPDATE SET personne_id = EXCLUDED.personne_id, site_id = EXCLUDED.site_id, jeton_hash = EXCLUDED.jeton_hash,
                                              ouverte_le = EXCLUDED.ouverte_le, derniere_action = EXCLUDED.derniere_action;
      RETURN jsonb_build_object('ok', true, 'jeton', v_jeton, 'personne', jsonb_build_object('id', v_personne.id, 'nom', public.wms_nom_compte(v_personne)),
                                'expire_dans_s', extract(epoch FROM public.wms_duree_session())::integer);
    END IF;
    v_code.echecs := v_code.echecs + 1;
    IF v_code.echecs >= c_echecs_max THEN
      v_code.bloque_jusqua := clock_timestamp() + c_blocage * power(2, LEAST(v_code.series, c_doublements_max));
      v_code.series := v_code.series + 1;
    END IF;
    UPDATE public.wms_tablettes t SET echecs = v_essais.recents || clock_timestamp() WHERE t.compte_id = v_tablette.id;
    UPDATE public.wms_codes_atelier c SET echecs = v_code.echecs, series = v_code.series, bloque_jusqua = v_code.bloque_jusqua WHERE c.personne_id = v_personne.id;
  END IF;

  IF v_code.bloque_jusqua IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motif', 'CODE_REFUSE', 'message', 'Code refusé', 'attendre_s', 0);
  END IF;
  RETURN jsonb_build_object('ok', false, 'motif', 'PERSONNE_BLOQUEE',
    'message', 'Trop d''essais : réessayez plus tard ou demandez à un administrateur',
    'attendre_s', GREATEST(ceil(extract(epoch FROM v_code.bloque_jusqua - clock_timestamp())), 1)::integer);
END $$;

-- A appeler lors d'une action sans ecriture (scan, recherche). {"personne": {id, nom}, "expire_dans_s"}, ou WMS07.
CREATE OR REPLACE FUNCTION public.prolonger_session_tablette(p_jeton text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tablette public.utilisateurs; v_personne public.utilisateurs;
BEGIN
  v_tablette := public.wms_tablette_appelante();
  v_personne := public.wms_exiger_session(v_tablette, p_jeton);
  RETURN jsonb_build_object('personne', jsonb_build_object('id', v_personne.id, 'nom', public.wms_nom_compte(v_personne)),
                            'expire_dans_s', (
    SELECT ceil(extract(epoch FROM public.wms_fin_session(s) - clock_timestamp()))::integer FROM public.wms_sessions_tablette s WHERE s.tablette_id = v_tablette.id));
END $$;

-- Fin manuelle. Renvoie true si ce jeton etait celui de la session de cette tablette.
CREATE OR REPLACE FUNCTION public.fermer_session_tablette(p_jeton text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tablette public.utilisateurs;
BEGIN
  v_tablette := public.wms_tablette_appelante();
  DELETE FROM public.wms_sessions_tablette s WHERE s.tablette_id = v_tablette.id AND s.jeton_hash = sha256(convert_to(p_jeton, 'UTF8'));
  RETURN FOUND;
END $$;

-- Au demarrage de l'application, pour TOUT compte connecte : {"tablette": false}, ou
-- {"tablette": true, "site", "nom", "session": null | {"personne": {id, nom}, "expire_dans_s"}}. Ne prolonge pas.
CREATE OR REPLACE FUNCTION public.etat_tablette(p_jeton text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tablette public.utilisateurs; v_site text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.wms_tablettes t JOIN public.utilisateurs u ON u.id = t.compte_id WHERE u.auth_id = auth.uid() AND u.actif) THEN
    RETURN jsonb_build_object('tablette', false);
  END IF;
  v_tablette := public.wms_tablette_appelante();
  v_site := COALESCE(v_tablette.site_id, 'clmtp_sable');
  RETURN jsonb_build_object('tablette', true, 'site', v_site, 'nom', public.wms_nom_compte(v_tablette), 'session', (
    SELECT jsonb_build_object('personne', jsonb_build_object('id', p.id, 'nom', public.wms_nom_compte(p)),
                              'expire_dans_s', floor(extract(epoch FROM public.wms_fin_session(s) - clock_timestamp()))::integer)
      FROM public.wms_sessions_tablette s JOIN public.wms_personnes_atelier(v_site) p ON p.id = s.personne_id
     WHERE s.tablette_id = v_tablette.id AND s.site_id = v_site AND s.jeton_hash = sha256(convert_to(p_jeton, 'UTF8'))
       AND public.wms_fin_session(s) > clock_timestamp()));
END $$;

-- ── 5. Tablette : ecritures ──────────────────────────────────────────────────
-- p_cle obligatoire partout. Memes reponses et memes erreurs que les fonctions ordinaires, plus WMS07.

-- Sortie de pieces (scanner), tout ou rien. Champs d'une ligne : article_id, article_name, quantite, fournisseur,
-- motif, reference, num_bdc, type (« sortie » seulement). Tout autre champ (stock_initial, prix...) est refuse. Renvoie {"mouvements": [...], "stocks": {article_id: stock}}.
CREATE OR REPLACE FUNCTION public.tablette_sortir(
  p_jeton text, p_lignes jsonb, p_cle uuid, p_motif text DEFAULT '', p_reference text DEFAULT '', p_num_bdc text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record; v_resultat jsonb;
BEGIN
  PERFORM public.wms_tablette_appelante();
  IF p_lignes IS NULL OR jsonb_typeof(p_lignes) <> 'array' THEN
    RAISE EXCEPTION 'p_lignes doit être un tableau JSON non vide' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lignes) e(l) WHERE COALESCE(e.l ->> 'type', 'sortie') <> 'sortie') THEN
    RAISE EXCEPTION 'Une tablette d''atelier ne fait que des sorties de stock' USING ERRCODE = '42501', HINT = 'ROLE_INTERDIT';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lignes) e(l)
              CROSS JOIN LATERAL jsonb_object_keys(CASE WHEN jsonb_typeof(e.l) = 'object' THEN e.l ELSE '{}'::jsonb END) k
              WHERE k <> ALL (ARRAY['article_id', 'article_name', 'quantite', 'fournisseur', 'motif', 'reference', 'num_bdc', 'type'])) THEN
    RAISE EXCEPTION 'Champ non autorisé dans une sortie depuis une tablette' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  -- Un element qui n'est pas un objet garde sa forme : appliquer_mouvements le refuse avec son message.
  SELECT * INTO v FROM public.wms_debuter_tablette(p_jeton, 'tablette_sortir', p_cle, jsonb_build_array(p_motif, p_reference, p_num_bdc,
    CASE WHEN NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_lignes) e(l) WHERE jsonb_typeof(e.l) <> 'object')
         THEN public.wms_lignes_empreinte(p_lignes, 'quantite', 'stock_initial') ELSE p_lignes END));
  IF v.deja IS NOT NULL THEN RETURN v.deja; END IF;
  PERFORM public.wms_exiger_articles(v.site, (SELECT array_agg(e.l ->> 'article_id') FROM jsonb_array_elements(p_lignes) e(l) WHERE jsonb_typeof(e.l -> 'article_id') = 'string'));
  v_resultat := public.appliquer_mouvements(p_site => v.site, p_lignes => p_lignes, p_type => 'sortie', p_motif => p_motif,
                                            p_reference => p_reference, p_num_bdc => p_num_bdc);
  RETURN public.wms_conclure_tablette(v.tablette, v.personne, v.site, 'tablette_sortir', p_cle,
    jsonb_build_object('mouvements', (SELECT jsonb_agg(m.l -> 'id' ORDER BY m.rang) FROM jsonb_array_elements(v_resultat -> 'mouvements') WITH ORDINALITY m(l, rang))),
    v_resultat);
END $$;

-- Sortie d'une piece inscrite sur un OR : voir sortir_piece_ordre. Renvoie {"ordre", "mouvement", "stock"}.
DROP FUNCTION IF EXISTS public.tablette_sortir_piece(text, bigint, text, uuid, numeric, text, text);   -- avec p_stock_initial
CREATE OR REPLACE FUNCTION public.tablette_sortir_piece(
  p_jeton text, p_ordre_id bigint, p_article_id text, p_cle uuid,
  p_article_name text DEFAULT NULL, p_fournisseur text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record; v_resultat jsonb;
BEGIN
  SELECT * INTO v FROM public.wms_debuter_tablette(p_jeton, 'tablette_sortir_piece', p_cle,
    jsonb_build_array(p_ordre_id, p_article_id, p_article_name, p_fournisseur));
  IF v.deja IS NOT NULL THEN RETURN v.deja; END IF;
  PERFORM public.wms_exiger_ordre_du_site(p_ordre_id, v.site);
  IF EXISTS (SELECT 1 FROM public.ordres_reparation o WHERE o.id = p_ordre_id AND o.pieces @> jsonb_build_array(jsonb_build_object('id', p_article_id))) THEN
    PERFORM public.wms_exiger_articles(v.site, ARRAY[p_article_id]);   -- piece absente de l'OR : message de sortir_piece_ordre
  END IF;
  v_resultat := public.sortir_piece_ordre(p_ordre_id => p_ordre_id, p_article_id => p_article_id,
                                          p_article_name => p_article_name, p_fournisseur => p_fournisseur);
  RETURN public.wms_conclure_tablette(v.tablette, v.personne, v.site, 'tablette_sortir_piece', p_cle, jsonb_build_object(
    'ordre', p_ordre_id, 'numero', v_resultat #> '{ordre,numero}', 'mouvements', jsonb_build_array(v_resultat #> '{mouvement,id}')), v_resultat);
END $$;

-- Creation d'OR sur le site de la tablette : voir creer_ordre_reparation. Renvoie la ligne de l'OR.
CREATE OR REPLACE FUNCTION public.tablette_creer_ordre(p_jeton text, p_donnees jsonb, p_cle uuid)
RETURNS public.ordres_reparation LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record; v_ordre public.ordres_reparation;
BEGIN
  SELECT * INTO v FROM public.wms_debuter_tablette(p_jeton, 'tablette_creer_ordre', p_cle, jsonb_build_array(p_donnees));
  IF v.deja IS NOT NULL THEN RETURN jsonb_populate_record(NULL::public.ordres_reparation, v.deja); END IF;
  v_ordre := public.creer_ordre_reparation(p_site => v.site, p_donnees => public.wms_techniciens_tablette(v.site, '{}'::jsonb, p_donnees));
  PERFORM public.wms_conclure_tablette(v.tablette, v.personne, v.site, 'tablette_creer_ordre', p_cle,
    jsonb_build_object('ordre', v_ordre.id, 'numero', v_ordre.numero), to_jsonb(v_ordre));
  RETURN v_ordre;
END $$;

-- Modification d'OR sous verrou optimiste : voir maj_ordre_reparation. Renvoie la ligne a jour, plus
-- "techniciens_retires" : [{nom, chrono_en_cours, heures}] des techniciens retires qui ont un chrono ou des heures sur
-- cet OR. Rien n'est arrete ni efface.
DROP FUNCTION IF EXISTS public.tablette_modifier_ordre(text, bigint, integer, jsonb, uuid);
CREATE FUNCTION public.tablette_modifier_ordre(p_jeton text, p_id bigint, p_version_attendue integer, p_modifs jsonb, p_cle uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record; v_avant public.ordres_reparation; v_ordre public.ordres_reparation; v_modifs jsonb := p_modifs; v_retires jsonb;
BEGIN
  SELECT * INTO v FROM public.wms_debuter_tablette(p_jeton, 'tablette_modifier_ordre', p_cle, jsonb_build_array(p_id, p_version_attendue, p_modifs));
  IF v.deja IS NOT NULL THEN RETURN v.deja; END IF;
  PERFORM public.wms_exiger_ordre_du_site(p_id, v.site);
  SELECT * INTO v_avant FROM public.ordres_reparation o WHERE o.id = p_id FOR UPDATE;
  IF v_avant.version = p_version_attendue THEN   -- sinon : conflit de version, signale par maj_ordre_reparation
    v_modifs := public.wms_techniciens_tablette(v.site, to_jsonb(v_avant), p_modifs);
  END IF;
  v_ordre := public.maj_ordre_reparation(p_id => p_id, p_version_attendue => p_version_attendue, p_modifs => v_modifs);
  WITH noms AS (SELECT to_jsonb(v_avant) ->> c AS avant, to_jsonb(v_ordre) ->> c AS apres FROM unnest(ARRAY['technicien', 'technicien2', 'technicien3']) c),
       retires AS (SELECT min(n.avant) AS nom, public.wms_nom_normalise(n.avant) AS cle FROM noms n WHERE public.wms_nom_normalise(n.avant) <> ''
                      AND NOT EXISTS (SELECT 1 FROM noms x WHERE public.wms_nom_normalise(x.apres) = public.wms_nom_normalise(n.avant)) GROUP BY 2)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('nom', x.nom, 'chrono_en_cours', x.chrono, 'heures', x.heures) ORDER BY x.nom), '[]'::jsonb) INTO v_retires
    FROM (SELECT r.nom, bool_or(t.statut = 'en_cours') AS chrono, COALESCE(sum(t.duree_heures), 0) AS heures
            FROM retires r JOIN public.or_temps_passe t ON t.or_id = p_id::text AND public.wms_nom_normalise(t.technicien) = r.cle GROUP BY r.nom) x;
  RETURN public.wms_conclure_tablette(v.tablette, v.personne, v.site, 'tablette_modifier_ordre', p_cle, jsonb_build_object(
    'ordre', v_ordre.id, 'numero', v_ordre.numero, 'champs', (SELECT COALESCE(jsonb_agg(k ORDER BY k), '[]'::jsonb) FROM jsonb_object_keys(COALESCE(p_modifs, '{}'::jsonb)) k)),
    to_jsonb(v_ordre) || jsonb_build_object('techniciens_retires', v_retires));
END $$;

-- ── 6. Droits d'execution ────────────────────────────────────────────────────
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature, p.proname FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('wms_nom_compte', 'wms_personnes_atelier', 'wms_tablette_appelante', 'wms_duree_session', 'wms_exiger_session', 'wms_fin_session', 'wms_echecs_tablette',
                                'wms_refuser_preference_tx', 'wms_nom_normalise', 'wms_techniciens_tablette', 'wms_exiger_articles', 'debloquer_tablette',
                                'wms_prendre_identite', 'wms_debuter_tablette', 'wms_conclure_tablette', 'wms_exiger_ordre_du_site',
                                'wms_compte_administre', 'wms_garder_role_tablette',
                                'definir_code_atelier', 'debloquer_code_atelier', 'definir_tablette', 'etat_codes_atelier',
                                'lister_personnes_tablette', 'ouvrir_session_tablette', 'prolonger_session_tablette', 'fermer_session_tablette',
                                'etat_tablette', 'tablette_sortir', 'tablette_sortir_piece', 'tablette_creer_ordre', 'tablette_modifier_ordre')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    IF f.proname NOT LIKE 'wms\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.signature);
    END IF;
  END LOOP;
END $$;

COMMIT;
