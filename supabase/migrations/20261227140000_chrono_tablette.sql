-- ════════════════════════════════════════════════════════════════════════════
-- Chronometre d'OR (memes regles sur telephone, PC et tablette) et heures passees depuis la tablette d'atelier.
-- Prerequis : 20261227120000_codes_atelier.sql. Rejouable.
-- Retour arriere : supabase/rollback/20261227140000_chrono_tablette.down.sql
--
-- REGLE : un chrono actif par personne et par OR, plusieurs personnes a la fois sur un OR (avant : un seul par OR).
-- La personne est comparee par son nom (technicien, texte libre), casse et espaces ignores : la regle vaut donc
-- aussi pour le telephone et le PC, qui recoivent la meme erreur 23505 qu'avant.
-- or_temps_passe.personne_id, rempli par les fonctions ci-dessous (telephone, PC ou tablette), dit a qui appartient
-- une ligne : un chrono lance sur un appareil s'arrete donc sur un autre. NULL = ligne ecrite directement par
-- l'ecran d'avant ces fonctions : toujours lisible, arretable depuis un telephone ou un PC, pas depuis la tablette.
-- CLOTURE d'un OR (termine ou annule), d'ou qu'elle vienne : tous ses chronos s'arretent, chacun avec sa duree.
-- Limite : la mise en pause de la fiche OR (App.jsx) n'arrete encore que le premier chrono qu'elle trouve.
-- ════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regprocedure('public.wms_debuter_tablette(text,text,uuid,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Migration refusée : appliquez d''abord 20261227120000_codes_atelier.sql' USING ERRCODE = 'WMS09';
  END IF;
END $$;

-- ── 1. Table et regles d'unicite ─────────────────────────────────────────────
-- Sans cle etrangere : supprimer un compte ne doit ni echouer ni changer la nature d'un chrono.
ALTER TABLE public.or_temps_passe ADD COLUMN IF NOT EXISTS personne_id bigint;
COMMENT ON COLUMN public.or_temps_passe.personne_id IS 'Personne (utilisateurs.id), remplie par les fonctions de chronomètre. NULL : écriture directe d''un ancien écran.';

-- Meme expression que wms_nom_normalise, ecrite ici : une ecriture directe n'a pas le droit d'appeler une fonction wms_.
DROP INDEX IF EXISTS public.or_temps_passe_en_cours_par_personne;
CREATE UNIQUE INDEX or_temps_passe_en_cours_par_personne ON public.or_temps_passe
  (or_id, lower(btrim(regexp_replace(COALESCE(technicien, ''), '\s+', ' ', 'g')))) WHERE statut = 'en_cours';
DROP INDEX IF EXISTS public.or_temps_passe_un_seul_en_cours;

-- Ecritures directes (telephone, PC) : personne_id ne se choisit pas. SECURITY INVOKER obligatoire : dans une
-- fonction de tablette, current_user est le proprietaire de la fonction et non le role de l'API.
CREATE OR REPLACE FUNCTION public.wms_garder_chrono() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated', 'service_role') THEN
    NEW.personne_id := CASE WHEN TG_OP = 'UPDATE' THEN OLD.personne_id END;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_or_temps_passe_chrono ON public.or_temps_passe;
CREATE TRIGGER trg_or_temps_passe_chrono BEFORE INSERT OR UPDATE ON public.or_temps_passe
  FOR EACH ROW EXECUTE FUNCTION public.wms_garder_chrono();

-- Heures saisies, corrigees ou supprimees par un compte habituel : auteur, ancienne et nouvelle valeur. Celles de la
-- tablette sont dans wms_journal_tablette. Noms recopies et pas de cle etrangere. Lecture : admin.
CREATE TABLE IF NOT EXISTS public.wms_journal_heures (
  id bigserial PRIMARY KEY,
  cree_le timestamptz NOT NULL DEFAULT clock_timestamp(),
  site_id text NOT NULL,
  operation text NOT NULL,
  auteur_id bigint NOT NULL,
  auteur text NOT NULL,
  temps_id bigint NOT NULL,
  avant jsonb,
  apres jsonb);
ALTER TABLE public.wms_journal_heures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_journal_heures FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.wms_journal_heures_id_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.wms_journal_heures TO service_role;
GRANT SELECT ON public.wms_journal_heures TO authenticated;
DROP POLICY IF EXISTS wms_journal_heures_select ON public.wms_journal_heures;
CREATE POLICY wms_journal_heures_select ON public.wms_journal_heures FOR SELECT USING ((auth.uid() IS NOT NULL) AND public.is_admin());

-- ── 2. Fonctions internes ────────────────────────────────────────────────────
-- Minutes ouvrees : meme calcul que minutesOuvreesEntre de src/tempsOuvre.js (8h-12h, 13h-17h, 16h le mercredi, ni
-- samedi ni dimanche ; jours feries non geres, comme l'app), a l'heure de Paris. Memes nombres flottants et meme
-- ordre d'addition : l'arrondi est identique. A modifier dans les deux fichiers a la fois.
CREATE OR REPLACE FUNCTION public.wms_minutes_ouvrees(p_debut timestamptz, p_fin timestamptz)
RETURNS double precision LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(sum(x.rec ORDER BY x.jour, x.debut) FILTER (WHERE x.rec > 0), 0)
    FROM (SELECT j.jour, h.debut,
                 LEAST(CASE WHEN j.jour = date_trunc('day', b.fin) THEN b.min_fin ELSE 1440 END, h.fin)
                 - GREATEST(CASE WHEN j.jour = date_trunc('day', b.debut) THEN b.min_debut ELSE 0 END, h.debut) AS rec
            FROM (SELECT d.debut, d.fin,
                         (extract(hour FROM d.debut) * 60 + extract(minute FROM d.debut))::double precision + floor(extract(second FROM d.debut))::double precision / 60 AS min_debut,
                         (extract(hour FROM d.fin) * 60 + extract(minute FROM d.fin))::double precision + floor(extract(second FROM d.fin))::double precision / 60 AS min_fin
                    FROM (SELECT p_debut AT TIME ZONE 'Europe/Paris' AS debut, p_fin AT TIME ZONE 'Europe/Paris' AS fin) d) b
           CROSS JOIN LATERAL generate_series(date_trunc('day', b.debut), date_trunc('day', b.fin), interval '1 day') AS j(jour)
           CROSS JOIN LATERAL (VALUES (480::double precision, 720::double precision),
             (780, CASE WHEN extract(isodow FROM j.jour) = 3 THEN 960 ELSE 1020 END)) AS h(debut, fin)
           WHERE extract(isodow FROM j.jour) < 6 AND p_fin > p_debut) x
$$;

-- Heures arrondies a 2 decimales : heuresOuvreesEntre de l'app (Math.round : la moitie monte).
CREATE OR REPLACE FUNCTION public.wms_heures_ouvrees(p_debut timestamptz, p_fin timestamptz)
RETURNS numeric LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT ((floor(m.x) + CASE WHEN m.x - floor(m.x) >= 0.5 THEN 1 ELSE 0 END) / 100)::numeric
    FROM (SELECT public.wms_minutes_ouvrees(p_debut, p_fin) / 60 * 100 AS x) m
$$;

-- Ligne de temps telle que la tablette la recoit. « oublie » : en marche depuis 8 h ouvrees, seuil de l'app
-- (SEUIL_CHRONO_OUBLIE_MINUTES). Simple signal : rien n'est corrige. demarre_le NULL : heures saisies a la main.
CREATE OR REPLACE FUNCTION public.wms_chrono_json(p_chrono public.or_temps_passe)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('id', p_chrono.id, 'ordre_id', o.id, 'numero', o.numero, 'machine', o.machine, 'immat', o.immat, 'nom', p_chrono.technicien,
    'statut', p_chrono.statut, 'date', COALESCE(p_chrono.date, (COALESCE(p_chrono.started_at, p_chrono.created_at) AT TIME ZONE 'Europe/Paris')::date),
    'demarre_le', p_chrono.started_at, 'arrete_le', p_chrono.ended_at, 'duree_heures', p_chrono.duree_heures, 'note', COALESCE(p_chrono.description, ''),
    'secondes_ouvrees', floor(s.minutes * 60), 'oublie', p_chrono.statut = 'en_cours' AND s.minutes >= 480)
    FROM (SELECT public.wms_minutes_ouvrees(p_chrono.started_at, COALESCE(p_chrono.ended_at, clock_timestamp())) AS minutes) s
    LEFT JOIN public.ordres_reparation o ON o.id::text = p_chrono.or_id
$$;

-- Lecture sous session, sans la prolonger : un ecran qui relit seul ne doit pas la garder ouverte.
CREATE OR REPLACE FUNCTION public.wms_lire_session(p_jeton text, OUT personne_id bigint, OUT site text)
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE v_tablette public.utilisateurs;
BEGIN
  v_tablette := public.wms_tablette_appelante();
  site := COALESCE(v_tablette.site_id, 'clmtp_sable');
  SELECT p.id INTO personne_id
    FROM public.wms_sessions_tablette s JOIN public.wms_personnes_atelier(site) p ON p.id = s.personne_id
   WHERE s.tablette_id = v_tablette.id AND s.jeton_hash = sha256(convert_to(p_jeton, 'UTF8')) AND s.site_id = site
     AND public.wms_fin_session(s) > clock_timestamp();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session terminée : touchez votre nom et tapez votre code' USING ERRCODE = 'WMS07', HINT = 'SESSION_INVALIDE';
  END IF;
END $$;

-- OR du site et ouvert, verrouille : departs simultanes, saisies et cloture passent l'un apres l'autre.
CREATE OR REPLACE FUNCTION public.wms_exiger_ordre_ouvert(p_id bigint, p_site text)
RETURNS public.ordres_reparation LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_ordre public.ordres_reparation;
BEGIN
  PERFORM public.wms_exiger_ordre_du_site(p_id, p_site);
  SELECT * INTO v_ordre FROM public.ordres_reparation o WHERE o.id = p_id FOR NO KEY UPDATE;
  IF v_ordre.statut IN ('termine', 'annule') THEN
    RAISE EXCEPTION 'L''ordre % est clos : rouvrez-le pour y compter du temps', v_ordre.numero USING ERRCODE = 'WMS05', HINT = 'ORDRE_CLOS';
  END IF;
  RETURN v_ordre;
END $$;

-- Depart, commun a tous les appareils. L'OR est deja verrouille par wms_exiger_ordre_ouvert.
CREATE OR REPLACE FUNCTION public.wms_lancer_chrono(p_ordre public.ordres_reparation, p_personne public.utilisateurs, OUT chrono public.or_temps_passe, OUT deja boolean)
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_nom text := public.wms_nom_compte(p_personne);
BEGIN
  SELECT * INTO chrono FROM public.or_temps_passe t
   WHERE t.or_id = p_ordre.id::text AND t.statut = 'en_cours' AND t.personne_id = p_personne.id;
  deja := FOUND;
  IF deja THEN RETURN; END IF;
  -- Ancien ecran ou homonyme : seul le nom, en texte libre, dit a qui il est. Le compter deux fois serait pire que refuser.
  IF EXISTS (SELECT 1 FROM public.or_temps_passe t WHERE t.or_id = p_ordre.id::text AND t.statut = 'en_cours'
                AND public.wms_nom_normalise(t.technicien) = public.wms_nom_normalise(v_nom)) THEN
    RAISE EXCEPTION 'Un chronomètre au nom de % tourne déjà sur cet OR : arrêtez-le d''abord depuis un téléphone ou un PC', v_nom
      USING ERRCODE = 'WMS08', HINT = 'CHRONO_DEJA_ACTIF';
  END IF;
  INSERT INTO public.or_temps_passe (or_id, type, technicien, started_at, statut, personne_id)
  VALUES (p_ordre.id::text, 'Révision', v_nom, clock_timestamp(), 'en_cours', p_personne.id) RETURNING * INTO chrono;
END $$;

-- Arret, commun a tous les appareils, d'une ligne deja verrouillee. Statuts de l'app : « pause » sur un OR ouvert (un
-- nouveau depart ajoute une ligne), « termine » sur un OR clos. Rend la ligne en JSON.
CREATE OR REPLACE FUNCTION public.wms_stopper_chrono(p_chrono public.or_temps_passe)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_chrono public.or_temps_passe; v_fin timestamptz := clock_timestamp();
BEGIN
  IF p_chrono.statut IS DISTINCT FROM 'en_cours' THEN
    RAISE EXCEPTION 'Ce chronomètre est déjà arrêté' USING ERRCODE = 'WMS08', HINT = 'CHRONO_DEJA_ARRETE';
  END IF;
  UPDATE public.or_temps_passe t
     SET ended_at = v_fin, duree_heures = public.wms_heures_ouvrees(t.started_at, v_fin),
         statut = CASE WHEN EXISTS (SELECT 1 FROM public.ordres_reparation o WHERE o.id::text = t.or_id AND o.statut IN ('termine', 'annule'))
                       THEN 'termine' ELSE 'pause' END
   WHERE t.id = p_chrono.id RETURNING * INTO v_chrono;
  RETURN public.wms_chrono_json(v_chrono);
END $$;

-- Site d'un OR visible du compte ordinaire appelant ; sinon « introuvable », comme pour un numero inexistant.
CREATE OR REPLACE FUNCTION public.wms_site_ordre_visible(p_id bigint)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE v_site text;
BEGIN
  SELECT COALESCE(o.site_id, 'clmtp_sable') INTO v_site FROM public.ordres_reparation o
   WHERE o.id = p_id AND (public.is_admin() OR COALESCE(o.site_id, 'clmtp_sable') = public.get_my_site());
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ordre de réparation % introuvable', COALESCE(p_id::text, 'NULL') USING ERRCODE = 'WMS03', HINT = 'ORDRE_INTROUVABLE';
  END IF;
  RETURN v_site;
END $$;

-- Duree et date saisies a la main. Rend la duree arrondie a 2 decimales, comme l'app.
CREATE OR REPLACE FUNCTION public.wms_duree_saisie(p_duree numeric, p_date date)
RETURNS numeric LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF p_duree IS NULL OR round(p_duree, 2) <= 0 OR p_duree > 24 THEN
    RAISE EXCEPTION 'La durée doit être supérieure à 0 et de 24 heures au plus' USING ERRCODE = '22023', HINT = 'DUREE_INVALIDE';
  END IF;
  IF p_date > (clock_timestamp() AT TIME ZONE 'Europe/Paris')::date THEN
    RAISE EXCEPTION 'La date ne peut pas être dans le futur' USING ERRCODE = '22023', HINT = 'DATE_INVALIDE';
  END IF;
  RETURN round(p_duree, 2);
END $$;

-- Jour auquel une ligne compte : sa date, sinon celle du depart, sinon celle de l'ecriture.
CREATE OR REPLACE FUNCTION public.wms_jour_temps(p_temps public.or_temps_passe)
RETURNS date LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(p_temps.date, (COALESCE(p_temps.started_at, p_temps.created_at) AT TIME ZONE 'Europe/Paris')::date)
$$;

-- p_libre : magasinier ou admin. Les autres ne touchent pas a un jour de plus de 31 jours.
CREATE OR REPLACE FUNCTION public.wms_refuser_jour_ancien(p_jour date, p_libre boolean)
RETURNS void LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT p_libre AND p_jour < (clock_timestamp() AT TIME ZONE 'Europe/Paris')::date - 31 THEN
    RAISE EXCEPTION 'Date de plus de 31 jours : demandez à un magasinier ou à un administrateur' USING ERRCODE = '22023', HINT = 'DATE_TROP_ANCIENNE';
  END IF;
END $$;

-- 24 h au plus par personne et par jour, tous OR confondus, pour toute ligne saisie ou corrigee (p_temps, deja ecrite).
-- Verrou par personne et par jour : deux saisies simultanees se comptent l'une l'autre. Les lignes sans personne_id
-- comptent par le nom. Un chrono qui s'arrete n'est jamais refuse, mais ses heures comptent ensuite.
CREATE OR REPLACE FUNCTION public.wms_verifier_total_jour(p_temps public.or_temps_passe)
RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_jour date := public.wms_jour_temps(p_temps); v_nom text := public.wms_nom_normalise(p_temps.technicien); v_total numeric;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('wms.heures:' || v_nom || ':' || v_jour, 0));
  SELECT sum(t.duree_heures) INTO v_total FROM public.or_temps_passe t
   WHERE public.wms_jour_temps(t) = v_jour
     AND (t.id = p_temps.id OR t.personne_id = p_temps.personne_id
          OR ((t.personne_id IS NULL OR p_temps.personne_id IS NULL) AND v_nom <> '' AND public.wms_nom_normalise(t.technicien) = v_nom));
  IF v_total > 24 THEN
    RAISE EXCEPTION 'Plus de 24 heures le % pour % (% h au total)', to_char(v_jour, 'DD/MM/YYYY'), COALESCE(NULLIF(p_temps.technicien, ''), 'cette personne'), v_total
      USING ERRCODE = '22023', HINT = 'JOUR_DEPASSE';
  END IF;
END $$;

-- Saisie, commune a tous les appareils, sur un OR deja verrouille.
CREATE OR REPLACE FUNCTION public.wms_saisir_ligne(p_ordre public.ordres_reparation, p_personne public.utilisateurs, p_libre boolean,
  p_date date, p_duree numeric, p_note text, p_type text, p_debut timestamptz, p_fin timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_duree numeric; v_temps public.or_temps_passe;
BEGIN
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'La date est obligatoire' USING ERRCODE = '22023', HINT = 'DATE_INVALIDE';
  END IF;
  v_duree := public.wms_duree_saisie(p_duree, p_date);
  PERFORM public.wms_refuser_jour_ancien(p_date, p_libre);
  INSERT INTO public.or_temps_passe (or_id, type, technicien, date, duree_heures, description, statut, personne_id, started_at, ended_at)
  VALUES (p_ordre.id::text, p_type, public.wms_nom_compte(p_personne), p_date, v_duree, NULLIF(btrim(p_note), ''), 'termine', p_personne.id, p_debut, p_fin)
  RETURNING * INTO v_temps;
  PERFORM public.wms_verifier_total_jour(v_temps);
  RETURN public.wms_chrono_json(v_temps);
END $$;

-- Correction, commune a tous les appareils. L'appelant a verifie a qui est la ligne.
CREATE OR REPLACE FUNCTION public.wms_corriger_ligne(p_temps public.or_temps_passe, p_site text, p_libre boolean, p_duree numeric, p_date date, p_note text,
  OUT avant jsonb, OUT apres jsonb)
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_duree numeric; v_ancien public.or_temps_passe; v_temps public.or_temps_passe;
BEGIN
  v_duree := public.wms_duree_saisie(p_duree, p_date);
  -- OR d'abord, ligne ensuite : meme ordre de verrous que la cloture.
  PERFORM public.wms_exiger_ordre_ouvert(p_temps.or_id::bigint, p_site);
  SELECT * INTO v_temps FROM public.or_temps_passe t WHERE t.id = p_temps.id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Heures introuvables' USING ERRCODE = 'WMS03', HINT = 'HEURES_INTROUVABLES';
  END IF;
  v_ancien := v_temps;
  avant := public.wms_chrono_json(v_temps);
  IF v_temps.started_at IS NOT NULL AND p_date <> public.wms_jour_temps(v_temps) THEN
    RAISE EXCEPTION 'La date d''un chronomètre est celle de son départ : elle ne se change pas' USING ERRCODE = '22023', HINT = 'DATE_INVALIDE';
  END IF;
  PERFORM public.wms_refuser_jour_ancien(LEAST(p_date, public.wms_jour_temps(v_temps)), p_libre);
  UPDATE public.or_temps_passe t
     SET duree_heures = v_duree, date = COALESCE(p_date, t.date), description = CASE WHEN p_note IS NULL THEN t.description ELSE NULLIF(btrim(p_note), '') END,
         ended_at = CASE WHEN t.statut = 'en_cours' THEN clock_timestamp() ELSE t.ended_at END,
         statut = CASE WHEN t.statut = 'en_cours' THEN 'pause' ELSE t.statut END
   WHERE t.id = p_temps.id RETURNING * INTO v_temps;
  -- Reduire les heures d'un jour est toujours permis : sinon deux chronos oublies le meme jour se bloqueraient.
  IF public.wms_jour_temps(v_temps) <> public.wms_jour_temps(v_ancien) OR v_duree > COALESCE(v_ancien.duree_heures, 0) THEN
    PERFORM public.wms_verifier_total_jour(v_temps);
  END IF;
  apres := public.wms_chrono_json(v_temps);
END $$;

-- Cloture d'un OR : arrete tous ses chronos. SECURITY DEFINER : qui peut clore l'OR arrete aussi ceux des collegues.
CREATE OR REPLACE FUNCTION public.wms_arreter_chronos_ordre() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_fin timestamptz := clock_timestamp();
BEGIN
  UPDATE public.or_temps_passe t SET ended_at = v_fin, statut = 'termine', duree_heures = public.wms_heures_ouvrees(t.started_at, v_fin)
   WHERE t.or_id = NEW.id::text AND t.statut = 'en_cours';
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_ordres_reparation_chronos ON public.ordres_reparation;
CREATE TRIGGER trg_ordres_reparation_chronos AFTER UPDATE ON public.ordres_reparation FOR EACH ROW
  WHEN (NEW.statut IN ('termine', 'annule') AND OLD.statut IS DISTINCT FROM NEW.statut) EXECUTE FUNCTION public.wms_arreter_chronos_ordre();

-- ── 3. Fonctions appelees par la tablette ────────────────────────────────────
-- Lance le chrono de la personne sur un OR ouvert du site. S'il tourne deja, le renvoie sans en creer un autre.
-- Le statut de l'OR ne change pas, comme avec le bouton Demarrer de la fiche. Renvoie {"chrono", "deja_en_cours"}.
CREATE OR REPLACE FUNCTION public.tablette_demarrer_chrono(p_jeton text, p_ordre_id bigint, p_cle uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record; v_ordre public.ordres_reparation; v_depart record;
BEGIN
  SELECT * INTO v FROM public.wms_debuter_tablette(p_jeton, 'tablette_demarrer_chrono', p_cle, jsonb_build_array(p_ordre_id));
  IF v.deja IS NOT NULL THEN RETURN v.deja; END IF;
  v_ordre := public.wms_exiger_ordre_ouvert(p_ordre_id, v.site);
  SELECT * INTO v_depart FROM public.wms_lancer_chrono(v_ordre, v.personne);
  RETURN public.wms_conclure_tablette(v.tablette, v.personne, v.site, 'tablette_demarrer_chrono', p_cle,
    jsonb_build_object('chrono', (v_depart.chrono).id, 'ordre', v_ordre.id, 'numero', v_ordre.numero, 'deja_en_cours', v_depart.deja),
    jsonb_build_object('chrono', public.wms_chrono_json(v_depart.chrono), 'deja_en_cours', v_depart.deja));
END $$;

-- Arrete un chrono de la personne, lance sur n'importe quel appareil. Renvoie {"chrono"}.
CREATE OR REPLACE FUNCTION public.tablette_arreter_chrono(p_jeton text, p_chrono_id bigint, p_cle uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record; v_chrono public.or_temps_passe; v_json jsonb;
BEGIN
  SELECT * INTO v FROM public.wms_debuter_tablette(p_jeton, 'tablette_arreter_chrono', p_cle, jsonb_build_array(p_chrono_id));
  IF v.deja IS NOT NULL THEN RETURN v.deja; END IF;
  SELECT * INTO v_chrono FROM public.or_temps_passe t WHERE t.id = p_chrono_id AND t.personne_id = (v.personne).id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Aucun chronomètre à vous sous ce numéro' USING ERRCODE = 'WMS03', HINT = 'CHRONO_INTROUVABLE';
  END IF;
  v_json := public.wms_stopper_chrono(v_chrono);
  RETURN public.wms_conclure_tablette(v.tablette, v.personne, v.site, 'tablette_arreter_chrono', p_cle,
    jsonb_build_object('chrono', v_chrono.id, 'ordre', v_json -> 'ordre_id', 'numero', v_json -> 'numero', 'duree_heures', v_json -> 'duree_heures'),
    jsonb_build_object('chrono', v_json));
END $$;

-- Chronos en marche de la personne, tous OR confondus, le plus ancien d'abord. Ne prolonge pas la session.
CREATE OR REPLACE FUNCTION public.tablette_chronos_en_cours(p_jeton text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.wms_lire_session(p_jeton);
  RETURN (SELECT COALESCE(jsonb_agg(public.wms_chrono_json(t) ORDER BY t.started_at, t.id), '[]'::jsonb)
            FROM public.or_temps_passe t WHERE t.personne_id = v.personne_id AND t.statut = 'en_cours');
END $$;

-- Chronos en marche sur un OR, telephone compris : les champs habituels, plus « a_moi » (la personne peut l'arreter).
CREATE OR REPLACE FUNCTION public.tablette_chronos_ordre(p_jeton text, p_ordre_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.wms_lire_session(p_jeton);
  PERFORM public.wms_exiger_ordre_du_site(p_ordre_id, v.site);
  RETURN (SELECT COALESCE(jsonb_agg(public.wms_chrono_json(t) || jsonb_build_object('a_moi', t.personne_id IS NOT DISTINCT FROM v.personne_id)
                                    ORDER BY t.started_at, t.id), '[]'::jsonb)
            FROM public.or_temps_passe t WHERE t.or_id = p_ordre_id::text AND t.statut = 'en_cours');
END $$;

-- Heures de la personne depuis une date (31 jours par defaut), les plus recentes d'abord. Ne prolonge pas la session.
CREATE OR REPLACE FUNCTION public.tablette_mes_heures(p_jeton text, p_depuis date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.wms_lire_session(p_jeton);
  RETURN (SELECT COALESCE(jsonb_agg(x.j ORDER BY x.j ->> 'date' DESC, x.id DESC), '[]'::jsonb)
            FROM (SELECT t.id, public.wms_chrono_json(t) AS j FROM public.or_temps_passe t WHERE t.personne_id = v.personne_id) x
           WHERE (x.j ->> 'date')::date >= COALESCE(p_depuis, (clock_timestamp() AT TIME ZONE 'Europe/Paris')::date - 31));
END $$;

-- Heures saisies a la main sur un OR ouvert (« Ajouter temps manuellement » de la fiche). Renvoie {"heures"}.
CREATE OR REPLACE FUNCTION public.tablette_saisir_heures(p_jeton text, p_ordre_id bigint, p_date date, p_duree_heures numeric, p_cle uuid, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record; v_ordre public.ordres_reparation; v_json jsonb;
BEGIN
  SELECT * INTO v FROM public.wms_debuter_tablette(p_jeton, 'tablette_saisir_heures', p_cle, jsonb_build_array(p_ordre_id, p_date, trim_scale(p_duree_heures), p_note));
  IF v.deja IS NOT NULL THEN RETURN v.deja; END IF;
  v_ordre := public.wms_exiger_ordre_ouvert(p_ordre_id, v.site);
  v_json := public.wms_saisir_ligne(v_ordre, v.personne, (v.personne).role IN ('admin', 'magasinier'), p_date, p_duree_heures, p_note, 'Révision', NULL, NULL);
  RETURN public.wms_conclure_tablette(v.tablette, v.personne, v.site, 'tablette_saisir_heures', p_cle,
    jsonb_build_object('temps', v_json -> 'id', 'ordre', p_ordre_id, 'numero', v_json -> 'numero', 'nouveau', v_json), jsonb_build_object('heures', v_json));
END $$;

-- Corrige ses propres heures sur un OR ouvert ; un chrono en marche est arrete avec la duree donnee. p_date et p_note
-- NULL : inchanges. La date d'un chrono est celle de son depart : elle ne se change pas. L'ancienne et la nouvelle
-- valeur vont dans wms_journal_tablette. Renvoie {"heures", "avant"}.
CREATE OR REPLACE FUNCTION public.tablette_corriger_heures(p_jeton text, p_id bigint, p_duree_heures numeric, p_cle uuid, p_date date DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record; v_temps public.or_temps_passe; c record;
BEGIN
  SELECT * INTO v FROM public.wms_debuter_tablette(p_jeton, 'tablette_corriger_heures', p_cle, jsonb_build_array(p_id, trim_scale(p_duree_heures), p_date, p_note));
  IF v.deja IS NOT NULL THEN RETURN v.deja; END IF;
  SELECT * INTO v_temps FROM public.or_temps_passe t WHERE t.id = p_id AND t.personne_id = (v.personne).id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Aucune heure à vous sous ce numéro' USING ERRCODE = 'WMS03', HINT = 'HEURES_INTROUVABLES';
  END IF;
  SELECT * INTO c FROM public.wms_corriger_ligne(v_temps, v.site, (v.personne).role IN ('admin', 'magasinier'), p_duree_heures, p_date, p_note);
  RETURN public.wms_conclure_tablette(v.tablette, v.personne, v.site, 'tablette_corriger_heures', p_cle,
    jsonb_build_object('temps', p_id, 'ordre', c.apres -> 'ordre_id', 'numero', c.apres -> 'numero', 'avant', c.avant, 'nouveau', c.apres),
    jsonb_build_object('heures', c.apres, 'avant', c.avant));
END $$;

-- ── 4. Comptes habituels (telephone, PC) ─────────────────────────────────────
-- Memes regles que la tablette ; la personne est celle du compte connecte. p_cle facultative, comme ailleurs.

-- Personnes a choisir sur un OR : [{id, nom, homonyme}], memes noms que lister_personnes_tablette. « homonyme » : un autre
-- compte porte le meme nom ; les chronos se comparant par le nom, les deux ne peuvent pas pointer ensemble sur un OR.
CREATE OR REPLACE FUNCTION public.lister_personnes(p_site text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.wms_verifier_acces(p_site);
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'nom', x.nom, 'homonyme', x.nb > 1) ORDER BY x.nom, x.id), '[]'::jsonb)
            FROM (SELECT p.id, public.wms_nom_compte(p) AS nom, count(*) OVER (PARTITION BY public.wms_nom_normalise(public.wms_nom_compte(p))) AS nb
                    FROM public.wms_personnes_atelier(p_site) p) x);
END $$;

-- Lance son chrono ; un magasinier ou un admin peut designer une autre personne du site de l'OR (p_personne_id).
-- Renvoie {"chrono", "deja_en_cours"}.
CREATE OR REPLACE FUNCTION public.demarrer_chrono(p_ordre_id bigint, p_personne_id bigint DEFAULT NULL, p_cle uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_role text; v_site text; v_deja jsonb; v_personne public.utilisateurs; v_ordre public.ordres_reparation; v_depart record;
BEGIN
  v_role := public.wms_verifier_acces(NULL, NULL, false);
  v_site := public.wms_site_ordre_visible(p_ordre_id);
  PERFORM public.wms_verifier_acces(v_site);
  v_deja := public.wms_reserver_cle('demarrer_chrono', p_cle, jsonb_build_array(p_ordre_id, p_personne_id));
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  SELECT * INTO v_personne FROM public.utilisateurs u WHERE u.auth_id = auth.uid() AND u.actif;
  IF p_personne_id <> v_personne.id THEN
    IF v_role NOT IN ('admin', 'magasinier') THEN
      RAISE EXCEPTION 'Seul un magasinier ou un administrateur lance le chronomètre d''une autre personne' USING ERRCODE = '42501', HINT = 'ROLE_INTERDIT';
    END IF;
    SELECT p.* INTO v_personne FROM public.wms_personnes_atelier(v_site) p WHERE p.id = p_personne_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Personne introuvable' USING ERRCODE = 'WMS03', HINT = 'PERSONNE_INTROUVABLE';
    END IF;
  END IF;
  v_ordre := public.wms_exiger_ordre_ouvert(p_ordre_id, v_site);
  SELECT * INTO v_depart FROM public.wms_lancer_chrono(v_ordre, v_personne);
  RETURN public.wms_conclure_cle(p_cle, jsonb_build_object('chrono', public.wms_chrono_json(v_depart.chrono), 'deja_en_cours', v_depart.deja));
END $$;

-- Un compte ordinaire arrete son chrono ou un ancien chrono sans personne_id ; un magasinier ou un admin, tous ceux du site.
CREATE OR REPLACE FUNCTION public.wms_chrono_arretable(p_chrono public.or_temps_passe)
RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(public.get_my_role() IN ('admin', 'magasinier') OR (public.get_my_role() <> 'lecteur' AND (p_chrono.personne_id IS NULL
    OR p_chrono.personne_id = (SELECT u.id FROM public.utilisateurs u WHERE u.auth_id = auth.uid() AND u.actif))), false)
$$;

-- Renvoie {"chrono"}.
CREATE OR REPLACE FUNCTION public.arreter_chrono(p_chrono_id bigint, p_cle uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_deja jsonb; v_chrono public.or_temps_passe;
BEGIN
  PERFORM public.wms_verifier_acces(NULL, NULL, false);
  v_deja := public.wms_reserver_cle('arreter_chrono', p_cle, jsonb_build_array(p_chrono_id));
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  SELECT t.* INTO v_chrono FROM public.or_temps_passe t JOIN public.ordres_reparation o ON o.id::text = t.or_id
   WHERE t.id = p_chrono_id AND (public.is_admin() OR COALESCE(o.site_id, 'clmtp_sable') = public.get_my_site()) FOR UPDATE OF t;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Chronomètre introuvable' USING ERRCODE = 'WMS03', HINT = 'CHRONO_INTROUVABLE';
  END IF;
  IF NOT public.wms_chrono_arretable(v_chrono) THEN
    RAISE EXCEPTION 'Ce chronomètre est celui de % : seuls cette personne, un magasinier ou un administrateur peuvent l''arrêter', v_chrono.technicien
      USING ERRCODE = '42501', HINT = 'ROLE_INTERDIT';
  END IF;
  RETURN public.wms_conclure_cle(p_cle, jsonb_build_object('chrono', public.wms_stopper_chrono(v_chrono)));
END $$;

-- Chronos en marche sur un OR, tous appareils : les champs habituels, plus « a_moi » et « arretable ». Ouvert aussi au
-- role lecteur, qui lit deja cette table.
CREATE OR REPLACE FUNCTION public.chronos_ordre(p_ordre_id bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF public.get_my_role() IS NULL THEN
    RAISE EXCEPTION 'Compte inconnu ou désactivé' USING ERRCODE = '42501', HINT = 'COMPTE_INACTIF';
  END IF;
  PERFORM public.wms_site_ordre_visible(p_ordre_id);
  RETURN (SELECT COALESCE(jsonb_agg(public.wms_chrono_json(t) || jsonb_build_object('arretable', public.wms_chrono_arretable(t), 'a_moi',
                   COALESCE(t.personne_id = (SELECT u.id FROM public.utilisateurs u WHERE u.auth_id = auth.uid() AND u.actif), false)) ORDER BY t.started_at, t.id), '[]'::jsonb)
            FROM public.or_temps_passe t WHERE t.or_id = p_ordre_id::text AND t.statut = 'en_cours');
END $$;

-- Ligne d'heures que l'appelant peut corriger ou supprimer : la sienne (par personne_id, ou par le nom sur une ancienne
-- ligne), ou toute ligne du site pour un magasinier ou un admin.
CREATE OR REPLACE FUNCTION public.wms_heures_modifiables(p_id bigint, OUT temps public.or_temps_passe, OUT site text, OUT libre boolean, OUT auteur public.utilisateurs)
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  libre := public.get_my_role() IN ('admin', 'magasinier');
  SELECT * INTO auteur FROM public.utilisateurs u WHERE u.auth_id = auth.uid() AND u.actif;
  SELECT t.* INTO temps FROM public.or_temps_passe t WHERE t.id = p_id;
  SELECT COALESCE(o.site_id, 'clmtp_sable') INTO site FROM public.ordres_reparation o
   WHERE o.id::text = temps.or_id AND (public.is_admin() OR COALESCE(o.site_id, 'clmtp_sable') = public.get_my_site());
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Heures introuvables' USING ERRCODE = 'WMS03', HINT = 'HEURES_INTROUVABLES';
  END IF;
  IF NOT libre AND NOT (COALESCE(temps.personne_id = auteur.id, public.wms_nom_normalise(temps.technicien) = public.wms_nom_normalise(public.wms_nom_compte(auteur)))) THEN
    RAISE EXCEPTION 'Ces heures sont celles de % : seuls cette personne, un magasinier ou un administrateur peuvent les changer', COALESCE(NULLIF(temps.technicien, ''), 'quelqu''un d''autre')
      USING ERRCODE = '42501', HINT = 'ROLE_INTERDIT';
  END IF;
END $$;

-- Saisie a la main (« Ajouter temps manuellement ») sur un OR ouvert. p_debut et p_fin : heures de debut et de fin si
-- elles sont connues, p_debut etant le jour p_date a Paris. Une autre personne : magasinier ou admin. Renvoie {"heures"}.
CREATE OR REPLACE FUNCTION public.saisir_heures(p_ordre_id bigint, p_date date, p_duree_heures numeric, p_note text DEFAULT NULL, p_type text DEFAULT 'Révision',
  p_debut timestamptz DEFAULT NULL, p_fin timestamptz DEFAULT NULL, p_personne_id bigint DEFAULT NULL, p_cle uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_role text; v_site text; v_deja jsonb; v_auteur public.utilisateurs; v_personne public.utilisateurs; v_json jsonb;
BEGIN
  v_role := public.wms_verifier_acces(NULL, NULL, false);
  v_site := public.wms_site_ordre_visible(p_ordre_id);
  PERFORM public.wms_verifier_acces(v_site);
  v_deja := public.wms_reserver_cle('saisir_heures', p_cle, jsonb_build_array(p_ordre_id, p_date, trim_scale(p_duree_heures), p_note, p_type, p_debut, p_fin, p_personne_id));
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  SELECT * INTO v_auteur FROM public.utilisateurs u WHERE u.auth_id = auth.uid() AND u.actif;
  v_personne := v_auteur;
  IF p_personne_id <> v_auteur.id THEN
    IF v_role NOT IN ('admin', 'magasinier') THEN
      RAISE EXCEPTION 'Seul un magasinier ou un administrateur saisit les heures d''une autre personne' USING ERRCODE = '42501', HINT = 'ROLE_INTERDIT';
    END IF;
    SELECT p.* INTO v_personne FROM public.wms_personnes_atelier(v_site) p WHERE p.id = p_personne_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Personne introuvable' USING ERRCODE = 'WMS03', HINT = 'PERSONNE_INTROUVABLE';
    END IF;
  END IF;
  IF COALESCE(p_type, '') <> ALL (ARRAY['Révision', 'Panne', 'Remplacement pneu', 'Autre']) THEN
    RAISE EXCEPTION 'Type de travail inconnu' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF (p_debut AT TIME ZONE 'Europe/Paris')::date <> p_date OR (p_fin IS NOT NULL AND (p_debut IS NULL OR p_fin <= p_debut OR p_fin > p_debut + interval '24 hours')) THEN
    RAISE EXCEPTION 'Heures de début et de fin incohérentes avec la date' USING ERRCODE = '22023', HINT = 'DATE_INVALIDE';
  END IF;
  v_json := public.wms_saisir_ligne(public.wms_exiger_ordre_ouvert(p_ordre_id, v_site), v_personne, v_role IN ('admin', 'magasinier'),
                                    p_date, p_duree_heures, p_note, p_type, p_debut, p_fin);
  INSERT INTO public.wms_journal_heures (site_id, operation, auteur_id, auteur, temps_id, apres)
  VALUES (v_site, 'saisir_heures', v_auteur.id, public.wms_nom_compte(v_auteur), (v_json ->> 'id')::bigint, v_json);
  RETURN public.wms_conclure_cle(p_cle, jsonb_build_object('heures', v_json));
END $$;

-- p_date et p_note NULL : inchanges. Memes regles que tablette_corriger_heures. Renvoie {"heures", "avant"}.
CREATE OR REPLACE FUNCTION public.corriger_heures(p_id bigint, p_duree_heures numeric, p_date date DEFAULT NULL, p_note text DEFAULT NULL, p_cle uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_deja jsonb; h record; c record;
BEGIN
  PERFORM public.wms_verifier_acces(NULL, NULL, false);
  v_deja := public.wms_reserver_cle('corriger_heures', p_cle, jsonb_build_array(p_id, trim_scale(p_duree_heures), p_date, p_note));
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  SELECT * INTO h FROM public.wms_heures_modifiables(p_id);
  SELECT * INTO c FROM public.wms_corriger_ligne(h.temps, h.site, h.libre, p_duree_heures, p_date, p_note);
  INSERT INTO public.wms_journal_heures (site_id, operation, auteur_id, auteur, temps_id, avant, apres)
  VALUES (h.site, 'corriger_heures', (h.auteur).id, public.wms_nom_compte(h.auteur), p_id, c.avant, c.apres);
  RETURN public.wms_conclure_cle(p_cle, jsonb_build_object('heures', c.apres, 'avant', c.avant));
END $$;

-- Supprime une ligne d'un OR ouvert ; sa valeur reste dans wms_journal_heures. Renvoie {"supprime"} : la ligne.
CREATE OR REPLACE FUNCTION public.supprimer_heures(p_id bigint, p_cle uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_deja jsonb; h record; v_temps public.or_temps_passe; v_json jsonb;
BEGIN
  PERFORM public.wms_verifier_acces(NULL, NULL, false);
  v_deja := public.wms_reserver_cle('supprimer_heures', p_cle, jsonb_build_array(p_id));
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  SELECT * INTO h FROM public.wms_heures_modifiables(p_id);
  PERFORM public.wms_exiger_ordre_ouvert((h.temps).or_id::bigint, h.site);
  PERFORM public.wms_refuser_jour_ancien(public.wms_jour_temps(h.temps), h.libre);
  DELETE FROM public.or_temps_passe t WHERE t.id = p_id RETURNING * INTO v_temps;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Heures introuvables' USING ERRCODE = 'WMS03', HINT = 'HEURES_INTROUVABLES';
  END IF;
  v_json := public.wms_chrono_json(v_temps);
  INSERT INTO public.wms_journal_heures (site_id, operation, auteur_id, auteur, temps_id, avant)
  VALUES (h.site, 'supprimer_heures', (h.auteur).id, public.wms_nom_compte(h.auteur), p_id, v_json);
  RETURN public.wms_conclure_cle(p_cle, jsonb_build_object('supprime', v_json));
END $$;

-- ── 5. Droits d'execution ────────────────────────────────────────────────────
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature, p.proname FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('wms_garder_chrono', 'wms_minutes_ouvrees', 'wms_heures_ouvrees', 'wms_chrono_json', 'wms_lire_session', 'wms_exiger_ordre_ouvert',
                                'wms_lancer_chrono', 'wms_stopper_chrono', 'wms_site_ordre_visible', 'wms_chrono_arretable',
                                'lister_personnes', 'demarrer_chrono', 'arreter_chrono', 'chronos_ordre',
                                'wms_jour_temps', 'wms_refuser_jour_ancien', 'wms_verifier_total_jour', 'wms_saisir_ligne', 'wms_corriger_ligne',
                                'wms_heures_modifiables', 'saisir_heures', 'corriger_heures', 'supprimer_heures',
                                'wms_duree_saisie', 'wms_arreter_chronos_ordre', 'tablette_demarrer_chrono', 'tablette_arreter_chrono',
                                'tablette_chronos_en_cours', 'tablette_chronos_ordre', 'tablette_mes_heures', 'tablette_saisir_heures', 'tablette_corriger_heures')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    IF f.proname NOT LIKE 'wms\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.signature);
    END IF;
  END LOOP;
END $$;

COMMIT;
