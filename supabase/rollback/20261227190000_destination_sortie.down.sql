-- Retour arrière de 20261227190000_destination_sortie.sql. Rejouable. À lancer AVANT celui de 20261227180000.
-- Les colonnes destination_* de mouvements RESTENT : les supprimer perdrait les destinations déjà saisies.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DROP TRIGGER IF EXISTS trg_mouvements_remettre_ordre ON public.mouvements;
DROP FUNCTION IF EXISTS public.appliquer_mouvement(text, text, text, text, numeric, numeric, text, text, text, text, numeric, boolean, uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.appliquer_mouvements(text, jsonb, text, text, text, text, boolean, uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.tablette_sortir(text, jsonb, uuid, text, text, text, jsonb);
DROP FUNCTION IF EXISTS public.lister_destinations(text);
DROP FUNCTION IF EXISTS public.tablette_lister_destinations(text);
DROP FUNCTION IF EXISTS public.wms_destinations(text);
DROP FUNCTION IF EXISTS public.wms_remettre_ordre();
DROP FUNCTION IF EXISTS public.wms_noter_destination(public.mouvements, jsonb, numeric);
DROP FUNCTION IF EXISTS public.wms_ajouter_piece_ordre(bigint, public.mouvements, numeric);
DROP FUNCTION IF EXISTS public.wms_prix_sortie(public.mouvements, numeric, jsonb);
DROP FUNCTION IF EXISTS public.wms_lots_ouverts(text, text);
DROP FUNCTION IF EXISTS public.wms_resoudre_destination(text, jsonb);
DROP FUNCTION IF EXISTS public.wms_lire_destination(jsonb);

-- Versions d'origine, reprises à l'identique.
CREATE OR REPLACE FUNCTION public.appliquer_mouvement(
  p_site text, p_article_id text, p_article_name text, p_type text, p_quantite numeric,
  p_stock_initial numeric DEFAULT NULL, p_motif text DEFAULT '', p_reference text DEFAULT '',
  p_num_bdc text DEFAULT '', p_fournisseur text DEFAULT '', p_prix_unitaire numeric DEFAULT NULL,
  p_consommer_fifo boolean DEFAULT true, p_cle uuid DEFAULT NULL, p_num_bl text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_mouvement public.mouvements; v_deja jsonb;
BEGIN
  PERFORM public.wms_verifier_acces(p_site);
  v_deja := public.wms_reserver_cle('appliquer_mouvement', p_cle, jsonb_build_array(
    p_site, p_article_id, p_article_name, p_type, trim_scale(p_quantite), p_motif, p_reference, p_num_bdc, p_fournisseur,
    p_prix_unitaire, p_consommer_fifo, public.wms_num_bl(p_num_bl)));
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  v_mouvement := public.wms_mouvement(p_site, p_article_id, p_article_name, p_type, p_quantite, p_stock_initial,
                                      p_motif, p_reference, p_num_bdc, p_fournisseur, p_prix_unitaire, true, false, p_num_bl);
  RETURN public.wms_conclure_cle(p_cle, jsonb_build_object('mouvement', to_jsonb(v_mouvement), 'stock', v_mouvement.stock_apres));
END $$;

CREATE OR REPLACE FUNCTION public.appliquer_mouvements(
  p_site text, p_lignes jsonb, p_type text DEFAULT NULL, p_motif text DEFAULT '', p_reference text DEFAULT '',
  p_num_bdc text DEFAULT '', p_consommer_fifo boolean DEFAULT true, p_cle uuid DEFAULT NULL, p_num_bl text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_max_lignes CONSTANT integer := 500;
  v_ligne record; v_quantite numeric; v_initial numeric; v_prix numeric; v_fifo boolean;
  v_mouvement public.mouvements; v_par_rang jsonb := '{}'::jsonb; v_stocks jsonb := '{}'::jsonb;
  v_deja jsonb;
BEGIN
  PERFORM public.wms_verifier_acces(p_site);
  IF p_lignes IS NULL OR jsonb_typeof(p_lignes) <> 'array' OR jsonb_array_length(p_lignes) = 0 THEN
    RAISE EXCEPTION 'p_lignes doit être un tableau JSON non vide' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF jsonb_array_length(p_lignes) > c_max_lignes THEN
    RAISE EXCEPTION 'Trop de lignes (% au maximum)', c_max_lignes USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  v_deja := public.wms_reserver_cle('appliquer_mouvements', p_cle, jsonb_build_array(
    p_site, p_type, p_motif, p_reference, p_num_bdc, p_consommer_fifo, public.wms_num_bl(p_num_bl),
    public.wms_lignes_empreinte(p_lignes, 'quantite', 'stock_initial')));
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  FOR v_ligne IN
    SELECT e.l, e.rang FROM jsonb_array_elements(p_lignes) WITH ORDINALITY e(l, rang)
     ORDER BY (CASE WHEN jsonb_typeof(e.l) = 'object' THEN e.l ->> 'article_id' END) COLLATE "C", e.rang
  LOOP
    BEGIN
      IF jsonb_typeof(v_ligne.l) <> 'object' THEN RAISE invalid_text_representation; END IF;
      -- Un identifiant d'article est un TEXTE : un objet ou un tableau JSON ne designe aucun article.
      IF jsonb_typeof(v_ligne.l -> 'article_id') IS DISTINCT FROM 'string' THEN RAISE invalid_text_representation; END IF;
      v_quantite := (v_ligne.l ->> 'quantite')::numeric;
      v_initial := (v_ligne.l ->> 'stock_initial')::numeric;
      v_prix := NULLIF(v_ligne.l ->> 'prix_unitaire', '')::numeric;
      v_fifo := COALESCE((v_ligne.l ->> 'consommer_fifo')::boolean, p_consommer_fifo);
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'Ligne % : objet attendu, avec article_id en texte, quantite, stock_initial et prix_unitaire numériques', v_ligne.rang
        USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
    END;
    v_mouvement := public.wms_mouvement(
      p_site, v_ligne.l ->> 'article_id', v_ligne.l ->> 'article_name', COALESCE(v_ligne.l ->> 'type', p_type),
      v_quantite, v_initial, COALESCE(v_ligne.l ->> 'motif', p_motif), COALESCE(v_ligne.l ->> 'reference', p_reference),
      COALESCE(v_ligne.l ->> 'num_bdc', p_num_bdc), v_ligne.l ->> 'fournisseur', v_prix, true, false,
      COALESCE(v_ligne.l ->> 'num_bl', p_num_bl));
    v_par_rang := v_par_rang || jsonb_build_object(v_ligne.rang::text, to_jsonb(v_mouvement));
    v_stocks := v_stocks || jsonb_build_object(v_mouvement.article_id, v_mouvement.stock_apres);
  END LOOP;
  RETURN public.wms_conclure_cle(p_cle, jsonb_build_object(
    'mouvements', (SELECT jsonb_agg(r.value ORDER BY r.key::integer) FROM jsonb_each(v_par_rang) r),
    'stocks', v_stocks));
END $$;

CREATE OR REPLACE FUNCTION public.sortir_piece_ordre(
  p_ordre_id bigint, p_article_id text, p_stock_initial numeric DEFAULT NULL, p_article_name text DEFAULT NULL,
  p_fournisseur text DEFAULT NULL, p_consommer_fifo boolean DEFAULT true, p_cle uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ordre public.ordres_reparation; v_site text; v_piece jsonb; v_index integer; v_quantite numeric;
  v_mouvement public.mouvements; v_deja jsonb;
BEGIN
  PERFORM public.wms_verifier_acces(NULL, NULL, false);
  SELECT * INTO v_ordre FROM public.ordres_reparation o
   WHERE o.id = p_ordre_id AND (public.is_admin() OR COALESCE(o.site_id, 'clmtp_sable') = public.get_my_site()) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ordre de réparation % introuvable', COALESCE(p_ordre_id::text, 'NULL') USING ERRCODE = 'WMS03', HINT = 'ORDRE_INTROUVABLE';
  END IF;
  v_site := COALESCE(v_ordre.site_id, 'clmtp_sable');
  PERFORM public.wms_verifier_acces(v_site);
  -- Avant l'etat de l'ordre et de la piece : un renvoi les trouve deja changes par le premier envoi.
  v_deja := public.wms_reserver_cle('sortir_piece_ordre', p_cle, jsonb_build_array(
    p_ordre_id, p_article_id, p_article_name, p_fournisseur, p_consommer_fifo));
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  IF v_ordre.statut IN ('termine', 'annule') THEN
    RAISE EXCEPTION 'L''ordre % est % : aucune sortie de stock tant qu''il n''est pas rouvert', v_ordre.numero,
      CASE v_ordre.statut WHEN 'termine' THEN 'terminé' ELSE 'annulé' END USING ERRCODE = 'WMS05', HINT = 'ORDRE_CLOS';
  END IF;

  -- Premiere occurrence non sortie de la piece ; a defaut une occurrence deja sortie.
  SELECT e.p, (e.rang - 1)::integer INTO v_piece, v_index
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_ordre.pieces) = 'array' THEN v_ordre.pieces ELSE '[]'::jsonb END)
         WITH ORDINALITY e(p, rang)
   WHERE jsonb_typeof(e.p) = 'object' AND e.p ->> 'id' = p_article_id
   ORDER BY public.wms_piece_sortie(e.p), e.rang
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La pièce % ne figure pas sur l''ordre %', left(COALESCE(p_article_id, 'NULL'), 60), v_ordre.numero USING ERRCODE = 'WMS03', HINT = 'PIECE_INTROUVABLE';
  END IF;
  IF public.wms_piece_sortie(v_piece) THEN
    RAISE EXCEPTION 'La pièce % est déjà sortie pour l''ordre %', left(p_article_id, 60), v_ordre.numero USING ERRCODE = 'WMS04', HINT = 'PIECE_DEJA_SORTIE';
  END IF;
  BEGIN
    v_quantite := (v_piece ->> 'qte')::numeric;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    v_quantite := NULL;   -- refuse plus bas par wms_mouvement (quantite invalide)
  END;

  v_mouvement := public.wms_mouvement(
    v_site, p_article_id, COALESCE(NULLIF(btrim(p_article_name), ''), v_piece ->> 'name'), 'sortie', v_quantite, p_stock_initial,
    'OR ' || v_ordre.numero || ' — ' || COALESCE(v_ordre.machine, ''), v_ordre.numero, '',
    COALESCE(p_fournisseur, v_piece ->> 'fournisseur'), NULL, true);

  UPDATE public.ordres_reparation o
     SET pieces = jsonb_set(o.pieces, ARRAY[v_index::text], v_piece || jsonb_build_object(
           'sortie', true, 'dateSortie', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
   WHERE o.id = p_ordre_id
  RETURNING * INTO v_ordre;
  RETURN public.wms_conclure_cle(p_cle, jsonb_build_object(
    'ordre', to_jsonb(v_ordre), 'mouvement', to_jsonb(v_mouvement), 'stock', v_mouvement.stock_apres));
END $$;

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

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature, p.proname FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('appliquer_mouvement', 'appliquer_mouvements', 'sortir_piece_ordre', 'tablette_sortir')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    IF f.proname NOT LIKE 'wms\_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.signature); END IF;
  END LOOP;
END $$;

COMMIT;
