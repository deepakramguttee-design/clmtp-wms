-- ════════════════════════════════════════════════════════════════════════════
-- Retour arriere de 20261227120000_codes_atelier.sql. Rejouable. A lancer AVANT le retour arriere de
-- 20261226120000_fiabilite_stock.sql si les deux sont annulees.
-- Les comptes tablette redeviennent de simples comptes lecteur : ils ne peuvent plus rien ecrire.
-- SUPPRIME DEFINITIVEMENT : les codes, la liste des tablettes et les sessions. Apres une nouvelle
-- migration, un admin doit redeclarer les tablettes et redonner un code a chacun.
-- CONSERVE : wms_journal_tablette (qui a fait quoi, depuis quelle tablette : cette trace n'existe nulle part
-- ailleurs), lisible par un admin ; les mouvements, OR et cles d'operation ; l'extension pgcrypto.
-- ════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DROP TRIGGER IF EXISTS trg_utilisateurs_role_tablette ON public.utilisateurs;
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('wms_nom_compte', 'wms_personnes_atelier', 'wms_tablette_appelante', 'wms_duree_session', 'wms_exiger_session', 'wms_fin_session', 'wms_echecs_tablette',
                                'wms_refuser_preference_tx', 'wms_nom_normalise', 'wms_techniciens_tablette', 'wms_exiger_articles', 'debloquer_tablette',
                                'wms_prendre_identite', 'wms_debuter_tablette', 'wms_conclure_tablette', 'wms_exiger_ordre_du_site',
                                'wms_compte_administre', 'wms_garder_role_tablette',
                                'definir_code_atelier', 'debloquer_code_atelier', 'definir_tablette', 'etat_codes_atelier',
                                'lister_personnes_tablette', 'ouvrir_session_tablette', 'prolonger_session_tablette', 'fermer_session_tablette',
                                'etat_tablette', 'tablette_sortir', 'tablette_sortir_piece', 'tablette_creer_ordre', 'tablette_modifier_ordre')
  LOOP
    EXECUTE format('DROP FUNCTION %s', f.signature);
  END LOOP;
END $$;
DROP TABLE IF EXISTS public.wms_sessions_tablette;
DROP TABLE IF EXISTS public.wms_codes_atelier;
DROP TABLE IF EXISTS public.wms_tablettes;

COMMIT;
