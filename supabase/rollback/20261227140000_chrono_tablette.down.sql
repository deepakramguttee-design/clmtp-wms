-- Retour arriere de 20261227140000_chrono_tablette.sql. Rejouable. A lancer AVANT celui de 20261227120000_codes_atelier.sql.
-- CONSERVE : tous les temps passes, avec le nom de la personne (technicien), wms_journal_tablette et wms_journal_heures.
-- SUPPRIME : le lien personne_id. Les chronos encore en marche ne s'arretent plus que depuis le telephone ou le PC.
-- REFUSE tant que plusieurs chronos tournent sur un meme OR : la regle d'origine n'en admet qu'un, et choisir lequel
-- arreter est une decision humaine.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

LOCK TABLE public.or_temps_passe IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE v_ordres text;
BEGIN
  SELECT string_agg(COALESCE(o.numero, d.or_id), ', ' ORDER BY d.or_id) INTO v_ordres
    FROM (SELECT t.or_id FROM public.or_temps_passe t WHERE t.statut = 'en_cours' GROUP BY t.or_id HAVING count(*) > 1) d
    LEFT JOIN public.ordres_reparation o ON o.id::text = d.or_id;
  IF v_ordres IS NOT NULL THEN
    RAISE EXCEPTION 'Retour arrière refusé : plusieurs chronomètres en marche sur %', v_ordres USING ERRCODE = 'WMS09',
      HINT = 'Arrêtez-les pour n''en garder qu''un par OR, puis relancez.';
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_or_temps_passe_chrono ON public.or_temps_passe;
DROP TRIGGER IF EXISTS trg_ordres_reparation_chronos ON public.ordres_reparation;
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature, p.proname FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('wms_garder_chrono', 'wms_minutes_ouvrees', 'wms_heures_ouvrees', 'wms_chrono_json', 'wms_lire_session', 'wms_exiger_ordre_ouvert',
                                'wms_lancer_chrono', 'wms_stopper_chrono', 'wms_site_ordre_visible', 'wms_chrono_arretable',
                                'lister_personnes', 'demarrer_chrono', 'arreter_chrono', 'chronos_ordre',
                                'wms_jour_temps', 'wms_refuser_jour_ancien', 'wms_verifier_total_jour', 'wms_saisir_ligne', 'wms_corriger_ligne',
                                'wms_heures_modifiables', 'saisir_heures', 'corriger_heures', 'supprimer_heures',
                                'wms_duree_saisie', 'wms_arreter_chronos_ordre', 'tablette_demarrer_chrono', 'tablette_arreter_chrono',
                                'tablette_chronos_en_cours', 'tablette_chronos_ordre', 'tablette_mes_heures', 'tablette_saisir_heures', 'tablette_corriger_heures')
  LOOP
    EXECUTE format('DROP FUNCTION %s', f.signature);
  END LOOP;
END $$;
DROP INDEX IF EXISTS public.or_temps_passe_en_cours_par_personne;
DROP INDEX IF EXISTS public.or_temps_passe_un_seul_en_cours;
ALTER TABLE public.or_temps_passe DROP COLUMN IF EXISTS personne_id;
CREATE UNIQUE INDEX or_temps_passe_un_seul_en_cours ON public.or_temps_passe (or_id) WHERE statut = 'en_cours';

COMMIT;
