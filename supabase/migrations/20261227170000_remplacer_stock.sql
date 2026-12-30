-- ════════════════════════════════════════════════════════════════════════════
-- « Remplacer le stock » : remplace tout le stock d'UN site par un fichier, avec aperçu, sauvegarde
-- complète et restauration. S'applique APRÈS 20261226120000_fiabilite_stock.sql (qu'elle ne modifie pas).
-- Idempotente et transactionnelle. Retour arrière : supabase/rollback/20261227170000_remplacer_stock.down.sql
--
-- FONCTIONS EXPOSÉES (admin seulement, un seul site ; catalogue_en_base : tout compte qui voit le site) :
--   catalogue_en_base(p_site) -> boolean             un remplacement a eu lieu : l'écran lit la base seule
--   apercu_remplacement_stock(p_site, p_lignes, p_depart) -> jsonb   aucune écriture
--   remplacer_stock(p_site, p_lignes, p_depart, p_empreinte, p_cle, p_motif) -> jsonb
--   lister_sauvegardes_stock(p_site) -> jsonb
--   apercu_restauration_stock(p_sauvegarde_id, p_depart) -> jsonb   aucune écriture
--   restaurer_stock(p_sauvegarde_id, p_depart, p_empreinte, p_cle) -> jsonb
-- ERREURS (en plus de celles de la migration fiabilité) :
--   22023 FICHIER_VIDE | CODE_EN_DOUBLE | LIGNE_INVALIDE | PARAMETRE_INVALIDE | LOT_INVALIDE | LOTS_SOMME (lots <> stock)
--   WMS06 CLE_REUTILISEE   WMS03 SAUVEGARDE_INTROUVABLE
--   WMS08 STOCK_OCCUPE     (verrou non obtenu en 5 s : rien n'est écrit, il suffit de relancer)
--   WMS10 EMPREINTE_PERIMEE (l'état ou la demande ne sont plus ceux de l'aperçu : refaire l'aperçu)
--   42501 SAUVEGARDE_PROTEGEE (modification ou suppression d'une sauvegarde)
--
-- VERROU : les fonctions existantes ne prennent pas de verrou de site (ligne de stock, verrou consultatif par
-- article, lots) et un article sans ligne stock_overrides est créé par la sortie elle-même. Seul un verrou de TABLE
-- exclut donc tous les écrivains : LOCK ... IN EXCLUSIVE MODE sur seuils_stock, stock_overrides, lots_achat puis
-- catalogues (les lectures simples continuent). Cet ordre est celui des écrivains existants (seuils avant stock,
-- stock avant lots) : pas d'interblocage. Le verrou touche TOUS les sites pendant quelques secondes.
-- L'empreinte est recalculée APRÈS le verrou, dans une instruction distincte.
--
-- MOUVEMENTS : un mouvement par article dont la quantité change, référence 'INVENTAIRE' (comme corriger_stock) :
-- les fonctions stats_* l'excluent des sorties. LIMITE : les compteurs écrits dans l'application (accueil, tableau
-- de bord admin, liste des mouvements) comptent encore tout type = 'sortie' (c'est déjà le cas d'une correction).
-- LOTS : jamais supprimés. Ligne avec « lots » : ses lots ouverts sont clos et ceux du fichier créés (voir wms_lots_controler).
-- Ligne sans « lots » : aucun lot créé, le reste des lots ouverts de l'article est ramené au nouveau stock en
-- consommant d'abord les plus anciens (même invariant que corriger_stock : lots ouverts <= stock).
-- ════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$ BEGIN
  IF to_regprocedure('public.wms_verifier_acces(text,text[],boolean)') IS NULL OR to_regclass('public.wms_cles_operation') IS NULL THEN
    RAISE EXCEPTION 'Migration refusée : appliquez d''abord 20261226120000_fiabilite_stock.sql' USING ERRCODE = 'WMS09';
  END IF;
END $$;

-- ── 1. Sauvegardes : écrites par les fonctions seules, jamais modifiées ni supprimées ──
CREATE TABLE IF NOT EXISTS public.sauvegardes_stock (
  id bigserial PRIMARY KEY,
  cree_le timestamptz NOT NULL DEFAULT clock_timestamp(),
  site_id text NOT NULL,
  auteur_id uuid,
  auteur text,
  origine text NOT NULL CHECK (origine IN ('remplacement', 'restauration')),
  cle uuid,
  nb_articles integer NOT NULL,
  stock_total numeric NOT NULL,
  contenu jsonb NOT NULL);   -- {version, articles: [...], seuils: [...], lots: [...]}
CREATE INDEX IF NOT EXISTS sauvegardes_stock_site ON public.sauvegardes_stock (site_id, id DESC);
ALTER TABLE public.sauvegardes_stock ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sauvegardes_stock_select ON public.sauvegardes_stock;
CREATE POLICY sauvegardes_stock_select ON public.sauvegardes_stock FOR SELECT USING ((auth.uid() IS NOT NULL) AND public.is_admin());
REVOKE ALL ON public.sauvegardes_stock FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.sauvegardes_stock_id_seq FROM PUBLIC, anon, authenticated;
-- Colonnes de suivi seulement : le contenu (lourd) ne se lit que par les fonctions.
GRANT SELECT (id, cree_le, site_id, auteur, origine, nb_articles, stock_total) ON public.sauvegardes_stock TO authenticated;
GRANT ALL ON public.sauvegardes_stock TO service_role;

CREATE OR REPLACE FUNCTION public.wms_proteger_sauvegarde() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Une sauvegarde de stock ne se modifie ni ne se supprime' USING ERRCODE = '42501', HINT = 'SAUVEGARDE_PROTEGEE';
END $$;
DROP TRIGGER IF EXISTS trg_sauvegardes_stock_ligne ON public.sauvegardes_stock;
CREATE TRIGGER trg_sauvegardes_stock_ligne BEFORE UPDATE OR DELETE ON public.sauvegardes_stock
  FOR EACH ROW EXECUTE FUNCTION public.wms_proteger_sauvegarde();
DROP TRIGGER IF EXISTS trg_sauvegardes_stock_vidage ON public.sauvegardes_stock;
CREATE TRIGGER trg_sauvegardes_stock_vidage BEFORE TRUNCATE ON public.sauvegardes_stock
  FOR EACH STATEMENT EXECUTE FUNCTION public.wms_proteger_sauvegarde();

-- ── 1 bis. Prix d'un lot inconnu : NULL, jamais 0 ─────────────────────────────
-- Un lot sans prix reste à sa place dans l'ordre de sortie. Une sortie qui l'entame a un coût inconnu (cout_fifo NULL)
-- au lieu d'un coût faux : le total vient de wms_mouvement, où « + NULL » donne NULL. Les statistiques ignorent ces NULL.
-- Seules les fonctions du serveur créent un tel lot ; un poste peut saisir le prix ensuite, pas l'effacer.
ALTER TABLE public.lots_achat ALTER COLUMN prix_unitaire DROP NOT NULL;
-- N° de BL d'un arrivage repris d'un fichier (NULL pour les autres lots, dont le BL est sur le mouvement) : lu par chercher_doublons_bl.
ALTER TABLE public.lots_achat ADD COLUMN IF NOT EXISTS num_bl text;
-- date_achat est obligatoire et fixe l'ordre de sortie : un lot repris sans date reçoit une date TECHNIQUE (celle du premier lot
-- daté de l'article, sinon le jour de l'import). date_inconnue = true : l'écran affiche « date inconnue », jamais date_achat.
ALTER TABLE public.lots_achat ADD COLUMN IF NOT EXISTS date_inconnue boolean NOT NULL DEFAULT false;
CREATE OR REPLACE FUNCTION public.wms_garder_prix_lot() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.prix_unitaire IS NULL AND current_user IN ('authenticated', 'anon') AND (TG_OP = 'INSERT' OR OLD.prix_unitaire IS NOT NULL) THEN
    RAISE EXCEPTION 'Lot d''achat : prix unitaire obligatoire' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_lots_achat_prix ON public.lots_achat;
CREATE TRIGGER trg_lots_achat_prix BEFORE INSERT OR UPDATE ON public.lots_achat
  FOR EACH ROW EXECUTE FUNCTION public.wms_garder_prix_lot();

-- ── 2. Contrôle et forme unique de la demande ────────────────────────────────
-- Nombre lu dans un texte JSON, NaN s'il est illisible (« NaN > 0 » est vrai en Postgres : toujours encadrer).
CREATE OR REPLACE FUNCTION public.wms_nombre_sur(p_texte text) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  RETURN NULLIF(btrim(p_texte), '')::numeric;
EXCEPTION WHEN data_exception THEN
  RETURN 'NaN'::numeric;
END $$;

-- « lots » (facultatif) d'une ligne : [{type, date, num_bl?, fournisseur?, quantite, prix?}]. Absent ou null = lots
-- existants gardés. Fourni (même vide), il remplace les lots ouverts : la somme des quantités doit être le stock.
-- type : 'ouverture' (stock initial, sans BL, un seul par article, date facultative ; il sort en premier), 'arrivage' (avec
-- BL ; un BL absent est accepté et compté dans l'aperçu), 'inventaire' (ajout d'inventaire, sans BL,
-- date facultative : sans date, il sort après l'ouverture et avant tout lot daté, car la pièce était déjà en rayon).
-- Sans type : 'arrivage', ou 'ouverture' si ouverture = true.
-- prix absent, null ou vide = INCONNU (NULL en base) ; un prix 0 écrit dans le fichier est gardé et compté dans l'aperçu.
CREATE OR REPLACE FUNCTION public.wms_lots_controler(p_lignes jsonb) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  c_max CONSTANT integer := 50000;
  c_qte_max CONSTANT numeric := 2147483647;
  c_prix_max CONSTANT numeric := 100000000;
  c_jour_min CONSTANT date := '2000-01-01';
  v_aujourdhui CONSTANT date := (now() AT TIME ZONE 'Europe/Paris')::date;
  v_liste text; v_nb bigint;
BEGIN
  SELECT string_agg(x.code, ', ' ORDER BY x.code) INTO v_liste FROM (
    SELECT btrim(e.l ->> 'id') AS code FROM jsonb_array_elements(p_lignes) e(l)
     WHERE COALESCE(jsonb_typeof(e.l -> 'lots'), 'null') NOT IN ('array', 'null') ORDER BY 1 LIMIT 10) x;
  IF v_liste IS NOT NULL THEN
    RAISE EXCEPTION '% : « lots » doit être une liste', v_liste USING ERRCODE = '22023', HINT = 'LOT_INVALIDE';
  END IF;
  SELECT sum(CASE WHEN jsonb_typeof(e.l -> 'lots') = 'array' THEN jsonb_array_length(e.l -> 'lots') END) INTO v_nb FROM jsonb_array_elements(p_lignes) e(l);
  IF v_nb > c_max THEN
    RAISE EXCEPTION 'Trop de lots (% au maximum)', c_max USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;

  SELECT string_agg(format('%s, lot %s : %s', x.code, x.rang, x.motif), ' ; ' ORDER BY x.code, x.rang) INTO v_liste FROM (
    SELECT y.code, y.rang, y.motif FROM (
      SELECT q.code, q.rang, CASE
               WHEN jsonb_typeof(q.lot) <> 'object' THEN 'objet attendu'
               WHEN COALESCE(jsonb_typeof(q.lot -> 'ouverture'), 'null') NOT IN ('boolean', 'null') THEN 'ouverture doit être vrai ou faux'
               WHEN (q.quantite > 0 AND q.quantite <= c_qte_max AND q.quantite = round(q.quantite, 3)) IS NOT TRUE THEN 'quantité à renseigner, plus grande que 0, 3 décimales au plus'
               WHEN q.prix IS NOT NULL AND NOT (q.prix >= 0 AND q.prix <= c_prix_max) THEN 'prix invalide (vide si inconnu)'
               WHEN COALESCE(q.type NOT IN ('ouverture', 'arrivage', 'inventaire'), true) OR (q.type <> 'ouverture' AND q.lot -> 'ouverture' = 'true'::jsonb)
                 THEN 'type invalide (ouverture, arrivage ou inventaire)'
               WHEN q.jour IS NULL AND q.type = 'arrivage' THEN 'date manquante'
               WHEN q.jour IS NOT NULL AND NOT CASE WHEN q.jour ~ '^\d{4}-\d{2}-\d{2}$' AND pg_input_is_valid(q.jour, 'date')
                                                    THEN q.jour::date BETWEEN c_jour_min AND v_aujourdhui ELSE false END
                 THEN 'date invalide (AAAA-MM-JJ, entre 2000 et aujourd''hui)'
               WHEN q.type = 'ouverture' AND q.bl IS NOT NULL THEN 'un lot d''ouverture n''a pas de n° de BL'
               WHEN q.type = 'inventaire' AND q.bl IS NOT NULL THEN 'un ajout d''inventaire n''a pas de n° de BL'
               WHEN length(q.bl) > 100 THEN 'n° de BL trop long (100 caractères au plus)'
               WHEN length(q.lot ->> 'fournisseur') > 200 THEN 'fournisseur trop long (200 caractères au plus)' END AS motif
        FROM (SELECT btrim(e.l ->> 'id') AS code, z.rang, z.lot, COALESCE(z.lot ->> 'type', CASE WHEN z.lot -> 'ouverture' = 'true'::jsonb THEN 'ouverture' ELSE 'arrivage' END) AS type,
                     public.wms_nombre_sur(z.lot ->> 'quantite') AS quantite, public.wms_nombre_sur(z.lot ->> 'prix') AS prix,
                     NULLIF(btrim(z.lot ->> 'date'), '') AS jour, NULLIF(btrim(z.lot ->> 'num_bl'), '') AS bl
                FROM jsonb_array_elements(p_lignes) e(l)
                CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.l -> 'lots') = 'array' THEN e.l -> 'lots' ELSE '[]'::jsonb END) WITH ORDINALITY z(lot, rang)) q) y
     WHERE y.motif IS NOT NULL ORDER BY y.code, y.rang LIMIT 10) x;
  IF v_liste IS NOT NULL THEN
    RAISE EXCEPTION 'Lot invalide — %', v_liste USING ERRCODE = '22023', HINT = 'LOT_INVALIDE';
  END IF;

  SELECT string_agg(x.code, ', ' ORDER BY x.code) INTO v_liste FROM (
    SELECT btrim(e.l ->> 'id') AS code FROM jsonb_array_elements(p_lignes) e(l)
     WHERE jsonb_typeof(e.l -> 'lots') = 'array' AND jsonb_array_length(jsonb_path_query_array(e.l -> 'lots', '$[*] ? (@.type == "ouverture" || @.ouverture == true)')) > 1
     ORDER BY 1 LIMIT 10) x;
  IF v_liste IS NOT NULL THEN
    RAISE EXCEPTION '% : un seul lot d''ouverture par article', v_liste USING ERRCODE = '22023', HINT = 'LOT_INVALIDE';
  END IF;

  SELECT string_agg(format('%s (lots : %s, stock : %s)', x.code, trim_scale(x.somme), trim_scale(x.stock)), ' ; ' ORDER BY x.code) INTO v_liste FROM (
    SELECT btrim(e.l ->> 'id') AS code, s.somme, public.wms_nombre_sur(e.l ->> 'stock') AS stock
      FROM jsonb_array_elements(p_lignes) e(l)
      CROSS JOIN LATERAL (SELECT COALESCE(sum(public.wms_nombre_sur(z.lot ->> 'quantite')), 0) AS somme
                            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e.l -> 'lots') = 'array' THEN e.l -> 'lots' ELSE '[]'::jsonb END) z(lot)) s
     WHERE jsonb_typeof(e.l -> 'lots') = 'array' AND s.somme IS DISTINCT FROM public.wms_nombre_sur(e.l ->> 'stock')
     ORDER BY 1 LIMIT 10) x;
  IF v_liste IS NOT NULL THEN
    RAISE EXCEPTION 'La somme des lots n''est pas égale au stock : %', v_liste USING ERRCODE = '22023', HINT = 'LOTS_SOMME';
  END IF;
END $$;

-- Lignes du fichier : [{id, nom, sku?, categorie?, fournisseur?, location?, unite?, stock, minimum?, prix?, prix_vide?, actif?, lots?}].
-- prix_vide = true : la colonne prix existe dans le fichier mais la case est vide. L'article devient SANS PRIX (prix_ht NULL,
-- jamais 0) et, s'il est fourni sans « lots », son stock devient un seul lot d'ouverture au prix inconnu : sinon ses anciens
-- lots ramèneraient l'ancien prix dans les sorties. L'ancien prix reste dans la sauvegarde.
-- minimum, prix (sans prix_vide), categorie, fournisseur, location, unite absents, null ou vides = « ne pas toucher » (l'ancienne valeur
-- est gardée ; article nouveau : 'Général', 'pcs', sinon vide). Renvoie le tableau validé,
-- sous forme unique (trié par code sans casse ni espaces de bord, nombres sans zéros inutiles) : c'est lui, et
-- lui seul, qui est empreinté et exécuté. Refuse vide, doublon de code, quantité ou prix invalide.
CREATE OR REPLACE FUNCTION public.wms_remplacement_normaliser(p_lignes jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  c_max CONSTANT integer := 20000;
  c_qte_max CONSTANT numeric := 2147483647;
  c_prix_max CONSTANT numeric := 100000000;
  v_liste text; v_normalise jsonb;
BEGIN
  IF p_lignes IS NULL OR jsonb_typeof(p_lignes) <> 'array' OR jsonb_array_length(p_lignes) = 0 THEN
    RAISE EXCEPTION 'Fichier vide : aucun article à importer' USING ERRCODE = '22023', HINT = 'FICHIER_VIDE';
  END IF;
  IF jsonb_array_length(p_lignes) > c_max THEN
    RAISE EXCEPTION 'Trop d''articles (% au maximum)', c_max USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;

  SELECT string_agg(x.rang::text, ', ' ORDER BY x.rang) INTO v_liste FROM (
    SELECT e.rang FROM jsonb_array_elements(p_lignes) WITH ORDINALITY e(l, rang)
     WHERE jsonb_typeof(e.l) <> 'object'
        OR COALESCE(jsonb_typeof(e.l -> 'id'), 'null') <> 'string' OR (e.l ->> 'id') !~ '\S' OR length(btrim(e.l ->> 'id')) > 200
        OR COALESCE(jsonb_typeof(e.l -> 'nom'), 'null') <> 'string' OR (e.l ->> 'nom') !~ '\S'
        OR COALESCE(jsonb_typeof(e.l -> 'stock'), 'null') NOT IN ('number', 'string')
        OR COALESCE(jsonb_typeof(e.l -> 'minimum'), 'null') NOT IN ('number', 'string', 'null')
        OR COALESCE(jsonb_typeof(e.l -> 'prix'), 'null') NOT IN ('number', 'string', 'null')
        OR COALESCE(jsonb_typeof(e.l -> 'actif'), 'null') NOT IN ('boolean', 'null')
        OR COALESCE(jsonb_typeof(e.l -> 'prix_vide'), 'null') NOT IN ('boolean', 'null')
        OR (e.l -> 'prix_vide' = 'true'::jsonb AND NULLIF(btrim(e.l ->> 'prix'), '') IS NOT NULL)
     ORDER BY e.rang LIMIT 10) x;
  IF v_liste IS NOT NULL THEN
    RAISE EXCEPTION 'Ligne(s) % : code et nom en texte, stock en nombre, minimum et prix en nombre ou vides, prix_vide seulement sans prix', v_liste USING ERRCODE = '22023', HINT = 'LIGNE_INVALIDE';
  END IF;

  SELECT string_agg(format('%s (%s)', x.rang, x.champ), ', ' ORDER BY x.rang) INTO v_liste FROM (
    SELECT e.rang, c.champ
      FROM jsonb_array_elements(p_lignes) WITH ORDINALITY e(l, rang)
      CROSS JOIN LATERAL (VALUES ('stock', public.wms_nombre_sur(e.l ->> 'stock'), false),
                                 ('minimum', public.wms_nombre_sur(e.l ->> 'minimum'), true)) q(champ, v, facultatif)
      CROSS JOIN LATERAL (SELECT q.champ) c(champ)
     WHERE NOT ((q.facultatif AND q.v IS NULL) OR (q.v >= 0 AND q.v <= c_qte_max AND q.v = round(q.v, 3)))
    UNION ALL
    SELECT e.rang, 'prix' FROM jsonb_array_elements(p_lignes) WITH ORDINALITY e(l, rang)
     WHERE NOT (public.wms_nombre_sur(e.l ->> 'prix') IS NULL OR (public.wms_nombre_sur(e.l ->> 'prix') >= 0 AND public.wms_nombre_sur(e.l ->> 'prix') <= c_prix_max))
     ORDER BY 1 LIMIT 10) x;
  IF v_liste IS NOT NULL THEN
    RAISE EXCEPTION 'Ligne(s) % : nombre invalide (négatif, illisible, infini, trop grand, ou plus de 3 décimales pour une quantité)', v_liste
      USING ERRCODE = '22023', HINT = 'LIGNE_INVALIDE';
  END IF;

  SELECT string_agg(format('%s (lignes %s)', x.code, x.rangs), ' ; ' ORDER BY x.code) INTO v_liste FROM (
    SELECT min(btrim(e.l ->> 'id')) AS code, string_agg(e.rang::text, ', ' ORDER BY e.rang) AS rangs
      FROM jsonb_array_elements(p_lignes) WITH ORDINALITY e(l, rang)
     GROUP BY upper(btrim(e.l ->> 'id')) HAVING count(*) > 1 ORDER BY 1 LIMIT 10) x;
  IF v_liste IS NOT NULL THEN
    RAISE EXCEPTION 'Code en double (sans tenir compte des majuscules ni des espaces de bord) : %', v_liste USING ERRCODE = '22023', HINT = 'CODE_EN_DOUBLE';
  END IF;
  PERFORM public.wms_lots_controler(p_lignes);

  SELECT jsonb_agg(jsonb_build_object(
           'id', btrim(e.l ->> 'id'), 'cle', upper(btrim(e.l ->> 'id')), 'nom', btrim(e.l ->> 'nom'),
           'sku', btrim(COALESCE(e.l ->> 'sku', '')), 'categorie', NULLIF(btrim(e.l ->> 'categorie'), ''),
           'fournisseur', NULLIF(btrim(e.l ->> 'fournisseur'), ''), 'location', NULLIF(btrim(e.l ->> 'location'), ''),
           'unite', NULLIF(btrim(e.l ->> 'unite'), ''),
           'stock', trim_scale(public.wms_nombre_sur(e.l ->> 'stock')),
           'minimum', trim_scale(public.wms_nombre_sur(e.l ->> 'minimum')),
           'prix', trim_scale(public.wms_nombre_sur(e.l ->> 'prix')),
           'prix_vide', COALESCE((e.l ->> 'prix_vide')::boolean, false),
           'actif', COALESCE((e.l ->> 'actif')::boolean, true),
           -- Dans l'ordre de sortie : ouverture d'abord (sa date n'est jamais après celle d'un arrivage), puis date, puis ordre du fichier.
           'lots', CASE WHEN jsonb_typeof(e.l -> 'lots') = 'array' THEN (
              SELECT COALESCE(jsonb_agg(jsonb_build_object('type', q.type, 'date', q.jour, 'date_inconnue', q.date_inconnue, 'num_bl', q.bl, 'fournisseur', q.fournisseur,
                                                           'quantite', q.quantite, 'prix', q.prix) ORDER BY q.type = 'ouverture' DESC, q.sans_date DESC, q.jour, q.rang), '[]'::jsonb)
                FROM (SELECT y.type, y.bl, y.fournisseur, y.quantite, y.prix, y.rang,
                             y.jour IS NULL AS sans_date, y.jour IS NULL OR (y.type = 'ouverture' AND y.jour > y.premier) AS date_inconnue,
                             CASE WHEN y.type = 'ouverture' OR y.jour IS NULL THEN LEAST(y.jour, y.premier) ELSE y.jour END AS jour
                        FROM (SELECT z.rang, COALESCE(z.lot ->> 'type', CASE WHEN z.lot -> 'ouverture' = 'true'::jsonb THEN 'ouverture' ELSE 'arrivage' END) AS type, NULLIF(btrim(z.lot ->> 'date'), '')::date AS jour,
                                     COALESCE(public.wms_num_bl(z.lot ->> 'num_bl'), '') AS bl, btrim(COALESCE(z.lot ->> 'fournisseur', '')) AS fournisseur,
                                     trim_scale(public.wms_nombre_sur(z.lot ->> 'quantite')) AS quantite, trim_scale(public.wms_nombre_sur(z.lot ->> 'prix')) AS prix,
                                     min(CASE WHEN COALESCE(z.lot ->> 'type', '') <> 'ouverture' AND z.lot -> 'ouverture' IS DISTINCT FROM 'true'::jsonb THEN NULLIF(btrim(z.lot ->> 'date'), '')::date END) OVER () AS premier
                                FROM jsonb_array_elements(e.l -> 'lots') WITH ORDINALITY z(lot, rang)) y) q)
             WHEN (e.l ->> 'prix_vide')::boolean THEN CASE WHEN public.wms_nombre_sur(e.l ->> 'stock') > 0
               THEN jsonb_build_array(jsonb_build_object('type', 'ouverture', 'date', NULL, 'date_inconnue', true, 'num_bl', '', 'fournisseur', '',
                                                         'quantite', trim_scale(public.wms_nombre_sur(e.l ->> 'stock')), 'prix', NULL))
               ELSE '[]'::jsonb END END)
         ORDER BY upper(btrim(e.l ->> 'id')) COLLATE "C")
    INTO v_normalise FROM jsonb_array_elements(p_lignes) e(l);
  RETURN v_normalise;
END $$;

-- Stock de départ fourni par l'application (catalogue statique de clmtp_sable) : [{id, nom, sku, fournisseur,
-- location, stock, minimum, prix}]. Sert à LIRE l'état avant (aperçu, sauvegarde), JAMAIS à écrire le nouveau stock.
-- Un code présent plusieurs fois (70 dans products.js) : la PREMIÈRE ligne fait foi, une seule ligne par code.
CREATE OR REPLACE FUNCTION public.wms_depart_normaliser(p_depart jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE c_max CONSTANT integer := 50000; v_mauvaises text; v_normalise jsonb;
BEGIN
  IF p_depart IS NULL OR jsonb_typeof(p_depart) = 'null' THEN RETURN '[]'::jsonb; END IF;
  IF jsonb_typeof(p_depart) <> 'array' OR jsonb_array_length(p_depart) > c_max THEN
    RAISE EXCEPTION 'p_depart doit être un tableau d''au plus % lignes', c_max USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  SELECT string_agg(x.rang::text, ', ' ORDER BY x.rang) INTO v_mauvaises FROM (
    SELECT e.rang FROM jsonb_array_elements(p_depart) WITH ORDINALITY e(l, rang)
     WHERE jsonb_typeof(e.l) <> 'object' OR COALESCE(jsonb_typeof(e.l -> 'id'), 'null') <> 'string' OR (e.l ->> 'id') !~ '\S'
        OR NOT (public.wms_nombre_sur(e.l ->> 'stock') >= 0 AND public.wms_nombre_sur(e.l ->> 'stock') <= 2147483647)
        OR NOT (public.wms_nombre_sur(e.l ->> 'minimum') IS NULL OR (public.wms_nombre_sur(e.l ->> 'minimum') >= 0 AND public.wms_nombre_sur(e.l ->> 'minimum') <= 2147483647))
        OR NOT (public.wms_nombre_sur(e.l ->> 'prix') IS NULL OR (public.wms_nombre_sur(e.l ->> 'prix') >= 0 AND public.wms_nombre_sur(e.l ->> 'prix') <= 100000000))
     ORDER BY e.rang LIMIT 10) x;
  IF v_mauvaises IS NOT NULL THEN
    RAISE EXCEPTION 'Stock de départ invalide, ligne(s) % : code en texte, stock, minimum et prix en nombres', v_mauvaises USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', d.id, 'nom', d.nom, 'sku', d.sku, 'fournisseur', d.fournisseur, 'location', d.location,
           'stock', trim_scale(d.stock), 'minimum', trim_scale(d.minimum), 'prix', trim_scale(d.prix)) ORDER BY d.id COLLATE "C"), '[]'::jsonb)
    INTO v_normalise
    FROM (SELECT DISTINCT ON (e.l ->> 'id') e.l ->> 'id' AS id, e.l ->> 'nom' AS nom, COALESCE(e.l ->> 'sku', '') AS sku,
                 COALESCE(e.l ->> 'fournisseur', '') AS fournisseur, COALESCE(e.l ->> 'location', '') AS location,
                 public.wms_nombre_sur(e.l ->> 'stock') AS stock, public.wms_nombre_sur(e.l ->> 'minimum') AS minimum,
                 public.wms_nombre_sur(e.l ->> 'prix') AS prix
            FROM jsonb_array_elements(p_depart) WITH ORDINALITY e(l, rang) ORDER BY e.l ->> 'id', e.rang) d;
  RETURN v_normalise;
END $$;

-- ── 3. Plan : l'état avant, l'état après, article par article ────────────────
-- Union des codes connus du site (catalogues, stock_overrides, stock de départ) et du fichier. Un code du fichier
-- qui ne diffère d'un code connu que par la casse ou des espaces de bord reprend le code connu (l'historique suit).
-- Stock avant = ligne de stock, sinon stock du catalogue, sinon stock de départ (même ordre que wms_verrouiller_stock).
-- Hors fichier : inactif, stock 0, autres champs inchangés. Dans le fichier : actif (sauf actif=false à la restauration).
-- minimum, prix, catégorie, fournisseur, emplacement, unité vides dans le fichier : l'ancienne valeur est gardée
-- (NULL dans p_nl ; une sauvegarde porte '' et remet donc bien une valeur vide).
-- r_au_catalogue : avant, l'article était au catalogue ou au stock de départ, donc visible à l'écran.
CREATE OR REPLACE FUNCTION public.wms_plan_remplacement(p_site text, p_nl jsonb, p_nd jsonb)
RETURNS TABLE (r_id text, r_fichier boolean, r_casse boolean, r_code_fichier text, r_existait boolean, r_cat_existe boolean,
               r_actif_avant boolean, r_stock_avant numeric, r_stock_apres numeric, r_nom_avant text, r_nom text,
               r_sku_avant text, r_sku text, r_categorie_avant text, r_categorie text, r_fournisseur_avant text, r_fournisseur text,
               r_location_avant text, r_location text, r_unite_avant text, r_unite text,
               r_prix_avant numeric, r_prix_apres numeric, r_prix_fichier boolean,
               r_min_avant numeric, r_min_apres numeric, r_min_cat numeric, r_min_fichier boolean, r_actif_apres boolean,
               r_categorie_gardee boolean, r_fournisseur_garde boolean, r_location_gardee boolean, r_unite_gardee boolean, r_au_catalogue boolean)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH f AS (SELECT * FROM jsonb_to_recordset(p_nl) x(id text, cle text, nom text, sku text, categorie text, fournisseur text,
                                                       location text, unite text, stock numeric, minimum numeric, prix numeric, prix_vide boolean, actif boolean)),
       d AS (SELECT * FROM jsonb_to_recordset(p_nd) x(id text, nom text, sku text, fournisseur text, location text, stock numeric, minimum numeric, prix numeric)),
       c AS (SELECT * FROM public.catalogues WHERE site_id = p_site),
       so AS (SELECT s.article_id, s.stock FROM public.stock_overrides s WHERE s.site_id = p_site),
       st AS (SELECT t.article_id, t.seuil_min FROM public.seuils_stock t WHERE t.site_id = p_site),
       ex AS (SELECT article_id FROM c UNION SELECT article_id FROM so UNION SELECT id FROM d),
       exc AS (SELECT upper(btrim(article_id)) AS cle, min(article_id COLLATE "C") AS article_id FROM ex GROUP BY 1),
       fm AS (SELECT f.*, COALESCE(e.article_id, exc.article_id, f.id) AS code
                FROM f LEFT JOIN ex e ON e.article_id = f.id LEFT JOIN exc ON exc.cle = f.cle),
       u AS (SELECT article_id FROM ex UNION SELECT code FROM fm)
  SELECT u.article_id, fm.code IS NOT NULL, COALESCE(fm.code <> fm.id, false), fm.id,
         (c.article_id IS NOT NULL OR so.article_id IS NOT NULL OR d.id IS NOT NULL), c.article_id IS NOT NULL,
         CASE WHEN c.article_id IS NOT NULL THEN COALESCE(c.actif, true) ELSE (so.article_id IS NOT NULL OR d.id IS NOT NULL) END,
         COALESCE(so.stock, c.stock, d.stock, 0),
         CASE WHEN fm.code IS NOT NULL THEN fm.stock ELSE 0 END,
         COALESCE(c.nom, d.nom, u.article_id), CASE WHEN fm.code IS NOT NULL THEN fm.nom ELSE COALESCE(c.nom, d.nom, u.article_id) END,
         COALESCE(c.sku, d.sku, u.article_id), CASE WHEN fm.code IS NOT NULL THEN fm.sku ELSE COALESCE(c.sku, d.sku, u.article_id) END,
         COALESCE(c.categorie, ''), COALESCE(fm.categorie, c.categorie, CASE WHEN c.article_id IS NULL AND so.article_id IS NULL AND d.id IS NULL THEN 'Général' ELSE '' END),
         COALESCE(c.fournisseur, d.fournisseur, ''), COALESCE(fm.fournisseur, c.fournisseur, d.fournisseur, ''),
         COALESCE(c.location, d.location, ''), COALESCE(fm.location, c.location, d.location, ''),
         COALESCE(c.unite, 'pcs'), COALESCE(fm.unite, c.unite, 'pcs'),
         -- Prix NULL au catalogue = inconnu : il ne devient ni 0 ni le prix de départ.
         CASE WHEN c.article_id IS NOT NULL THEN c.prix_ht ELSE COALESCE(d.prix, 0) END,
         CASE WHEN fm.prix_vide THEN NULL WHEN fm.prix IS NOT NULL THEN fm.prix WHEN c.article_id IS NOT NULL THEN c.prix_ht ELSE COALESCE(d.prix, 0) END,
         fm.prix IS NOT NULL OR COALESCE(fm.prix_vide, false),
         COALESCE(st.seuil_min, c.stock_min, d.minimum, 0), COALESCE(fm.minimum, st.seuil_min, c.stock_min, d.minimum, 0),
         COALESCE(fm.minimum, c.stock_min, d.minimum, 0), fm.minimum IS NOT NULL,
         fm.code IS NOT NULL AND COALESCE(fm.actif, true),
         fm.code IS NOT NULL AND fm.categorie IS NULL AND c.categorie <> '', fm.code IS NOT NULL AND fm.fournisseur IS NULL AND COALESCE(c.fournisseur, d.fournisseur) <> '',
         fm.code IS NOT NULL AND fm.location IS NULL AND COALESCE(c.location, d.location) <> '', fm.code IS NOT NULL AND fm.unite IS NULL AND c.unite <> '',
         c.article_id IS NOT NULL OR d.id IS NOT NULL
    FROM u LEFT JOIN fm ON fm.code = u.article_id LEFT JOIN c ON c.article_id = u.article_id
         LEFT JOIN so ON so.article_id = u.article_id LEFT JOIN st ON st.article_id = u.article_id
         LEFT JOIN d ON d.id = u.article_id
$$;

-- Empreinte : état lu (catalogue, stocks, seuils, lots du site) + demande normalisée + stock de départ.
-- Indépendante de l'ordre des lignes. p_extra : élément propre à l'opération (la sauvegarde à restaurer).
CREATE OR REPLACE FUNCTION public.wms_remplacement_empreinte(p_site text, p_nl jsonb, p_nd jsonb, p_extra jsonb DEFAULT NULL)
RETURNS text LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT encode(sha256(convert_to(jsonb_build_object(
    'site', p_site, 'extra', p_extra, 'lignes', p_nl, 'depart', p_nd,
    'catalogue', (SELECT COALESCE(jsonb_agg(jsonb_build_array(c.article_id, c.nom, c.sku, c.categorie, c.fournisseur, trim_scale(c.stock),
                                  trim_scale(c.stock_min), c.location, trim_scale(c.prix_ht), c.unite, c.actif) ORDER BY c.article_id COLLATE "C"), '[]'::jsonb)
                    FROM public.catalogues c WHERE c.site_id = p_site),
    'stocks', (SELECT COALESCE(jsonb_agg(jsonb_build_array(s.article_id, trim_scale(s.stock)) ORDER BY s.article_id COLLATE "C"), '[]'::jsonb)
                 FROM public.stock_overrides s WHERE s.site_id = p_site),
    'seuils', (SELECT COALESCE(jsonb_agg(jsonb_build_array(t.article_id, trim_scale(t.seuil_min), trim_scale(t.seuil_min_equivalence)) ORDER BY t.article_id COLLATE "C"), '[]'::jsonb)
                 FROM public.seuils_stock t WHERE t.site_id = p_site),
    'lots', (SELECT COALESCE(jsonb_agg(jsonb_build_array(l.id, l.article_id, trim_scale(l.qty_restante), COALESCE(l.clos, false)) ORDER BY l.id), '[]'::jsonb)
               FROM public.lots_achat l WHERE l.site_id = p_site))::text, 'UTF8')), 'hex')
$$;

-- Lots de l'aperçu : ce que vaudra le stock une fois le remplacement fait (lots du fichier, plus les lots gardés des
-- articles sans « lots », ramenés au stock). Sans prix = quantité en stock qu'aucun lot au prix connu ne couvre.
CREATE OR REPLACE FUNCTION public.wms_lots_apercu(p_site text, p_nl jsonb, p_nd jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH p AS MATERIALIZED (SELECT r_id, r_nom, r_code_fichier, r_stock_apres FROM public.wms_plan_remplacement(p_site, p_nl, p_nd)),
       f AS MATERIALIZED (SELECT p.r_id, x.lots FROM jsonb_to_recordset(p_nl) x(id text, lots jsonb) JOIN p ON p.r_code_fichier = x.id WHERE jsonb_typeof(x.lots) = 'array'),
       n AS MATERIALIZED (SELECT f.r_id, z.type, z.date_inconnue, z.num_bl, z.quantite, z.prix
               FROM f CROSS JOIN LATERAL jsonb_to_recordset(CASE WHEN jsonb_typeof(f.lots) = 'array' THEN f.lots ELSE '[]'::jsonb END) z(type text, date_inconnue boolean, num_bl text, quantite numeric, prix numeric)),
       o AS MATERIALIZED (SELECT l.article_id, l.prix_unitaire, EXISTS (SELECT 1 FROM f WHERE f.r_id = l.article_id) AS ferme,
                    GREATEST(0, LEAST(l.qty_restante, p.r_stock_apres
                      - (sum(l.qty_restante) OVER (PARTITION BY l.article_id ORDER BY l.date_achat DESC, l.id DESC) - l.qty_restante))) AS garde
               FROM public.lots_achat l JOIN p ON p.r_id = l.article_id
              WHERE l.site_id = p_site AND NOT COALESCE(l.clos, false) AND l.qty_restante > 0),
       v AS (SELECT r_id, quantite, prix FROM n UNION ALL SELECT article_id, garde, prix_unitaire FROM o WHERE NOT ferme),
       s AS MATERIALIZED (SELECT p.r_id, p.r_nom, p.r_stock_apres - COALESCE(c.q, 0) AS manque
               FROM p LEFT JOIN (SELECT r_id, sum(quantite) AS q FROM v WHERE prix IS NOT NULL GROUP BY r_id) c ON c.r_id = p.r_id
              WHERE p.r_stock_apres > COALESCE(c.q, 0))
  SELECT jsonb_build_object(
    'articles_avec_lots', (SELECT count(*) FROM f), 'crees', (SELECT count(*) FROM n), 'ouverture', (SELECT count(*) FROM n WHERE type = 'ouverture'),
    'inventaire', (SELECT count(*) FROM n WHERE type = 'inventaire'), 'inventaire_sans_date', (SELECT count(*) FROM n WHERE type = 'inventaire' AND date_inconnue),
    'arrivages_sans_bl', (SELECT count(*) FROM n WHERE type = 'arrivage' AND num_bl = ''),
    'fermes', (SELECT count(*) FROM o WHERE ferme), 'valeur_totale', (SELECT COALESCE(trim_scale(round(sum(quantite * prix), 2)), 0) FROM v),
    'lots_sans_prix', (SELECT count(*) FROM n WHERE prix IS NULL), 'lots_prix_zero', (SELECT count(*) FROM n WHERE prix = 0),
    'articles_sans_prix', (SELECT count(*) FROM s), 'quantite_sans_prix', (SELECT COALESCE(trim_scale(sum(manque)), 0) FROM s),
    'details', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.r_id, 'nom', x.r_nom, 'quantite', trim_scale(x.manque)) ORDER BY x.r_id COLLATE "C"), '[]'::jsonb)
                  FROM (SELECT * FROM s ORDER BY r_id COLLATE "C" LIMIT 50) x))
$$;

-- Aperçu en JSON : comptes, détails (50 lignes au plus par rubrique), règles appliquées, empreinte.
CREATE OR REPLACE FUNCTION public.wms_remplacement_apercu(p_site text, p_nl jsonb, p_nd jsonb, p_depart_recu integer, p_extra jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH p AS MATERIALIZED (SELECT * FROM public.wms_plan_remplacement(p_site, p_nl, p_nd))
  SELECT jsonb_build_object(
    'site', p_site, 'empreinte', public.wms_remplacement_empreinte(p_site, p_nl, p_nd, p_extra),
    'nb_fichier', jsonb_array_length(p_nl),
    'ajoutes', count(*) FILTER (WHERE r_fichier AND NOT r_existait),
    'retires', count(*) FILTER (WHERE NOT r_fichier AND r_actif_avant),
    'reactives', count(*) FILTER (WHERE r_fichier AND r_cat_existe AND NOT r_actif_avant),
    'quantites_changees', count(*) FILTER (WHERE r_stock_avant <> r_stock_apres),
    'prix_changes', count(*) FILTER (WHERE r_prix_avant IS DISTINCT FROM r_prix_apres),
    -- Un ancien prix à 0 n'était pas un prix : non compté.
    'prix_retires', count(*) FILTER (WHERE r_fichier AND r_prix_avant > 0 AND r_prix_apres IS NULL),
    'minimums_changes', count(*) FILTER (WHERE r_min_avant <> r_min_apres),
    'stock_total_avant', COALESCE(sum(r_stock_avant), 0), 'stock_total_apres', COALESCE(sum(r_stock_apres), 0),
    'codes_casse_repris', count(*) FILTER (WHERE r_casse),
    'prix_vides_gardes', count(*) FILTER (WHERE r_fichier AND r_existait AND NOT r_prix_fichier),
    'minimums_vides_gardes', count(*) FILTER (WHERE r_fichier AND r_existait AND NOT r_min_fichier),
    -- Ancienne valeur non vide, gardée faute de valeur dans le fichier.
    'categories_vides_gardes', count(*) FILTER (WHERE r_categorie_gardee), 'fournisseurs_vides_gardes', count(*) FILTER (WHERE r_fournisseur_garde),
    'emplacements_vides_gardes', count(*) FILTER (WHERE r_location_gardee), 'unites_vides_gardes', count(*) FILTER (WHERE r_unite_gardee),
    'depart_doublons_ignores', GREATEST(p_depart_recu - jsonb_array_length(p_nd), 0),
    'lots', CASE WHEN p_extra IS NULL THEN public.wms_lots_apercu(p_site, p_nl, p_nd) END,   -- null pour une restauration : lots de la sauvegarde
    'details', jsonb_build_object(
      'ajoutes', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r_id, 'nom', r_nom, 'stock', r_stock_apres) ORDER BY r_id COLLATE "C"), '[]'::jsonb)
                    FROM (SELECT * FROM p WHERE r_fichier AND NOT r_existait ORDER BY r_id COLLATE "C" LIMIT 50) x),
      'retires', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r_id, 'nom', r_nom_avant, 'stock_avant', r_stock_avant) ORDER BY r_id COLLATE "C"), '[]'::jsonb)
                    FROM (SELECT * FROM p WHERE NOT r_fichier AND r_actif_avant ORDER BY r_id COLLATE "C" LIMIT 50) x),
      'quantites', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r_id, 'nom', r_nom, 'avant', r_stock_avant, 'apres', r_stock_apres) ORDER BY r_id COLLATE "C"), '[]'::jsonb)
                      FROM (SELECT * FROM p WHERE r_stock_avant <> r_stock_apres ORDER BY r_id COLLATE "C" LIMIT 50) x),
      'prix', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r_id, 'avant', r_prix_avant, 'apres', r_prix_apres) ORDER BY r_id COLLATE "C"), '[]'::jsonb)
                 FROM (SELECT * FROM p WHERE r_prix_avant IS DISTINCT FROM r_prix_apres ORDER BY r_id COLLATE "C" LIMIT 50) x),
      'prix_retires', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r_id, 'nom', r_nom, 'ancien', r_prix_avant) ORDER BY r_id COLLATE "C"), '[]'::jsonb)
                         FROM (SELECT * FROM p WHERE r_fichier AND r_prix_avant > 0 AND r_prix_apres IS NULL ORDER BY r_id COLLATE "C" LIMIT 50) x),
      'minimums', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r_id, 'avant', r_min_avant, 'apres', r_min_apres) ORDER BY r_id COLLATE "C"), '[]'::jsonb)
                     FROM (SELECT * FROM p WHERE r_min_avant <> r_min_apres ORDER BY r_id COLLATE "C" LIMIT 50) x),
      'codes_casse', (SELECT COALESCE(jsonb_agg(jsonb_build_object('fichier', r_code_fichier, 'repris', r_id) ORDER BY r_id COLLATE "C"), '[]'::jsonb)
                        FROM (SELECT * FROM p WHERE r_casse ORDER BY r_id COLLATE "C" LIMIT 50) x)),
    'regles', jsonb_build_array(
      'Les articles absents du fichier sont désactivés (jamais supprimés) et mis à 0 : leurs mouvements et OR restent lisibles.',
      'Un article inactif présent dans le fichier redevient actif.',
      'Un minimum, un fournisseur, un emplacement, une catégorie ou une unité vide dans le fichier garde l''ancienne valeur.',
      'Une case prix vide rend l''article sans prix (inconnu, pas 0) : l''ancien prix reste seulement dans la sauvegarde. Sans colonne prix dans le fichier, l''ancien prix est gardé.',
      'Un code qui ne diffère d''un code existant que par la casse reprend le code existant.',
      'Code en double dans le stock de départ : la première ligne fait foi.',
      'Un article fourni avec ses lots : ses anciens lots sont clos, ceux du fichier les remplacent et sortent par date, après le lot d''ouverture puis les ajouts d''inventaire sans date.',
      'Un lot sans prix est créé avec un prix inconnu, jamais 0 : le coût d''une sortie qui l''entame est inconnu.',
      'Chaque changement de quantité laisse un mouvement INVENTAIRE, non compté comme sortie dans les statistiques.'))
    FROM p
$$;

-- Verrou de table (voir l'en-tête). Erreur claire si non obtenu.
CREATE OR REPLACE FUNCTION public.wms_verrouiller_remplacement() RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  BEGIN
    LOCK TABLE public.seuils_stock, public.stock_overrides, public.lots_achat, public.catalogues IN EXCLUSIVE MODE;
  EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
    RAISE EXCEPTION 'Le stock est occupé par une autre opération : rien n''a été modifié, réessayez dans un instant'
      USING ERRCODE = 'WMS08', HINT = 'STOCK_OCCUPE';
  END;
END $$;

-- Exécution (sous verrou, empreinte déjà vérifiée) : sauvegarde, catalogue, stocks, mouvements, lots.
-- p_lots : restauration seulement, les lots de la sauvegarde (lignes complètes) à remettre avant l'ajustement au stock.
CREATE OR REPLACE FUNCTION public.wms_remplacer(p_site text, p_nl jsonb, p_nd jsonb, p_origine text, p_cle uuid, p_motif text, p_lots jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_auteur text; v_sauvegarde bigint; v_mouvements bigint; v_fermes bigint := 0; v_crees bigint := 0; v_resume jsonb;
  v_motif text := CASE p_origine WHEN 'restauration' THEN 'Restauration d''une sauvegarde du stock' ELSE 'Remplacement du stock' END
                  || COALESCE(' — ' || NULLIF(btrim(p_motif), ''), '');
BEGIN
  SELECT NULLIF(btrim(concat_ws(' ', u.prenom, u.nom)), '') INTO v_auteur FROM public.utilisateurs u WHERE u.auth_id = auth.uid();
  DROP TABLE IF EXISTS pg_temp.wms_plan_tmp;
  CREATE TEMP TABLE wms_plan_tmp ON COMMIT DROP AS SELECT * FROM public.wms_plan_remplacement(p_site, p_nl, p_nd);

  INSERT INTO public.sauvegardes_stock (site_id, auteur_id, auteur, origine, cle, nb_articles, stock_total, contenu)
  SELECT p_site, auth.uid(), v_auteur, p_origine, p_cle, count(*), COALESCE(sum(r_stock_avant), 0), jsonb_build_object(
           'version', 1,
           'articles', COALESCE(jsonb_agg(jsonb_build_object('id', r_id, 'nom', r_nom_avant, 'sku', r_sku_avant, 'categorie', r_categorie_avant,
                          'fournisseur', r_fournisseur_avant, 'location', r_location_avant, 'unite', r_unite_avant, 'stock', trim_scale(r_stock_avant),
                          'minimum', trim_scale(r_min_avant), 'prix', trim_scale(r_prix_avant), 'actif', r_actif_avant, 'au_catalogue', r_au_catalogue) ORDER BY r_id COLLATE "C"), '[]'::jsonb),
           'seuils', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.article_id COLLATE "C"), '[]'::jsonb) FROM public.seuils_stock t WHERE t.site_id = p_site),
           'lots', (SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.id), '[]'::jsonb) FROM public.lots_achat l WHERE l.site_id = p_site))
    FROM pg_temp.wms_plan_tmp
  RETURNING id INTO v_sauvegarde;

  -- Catalogue : tout article du plan a sa ligne (retirés : inactifs). Le stock du catalogue suit le nouveau stock.
  INSERT INTO public.catalogues (site_id, article_id, nom, sku, categorie, fournisseur, stock, stock_min, location, prix_ht, unite, actif)
  SELECT p_site, r_id, r_nom, r_sku, r_categorie, r_fournisseur, r_stock_apres, r_min_cat, r_location, r_prix_apres, r_unite, r_actif_apres
    FROM pg_temp.wms_plan_tmp
  ON CONFLICT (site_id, article_id) DO UPDATE
    SET nom = EXCLUDED.nom, sku = EXCLUDED.sku, categorie = EXCLUDED.categorie, fournisseur = EXCLUDED.fournisseur, stock = EXCLUDED.stock,
        stock_min = EXCLUDED.stock_min, location = EXCLUDED.location, prix_ht = EXCLUDED.prix_ht, unite = EXCLUDED.unite, actif = EXCLUDED.actif;

  -- Restauration : un article qui n'avait qu'une ligne de stock (ni catalogue, ni stock de départ) n'était pas affiché ;
  -- sa ligne de catalogue, créée par le remplacement, est retirée. Son stock et son historique restent.
  IF p_origine = 'restauration' THEN
    DELETE FROM public.catalogues c USING jsonb_to_recordset(p_nl) x(id text, au_catalogue boolean)
     WHERE c.site_id = p_site AND c.article_id = x.id AND x.au_catalogue IS FALSE;
  END IF;

  -- Seuil déjà posé (seuils_stock l'emporte sur le catalogue dans l'application) : aligné sur le minimum du fichier.
  WITH maj AS (
    UPDATE public.seuils_stock t SET seuil_min = p.r_min_apres, updated_at = now()
      FROM pg_temp.wms_plan_tmp p
     WHERE t.site_id = p_site AND t.article_id = p.r_id AND p.r_min_fichier AND t.seuil_min IS DISTINCT FROM p.r_min_apres
    RETURNING t.article_id, t.seuil_min, t.seuil_min_equivalence)
  UPDATE public.stock_overrides s SET seuil_min = m.seuil_min, seuil_min_equivalence = m.seuil_min_equivalence
    FROM maj m WHERE s.site_id = p_site AND s.article_id = m.article_id AND s.stock >= 0;

  -- Une ligne de stock pour CHAQUE article (retirés à 0) : sinon le stock de départ ou du catalogue reviendrait.
  INSERT INTO public.stock_overrides AS s (article_id, site_id, stock, seuil_min, seuil_min_equivalence, updated_at)
  SELECT p.r_id, p_site, p.r_stock_apres, t.seuil_min, t.seuil_min_equivalence, clock_timestamp()
    FROM pg_temp.wms_plan_tmp p LEFT JOIN public.seuils_stock t ON t.site_id = p_site AND t.article_id = p.r_id
  ON CONFLICT (article_id, site_id) DO UPDATE SET stock = EXCLUDED.stock, updated_at = EXCLUDED.updated_at;

  INSERT INTO public.mouvements (created_at, type, article_id, article_name, fournisseur, quantite, stock_avant, stock_apres,
                                 motif, reference, site_id, num_bdc, cout_fifo, prix_unitaire, auteur)
  SELECT clock_timestamp(), CASE WHEN r_stock_apres > r_stock_avant THEN 'entree' ELSE 'sortie' END, r_id, r_nom, '',
         abs(r_stock_apres - r_stock_avant), r_stock_avant, r_stock_apres, v_motif, 'INVENTAIRE', p_site, '', 0, NULL, v_auteur
    FROM pg_temp.wms_plan_tmp WHERE r_stock_apres <> r_stock_avant;
  GET DIAGNOSTICS v_mouvements = ROW_COUNT;

  IF p_lots IS NULL THEN
    -- Lots du fichier : ils remplacent les lots ouverts de l'article, clos (jamais supprimés, déjà dans la sauvegarde).
    -- Aucun mouvement d'achat ni n° de BL : le BL va dans reference_bon, l'origine dans notes.
    DROP TABLE IF EXISTS pg_temp.wms_lots_tmp;
    CREATE TEMP TABLE wms_lots_tmp ON COMMIT DROP AS
      SELECT p.r_id, p.r_nom, x.lots FROM jsonb_to_recordset(p_nl) x(id text, lots jsonb) JOIN pg_temp.wms_plan_tmp p ON p.r_code_fichier = x.id
       WHERE jsonb_typeof(x.lots) = 'array';
    UPDATE public.lots_achat l SET qty_restante = 0, clos = true
      FROM pg_temp.wms_lots_tmp t WHERE l.site_id = p_site AND l.article_id = t.r_id AND NOT COALESCE(l.clos, false) AND l.qty_restante > 0;
    GET DIAGNOSTICS v_fermes = ROW_COUNT;
    INSERT INTO public.lots_achat (article_id, article_name, fournisseur, date_achat, date_inconnue, qty_initiale, qty_restante, prix_unitaire, reference_bon, num_bl, notes, clos, site_id)
    SELECT t.r_id, t.r_nom, z.lot ->> 'fournisseur', COALESCE((z.lot ->> 'date')::date, (clock_timestamp() AT TIME ZONE 'Europe/Paris')::date), (z.lot ->> 'date_inconnue')::boolean,
           (z.lot ->> 'quantite')::numeric, (z.lot ->> 'quantite')::numeric, (z.lot ->> 'prix')::numeric, z.lot ->> 'num_bl', NULLIF(z.lot ->> 'num_bl', ''),
           CASE z.lot ->> 'type' WHEN 'ouverture' THEN 'Lot d''ouverture repris du fichier' WHEN 'inventaire' THEN 'Ajout d''inventaire repris du fichier' ELSE 'Arrivage repris du fichier' END
             || CASE WHEN z.lot ->> 'prix' IS NULL THEN ' — prix inconnu dans le fichier' ELSE '' END, false, p_site
      FROM pg_temp.wms_lots_tmp t CROSS JOIN LATERAL jsonb_array_elements(t.lots) WITH ORDINALITY z(lot, rang)
     ORDER BY t.r_id COLLATE "C", z.rang;   -- l'id suit l'ordre de sortie : il départage deux lots du même jour
    GET DIAGNOSTICS v_crees = ROW_COUNT;
  ELSE
    -- Lot reçu après la sauvegarde : fermé (jamais supprimé), sinon il prendrait la place des lots sauvegardés.
    UPDATE public.lots_achat l SET qty_restante = 0, clos = true, num_bl = NULL WHERE l.site_id = p_site AND (l.qty_restante <> 0 OR NOT COALESCE(l.clos, false) OR l.num_bl IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(p_lots) x(id bigint) WHERE x.id = l.id);
    -- Lot modifié depuis (prix, fournisseur...) : remis tel qu'il était. Lot supprimé depuis : recréé avec son identifiant.
    UPDATE public.lots_achat l SET article_id = x.article_id, article_name = x.article_name, fournisseur = x.fournisseur, date_achat = x.date_achat,
           qty_initiale = x.qty_initiale, qty_restante = x.qty_restante, prix_unitaire = x.prix_unitaire, devise = x.devise,
           reference_bon = x.reference_bon, num_bl = x.num_bl, date_inconnue = x.date_inconnue, notes = x.notes, clos = x.clos
      FROM jsonb_populate_recordset(NULL::public.lots_achat, p_lots) x
     WHERE l.id = x.id AND l.site_id = p_site
       AND (l.article_id, l.article_name, l.fournisseur, l.date_achat, l.qty_initiale, l.qty_restante, l.prix_unitaire, l.devise, l.reference_bon, l.num_bl, l.date_inconnue, l.notes, l.clos)
           IS DISTINCT FROM (x.article_id, x.article_name, x.fournisseur, x.date_achat, x.qty_initiale, x.qty_restante, x.prix_unitaire, x.devise, x.reference_bon, x.num_bl, x.date_inconnue, x.notes, x.clos);
    INSERT INTO public.lots_achat
    SELECT x.* FROM jsonb_populate_recordset(NULL::public.lots_achat, p_lots) x
     WHERE x.qty_initiale > 0 AND x.qty_restante BETWEEN 0 AND x.qty_initiale   -- ligne héritée impossible : refusée par trg_lots_achat_garde
       AND NOT EXISTS (SELECT 1 FROM public.lots_achat l WHERE l.id = x.id);
  END IF;
  -- Lots ouverts <= stock : les plus anciens sont consommés d'abord (les plus récents restent).
  UPDATE public.lots_achat l SET qty_restante = r.nouveau, clos = (r.nouveau = 0)
    FROM (SELECT l2.id, GREATEST(0, LEAST(l2.qty_restante, p.r_stock_apres
                  - (sum(l2.qty_restante) OVER (PARTITION BY l2.article_id ORDER BY l2.date_achat DESC, l2.id DESC) - l2.qty_restante))) AS nouveau
            FROM public.lots_achat l2 JOIN pg_temp.wms_plan_tmp p ON p.r_id = l2.article_id
           WHERE l2.site_id = p_site AND NOT COALESCE(l2.clos, false) AND l2.qty_restante > 0) r
   WHERE l.id = r.id AND r.nouveau <> l.qty_restante;

  SELECT jsonb_build_object('ok', true, 'site', p_site, 'sauvegarde_id', v_sauvegarde, 'nb_mouvements', v_mouvements,
           'lots_crees', v_crees, 'lots_fermes', v_fermes,
           'ajoutes', count(*) FILTER (WHERE r_fichier AND NOT r_existait), 'retires', count(*) FILTER (WHERE NOT r_fichier AND r_actif_avant),
           'reactives', count(*) FILTER (WHERE r_fichier AND r_cat_existe AND NOT r_actif_avant),
           'quantites_changees', count(*) FILTER (WHERE r_stock_avant <> r_stock_apres),
           'stock_total_avant', COALESCE(sum(r_stock_avant), 0), 'stock_total_apres', COALESCE(sum(r_stock_apres), 0))
    INTO v_resume FROM pg_temp.wms_plan_tmp;
  RETURN v_resume;
END $$;

-- ── 4. Fonctions exposées ────────────────────────────────────────────────────
-- Vrai dès le premier remplacement du site, et pour toujours, même après la restauration de la toute première
-- sauvegarde : celle-ci contient l'état d'avant AU COMPLET (stock de départ compris) et la restauration l'écrit dans
-- catalogues. Répondre « faux » ferait afficher ces articles deux fois : fichier statique + lignes de la base.
CREATE OR REPLACE FUNCTION public.catalogue_en_base(p_site text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- wms_verifier_acces refuse tout lecteur (tablette comprise) ; ici il lit son site, comme par les politiques de lecture.
  IF public.get_my_role() IS DISTINCT FROM 'lecteur' THEN
    PERFORM public.wms_verifier_acces(p_site);
  ELSIF p_site IS NULL OR p_site !~ '\S' THEN
    RAISE EXCEPTION 'Site obligatoire' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  ELSIF p_site IS DISTINCT FROM public.get_my_site() THEN
    RAISE EXCEPTION 'Accès refusé au site %', left(p_site, 60) USING ERRCODE = '42501', HINT = 'SITE_INTERDIT';
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.sauvegardes_stock s WHERE s.site_id = p_site);
END $$;

CREATE OR REPLACE FUNCTION public.apercu_remplacement_stock(p_site text, p_lignes jsonb, p_depart jsonb DEFAULT '[]'::jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.wms_verifier_acces(p_site, ARRAY['admin']);
  RETURN public.wms_remplacement_apercu(p_site, public.wms_remplacement_normaliser(p_lignes), public.wms_depart_normaliser(p_depart),
                                        CASE WHEN jsonb_typeof(p_depart) = 'array' THEN jsonb_array_length(p_depart) ELSE 0 END);
END $$;

CREATE OR REPLACE FUNCTION public.remplacer_stock(
  p_site text, p_lignes jsonb, p_depart jsonb DEFAULT '[]'::jsonb, p_empreinte text DEFAULT NULL, p_cle uuid DEFAULT NULL, p_motif text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_nl jsonb; v_nd jsonb; v_deja jsonb; v_empreinte text;
BEGIN
  PERFORM public.wms_verifier_acces(p_site, ARRAY['admin']);
  IF p_cle IS NULL OR p_empreinte IS NULL OR p_empreinte !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Clé d''opération et empreinte de l''aperçu obligatoires' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  v_nl := public.wms_remplacement_normaliser(p_lignes);
  v_nd := public.wms_depart_normaliser(p_depart);
  v_deja := public.wms_reserver_cle('remplacer_stock', p_cle, jsonb_build_array(p_site, p_empreinte, btrim(COALESCE(p_motif, '')), md5(v_nl::text), md5(v_nd::text)));
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  PERFORM public.wms_verrouiller_remplacement();
  v_empreinte := public.wms_remplacement_empreinte(p_site, v_nl, v_nd);   -- APRÈS le verrou, instruction distincte
  IF v_empreinte <> p_empreinte THEN
    RAISE EXCEPTION 'Le stock ou la demande ont changé depuis l''aperçu : rien n''a été modifié, refaites l''aperçu'
      USING ERRCODE = 'WMS10', HINT = 'EMPREINTE_PERIMEE';
  END IF;
  RETURN public.wms_conclure_cle(p_cle, public.wms_remplacer(p_site, v_nl, v_nd, 'remplacement', p_cle, p_motif, NULL)
                                        || jsonb_build_object('empreinte', v_empreinte));
END $$;

CREATE OR REPLACE FUNCTION public.lister_sauvegardes_stock(p_site text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.wms_verifier_acces(p_site, ARRAY['admin']);
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'cree_le', s.cree_le, 'auteur', s.auteur, 'origine', s.origine,
                                    'nb_articles', s.nb_articles, 'stock_total', s.stock_total) ORDER BY s.id DESC)
                     FROM (SELECT * FROM public.sauvegardes_stock WHERE site_id = p_site ORDER BY id DESC LIMIT 50) s), '[]'::jsonb);
END $$;

-- Lignes d'une sauvegarde, prêtes pour le plan (un stock négatif hérité est ramené à 0). Pas de contrôle de fichier ici :
-- des données héritées (codes jumeaux « Abc » / « ABC », nom vide) ne doivent jamais rendre une sauvegarde non restaurable.
CREATE OR REPLACE FUNCTION public.wms_lignes_sauvegarde(p_sauvegarde_id bigint, OUT o_site text, OUT o_lignes jsonb, OUT o_lots jsonb)
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE v public.sauvegardes_stock;
BEGIN
  SELECT * INTO v FROM public.sauvegardes_stock s WHERE s.id = p_sauvegarde_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sauvegarde % introuvable', COALESCE(p_sauvegarde_id::text, 'NULL') USING ERRCODE = 'WMS03', HINT = 'SAUVEGARDE_INTROUVABLE';
  END IF;
  PERFORM public.wms_verifier_acces(v.site_id, ARRAY['admin']);
  o_site := v.site_id;
  o_lots := COALESCE(v.contenu -> 'lots', '[]'::jsonb);
  o_lignes := (SELECT COALESCE(jsonb_agg(a || jsonb_build_object('cle', upper(btrim(a ->> 'id')), 'prix_vide', a ->> 'prix' IS NULL, 'stock', GREATEST((a ->> 'stock')::numeric, 0))
                                         ORDER BY a ->> 'id' COLLATE "C"), '[]'::jsonb) FROM jsonb_array_elements(v.contenu -> 'articles') a);
END $$;

CREATE OR REPLACE FUNCTION public.apercu_restauration_stock(p_sauvegarde_id bigint, p_depart jsonb DEFAULT '[]'::jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record;
BEGIN
  PERFORM public.wms_verifier_acces(NULL, ARRAY['admin'], false);
  SELECT * INTO v FROM public.wms_lignes_sauvegarde(p_sauvegarde_id);
  RETURN public.wms_remplacement_apercu(v.o_site, v.o_lignes, public.wms_depart_normaliser(p_depart),
           CASE WHEN jsonb_typeof(p_depart) = 'array' THEN jsonb_array_length(p_depart) ELSE 0 END, to_jsonb(p_sauvegarde_id))
         || jsonb_build_object('sauvegarde_id', p_sauvegarde_id);
END $$;

CREATE OR REPLACE FUNCTION public.restaurer_stock(
  p_sauvegarde_id bigint, p_depart jsonb DEFAULT '[]'::jsonb, p_empreinte text DEFAULT NULL, p_cle uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record; v_nd jsonb; v_deja jsonb; v_empreinte text;
BEGIN
  PERFORM public.wms_verifier_acces(NULL, ARRAY['admin'], false);
  IF p_cle IS NULL OR p_empreinte IS NULL OR p_empreinte !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Clé d''opération et empreinte de l''aperçu obligatoires' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  SELECT * INTO v FROM public.wms_lignes_sauvegarde(p_sauvegarde_id);
  v_nd := public.wms_depart_normaliser(p_depart);
  v_deja := public.wms_reserver_cle('restaurer_stock', p_cle, jsonb_build_array(p_sauvegarde_id, p_empreinte));
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  PERFORM public.wms_verrouiller_remplacement();
  v_empreinte := public.wms_remplacement_empreinte(v.o_site, v.o_lignes, v_nd, to_jsonb(p_sauvegarde_id));
  IF v_empreinte <> p_empreinte THEN
    RAISE EXCEPTION 'Le stock a changé depuis l''aperçu : rien n''a été modifié, refaites l''aperçu'
      USING ERRCODE = 'WMS10', HINT = 'EMPREINTE_PERIMEE';
  END IF;
  RETURN public.wms_conclure_cle(p_cle, public.wms_remplacer(v.o_site, v.o_lignes, v_nd, 'restauration', p_cle, 'sauvegarde ' || p_sauvegarde_id, v.o_lots)
                                        || jsonb_build_object('empreinte', v_empreinte, 'restauree', p_sauvegarde_id));
END $$;

-- ── 4 bis. Alerte « BL déjà reçu » : lit aussi les arrivages repris d'un fichier ──
-- Remplace la fonction de 20261226120000 (même signature, mêmes droits ; « source » en plus : 'mouvement' ou 'lot'). Toujours une
-- alerte, jamais un blocage. Pour un lot, created_at est la date de l'arrivage. Une restauration efface num_bl des lots qu'elle annule.
CREATE OR REPLACE FUNCTION public.chercher_doublons_bl(p_site text, p_num_bl text, p_articles jsonb)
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
           NOT bool_or(d.fournisseur <> '' AND d.fournisseur = public.wms_cle_texte(m.fournisseur)) AS fournisseur_inconnu, 'mouvement' AS source
      FROM public.mouvements m JOIN demandes d ON d.article_id = m.article_id
     WHERE m.type = 'entree' AND m.num_bl IS NOT NULL AND COALESCE(m.site_id, 'clmtp_sable') = p_site
       AND public.wms_cle_texte(m.num_bl) = v_num_bl
       AND (d.fournisseur = '' OR public.wms_cle_texte(m.fournisseur) IN ('', d.fournisseur))
     GROUP BY m.id
  ), lots AS (
    -- Arrivages repris d'un fichier. Fichier importé deux fois : un seul par article, BL et fournisseur (le dernier).
    SELECT DISTINCT ON (l.article_id, public.wms_cle_texte(l.fournisseur)) l.id, l.created_at AS importe_le, l.date_achat, l.article_id, l.article_name,
           sum(l.qty_initiale) OVER (PARTITION BY l.article_id, public.wms_cle_texte(l.fournisseur), l.created_at) AS quantite, l.num_bl, l.fournisseur
      FROM public.lots_achat l
     WHERE l.site_id = p_site AND l.num_bl IS NOT NULL AND public.wms_cle_texte(l.num_bl) = v_num_bl AND l.article_id IN (SELECT article_id FROM demandes)
     ORDER BY l.article_id, public.wms_cle_texte(l.fournisseur), l.id DESC
  ), lots_trouves AS (
    SELECT l.id, l.date_achat::timestamp AT TIME ZONE 'Europe/Paris' AS created_at, l.article_id, l.article_name, l.quantite, l.num_bl, l.fournisseur, NULL::text AS auteur,
           NOT bool_or(d.fournisseur <> '' AND d.fournisseur = public.wms_cle_texte(l.fournisseur)) AS fournisseur_inconnu, 'lot' AS source
      FROM lots l JOIN demandes d ON d.article_id = l.article_id
     WHERE (d.fournisseur = '' OR public.wms_cle_texte(l.fournisseur) IN ('', d.fournisseur))
       -- Reçu dans l'application AVANT l'import : c'est la même réception, déjà rendue par son mouvement.
       AND NOT EXISTS (SELECT 1 FROM trouves t WHERE t.article_id = l.article_id AND t.created_at < l.importe_le
                                                 AND public.wms_cle_texte(t.fournisseur) = public.wms_cle_texte(l.fournisseur))
     GROUP BY l.id, l.date_achat, l.article_id, l.article_name, l.quantite, l.num_bl, l.fournisseur
  ), tous AS (SELECT * FROM trouves UNION ALL SELECT * FROM lots_trouves)
  SELECT jsonb_build_object(
           'total', (SELECT count(*) FROM tous),
           'doublons', COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC, r.id DESC)
                                   FROM (SELECT * FROM tous ORDER BY created_at DESC, id DESC LIMIT c_max_rendus) r), '[]'::jsonb))
    INTO v_resultat;
  RETURN v_resultat;
END $$;

-- ── 5. Droits d'exécution ────────────────────────────────────────────────────
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature, p.proname FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('wms_proteger_sauvegarde', 'wms_nombre_sur', 'wms_remplacement_normaliser', 'wms_depart_normaliser',
                                'wms_plan_remplacement', 'wms_remplacement_empreinte', 'wms_remplacement_apercu', 'wms_verrouiller_remplacement',
                                'wms_remplacer', 'wms_lignes_sauvegarde', 'wms_garder_prix_lot', 'wms_lots_controler', 'wms_lots_apercu', 'catalogue_en_base',
                                'apercu_remplacement_stock', 'remplacer_stock', 'lister_sauvegardes_stock', 'apercu_restauration_stock', 'restaurer_stock')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    IF f.proname NOT LIKE 'wms\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.signature);
    END IF;
  END LOOP;
END $$;

COMMIT;
