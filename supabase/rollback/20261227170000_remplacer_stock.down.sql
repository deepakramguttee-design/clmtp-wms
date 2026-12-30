-- ════════════════════════════════════════════════════════════════════════════
-- Retour arrière de 20261227170000_remplacer_stock.sql. Rejouable.
-- SUPPRIME les fonctions de remplacement et de restauration. CONSERVE la table sauvegardes_stock et ses
-- droits (l'application ne peut toujours pas y écrire ; le déclencheur, lui, est retiré) : c'est l'unique copie de l'état d'avant chaque remplacement, elle
-- ne se supprime pas par un script de retour arrière. Pour la détruire volontairement :
--   DROP TABLE public.sauvegardes_stock;
-- Les catalogues, stocks, mouvements INVENTAIRE et lots écrits par un remplacement restent en place.
-- À lancer AVANT le retour arrière de 20261226120000_fiabilite_stock.sql (les fonctions utilisent ses objets).
-- ════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$ BEGIN
  IF to_regclass('public.sauvegardes_stock') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_sauvegardes_stock_ligne ON public.sauvegardes_stock;
    DROP TRIGGER IF EXISTS trg_sauvegardes_stock_vidage ON public.sauvegardes_stock;
  END IF;
END $$;

-- Alerte « BL déjà reçu » : version de 20261226120000, si celle-ci est encore en place. Les colonnes lots_achat.num_bl et date_inconnue sont conservées.
DO $retour$ BEGIN
  IF to_regprocedure('public.chercher_doublons_bl(text,text,jsonb)') IS NOT NULL THEN
    EXECUTE $def$CREATE OR REPLACE FUNCTION public.chercher_doublons_bl(p_site text, p_num_bl text, p_articles jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_max_articles CONSTANT integer := 500;
  c_max_rendus CONSTANT integer := 20;
  v_num_bl text; v_resultat jsonb;
BEGIN
  PERFORM public.wms_verifier_acces(p_site);
  v_num_bl := public.wms_cle_texte(public.wms_num_bl(p_num_bl));
  IF v_num_bl = '' THEN
    RAISE EXCEPTION 'N° de BL obligatoire pour chercher un doublon' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF p_articles IS NULL OR jsonb_typeof(p_articles) <> 'array' OR jsonb_array_length(p_articles) NOT BETWEEN 1 AND c_max_articles THEN
    RAISE EXCEPTION 'p_articles doit être un tableau JSON de 1 à % articles', c_max_articles USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_articles) e(a)
              WHERE jsonb_typeof(e.a) <> 'object' OR jsonb_typeof(e.a -> 'article_id') IS DISTINCT FROM 'string') THEN
    RAISE EXCEPTION 'Chaque article doit être un objet avec article_id en texte' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;

  WITH demandes AS (
    SELECT DISTINCT e.a ->> 'article_id' AS article_id, public.wms_cle_texte(e.a ->> 'fournisseur') AS fournisseur
      FROM jsonb_array_elements(p_articles) e(a)
  ), trouves AS (
    -- Un article demande avec et sans fournisseur : une seule ligne, « inconnu » seulement si aucun ne concorde.
    SELECT m.id, m.created_at, m.article_id, m.article_name, m.quantite, m.num_bl, m.fournisseur, m.auteur,
           NOT bool_or(d.fournisseur <> '' AND d.fournisseur = public.wms_cle_texte(m.fournisseur)) AS fournisseur_inconnu
      FROM public.mouvements m JOIN demandes d ON d.article_id = m.article_id
     WHERE m.type = 'entree' AND m.num_bl IS NOT NULL AND COALESCE(m.site_id, 'clmtp_sable') = p_site
       AND public.wms_cle_texte(m.num_bl) = v_num_bl
       AND (d.fournisseur = '' OR public.wms_cle_texte(m.fournisseur) IN ('', d.fournisseur))
     GROUP BY m.id
  )
  SELECT jsonb_build_object(
           'total', (SELECT count(*) FROM trouves),
           'doublons', COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC, r.id DESC)
                                   FROM (SELECT * FROM trouves ORDER BY created_at DESC, id DESC LIMIT c_max_rendus) r), '[]'::jsonb))
    INTO v_resultat;
  RETURN v_resultat;
END $$$def$;
  END IF;
END $retour$;

-- Prix d'un lot de nouveau obligatoire, sauf s'il reste des prix inconnus : aucun prix n'est inventé.
DROP TRIGGER IF EXISTS trg_lots_achat_prix ON public.lots_achat;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.lots_achat WHERE prix_unitaire IS NULL) THEN
    RAISE WARNING 'lots_achat.prix_unitaire reste facultatif : des lots ont un prix inconnu. Saisissez ces prix puis relancez ce script.';
  ELSE
    ALTER TABLE public.lots_achat ALTER COLUMN prix_unitaire SET NOT NULL;
  END IF;
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('catalogue_en_base', 'apercu_remplacement_stock', 'remplacer_stock', 'lister_sauvegardes_stock', 'apercu_restauration_stock',
                                'restaurer_stock', 'wms_remplacer', 'wms_lignes_sauvegarde', 'wms_verrouiller_remplacement',
                                'wms_remplacement_apercu', 'wms_remplacement_empreinte', 'wms_plan_remplacement',
                                'wms_depart_normaliser', 'wms_remplacement_normaliser', 'wms_nombre_sur', 'wms_proteger_sauvegarde',
                                'wms_garder_prix_lot', 'wms_lots_controler', 'wms_lots_apercu')
  LOOP
    EXECUTE format('DROP FUNCTION %s', f.signature);
  END LOOP;
END $$;

COMMIT;
