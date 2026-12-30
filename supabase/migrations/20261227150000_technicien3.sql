-- 3e technicien, facultatif, sur un ordre de reparation. Meme format que technicien2 : texte, vide par defaut.
-- Prerequis : 20261226120000_fiabilite_stock.sql, dont les fonctions creer_ordre_reparation et maj_ordre_reparation
-- sont reprises a l'identique, technicien3 en plus. Un appel qui ne le cite pas ne le change pas.
-- La tablette (20261227120000_codes_atelier.sql) controle deja les trois noms : liste de l'atelier, pas de doublon.
-- Rejouable. Retour arriere : supabase/rollback/20261227150000_technicien3.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$ BEGIN
  IF to_regprocedure('public.maj_ordre_reparation(bigint,integer,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Migration refusée : appliquez d''abord 20261226120000_fiabilite_stock.sql' USING ERRCODE = 'WMS09';
  END IF;
END $$;

ALTER TABLE public.ordres_reparation ADD COLUMN IF NOT EXISTS technicien3 text DEFAULT '';

CREATE OR REPLACE FUNCTION public.creer_ordre_reparation(p_site text, p_donnees jsonb, p_cle uuid DEFAULT NULL)
RETURNS public.ordres_reparation LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_essais_max CONSTANT integer := 50;
  d jsonb := COALESCE(p_donnees, '{}'::jsonb);
  v_prefixe text; v_max integer; v_rang integer; v_essai integer := 0; v_ordre public.ordres_reparation;
  v_km integer; v_heures numeric; v_deja jsonb;
BEGIN
  PERFORM public.wms_verifier_acces(p_site);
  IF jsonb_typeof(d) <> 'object' OR (d ->> 'machine') IS NULL OR (d ->> 'machine') !~ '\S'
     OR jsonb_typeof(COALESCE(d -> 'pieces', '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'p_donnees doit être un objet avec « machine » renseignée et « pieces » en tableau' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  PERFORM public.wms_verifier_pieces(COALESCE(d -> 'pieces', '[]'::jsonb), true);
  v_km := round(public.wms_nombre(d ->> 'kilometrage', 2147483647, 'kilometrage'))::integer;
  v_heures := public.wms_nombre(d ->> 'heures_moteur', 10000000, 'heures_moteur');

  -- Hors de la boucle : son bloc unique_violation annulerait la reservation avec l'essai rate.
  v_deja := public.wms_reserver_cle('creer_ordre_reparation', p_cle, jsonb_build_array(p_site,
    CASE WHEN jsonb_typeof(d -> 'pieces') = 'array' THEN d || jsonb_build_object('pieces', public.wms_lignes_empreinte(d -> 'pieces', 'qte', 'qte')) ELSE d END));
  IF v_deja IS NOT NULL THEN RETURN jsonb_populate_record(NULL::public.ordres_reparation, v_deja); END IF;

  PERFORM pg_advisory_xact_lock(hashtext('clmtp_wms.numero_or'));
  v_prefixe := 'OR' || to_char(clock_timestamp() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD');
  LOOP
    v_essai := v_essai + 1;
    BEGIN
      SELECT COALESCE(max(substr(o.numero, length(v_prefixe) + 1)::integer), 0) INTO v_max
        FROM public.ordres_reparation o WHERE o.numero ~ ('^' || v_prefixe || '[0-9]{2,6}$');
      INSERT INTO public.wms_compteurs_or AS c (jour, dernier) VALUES (v_prefixe, v_max + 1)
      ON CONFLICT (jour) DO UPDATE SET dernier = GREATEST(c.dernier, v_max) + 1
      RETURNING c.dernier INTO v_rang;
      INSERT INTO public.ordres_reparation (numero, statut, machine, immat, type_panne, technicien, technicien2, technicien3, priorite,
                                            description, pieces, notes, site_id, kilometrage, heures_moteur, type_compteur)
      VALUES (v_prefixe || CASE WHEN v_rang < 100 THEN lpad(v_rang::text, 2, '0') ELSE v_rang::text END,
              COALESCE(NULLIF(d ->> 'statut', ''), 'ouvert'), d ->> 'machine', COALESCE(d ->> 'immat', ''),
              COALESCE(d ->> 'type_panne', d ->> 'typePanne', ''), COALESCE(d ->> 'technicien', ''),
              COALESCE(d ->> 'technicien2', ''), COALESCE(d ->> 'technicien3', ''), COALESCE(NULLIF(d ->> 'priorite', ''), 'normale'),
              COALESCE(d ->> 'description', ''), COALESCE(d -> 'pieces', '[]'::jsonb), COALESCE(d ->> 'notes', ''), p_site,
              v_km, v_heures, COALESCE(NULLIF(d ->> 'type_compteur', ''), 'km'))
      RETURNING * INTO v_ordre;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      -- Numero ou identifiant deja pris par une ligne inseree hors de cette fonction : le compteur
      -- et l'insertion sont annules ensemble (aucun numero perdu), puis nouvel essai.
      IF v_essai >= c_essais_max THEN RAISE; END IF;
    END;
  END LOOP;
  PERFORM public.wms_conclure_cle(p_cle, to_jsonb(v_ordre));
  RETURN v_ordre;
END $$;

CREATE OR REPLACE FUNCTION public.maj_ordre_reparation(p_id bigint, p_version_attendue integer, p_modifs jsonb)
RETURNS public.ordres_reparation LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_champs CONSTANT text[] := ARRAY['statut', 'machine', 'immat', 'type_panne', 'technicien', 'technicien2', 'technicien3', 'priorite',
    'description', 'pieces', 'notes', 'date_cloture', 'kilometrage', 'heures_moteur', 'type_compteur'];
  m jsonb := COALESCE(p_modifs, '{}'::jsonb);
  v_ordre public.ordres_reparation; v_inconnus text; v_km integer; v_heures numeric; v_cloture timestamptz;
BEGIN
  PERFORM public.wms_verifier_acces(NULL, NULL, false);
  IF p_id IS NULL OR p_version_attendue IS NULL OR jsonb_typeof(m) <> 'object' THEN
    RAISE EXCEPTION 'p_id, p_version_attendue et p_modifs (objet JSON) sont obligatoires' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF m ? 'typePanne' THEN m := (m - 'typePanne') || jsonb_build_object('type_panne', m -> 'typePanne'); END IF;
  IF m ? 'dateCloture' THEN m := (m - 'dateCloture') || jsonb_build_object('date_cloture', m -> 'dateCloture'); END IF;
  SELECT string_agg(left(k, 40), ', ') INTO v_inconnus FROM jsonb_object_keys(m) k WHERE k <> ALL (c_champs);
  IF v_inconnus IS NOT NULL OR (m ? 'pieces' AND jsonb_typeof(m -> 'pieces') <> 'array') THEN
    RAISE EXCEPTION 'Champs non modifiables ou invalides : %', COALESCE(v_inconnus, 'pieces (tableau attendu)') USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF (m ? 'statut' AND jsonb_typeof(m -> 'statut') <> 'string') OR (m ? 'priorite' AND jsonb_typeof(m -> 'priorite') <> 'string')
     OR (m ? 'machine' AND (jsonb_typeof(m -> 'machine') <> 'string' OR (m ->> 'machine') !~ '\S')) THEN
    RAISE EXCEPTION 'statut, priorité et machine sont obligatoires : ils ne peuvent pas être vidés' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF m ? 'pieces' THEN PERFORM public.wms_verifier_pieces(m -> 'pieces', false); END IF;
  v_km := round(public.wms_nombre(m ->> 'kilometrage', 2147483647, 'kilometrage'))::integer;
  v_heures := public.wms_nombre(m ->> 'heures_moteur', 10000000, 'heures_moteur');
  v_cloture := public.wms_date(m ->> 'date_cloture', 'date_cloture');

  -- L'OR d'un autre site est « introuvable » pour un non-admin, exactement comme un id inexistant
  -- (ni son existence ni son site ne sont reveles), et sa ligne n'est pas verrouillee.
  SELECT * INTO v_ordre FROM public.ordres_reparation o
   WHERE o.id = p_id AND (public.is_admin() OR COALESCE(o.site_id, 'clmtp_sable') = public.get_my_site()) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ordre de réparation % introuvable', p_id USING ERRCODE = 'WMS03', HINT = 'ORDRE_INTROUVABLE';
  END IF;
  PERFORM public.wms_verifier_acces(COALESCE(v_ordre.site_id, 'clmtp_sable'));
  IF v_ordre.version <> p_version_attendue THEN
    RAISE EXCEPTION 'L''ordre % a été modifié par un autre poste (version % attendue, version % en base)', v_ordre.numero, p_version_attendue, v_ordre.version
      USING ERRCODE = 'WMS02', HINT = 'CONFLIT_VERSION',
            DETAIL = jsonb_build_object('id', p_id, 'version_attendue', p_version_attendue, 'version_actuelle', v_ordre.version)::text;
  END IF;
  IF m = '{}'::jsonb THEN RETURN v_ordre; END IF;

  -- Pieces sorties : meme ensemble (identifiant, quantite, nombre d'occurrences) avant et apres.
  IF m ? 'pieces' AND EXISTS (
       SELECT 1 FROM (
         SELECT e.p -> 'id' AS id, e.p -> 'qte' AS qte, 1 AS sens
           FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_ordre.pieces) = 'array' THEN v_ordre.pieces ELSE '[]'::jsonb END) e(p)
          WHERE public.wms_piece_sortie(e.p)
         UNION ALL
         SELECT e.p -> 'id', e.p -> 'qte', -1
           FROM jsonb_array_elements(m -> 'pieces') e(p)
          WHERE public.wms_piece_sortie(e.p)) x
        GROUP BY x.id, x.qte HAVING sum(x.sens) <> 0) THEN
    RAISE EXCEPTION 'Les pièces déjà sorties de l''ordre % sont figées : elles ne peuvent être ni retirées, ni démarquées, ni requantifiées, et une pièce ne se marque sortie que par une sortie de stock', v_ordre.numero
      USING ERRCODE = 'WMS04', HINT = 'PIECE_DEJA_SORTIE';
  END IF;

  UPDATE public.ordres_reparation o SET
    statut        = CASE WHEN m ? 'statut' THEN m ->> 'statut' ELSE o.statut END,
    machine       = CASE WHEN m ? 'machine' THEN m ->> 'machine' ELSE o.machine END,
    immat         = CASE WHEN m ? 'immat' THEN COALESCE(m ->> 'immat', '') ELSE o.immat END,
    type_panne    = CASE WHEN m ? 'type_panne' THEN COALESCE(m ->> 'type_panne', '') ELSE o.type_panne END,
    technicien    = CASE WHEN m ? 'technicien' THEN COALESCE(m ->> 'technicien', '') ELSE o.technicien END,
    technicien2   = CASE WHEN m ? 'technicien2' THEN COALESCE(m ->> 'technicien2', '') ELSE o.technicien2 END,
    technicien3   = CASE WHEN m ? 'technicien3' THEN COALESCE(m ->> 'technicien3', '') ELSE o.technicien3 END,
    priorite      = CASE WHEN m ? 'priorite' THEN m ->> 'priorite' ELSE o.priorite END,
    description   = CASE WHEN m ? 'description' THEN COALESCE(m ->> 'description', '') ELSE o.description END,
    pieces        = CASE WHEN m ? 'pieces' THEN m -> 'pieces' ELSE o.pieces END,
    notes         = CASE WHEN m ? 'notes' THEN COALESCE(m ->> 'notes', '') ELSE o.notes END,
    date_cloture  = CASE WHEN m ? 'date_cloture' THEN v_cloture ELSE o.date_cloture END,
    kilometrage   = CASE WHEN m ? 'kilometrage' THEN v_km ELSE o.kilometrage END,
    heures_moteur = CASE WHEN m ? 'heures_moteur' THEN v_heures ELSE o.heures_moteur END,
    type_compteur = CASE WHEN m ? 'type_compteur' THEN COALESCE(NULLIF(m ->> 'type_compteur', ''), 'km') ELSE o.type_compteur END
  WHERE o.id = p_id
  RETURNING * INTO v_ordre;
  RETURN v_ordre;
END $$;

REVOKE ALL ON FUNCTION public.creer_ordre_reparation(text, jsonb, uuid), public.maj_ordre_reparation(bigint, integer, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.creer_ordre_reparation(text, jsonb, uuid), public.maj_ordre_reparation(bigint, integer, jsonb) TO authenticated;

COMMIT;
