-- Retour arrière de 20261227200000_rendre_piece.sql. Rejouable. À lancer AVANT celui de 20261227190000.
-- Les colonnes retour_de, lots_pris et auteur_id de mouvements RESTENT : les retours déjà faits gardent leur sortie d'origine.
-- Les statistiques ne déduisent plus les retours, et une sortie rendue redevient supprimable.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DROP TRIGGER IF EXISTS trg_mouvements_garder_retour ON public.mouvements;
DROP FUNCTION IF EXISTS public.wms_garder_retour();
DROP FUNCTION IF EXISTS public.rendre_piece(bigint, numeric, uuid);
DROP FUNCTION IF EXISTS public.tablette_rendre_piece(text, bigint, numeric, uuid);
DROP FUNCTION IF EXISTS public.lister_sorties_rendables(text);
DROP FUNCTION IF EXISTS public.tablette_lister_sorties_rendables(text);
DROP FUNCTION IF EXISTS public.wms_rendre_sortie(bigint, numeric, text, bigint);
DROP FUNCTION IF EXISTS public.wms_sorties_rendables(text, bigint);
DROP FUNCTION IF EXISTS public.wms_baisser_piece_ordre(bigint, public.mouvements, numeric, numeric);
DROP FUNCTION IF EXISTS public.wms_remettre_lots(public.mouvements, jsonb);
DROP FUNCTION IF EXISTS public.wms_limite_retour(text);
DROP FUNCTION IF EXISTS public.wms_ordre_de_sortie(public.mouvements);
DROP FUNCTION IF EXISTS public.wms_sortie_de(public.mouvements, bigint);
DROP FUNCTION IF EXISTS public.wms_delai_retour();

-- Versions d'origine, reprises à l'identique de 20261227180000 et de 20261226120000. Droits inchangés.
DO $retires$
BEGIN
  -- Rien à remettre si 20261227180000 a déjà été annulée.
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'wms_mouvement_interne') THEN RETURN; END IF;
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
       SELECT COALESCE(sum(CASE m.type WHEN 'sortie' THEN m.quantite ELSE -m.quantite END), 0) FROM public.mouvements m
        WHERE m.article_id = p_article_id AND COALESCE(m.site_id, 'clmtp_sable') = p_site AND btrim(m.reference) = v_reference) THEN
    RETURN;   -- retour d'une pièce sortie
  END IF;
  RAISE EXCEPTION 'L''article % a été retiré du stock de ce site : ni sortie, ni réception', left(p_article_id, 60)
    USING ERRCODE = 'WMS11', HINT = 'ARTICLE_RETIRE',
          DETAIL = jsonb_build_object('article_id', p_article_id, 'site_id', p_site)::text;
END $$;

CREATE OR REPLACE FUNCTION public.wms_mouvement(
  p_site text, p_article_id text, p_article_name text, p_type text, p_quantite numeric,
  p_stock_initial numeric, p_motif text, p_reference text, p_num_bdc text, p_fournisseur text,
  p_prix_unitaire numeric, p_consommer_fifo boolean, p_reference_serveur boolean DEFAULT false,
  p_num_bl text DEFAULT NULL)
RETURNS public.mouvements LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT COALESCE(p_reference_serveur, false) THEN
    PERFORM public.wms_refuser_article_retire(p_site, p_article_id, p_type, p_quantite, p_reference, p_num_bl);
  END IF;
  RETURN public.wms_mouvement_interne(p_site, p_article_id, p_article_name, p_type, p_quantite, p_stock_initial, p_motif,
                                      p_reference, p_num_bdc, p_fournisseur, p_prix_unitaire, p_consommer_fifo, p_reference_serveur, p_num_bl);
END $$;
END $retires$;
DROP FUNCTION IF EXISTS public.wms_restes_lots(text, text);
DROP FUNCTION IF EXISTS public.wms_part_lots(jsonb, numeric, numeric);
DROP FUNCTION IF EXISTS public.wms_cout_lots(jsonb);

DO $stats$
BEGIN
  -- 20261226120000 déjà annulée (second passage) : ses statistiques d'origine sont en place.
  IF to_regclass('public.wms_cles_operation') IS NULL THEN RETURN; END IF;
  IF to_regprocedure('public.stats_top_produits(integer,text,integer)') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.stats_top_produits(p_days integer DEFAULT 90, p_site text DEFAULT NULL, p_limit integer DEFAULT 20)
    RETURNS TABLE(article_id text, article_name text, total_qte numeric, total_cout numeric, nb_sorties bigint)
    LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $f$
    BEGIN
      IF NOT is_admin() THEN RAISE EXCEPTION 'Accès réservé aux administrateurs'; END IF;
      RETURN QUERY
      SELECT m.article_id, max(m.article_name), sum(m.quantite)::numeric, COALESCE(sum(m.cout_fifo), 0), count(*)::bigint
        FROM mouvements m
       WHERE m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND (p_days IS NULL OR m.created_at >= now() - make_interval(days => p_days))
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
             sum(m.quantite)::numeric, COALESCE(sum(m.cout_fifo), 0), count(DISTINCT o.numero)::bigint
        FROM mouvements m JOIN ordres_reparation o ON o.numero = m.reference
       WHERE m.type = 'sortie' AND m.reference <> '' AND (p_days IS NULL OR m.created_at >= now() - make_interval(days => p_days))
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
      SELECT mm.mois, COALESCE(sum(m.quantite), 0)::numeric, COALESCE(sum(m.cout_fifo), 0)
        FROM months mm
        LEFT JOIN mouvements m ON m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND date_trunc('month', m.created_at)::date = mm.mois
         AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site)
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
        SELECT COALESCE(m.site_id, 'clmtp_sable') AS lieu, sum(m.quantite) AS q, sum(m.cout_fifo) AS c
          FROM mouvements m WHERE m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND (p_days IS NULL OR m.created_at >= now() - make_interval(days => p_days))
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
      SELECT (SELECT COALESCE(sum(m.quantite), 0)::numeric FROM mouvements m
               WHERE m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND m.created_at >= d AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site)),
             (SELECT COALESCE(sum(m.cout_fifo), 0) FROM mouvements m
               WHERE m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND m.created_at >= d AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site)),
             (SELECT count(*)::bigint FROM ordres_reparation r
               WHERE r.created_at >= d AND (p_site IS NULL OR COALESCE(r.site_id, 'clmtp_sable') = p_site)),
             t.article, t.nom, t.qte
        FROM (SELECT m.article_id AS article, max(m.article_name) AS nom, sum(m.quantite)::numeric AS qte
                FROM mouvements m WHERE m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND m.created_at >= d AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site)
               GROUP BY m.article_id ORDER BY 3 DESC LIMIT 1) t;
    END $f$;
  END IF;
END $stats$;

COMMIT;
