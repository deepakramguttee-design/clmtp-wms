-- Retour arriere : retire les verrous. Les colonnes de prix restent, pour ne pas perdre les prix saisis.
BEGIN;
DROP TRIGGER IF EXISTS trg_ordres_reparation_verrou ON public.ordres_reparation;
DROP FUNCTION IF EXISTS public.wms_verrou_ordre();
DROP FUNCTION IF EXISTS public.wms_refuser_or_verrouille(public.ordres_reparation);
COMMIT;
