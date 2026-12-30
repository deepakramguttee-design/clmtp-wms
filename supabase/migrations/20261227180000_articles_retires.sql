-- ════════════════════════════════════════════════════════════════════════════
-- Article retiré d'un site (catalogues.actif = false) : refusé par la base pour une nouvelle sortie, une réception
-- ou un ajout de pièce sur un OR, tablette comprise. ERREUR : WMS11 ARTICLE_RETIRE.
-- S'applique APRÈS 20261226120000_fiabilite_stock.sql. Rejouable. Si celle-ci est rejouée seule, rejouer aussi ce
-- fichier : elle remet wms_mouvement d'origine, sans contrôle.
-- Retour arrière : supabase/rollback/20261227180000_articles_retires.down.sql
--
-- ACCEPTÉ COMME AVANT : article absent de catalogues (clmtp_sable), actif NULL, retiré sur un autre site seulement.
-- PERMIS SUR UN ARTICLE RETIRÉ : lire l'historique, supprimer un mouvement (admin), corriger_stock, retirer la pièce
-- d'un OR, clôturer l'OR, et RENDRE une pièce = entrée sans n° de BL dont la référence (n° d'OR) est celle de sorties
-- de cet article, dans la limite de ce qui est sorti sous cette référence et pas encore rendu.
-- CLÉ DÉJÀ ENREGISTRÉE : les fonctions rendent l'ancien résultat avant d'arriver à ces contrôles.
--
-- POURQUOI PAS UN DÉCLENCHEUR SUR mouvements : un article retiré est à 0, la sortie échouerait avant, avec
-- STOCK_INSUFFISANT. wms_mouvement (passage obligé de toute entrée ou sortie) est donc renommée wms_mouvement_interne,
-- sans être recopiée, et une enveloppe de même signature fait le contrôle d'abord.
-- ════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
  c_args CONSTANT text := '(text,text,text,text,numeric,numeric,text,text,text,text,numeric,boolean,boolean,text)';
  v_mouvement regprocedure := to_regprocedure('public.wms_mouvement' || c_args);
BEGIN
  IF v_mouvement IS NULL THEN
    RAISE EXCEPTION 'Migration refusée : appliquez d''abord 20261226120000_fiabilite_stock.sql' USING ERRCODE = 'WMS09';
  END IF;
  -- Déjà l'enveloppe (rejeu de ce seul fichier) : ne pas l'envelopper elle-même.
  IF (SELECT p.prosrc NOT LIKE '%wms_mouvement_interne%' FROM pg_proc p WHERE p.oid = v_mouvement) THEN
    EXECUTE 'DROP FUNCTION IF EXISTS public.wms_mouvement_interne' || c_args;
    EXECUTE 'ALTER FUNCTION public.wms_mouvement' || c_args || ' RENAME TO wms_mouvement_interne';
  END IF;
END $$;

-- Le verrou de la ligne de stock vient d'abord (même ordre que wms_mouvement : stock avant lots) : il fait attendre la
-- fin d'un remplacement en cours, et l'instruction suivante lit l'état qu'il a laissé. Il met aussi en file deux retours.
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

-- p_reference_serveur = correction d'inventaire (corriger_stock) : permise.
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

-- OR : refuse une occurrence DE PLUS d'un article retiré. Une pièce déjà inscrite reste, se retire, et n'empêche rien.
CREATE OR REPLACE FUNCTION public.wms_refuser_pieces_retirees() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_avant jsonb := '[]'; v_article text;
BEGIN
  IF jsonb_typeof(NEW.pieces) IS DISTINCT FROM 'array' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.pieces = OLD.pieces THEN RETURN NEW; END IF;
    IF jsonb_typeof(OLD.pieces) = 'array' THEN v_avant := OLD.pieces; END IF;
  END IF;
  SELECT n.id INTO v_article
    FROM (SELECT e.p ->> 'id' AS id, count(*) AS nb FROM jsonb_array_elements(NEW.pieces) e(p) WHERE jsonb_typeof(e.p) = 'object' GROUP BY 1) n
    JOIN public.catalogues c ON c.site_id = COALESCE(NEW.site_id, 'clmtp_sable') AND c.article_id = n.id AND c.actif IS FALSE
   WHERE n.nb > (SELECT count(*) FROM jsonb_array_elements(v_avant) a(p) WHERE jsonb_typeof(a.p) = 'object' AND a.p ->> 'id' = n.id)
   ORDER BY n.id LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'L''article % a été retiré du stock de ce site : il ne s''ajoute plus à un ordre de réparation', left(v_article, 60)
      USING ERRCODE = 'WMS11', HINT = 'ARTICLE_RETIRE',
            DETAIL = jsonb_build_object('article_id', v_article, 'site_id', COALESCE(NEW.site_id, 'clmtp_sable'))::text;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_ordres_reparation_retires ON public.ordres_reparation;
CREATE TRIGGER trg_ordres_reparation_retires BEFORE INSERT OR UPDATE OF pieces ON public.ordres_reparation
  FOR EACH ROW EXECUTE FUNCTION public.wms_refuser_pieces_retirees();

-- Fonctions internes : aucun droit d'exécution pour un client.
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('wms_mouvement', 'wms_mouvement_interne', 'wms_refuser_article_retire', 'wms_refuser_pieces_retirees')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
  END LOOP;
END $$;

COMMIT;
