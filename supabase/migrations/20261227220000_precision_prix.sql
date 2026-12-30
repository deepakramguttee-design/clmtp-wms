-- ═════════════════════════════════════════════════════════════════════════════
-- Prix unitaires à 6 décimales. Avant : catalogue à 2 décimales, lots et mouvements à 4 : une rondelle à 0,006 €
-- devenait 0,01 € et un prix sous 0,005 € devenait 0, sans message ; le même fichier réimporté annonçait des changements.
-- S'applique APRÈS 20261227170000_remplacer_stock.sql. Rejouable.
-- Retour arrière : supabase/rollback/20261227220000_precision_prix.down.sql
--
-- 1. Prix unitaires en numeric(15,6) : tient le plafond de 100 000 000 € des fonctions du serveur. mouvements.cout_fifo est un
--    TOTAL, toujours arrondi au centime par le serveur : 4 décimales gardées, partie entière élargie (elle bloquait à 999 999,9999).
--    Les prix déjà arrondis en base ne se devinent pas : ils se corrigent en réimportant le fichier.
-- 2. Remplacement du stock : un prix calculé par Excel (0,7041666666666667) est arrondi à 6 décimales DÈS LA LECTURE. L'aperçu,
--    l'écriture et la réimportation voient ainsi le même prix. Un prix positif qui tomberait à 0 est refusé.
--
-- VUES : aucune vue en ligne ne lit ces colonnes. Si une vue en dépend un jour, PostgreSQL refuse et rien n'est modifié.
-- VERROU : ACCESS EXCLUSIVE et réécriture de catalogues, lots_achat, mouvements, prix_fournisseurs, historique_prix.
-- ═════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regprocedure('public.wms_remplacement_normaliser(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Migration refusée : appliquez d''abord 20261227170000_remplacer_stock.sql' USING ERRCODE = 'WMS09';
  END IF;
END $$;

-- ── 1. Colonnes ──────────────────────────────────────────────────────────────
DO $$
DECLARE v record; v_nb bigint;
BEGIN
  FOR v IN
    SELECT a.attrelid::regclass AS nom_table, a.attname AS nom, q.type
      FROM (VALUES (1, 'catalogues', 'prix_ht', 'numeric(15,6)'), (2, 'lots_achat', 'prix_unitaire', 'numeric(15,6)'),
                   (3, 'mouvements', 'prix_unitaire', 'numeric(15,6)'), (4, 'mouvements', 'cout_fifo', 'numeric(22,4)'),
                   (5, 'prix_fournisseurs', 'prix', 'numeric(15,6)'), (6, 'historique_prix', 'prix', 'numeric(15,6)')) q(rang, nom_table, colonne, type)
      JOIN pg_attribute a ON a.attrelid = to_regclass('public.' || q.nom_table) AND a.attname = q.colonne AND NOT a.attisdropped
     WHERE format_type(a.atttypid, a.atttypmod) <> q.type
     ORDER BY q.rang
  LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE %I <> %I::%s', v.nom_table, v.nom, v.nom, v.type) INTO v_nb;
    IF v_nb > 0 THEN
      RAISE EXCEPTION '%.% : % valeur(s) ne tiennent pas dans % sans arrondi, rien n''est modifié', v.nom_table, v.nom, v_nb, v.type USING ERRCODE = 'WMS09';
    END IF;
    EXECUTE format('ALTER TABLE %s ALTER COLUMN %I TYPE %s', v.nom_table, v.nom, v.type);
  END LOOP;
END $$;

-- ── 2. Prix lu dans un fichier ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.wms_prix_fichier(p_texte text) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE v_prix numeric := public.wms_nombre_sur(p_texte);
BEGIN
  IF v_prix > 0 AND round(v_prix, 6) = 0 THEN
    RAISE EXCEPTION 'Prix % trop petit : 0,000001 au moins, ou vide si inconnu', left(btrim(p_texte), 40) USING ERRCODE = '22023', HINT = 'LIGNE_INVALIDE';
  END IF;
  RETURN trim_scale(round(v_prix, 6));
END $$;
REVOKE ALL ON FUNCTION public.wms_prix_fichier(text) FROM PUBLIC, anon, authenticated;

-- Deux expressions de wms_remplacement_normaliser changent, le reste de la fonction est gardé tel quel (droits compris).
-- Texte attendu introuvable = version inconnue : tout est annulé.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.wms_remplacement_normaliser(jsonb)'::regprocedure);
  c_article CONSTANT text := 'trim_scale(public.wms_nombre_sur(e.l ->> ''prix''))';
  c_lot CONSTANT text := 'trim_scale(public.wms_nombre_sur(z.lot ->> ''prix''))';
BEGIN
  IF position('public.wms_prix_fichier(' IN v_def) > 0 THEN RETURN; END IF;
  IF array_length(string_to_array(v_def, c_article), 1) <> 2 OR array_length(string_to_array(v_def, c_lot), 1) <> 2 THEN
    RAISE EXCEPTION 'wms_remplacement_normaliser n''est pas la version attendue (20261227170000) : rien n''est modifié' USING ERRCODE = 'WMS09';
  END IF;
  EXECUTE replace(replace(v_def, c_article, 'public.wms_prix_fichier(e.l ->> ''prix'')'), c_lot, 'public.wms_prix_fichier(z.lot ->> ''prix'')');
END $$;

COMMIT;
