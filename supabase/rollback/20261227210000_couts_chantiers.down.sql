-- Retour arrière de 20261227210000_couts_chantiers.sql. Rejouable. Aucune donnée touchée.
-- Refusé s'il existe un chantier annulé : l'ancienne contrainte ne l'accepte pas, et son statut n'est pas changé à ta place.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
LOCK TABLE public.chantiers IN ACCESS EXCLUSIVE MODE;   -- aucun chantier annulé entre le contrôle et la contrainte
DO $$
DECLARE v_nb bigint; v_noms text;
BEGIN
  SELECT count(*), string_agg(nom, ', ' ORDER BY nom) FILTER (WHERE rang <= 5) INTO v_nb, v_noms
    FROM (SELECT nom, row_number() OVER (ORDER BY nom) AS rang FROM public.chantiers WHERE statut = 'annule') c;
  IF v_nb > 0 THEN
    RAISE EXCEPTION 'Retour arrière refusé : % chantier(s) annulé(s) (%). Rien n''est modifié.', v_nb, v_noms
      USING ERRCODE = 'WMS09', HINT = 'Choisissez un autre statut pour ces chantiers dans l''écran Chantiers, puis relancez.';
  END IF;
END $$;
ALTER TABLE public.chantiers DROP CONSTRAINT IF EXISTS chantiers_statut_check,
  ADD CONSTRAINT chantiers_statut_check CHECK (statut IN ('en_cours', 'termine', 'suspendu', 'planifie'));
DROP FUNCTION IF EXISTS public.couts_chantiers(text);
COMMIT;
