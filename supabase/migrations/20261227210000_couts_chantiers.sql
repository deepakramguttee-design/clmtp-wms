-- ════════════════════════════════════════════════════════════════════════════
-- Stock consommé par chantier, sur TOUS les mouvements du site : l'écran n'en charge que les 500 derniers.
-- S'applique APRÈS 20261227200000_rendre_piece.sql. Rejouable. Aucune donnée touchée.
-- Et statut « annule » accepté pour un chantier : l'écran Chantiers le proposait, la contrainte le refusait.
-- Une sortie vers un chantier annulé reste refusée (CHANTIER_CLOS, 20261227190000).
-- Retour arrière : supabase/rollback/20261227210000_couts_chantiers.down.sql
--
-- couts_chantiers(p_site) → [{chantier_id, nom, quantite, cout, sorties_sans_prix}], chantiers qui ont consommé seulement.
-- RÈGLES (celles de src/destination.js, src/retours.js et src/valeurStock.js) :
--   - sortie avec destination : le chantier par son id ; un nom libre rejoint le chantier de même nom s'il n'y en a qu'un ;
--   - ancienne sortie sans destination : num_bdc = code du chantier (accents, majuscules et blancs en bordure ignorés) ;
--   - nom libre hors de la liste, ou chantier supprimé : chantier_id null, nom = libellé noté à la sortie ;
--   - retours (retour_de) déduits de leur sortie ; une sortie toute rendue ne compte plus ;
--   - coût = cout_fifo, sinon prix_unitaire x quantité. 0 = inconnu : compté dans sorties_sans_prix, pas dans cout.
--     cout est null si aucune sortie du chantier n'a de coût connu.
-- DROITS : SECURITY INVOKER, donc la RLS de mouvements et de chantiers. Un autre site rend une liste vide.
-- ════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regprocedure('public.rendre_piece(bigint,numeric,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Migration refusée : appliquez d''abord 20261227200000_rendre_piece.sql' USING ERRCODE = 'WMS09';
  END IF;
END $$;

ALTER TABLE public.chantiers DROP CONSTRAINT IF EXISTS chantiers_statut_check,
  ADD CONSTRAINT chantiers_statut_check CHECK (statut IN ('en_cours', 'termine', 'suspendu', 'planifie', 'annule'));

CREATE OR REPLACE FUNCTION public.couts_chantiers(p_site text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
  WITH liste AS (
    SELECT c.id, c.nom,
           lower(regexp_replace(normalize(regexp_replace(c.nom, '^\s+|\s+$', '', 'g'), NFD), '[\u0300-\u036f]', '', 'g')) AS cle_nom,
           NULLIF(lower(regexp_replace(normalize(regexp_replace(c.code, '^\s+|\s+$', '', 'g'), NFD), '[\u0300-\u036f]', '', 'g')), '') AS cle_code
      FROM public.chantiers c WHERE COALESCE(c.site_id, 'clmtp_sable') = p_site),
  noms AS (SELECT l.cle_nom, (array_agg(l.id))[1] AS id FROM liste l GROUP BY 1 HAVING count(*) = 1),
  rendus AS (
    SELECT r.retour_de, sum(r.quantite) AS quantite, sum(r.cout_fifo) AS cout FROM public.mouvements r WHERE r.retour_de IS NOT NULL GROUP BY 1),
  sorties AS (
    SELECT m.destination_type, m.destination_chantier_id, regexp_replace(m.destination_libelle, '^\s+|\s+$', '', 'g') AS libelle, m.prix_unitaire,
           m.quantite - COALESCE(r.quantite, 0) AS quantite, m.cout_fifo - COALESCE(r.cout, 0) AS cout,
           lower(regexp_replace(normalize(regexp_replace(CASE WHEN m.destination_type IS NULL THEN m.num_bdc ELSE m.destination_libelle END, '^\s+|\s+$', '', 'g'), NFD), '[\u0300-\u036f]', '', 'g')) AS cle
      FROM public.mouvements m LEFT JOIN rendus r ON r.retour_de = m.id
     WHERE m.type = 'sortie' AND COALESCE(m.site_id, 'clmtp_sable') = p_site AND m.quantite > COALESCE(r.quantite, 0)
       AND (m.destination_type = 'chantier' OR (m.destination_type IS NULL AND m.num_bdc ~ '\S'))),
  attribuees AS (
    SELECT l.id, NULL::text AS cle, NULL::text AS libelle, s.quantite, s.cout, s.prix_unitaire
      FROM sorties s JOIN liste l ON l.cle_code = s.cle WHERE s.destination_type IS NULL
    UNION ALL
    SELECT COALESCE(l.id, n.id), CASE WHEN COALESCE(l.id, n.id) IS NULL THEN s.cle END, s.libelle, s.quantite, s.cout, s.prix_unitaire
      FROM sorties s LEFT JOIN liste l ON l.id = s.destination_chantier_id
           LEFT JOIN noms n ON s.destination_chantier_id IS NULL AND n.cle_nom = s.cle
     WHERE s.destination_type = 'chantier'),
  totaux AS (
    SELECT a.id, COALESCE(max(l.nom), min(a.libelle)) AS nom, sum(a.quantite) AS quantite, round(sum(v.cout), 2) AS cout, count(*) FILTER (WHERE v.cout IS NULL) AS sans_prix
      FROM attribuees a LEFT JOIN liste l ON l.id = a.id
           CROSS JOIN LATERAL (SELECT CASE WHEN a.cout > 0 THEN a.cout WHEN a.prix_unitaire > 0 THEN a.quantite * a.prix_unitaire END AS cout) v
     GROUP BY a.id, a.cle)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('chantier_id', t.id, 'nom', t.nom, 'quantite', trim_scale(t.quantite), 'cout', trim_scale(t.cout),
                                               'sorties_sans_prix', t.sans_prix) ORDER BY t.id IS NULL, t.nom, t.id), '[]'::jsonb) FROM totaux t
$$;
REVOKE ALL ON FUNCTION public.couts_chantiers(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.couts_chantiers(text) TO authenticated;

COMMIT;
