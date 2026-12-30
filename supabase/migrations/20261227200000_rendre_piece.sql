-- ════════════════════════════════════════════════════════════════════════════
-- Rendre une pièce sortie mais pas utilisée. S'applique APRÈS 20261227190000_destination_sortie.sql. Rejouable.
-- Si 20261226120000 ou 20261227180000 est rejouée seule, rejouer aussi ce fichier : elles remettent wms_mouvement et
-- les statistiques sans les retours (les sorties faites entre-temps suivent la règle des anciennes sorties).
-- Retour arrière : supabase/rollback/20261227200000_rendre_piece.down.sql
--
-- UN RETOUR = une ligne de mouvements : type 'entree', reference 'RETOUR' (réservée au serveur), retour_de = id de la
-- sortie, sans BL ni prix. Ce n'est pas un achat : à exclure des entrées comptées.
-- ERREURS : WMS03 SORTIE_INTROUVABLE (aussi : sortie d'un autre, d'un autre site, correction de stock), WMS05
-- ORDRE_CLOS, WMS12 RETOUR_TROP_GRAND, WMS13 RETOUR_TROP_ANCIEN, WMS14 MOUVEMENT_RENDU (suppression refusée).
--
-- LOTS : une sortie note désormais les lots pris (lots_pris). Le dernier pris est le premier rendu : il reste ce
-- qu'aurait donné une sortie plus petite. Un lot supprimé ou déjà plein est refait au même prix et à la même date.
-- La part sortie sans lot (valorisée 0) revient sans lot.
-- ANCIENNES SORTIES (lots_pris NULL) : lots inconnus. La pièce revient dans un lot neuf au coût moyen de la sortie, sans
-- prix si le coût est inconnu, sans lot si le coût est 0.
-- LIMITE : une ancienne « entrée » saisie à la main pour rendre une pièce n'est liée à aucune sortie, donc pas déduite.
-- ORDRE DES VERROUS : sortie rendue, OR, stock, lots.
-- ════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regprocedure('public.wms_noter_destination(public.mouvements,jsonb,numeric)') IS NULL OR to_regprocedure('public.wms_lire_session(text)') IS NULL THEN
    RAISE EXCEPTION 'Migration refusée : appliquez d''abord 20261227190000_destination_sortie.sql' USING ERRCODE = 'WMS09';
  END IF;
END $$;

-- lots_pris : [{lot, qte, prix, date, date_inconnue}] dans l'ordre de prise ; sur un retour, les lots rendus.
-- auteur_id : deux personnes peuvent porter le même nom, « auteur » ne suffit pas pour dire à qui est une sortie.
ALTER TABLE public.mouvements
  ADD COLUMN IF NOT EXISTS retour_de bigint, ADD COLUMN IF NOT EXISTS lots_pris jsonb, ADD COLUMN IF NOT EXISTS auteur_id bigint;
ALTER TABLE public.mouvements DROP CONSTRAINT IF EXISTS mouvements_retour_valide;
ALTER TABLE public.mouvements ADD CONSTRAINT mouvements_retour_valide CHECK (retour_de IS NULL OR (type = 'entree' AND num_bl IS NULL));
CREATE INDEX IF NOT EXISTS idx_mouvements_retour_de ON public.mouvements (retour_de) WHERE retour_de IS NOT NULL;

-- ── 1. Trace des lots pris par une sortie ────────────────────────────────────
-- Reste de chaque lot AVANT la sortie. Verrouille la ligne de stock, comme wms_mouvement_interne ; absente, le verrou de
-- sa création (wms_verrouiller_stock) : aucune autre sortie ne passe entre cette lecture et la nôtre.
CREATE OR REPLACE FUNCTION public.wms_restes_lots(p_site text, p_article_id text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.stock_overrides s WHERE s.article_id = p_article_id AND s.site_id = p_site FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('wms.stock:' || p_site || ':' || p_article_id, 0));
    PERFORM 1 FROM public.stock_overrides s WHERE s.article_id = p_article_id AND s.site_id = p_site FOR UPDATE;
  END IF;
  RETURN (SELECT COALESCE(jsonb_object_agg(l.id, l.qty_restante), '{}'::jsonb) FROM public.lots_achat l
           WHERE l.article_id = p_article_id AND l.site_id = p_site);
END $$;

-- Part des lots pris entre deux rangs de la quantité sortie : de 0 à 3 = les trois premières pièces prises.
CREATE OR REPLACE FUNCTION public.wms_part_lots(p_lots jsonb, p_debut numeric, p_fin numeric)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(y.l || jsonb_build_object('qte', trim_scale(y.fin - y.debut)) ORDER BY y.rang), '[]'::jsonb)
    FROM (SELECT x.l, x.rang, GREATEST(x.cumul - x.qte, p_debut) AS debut, LEAST(x.cumul, p_fin) AS fin
            FROM (SELECT e.l, e.rang, (e.l ->> 'qte')::numeric AS qte, sum((e.l ->> 'qte')::numeric) OVER (ORDER BY e.rang) AS cumul
                    FROM jsonb_array_elements(p_lots) WITH ORDINALITY e(l, rang)) x) y
   WHERE y.fin > y.debut
$$;
-- NULL si un des lots est sans prix.
CREATE OR REPLACE FUNCTION public.wms_cout_lots(p_lots jsonb)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN bool_or(e.l ->> 'prix' IS NULL) THEN NULL
              ELSE round(COALESCE(sum((e.l ->> 'qte')::numeric * (e.l ->> 'prix')::numeric), 0), 2) END
    FROM jsonb_array_elements(p_lots) e(l)
$$;

-- Même enveloppe qu'en 20261227180000, plus : lots pris et personne notés sur la sortie, référence RETOUR réservée.
CREATE OR REPLACE FUNCTION public.wms_mouvement(
  p_site text, p_article_id text, p_article_name text, p_type text, p_quantite numeric,
  p_stock_initial numeric, p_motif text, p_reference text, p_num_bdc text, p_fournisseur text,
  p_prix_unitaire numeric, p_consommer_fifo boolean, p_reference_serveur boolean DEFAULT false,
  p_num_bl text DEFAULT NULL)
RETURNS public.mouvements LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_mouvement public.mouvements; v_restes jsonb;
BEGIN
  IF NOT COALESCE(p_reference_serveur, false) THEN
    IF p_type = 'entree' AND upper(btrim(p_reference)) = 'RETOUR' THEN
      RAISE EXCEPTION 'Référence réservée : RETOUR' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
    END IF;
    PERFORM public.wms_refuser_article_retire(p_site, p_article_id, p_type, p_quantite, p_reference, p_num_bl);
    IF p_type = 'sortie' THEN v_restes := public.wms_restes_lots(p_site, p_article_id); END IF;
  END IF;
  v_mouvement := public.wms_mouvement_interne(p_site, p_article_id, p_article_name, p_type, p_quantite, p_stock_initial, p_motif,
                                              p_reference, p_num_bdc, p_fournisseur, p_prix_unitaire, p_consommer_fifo, p_reference_serveur, p_num_bl);
  IF v_restes IS NULL THEN RETURN v_mouvement; END IF;
  UPDATE public.mouvements m SET
    auteur_id = (SELECT u.id FROM public.utilisateurs u WHERE u.auth_id = auth.uid()),
    lots_pris = public.wms_part_lots((
      SELECT COALESCE(jsonb_agg(jsonb_build_object('lot', x.id, 'qte', trim_scale(x.prise), 'prix', x.prix_unitaire,
                                                   'date', x.date_achat, 'date_inconnue', x.date_inconnue) ORDER BY x.date_achat, x.id), '[]'::jsonb)
        FROM (SELECT l.*, COALESCE((v_restes ->> l.id::text)::numeric, l.qty_initiale) - l.qty_restante AS prise   -- absent : lot saisi à l'instant
                FROM public.lots_achat l WHERE l.article_id = p_article_id AND l.site_id = p_site) x
       WHERE x.prise > 0), 0, m.quantite)
   WHERE m.id = v_mouvement.id RETURNING m.* INTO v_mouvement;
  RETURN v_mouvement;
END $$;

-- Article retiré : l'ancien retour sans lien (entrée portant le n° d'OR) ne reprend pas ce qui est déjà rendu par rendre_piece.
CREATE OR REPLACE FUNCTION public.wms_refuser_article_retire(
  p_site text, p_article_id text, p_type text, p_quantite numeric, p_reference text, p_num_bl text)
RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_reference CONSTANT text := btrim(COALESCE(p_reference, ''));
BEGIN
  PERFORM 1 FROM public.stock_overrides s WHERE s.article_id = p_article_id AND s.site_id = p_site FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.catalogues c WHERE c.site_id = p_site AND c.article_id = p_article_id AND c.actif IS FALSE) THEN
    RETURN;
  END IF;
  IF p_type = 'entree' AND v_reference <> '' AND public.wms_num_bl(p_num_bl) IS NULL AND p_quantite <= (
       SELECT COALESCE(sum(CASE m.type WHEN 'sortie' THEN m.quantite - (SELECT COALESCE(sum(r.quantite), 0) FROM public.mouvements r WHERE r.retour_de = m.id)
                                       ELSE -m.quantite END), 0) FROM public.mouvements m
        WHERE m.article_id = p_article_id AND COALESCE(m.site_id, 'clmtp_sable') = p_site AND btrim(m.reference) = v_reference) THEN
    RETURN;   -- retour d'une pièce sortie
  END IF;
  RAISE EXCEPTION 'L''article % a été retiré du stock de ce site : ni sortie, ni réception', left(p_article_id, 60)
    USING ERRCODE = 'WMS11', HINT = 'ARTICLE_RETIRE',
          DETAIL = jsonb_build_object('article_id', p_article_id, 'site_id', p_site)::text;
END $$;

-- ── 2. Règles communes à la liste et au retour ───────────────────────────────
CREATE OR REPLACE FUNCTION public.wms_delai_retour() RETURNS interval
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$ SELECT interval '31 days' $$;

-- Vraie sortie (pas une correction de stock) et, si p_personne_id est donné, faite par cette personne. Une ancienne
-- sortie n'a que le nom : elle n'est reconnue que si un seul compte le porte.
CREATE OR REPLACE FUNCTION public.wms_sortie_de(p_sortie public.mouvements, p_personne_id bigint)
RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT p_sortie.type = 'sortie' AND upper(btrim(COALESCE(p_sortie.reference, ''))) NOT IN ('INVENTAIRE', 'REPRISE', 'INITIAL')
     AND CASE WHEN p_personne_id IS NULL THEN true
              WHEN p_sortie.auteur_id IS NOT NULL THEN p_sortie.auteur_id = p_personne_id
              ELSE COALESCE((SELECT count(*) = 1 AND min(u.id) = p_personne_id FROM public.utilisateurs u
                              WHERE NULLIF(btrim(concat_ws(' ', u.prenom, u.nom)), '') = p_sortie.auteur), false) END
$$;

-- OR d'une sortie. Avant 20261227190000, seul le n° d'OR en référence le disait.
CREATE OR REPLACE FUNCTION public.wms_ordre_de_sortie(p_sortie public.mouvements)
RETURNS bigint LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN p_sortie.destination_type = 'or' THEN p_sortie.destination_ordre_id
              WHEN p_sortie.destination_type IS NULL THEN (SELECT o.id FROM public.ordres_reparation o
                WHERE o.numero = btrim(p_sortie.reference) AND COALESCE(o.site_id, 'clmtp_sable') = COALESCE(p_sortie.site_id, 'clmtp_sable')) END
$$;

-- Personne dont l'appelant est limité aux sorties : NULL pour le magasin et l'administrateur.
CREATE OR REPLACE FUNCTION public.wms_limite_retour(p_role text)
RETURNS bigint LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN p_role NOT IN ('admin', 'magasinier', 'magasinier_preparateur') THEN
    COALESCE((SELECT u.id FROM public.utilisateurs u WHERE u.auth_id = auth.uid()), 0) END
$$;

-- ── 3. Le retour ─────────────────────────────────────────────────────────────
-- Remet dans leurs lots les parts données par wms_part_lots. La ligne de stock est déjà verrouillée.
CREATE OR REPLACE FUNCTION public.wms_remettre_lots(p_sortie public.mouvements, p_parts jsonb)
RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_site CONSTANT text := COALESCE(p_sortie.site_id, 'clmtp_sable'); e record; v_place numeric;
BEGIN
  FOR e IN SELECT x.lot, x.qte, x.prix, x.date, x.date_inconnue
             FROM jsonb_to_recordset(p_parts) x(lot bigint, qte numeric, prix numeric, date date, date_inconnue boolean) ORDER BY x.date, x.lot
  LOOP
    SELECT LEAST(e.qte, GREATEST(l.qty_initiale - l.qty_restante, 0)) INTO v_place FROM public.lots_achat l
     WHERE l.id = e.lot AND l.article_id = p_sortie.article_id AND l.site_id = v_site FOR UPDATE;
    v_place := COALESCE(v_place, 0);
    IF v_place > 0 THEN
      UPDATE public.lots_achat l SET qty_restante = l.qty_restante + v_place, clos = false WHERE l.id = e.lot;
    END IF;
    IF e.qte > v_place THEN
      INSERT INTO public.lots_achat (created_at, article_id, article_name, fournisseur, date_achat, date_inconnue, qty_initiale, qty_restante,
                                     prix_unitaire, reference_bon, notes, clos, site_id)
      VALUES (clock_timestamp(), p_sortie.article_id, p_sortie.article_name, COALESCE(p_sortie.fournisseur, ''), e.date, e.date_inconnue,
              e.qte - v_place, e.qte - v_place, e.prix, 'RETOUR', 'Pièce rendue (sortie n° ' || p_sortie.id || ')', false, v_site);
    END IF;
  END LOOP;
END $$;

-- Baisse la ligne de cette sortie sur l'OR (déjà verrouillé), la retire à 0. Prix recalculé sur les lots qui restent ;
-- inchangé pour une ancienne sortie ou une sortie sans lot. Ligne absente : l'OR ne change pas.
CREATE OR REPLACE FUNCTION public.wms_baisser_piece_ordre(p_ordre_id bigint, p_sortie public.mouvements, p_avant numeric, p_apres numeric)
RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_pieces jsonb; v_piece jsonb; v_index integer; v_parts jsonb;
BEGIN
  SELECT o.pieces INTO v_pieces FROM public.ordres_reparation o WHERE o.id = p_ordre_id;
  IF jsonb_typeof(v_pieces) IS DISTINCT FROM 'array' THEN RETURN; END IF;
  SELECT e.p, (e.rang - 1)::integer INTO v_piece, v_index FROM jsonb_array_elements(v_pieces) WITH ORDINALITY e(p, rang)
   WHERE public.wms_piece_sortie(e.p) AND e.p ->> 'id' = p_sortie.article_id
     AND (e.p ->> 'mouvement_id' = p_sortie.id::text
          OR (e.p ->> 'mouvement_id' IS NULL AND public.wms_quantite_json(e.p -> 'qte') = to_jsonb(trim_scale(p_avant))))
   ORDER BY e.p ->> 'mouvement_id' IS NULL, e.rang DESC LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  IF p_apres > 0 THEN
    v_piece := v_piece || jsonb_build_object('qte', trim_scale(p_apres));
    IF v_piece ->> 'mouvement_id' IS NOT NULL AND p_sortie.lots_pris <> '[]'::jsonb THEN
      v_parts := public.wms_part_lots(p_sortie.lots_pris, 0, p_apres);
      v_piece := v_piece || jsonb_build_object('prix', CASE WHEN p_apres <= (SELECT sum((x.l ->> 'qte')::numeric) FROM jsonb_array_elements(v_parts) x(l))
                                                            THEN trim_scale(round(public.wms_cout_lots(v_parts) / p_apres, 10)) END);
    END IF;
  END IF;
  UPDATE public.ordres_reparation o
     SET pieces = CASE WHEN p_apres > 0 THEN jsonb_set(v_pieces, ARRAY[v_index::text], v_piece) ELSE v_pieces - v_index END
   WHERE o.id = p_ordre_id;
END $$;

-- p_site NULL : tous les sites (administrateur). p_personne_id : limite aux sorties de cette personne, sur 31 jours.
CREATE OR REPLACE FUNCTION public.wms_rendre_sortie(p_mouvement_id bigint, p_quantite numeric, p_site text, p_personne_id bigint)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_quantite CONSTANT numeric := public.wms_quantite(p_quantite, 'Quantité à rendre');
  v_sortie public.mouvements; v_retour public.mouvements; v_ordre public.ordres_reparation; v_pris jsonb; v_avant numeric; v_apres numeric; v_parts jsonb;
BEGIN
  IF v_quantite IS NULL OR v_quantite <= 0 THEN
    RAISE EXCEPTION 'La quantité à rendre doit être un nombre strictement positif' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  -- Le verrou met en file deux retours de la même sortie, et sa suppression.
  SELECT m.* INTO v_sortie FROM public.mouvements m
   WHERE m.id = p_mouvement_id AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site) FOR UPDATE;
  IF NOT FOUND OR NOT public.wms_sortie_de(v_sortie, p_personne_id) THEN
    RAISE EXCEPTION 'Sortie % introuvable', COALESCE(p_mouvement_id::text, 'NULL') USING ERRCODE = 'WMS03', HINT = 'SORTIE_INTROUVABLE';
  END IF;
  IF p_personne_id IS NOT NULL AND v_sortie.created_at < now() - public.wms_delai_retour() THEN
    RAISE EXCEPTION 'Cette sortie a plus de % jours : voyez avec le magasin', extract(day FROM public.wms_delai_retour())
      USING ERRCODE = 'WMS13', HINT = 'RETOUR_TROP_ANCIEN';
  END IF;
  SELECT o.* INTO v_ordre FROM public.ordres_reparation o WHERE o.id = public.wms_ordre_de_sortie(v_sortie) FOR UPDATE;
  IF v_ordre.statut IN ('termine', 'annule') THEN
    RAISE EXCEPTION 'L''ordre % est % : aucune pièce rendue tant qu''il n''est pas rouvert', v_ordre.numero,
      CASE v_ordre.statut WHEN 'termine' THEN 'terminé' ELSE 'annulé' END USING ERRCODE = 'WMS05', HINT = 'ORDRE_CLOS';
  END IF;
  SELECT v_sortie.quantite - COALESCE(sum(r.quantite), 0) INTO v_avant FROM public.mouvements r WHERE r.retour_de = v_sortie.id;
  IF v_quantite > v_avant THEN
    RAISE EXCEPTION 'Retour trop grand : il reste % à rendre sur cette sortie, demandé %', public.wms_texte_quantite(v_avant), public.wms_texte_quantite(v_quantite)
      USING ERRCODE = 'WMS12', HINT = 'RETOUR_TROP_GRAND', DETAIL = jsonb_build_object('mouvement_id', v_sortie.id, 'rendable', trim_scale(v_avant), 'demande', v_quantite)::text;
  END IF;
  v_apres := v_avant - v_quantite;
  v_pris := COALESCE(v_sortie.lots_pris, CASE WHEN v_sortie.cout_fifo = 0 THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object(
    'lot', NULL, 'qte', trim_scale(v_sortie.quantite), 'prix', trim_scale(round(v_sortie.cout_fifo / v_sortie.quantite, 10)),
    'date', (v_sortie.created_at AT TIME ZONE 'Europe/Paris')::date, 'date_inconnue', true)) END);
  v_parts := public.wms_part_lots(v_pris, v_apres, v_avant);

  -- wms_mouvement_interne, sans l'enveloppe : un article retiré se rend. Prix NULL : pas de lot d'achat créé.
  v_retour := public.wms_mouvement_interne(COALESCE(v_sortie.site_id, 'clmtp_sable'), v_sortie.article_id, v_sortie.article_name, 'entree', v_quantite, NULL,
    'Pièce rendue' || COALESCE(' — ' || COALESCE(v_sortie.destination_libelle, NULLIF(btrim(v_sortie.reference), '')), ''), 'RETOUR', '', v_sortie.fournisseur, NULL, true, true);
  PERFORM public.wms_remettre_lots(v_sortie, v_parts);
  -- Coût en différence de deux arrondis : plusieurs retours rendent ensemble exactement le coût de la sortie.
  UPDATE public.mouvements m SET retour_de = v_sortie.id, lots_pris = v_parts,
         auteur_id = (SELECT u.id FROM public.utilisateurs u WHERE u.auth_id = auth.uid()),
         cout_fifo = CASE WHEN v_sortie.cout_fifo IS NOT NULL
                          THEN public.wms_cout_lots(public.wms_part_lots(v_pris, 0, v_avant)) - public.wms_cout_lots(public.wms_part_lots(v_pris, 0, v_apres)) END
   WHERE m.id = v_retour.id RETURNING m.* INTO v_retour;
  IF v_ordre.id IS NOT NULL THEN
    PERFORM public.wms_baisser_piece_ordre(v_ordre.id, v_sortie, v_avant, v_apres);
    SELECT o.* INTO v_ordre FROM public.ordres_reparation o WHERE o.id = v_ordre.id;
  END IF;
  RETURN jsonb_build_object('mouvement', to_jsonb(v_retour), 'stock', v_retour.stock_apres, 'quantite_rendable', trim_scale(v_apres))
         || CASE WHEN v_ordre.id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('ordre', to_jsonb(v_ordre)) END;
END $$;

-- {"mouvement": {ligne mouvements}, "stock": n, "quantite_rendable": n, "ordre": {ligne de l'OR, si la sortie était pour un OR}}
CREATE OR REPLACE FUNCTION public.rendre_piece(p_mouvement_id bigint, p_quantite numeric, p_cle uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_role text; v_deja jsonb;
BEGIN
  v_role := public.wms_verifier_acces(NULL, NULL, false);
  IF p_cle IS NULL THEN
    RAISE EXCEPTION 'Clé d''opération obligatoire' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  v_deja := public.wms_reserver_cle('rendre_piece', p_cle, jsonb_build_array(p_mouvement_id, trim_scale(p_quantite)));
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  RETURN public.wms_conclure_cle(p_cle, public.wms_rendre_sortie(p_mouvement_id, p_quantite,
    CASE WHEN v_role <> 'admin' THEN COALESCE(public.get_my_site(), 'clmtp_sable') END, public.wms_limite_retour(v_role)));
END $$;

-- Sur la tablette, chacun ne rend que ses propres sorties, magasinier et administrateur compris.
CREATE OR REPLACE FUNCTION public.tablette_rendre_piece(p_jeton text, p_mouvement_id bigint, p_quantite numeric, p_cle uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record; v_resultat jsonb;
BEGIN
  SELECT * INTO v FROM public.wms_debuter_tablette(p_jeton, 'tablette_rendre_piece', p_cle, jsonb_build_array(p_mouvement_id, trim_scale(p_quantite)));
  IF v.deja IS NOT NULL THEN RETURN v.deja; END IF;
  v_resultat := public.wms_rendre_sortie(p_mouvement_id, p_quantite, v.site, (v.personne).id);
  RETURN public.wms_conclure_tablette(v.tablette, v.personne, v.site, 'tablette_rendre_piece', p_cle,
    jsonb_build_object('mouvements', jsonb_build_array(v_resultat #> '{mouvement,id}'), 'sortie', p_mouvement_id), v_resultat);
END $$;

-- ── 4. Lecture ───────────────────────────────────────────────────────────────
-- [{mouvement_id, date, article_id, article_nom, quantite_sortie, quantite_rendable, destination, nom}], la plus récente d'abord.
CREATE OR REPLACE FUNCTION public.wms_sorties_rendables(p_site text, p_personne_id bigint)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('mouvement_id', x.id, 'date', x.created_at, 'article_id', x.article_id, 'article_nom', x.article_name,
           'quantite_sortie', trim_scale(x.quantite), 'quantite_rendable', trim_scale(x.quantite - x.rendu),
           'destination', COALESCE(x.destination_libelle, NULLIF(btrim(x.reference), '')), 'nom', x.auteur) ORDER BY x.created_at DESC, x.id DESC), '[]'::jsonb)
    FROM (SELECT m.*, r.rendu FROM public.mouvements m
            CROSS JOIN LATERAL (SELECT COALESCE(sum(d.quantite), 0) AS rendu FROM public.mouvements d WHERE d.retour_de = m.id) r
           WHERE m.type = 'sortie' AND COALESCE(m.site_id, 'clmtp_sable') = p_site AND m.quantite > r.rendu
             AND (p_personne_id IS NULL OR m.created_at >= now() - public.wms_delai_retour())
             AND public.wms_sortie_de(m, p_personne_id)
             AND NOT EXISTS (SELECT 1 FROM public.ordres_reparation o WHERE o.id = public.wms_ordre_de_sortie(m) AND o.statut IN ('termine', 'annule'))
           ORDER BY m.created_at DESC, m.id DESC LIMIT 100) x
$$;
CREATE OR REPLACE FUNCTION public.lister_sorties_rendables(p_site text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN public.wms_sorties_rendables(p_site, public.wms_limite_retour(public.wms_verifier_acces(p_site)));
END $$;
-- Ne prolonge pas la session.
CREATE OR REPLACE FUNCTION public.tablette_lister_sorties_rendables(p_jeton text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.wms_lire_session(p_jeton);
  RETURN public.wms_sorties_rendables(v.site, v.personne_id);
END $$;

-- ── 5. Suppression d'un mouvement ────────────────────────────────────────────
-- Un retour supprimé rendrait la sortie rendable une seconde fois ; une sortie supprimée laisserait un retour sans origine.
CREATE OR REPLACE FUNCTION public.wms_garder_retour() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.retour_de IS NOT NULL OR EXISTS (SELECT 1 FROM public.mouvements r WHERE r.retour_de = OLD.id) THEN
    RAISE EXCEPTION '%', CASE WHEN OLD.retour_de IS NOT NULL THEN 'Ce mouvement est un retour de pièce : il ne se supprime pas. Refaites une sortie si la pièce est reprise'
                              ELSE 'Cette sortie a été rendue, en partie ou en entier : elle ne se supprime plus' END
      USING ERRCODE = 'WMS14', HINT = 'MOUVEMENT_RENDU';
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS trg_mouvements_garder_retour ON public.mouvements;
CREATE TRIGGER trg_mouvements_garder_retour BEFORE DELETE ON public.mouvements
  FOR EACH ROW EXECUTE FUNCTION public.wms_garder_retour();

-- ── 6. Statistiques ──────────────────────────────────────────────────────────
-- Mêmes calculs qu'en 20261226120000, moins ce qui est rendu. Le retour se déduit de SA sortie, à la date de la sortie :
-- un mois ne devient jamais négatif. Une sortie toute rendue n'est plus comptée. Refaites seulement si déjà installées.
DO $stats$
BEGIN
  IF to_regprocedure('public.stats_top_produits(integer,text,integer)') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.stats_top_produits(p_days integer DEFAULT 90, p_site text DEFAULT NULL, p_limit integer DEFAULT 20)
    RETURNS TABLE(article_id text, article_name text, total_qte numeric, total_cout numeric, nb_sorties bigint)
    LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $f$
    BEGIN
      IF NOT is_admin() THEN RAISE EXCEPTION 'Accès réservé aux administrateurs'; END IF;
      RETURN QUERY
      SELECT m.article_id, max(m.article_name), sum(m.quantite - COALESCE(r.q, 0))::numeric, COALESCE(sum(m.cout_fifo - COALESCE(r.c, 0)), 0), count(*)::bigint
        FROM mouvements m LEFT JOIN (SELECT d.retour_de, sum(d.quantite) AS q, sum(d.cout_fifo) AS c FROM mouvements d WHERE d.retour_de IS NOT NULL GROUP BY 1) r ON r.retour_de = m.id
       WHERE m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND m.quantite > COALESCE(r.q, 0)
         AND (p_days IS NULL OR m.created_at >= now() - make_interval(days => p_days))
         AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site)
       GROUP BY m.article_id ORDER BY 3 DESC LIMIT p_limit;
    END $f$;
  END IF;

  IF to_regprocedure('public.stats_top_consommateurs(integer,text,text,integer)') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.stats_top_consommateurs(p_days integer DEFAULT 90, p_site text DEFAULT NULL, p_dim text DEFAULT 'machine', p_limit integer DEFAULT 15)
    RETURNS TABLE(label text, total_qte numeric, total_cout numeric, nb_or bigint)
    LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $f$
    BEGIN
      IF NOT is_admin() THEN RAISE EXCEPTION 'Accès réservé aux administrateurs'; END IF;
      RETURN QUERY
      SELECT COALESCE(NULLIF(CASE WHEN p_dim = 'technicien' THEN o.technicien ELSE o.machine END, ''), '(non renseigné)'),
             sum(m.quantite - COALESCE(r.q, 0))::numeric, COALESCE(sum(m.cout_fifo - COALESCE(r.c, 0)), 0), count(DISTINCT o.numero)::bigint
        FROM mouvements m JOIN ordres_reparation o ON o.numero = m.reference
             LEFT JOIN (SELECT d.retour_de, sum(d.quantite) AS q, sum(d.cout_fifo) AS c FROM mouvements d WHERE d.retour_de IS NOT NULL GROUP BY 1) r ON r.retour_de = m.id
       WHERE m.type = 'sortie' AND m.reference <> '' AND m.quantite > COALESCE(r.q, 0)
         AND (p_days IS NULL OR m.created_at >= now() - make_interval(days => p_days))
         AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site)
       GROUP BY 1 ORDER BY 3 DESC LIMIT p_limit;
    END $f$;
  END IF;

  IF to_regprocedure('public.stats_sorties_mensuel(integer,text)') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.stats_sorties_mensuel(p_months integer DEFAULT 12, p_site text DEFAULT NULL)
    RETURNS TABLE(mois date, total_qte numeric, total_cout numeric)
    LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $f$
    BEGIN
      IF NOT is_admin() THEN RAISE EXCEPTION 'Accès réservé aux administrateurs'; END IF;
      RETURN QUERY
      WITH months AS (
        SELECT generate_series(date_trunc('month', now()) - make_interval(months => p_months - 1),
                               date_trunc('month', now()), interval '1 month')::date AS mois)
      SELECT mm.mois, COALESCE(sum(m.quantite - COALESCE(r.q, 0)), 0)::numeric, COALESCE(sum(m.cout_fifo - COALESCE(r.c, 0)), 0)
        FROM months mm
        LEFT JOIN mouvements m ON m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND date_trunc('month', m.created_at)::date = mm.mois
         AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site)
        LEFT JOIN (SELECT d.retour_de, sum(d.quantite) AS q, sum(d.cout_fifo) AS c FROM mouvements d WHERE d.retour_de IS NOT NULL GROUP BY 1) r ON r.retour_de = m.id
       GROUP BY mm.mois ORDER BY mm.mois;
    END $f$;
  END IF;

  IF to_regprocedure('public.stats_par_site(integer)') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.stats_par_site(p_days integer DEFAULT 90)
    RETURNS TABLE(site text, total_qte numeric, total_cout numeric, nb_or bigint)
    LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $f$
    BEGIN
      IF NOT is_admin() THEN RAISE EXCEPTION 'Accès réservé aux administrateurs'; END IF;
      RETURN QUERY
      WITH s AS (
        SELECT COALESCE(m.site_id, 'clmtp_sable') AS lieu, sum(m.quantite - COALESCE(r.q, 0)) AS q, sum(m.cout_fifo - COALESCE(r.c, 0)) AS c
          FROM mouvements m LEFT JOIN (SELECT d.retour_de, sum(d.quantite) AS q, sum(d.cout_fifo) AS c FROM mouvements d WHERE d.retour_de IS NOT NULL GROUP BY 1) r ON r.retour_de = m.id
         WHERE m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND (p_days IS NULL OR m.created_at >= now() - make_interval(days => p_days))
         GROUP BY 1),
      o AS (
        SELECT COALESCE(r.site_id, 'clmtp_sable') AS lieu, count(*) AS n
          FROM ordres_reparation r WHERE (p_days IS NULL OR r.created_at >= now() - make_interval(days => p_days))
         GROUP BY 1)
      SELECT COALESCE(s.lieu, o.lieu), COALESCE(s.q, 0)::numeric, COALESCE(s.c, 0), COALESCE(o.n, 0)::bigint
        FROM s FULL OUTER JOIN o ON o.lieu = s.lieu;
    END $f$;
  END IF;

  IF to_regprocedure('public.stats_kpi(text)') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.stats_kpi(p_site text DEFAULT NULL)
    RETURNS TABLE(sorties_mois numeric, cout_mois numeric, nb_or_mois bigint, ref_top_id text, ref_top_name text, ref_top_qte numeric)
    LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $f$
    DECLARE d timestamptz := date_trunc('month', now());
    BEGIN
      IF NOT is_admin() THEN RAISE EXCEPTION 'Accès réservé aux administrateurs'; END IF;
      RETURN QUERY
      WITH net AS (
        SELECT m.article_id, m.article_name, m.quantite - COALESCE(r.q, 0) AS q, m.cout_fifo - COALESCE(r.c, 0) AS c
          FROM mouvements m LEFT JOIN (SELECT x.retour_de, sum(x.quantite) AS q, sum(x.cout_fifo) AS c FROM mouvements x WHERE x.retour_de IS NOT NULL GROUP BY 1) r ON r.retour_de = m.id
         WHERE m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND m.quantite > COALESCE(r.q, 0)
           AND m.created_at >= d AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site))
      SELECT (SELECT COALESCE(sum(n.q), 0)::numeric FROM net n), (SELECT COALESCE(sum(n.c), 0) FROM net n),
             (SELECT count(*)::bigint FROM ordres_reparation r
               WHERE r.created_at >= d AND (p_site IS NULL OR COALESCE(r.site_id, 'clmtp_sable') = p_site)),
             t.article, t.nom, t.qte
        FROM (SELECT n.article_id AS article, max(n.article_name) AS nom, sum(n.q)::numeric AS qte
                FROM net n GROUP BY n.article_id ORDER BY 3 DESC LIMIT 1) t;
    END $f$;
  END IF;
END $stats$;

-- ── 7. Droits ────────────────────────────────────────────────────────────────
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature, p.proname FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('wms_restes_lots', 'wms_part_lots', 'wms_cout_lots', 'wms_mouvement', 'wms_refuser_article_retire', 'wms_delai_retour', 'wms_sortie_de',
                'wms_ordre_de_sortie', 'wms_limite_retour', 'wms_remettre_lots', 'wms_baisser_piece_ordre', 'wms_rendre_sortie', 'wms_sorties_rendables', 'wms_garder_retour',
                'rendre_piece', 'tablette_rendre_piece', 'lister_sorties_rendables', 'tablette_lister_sorties_rendables')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    IF f.proname NOT LIKE 'wms\_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.signature); END IF;
  END LOOP;
END $$;

COMMIT;
