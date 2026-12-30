-- ═════════════════════════════════════════════════════════════════════════════
-- Valeur du stock d'un site, en LECTURE SEULE : un technicien n'a pas le droit de lire les lots, il a droit au total.
-- S'applique APRÈS 20261227170000_remplacer_stock.sql. Rejouable. Aucune donnée touchée.
-- Retour arrière : supabase/rollback/20261227230000_valeur_stock.down.sql
--
-- valeur_stock(p_site) → {total, au_catalogue, sans_prix}. Aucun détail de lot. MÊME CALCUL que valoriserStock (src/valeurStock.js) :
--   - articles actifs du catalogue ; stock réel, sinon celui du catalogue ; un stock négatif compte 0 ;
--   - lots ouverts du plus récent au plus ancien (en FIFO les anciens sont partis), jamais plus que le stock ;
--   - reste sans lot, ou lot sans prix : au prix catalogue (article compté dans au_catalogue). Pas de prix catalogue, ou 0 :
--     cette part vaut 0 et l'article est compté dans sans_prix. Un lot à 0 € est un vrai prix.
-- NULL pour clmtp_sable tant que son stock n'a pas été remplacé : ses articles sont dans products.js, la base ne les connaît
-- pas et un total serait faux.
-- enable_nestloop = off, dans cette fonction seulement : juste après un remplacement du stock, les statistiques sont périmées et
-- PostgreSQL relisait tous les articles pour chacun d'eux.
-- DROITS : wms_verifier_acces, comme les autres RPC : compte actif, son site (tous pour l'admin), rôle lecteur refusé.
-- ═════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regprocedure('public.wms_verifier_acces(text,text[],boolean)') IS NULL OR to_regclass('public.sauvegardes_stock') IS NULL THEN
    RAISE EXCEPTION 'Migration refusée : appliquez d''abord 20261227170000_remplacer_stock.sql' USING ERRCODE = 'WMS09';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.valeur_stock(p_site text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET enable_nestloop = off AS $$
BEGIN
  PERFORM public.wms_verifier_acces(p_site);
  IF p_site = 'clmtp_sable' AND NOT EXISTS (SELECT 1 FROM public.sauvegardes_stock s WHERE s.site_id = p_site) THEN RETURN NULL; END IF;
  RETURN (
    WITH articles AS (
      SELECT c.article_id, CASE WHEN c.prix_ht > 0 THEN c.prix_ht END AS prix, GREATEST(COALESCE(s.stock, c.stock, 0), 0) AS stock
        FROM public.catalogues c LEFT JOIN public.stock_overrides s ON s.article_id = c.article_id AND s.site_id = c.site_id
       WHERE c.site_id = p_site AND c.actif IS DISTINCT FROM false),
    ouverts AS (
      SELECT l.article_id, l.prix_unitaire, l.qty_restante,
             sum(l.qty_restante) OVER (PARTITION BY l.article_id ORDER BY l.date_achat DESC NULLS LAST, l.id DESC ROWS UNBOUNDED PRECEDING) - l.qty_restante AS plus_recents
        FROM public.lots_achat l WHERE l.site_id = p_site AND NOT COALESCE(l.clos, false) AND l.qty_restante > 0),
    par_article AS (
      SELECT a.article_id, sum(p.pris) AS couvert, sum(p.pris * o.prix_unitaire) AS valeur
        FROM articles a JOIN ouverts o ON o.article_id = a.article_id
             CROSS JOIN LATERAL (SELECT GREATEST(LEAST(o.qty_restante, a.stock - o.plus_recents), 0) AS pris) p
       WHERE o.prix_unitaire IS NOT NULL GROUP BY a.article_id),
    valeurs AS (
      SELECT a.prix, COALESCE(p.valeur, 0) AS valeur, a.stock - COALESCE(p.couvert, 0) AS hors_lots
        FROM articles a LEFT JOIN par_article p ON p.article_id = a.article_id)
    SELECT jsonb_build_object(
      'total', trim_scale(round(COALESCE(sum(v.valeur + v.hors_lots * COALESCE(v.prix, 0)), 0), 4)),
      'au_catalogue', count(*) FILTER (WHERE v.hors_lots > 0 AND v.prix IS NOT NULL),
      'sans_prix', count(*) FILTER (WHERE v.hors_lots > 0 AND v.prix IS NULL)) FROM valeurs v);
END $$;
REVOKE ALL ON FUNCTION public.valeur_stock(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.valeur_stock(text) TO authenticated;

COMMIT;
