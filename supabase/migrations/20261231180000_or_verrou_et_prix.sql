-- Verrou des OR termines depuis 24 h, OR avec heures non supprimable, colonnes manquantes des prix fournisseurs.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ── Prix fournisseurs : l'app ecrit ces colonnes, la base ne les avait pas, donc rien ne s'enregistrait ─
DO $colonnes$
BEGIN
  -- Tables absentes de la base de test.
  IF to_regclass('public.prix_fournisseurs') IS NOT NULL THEN
    ALTER TABLE public.prix_fournisseurs
      ADD COLUMN IF NOT EXISTS article_name text, ADD COLUMN IF NOT EXISTS prix_ht numeric,
      ADD COLUMN IF NOT EXISTS devise text DEFAULT 'EUR', ADD COLUMN IF NOT EXISTS delai_livraison integer DEFAULT 0,
      ADD COLUMN IF NOT EXISTS quantite_min numeric DEFAULT 1, ADD COLUMN IF NOT EXISTS notes text DEFAULT '',
      ADD COLUMN IF NOT EXISTS actif boolean DEFAULT true;
  END IF;
  IF to_regclass('public.historique_prix') IS NOT NULL THEN
    ALTER TABLE public.historique_prix
      ADD COLUMN IF NOT EXISTS article_name text, ADD COLUMN IF NOT EXISTS ancien_prix numeric,
      ADD COLUMN IF NOT EXISTS nouveau_prix numeric, ADD COLUMN IF NOT EXISTS motif text DEFAULT '';
  END IF;
END $colonnes$;

-- ── Verrou : 24 h apres « Terminé », techniciens et magasiniers ne changent plus rien ─
-- « lecteur » est le role du compte de la tablette d'atelier. Les heures d'un OR clos sont deja refusees (wms_exiger_ordre_ouvert).
-- Anciens OR sans date de cloture : leur date de creation compte.
CREATE OR REPLACE FUNCTION public.wms_refuser_or_verrouille(p_ordre public.ordres_reparation) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF p_ordre.statut = 'termine' AND public.get_my_role() IN ('technicien', 'magasinier', 'magasinier_preparateur', 'lecteur')
     AND COALESCE(p_ordre.date_cloture, p_ordre.created_at) <= now() - interval '24 hours' THEN
    RAISE EXCEPTION 'L''ordre % est terminé depuis plus de 24 heures : demandez à un responsable ou à un administrateur', p_ordre.numero
      USING ERRCODE = 'WMS15', HINT = 'ORDRE_VERROUILLE';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.wms_verrou_ordre() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.wms_refuser_or_verrouille(OLD);
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM public.or_temps_passe t WHERE t.or_id = OLD.id::text AND (t.duree_heures > 0 OR t.statut = 'en_cours')) THEN
      RAISE EXCEPTION 'L''ordre % a des heures enregistrées : il ne se supprime pas. Retirez d''abord ses heures, ou annulez l''ordre', OLD.numero
        USING ERRCODE = 'WMS16', HINT = 'ORDRE_AVEC_HEURES';
    END IF;
    DELETE FROM public.or_temps_passe t WHERE t.or_id = OLD.id::text;   -- chronos a 0 h
    RETURN OLD;
  END IF;
  -- L'heure de cloture vient du serveur : le poste ne peut pas la repousser.
  IF NEW.statut = 'termine' AND public.get_my_role() IN ('technicien', 'magasinier', 'magasinier_preparateur', 'lecteur') THEN
    NEW.date_cloture := CASE WHEN OLD.statut = 'termine' THEN OLD.date_cloture ELSE now() END;
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.wms_refuser_or_verrouille(public.ordres_reparation), public.wms_verrou_ordre() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_ordres_reparation_verrou ON public.ordres_reparation;
CREATE TRIGGER trg_ordres_reparation_verrou BEFORE UPDATE OR DELETE ON public.ordres_reparation
  FOR EACH ROW EXECUTE FUNCTION public.wms_verrou_ordre();

COMMIT;
