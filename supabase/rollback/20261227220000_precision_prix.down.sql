-- Retour arrière de 20261227220000_precision_prix.sql. Rejouable.
-- Les colonnes reprennent leur type d'avant SEULEMENT si aucune valeur n'y perd rien. Sinon : refus, avec le nombre de valeurs
-- par colonne, et rien n'est modifié. Les colonnes larges marchent avec l'ancien code et avec les retours arrière suivants :
-- en cas de refus, garder cette migration et continuer est sans danger.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE v record; v_nb bigint; v_refus text[] := '{}'; v_actions text[] := '{}';
BEGIN
  FOR v IN
    SELECT a.attrelid::regclass AS nom_table, a.attname AS nom, q.type, q.maximum, q.decimales
      FROM (VALUES (1, 'catalogues', 'prix_ht', 'numeric(10,2)', 100000000, 2), (2, 'lots_achat', 'prix_unitaire', 'numeric(10,4)', 1000000, 4),
                   (3, 'mouvements', 'prix_unitaire', 'numeric(10,4)', 1000000, 4), (4, 'mouvements', 'cout_fifo', 'numeric(10,4)', 1000000, 4),
                   (5, 'prix_fournisseurs', 'prix', 'numeric(10,2)', 100000000, 2), (6, 'historique_prix', 'prix', 'numeric(10,2)', 100000000, 2))
           q(rang, nom_table, colonne, type, maximum, decimales)
      JOIN pg_attribute a ON a.attrelid = to_regclass('public.' || q.nom_table) AND a.attname = q.colonne AND NOT a.attisdropped
     WHERE format_type(a.atttypid, a.atttypmod) <> q.type
     ORDER BY q.rang
  LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE %I <> round(%I, %s) OR abs(%I) >= %s', v.nom_table, v.nom, v.nom, v.decimales, v.nom, v.maximum) INTO v_nb;
    IF v_nb > 0 THEN v_refus := v_refus || format('%s.%s : %s valeur(s)', v.nom_table, v.nom, v_nb); END IF;
    v_actions := v_actions || format('ALTER TABLE %s ALTER COLUMN %I TYPE %s', v.nom_table, v.nom, v.type);
  END LOOP;
  IF cardinality(v_refus) > 0 THEN
    RAISE EXCEPTION 'Retour arrière refusé, des prix seraient arrondis ou trop grands (%). Rien n''est modifié.', array_to_string(v_refus, ' ; ')
      USING ERRCODE = 'WMS09', HINT = 'Les colonnes larges marchent avec l''ancien code : gardez cette migration.';
  END IF;
  FOR v IN SELECT unnest(v_actions) AS action LOOP EXECUTE v.action; END LOOP;
END $$;

DO $$
DECLARE v_def text;
BEGIN
  IF to_regprocedure('public.wms_remplacement_normaliser(jsonb)') IS NULL THEN RETURN; END IF;
  v_def := pg_get_functiondef('public.wms_remplacement_normaliser(jsonb)'::regprocedure);
  IF position('public.wms_prix_fichier(' IN v_def) = 0 THEN RETURN; END IF;
  EXECUTE replace(replace(v_def, 'public.wms_prix_fichier(e.l ->> ''prix'')', 'trim_scale(public.wms_nombre_sur(e.l ->> ''prix''))'),
                  'public.wms_prix_fichier(z.lot ->> ''prix'')', 'trim_scale(public.wms_nombre_sur(z.lot ->> ''prix''))');
END $$;
DROP FUNCTION IF EXISTS public.wms_prix_fichier(text);

COMMIT;
