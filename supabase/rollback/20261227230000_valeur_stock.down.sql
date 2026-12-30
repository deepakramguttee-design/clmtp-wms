-- Retour arrière de 20261227230000_valeur_stock.sql. Rejouable. Aucune donnée touchée.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION IF EXISTS public.valeur_stock(text);
COMMIT;
