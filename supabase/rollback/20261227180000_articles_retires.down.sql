-- ════════════════════════════════════════════════════════════════════════════
-- Retour arrière de 20261227180000_articles_retires.sql. Rejouable. Aucune donnée touchée.
-- Un article retiré redevient utilisable pour une sortie, une réception ou un OR.
-- À lancer AVANT le retour arrière de 20261226120000_fiabilite_stock.sql.
-- ════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DROP TRIGGER IF EXISTS trg_ordres_reparation_retires ON public.ordres_reparation;
DROP FUNCTION IF EXISTS public.wms_refuser_pieces_retirees();

DO $$
DECLARE
  c_args CONSTANT text := '(text,text,text,text,numeric,numeric,text,text,text,text,numeric,boolean,boolean,text)';
  v_mouvement regprocedure := to_regprocedure('public.wms_mouvement' || c_args);
BEGIN
  IF to_regprocedure('public.wms_mouvement_interne' || c_args) IS NULL THEN RETURN; END IF;
  IF (SELECT p.prosrc LIKE '%wms_mouvement_interne%' FROM pg_proc p WHERE p.oid = v_mouvement) THEN
    EXECUTE 'DROP FUNCTION public.wms_mouvement' || c_args;
    EXECUTE 'ALTER FUNCTION public.wms_mouvement_interne' || c_args || ' RENAME TO wms_mouvement';
  ELSE
    -- wms_mouvement d'origine déjà remise (20261226120000 rejouée) ou supprimée par son propre retour arrière.
    EXECUTE 'DROP FUNCTION public.wms_mouvement_interne' || c_args;
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.wms_refuser_article_retire(text, text, text, numeric, text, text);

COMMIT;
