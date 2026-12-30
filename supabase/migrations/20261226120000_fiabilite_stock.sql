-- ════════════════════════════════════════════════════════════════════════════
-- Fiabilite du stock : cle (article, site), mouvements atomiques, numero d'OR
-- serveur, verrou optimiste sur les OR, droits resserres.
-- Idempotente (rejouable) et transactionnelle. Retour arriere :
--   supabase/rollback/20261226120000_fiabilite_stock.down.sql
--
-- ERREURS LEVEES PAR LES FONCTIONS (error.code / error.hint cote supabase-js) :
--   42501 NON_AUTHENTIFIE | COMPTE_INACTIF | ROLE_INTERDIT | SITE_INTERDIT
--   22023 PARAMETRE_INVALIDE  (dont : quantite a plus de 3 decimales, jamais arrondie)
--   WMS01 STOCK_INSUFFISANT   (details = JSON {article_id, site_id, disponible, demande})
--   WMS01 STOCK_NEGATIF       (stock negatif herite : a regulariser par corriger_stock)
--   WMS02 CONFLIT_VERSION     (details = JSON {id, version_attendue, version_actuelle})
--   WMS03 ORDRE_INTROUVABLE | PIECE_INTROUVABLE
--   WMS04 PIECE_DEJA_SORTIE   (sortie en double, ou piece sortie retiree/demarquee/requantifiee)
--   WMS05 ORDRE_CLOS          (sortie de piece sur un OR termine ou annule)
--   WMS06 CLE_REUTILISEE     (p_cle deja utilisee par ce compte pour une operation differente)
--   42501 LOT_PROTEGE         (ecriture directe du reste d'un lot d'achat)
-- ERREUR LEVEE PAR LA MIGRATION ELLE-MEME : WMS09 « Migration refusée » (donnees a corriger, rien n'est modifie).
--
-- BASCULE : apres cette migration, l'ancien client continue de LIRE (colonnes de
-- seuil conservees) mais ses ecritures directes sur stock_overrides, mouvements,
-- seuils_stock, ordres_reparation (INSERT/UPDATE) et le reste des lots d'achat
-- sont refusees (42501), et son INSERT de lot d'achat (sans site_id) est refuse en 23502.
-- ORDRE IMPOSE : atelier ferme, migration, PUIS publication du nouveau client, puis DEUX
-- rechargements de chaque poste (le service worker sert encore l'ancien index.html au premier).
-- Un poste reste sur l'ancien client affiche ses saisies comme faites alors qu'elles sont refusees.
-- Les verrous sont attendus 5 s au plus (lock_timeout) : en cas de depassement tout est annule,
-- il suffit de relancer.
-- VERROU ET REECRITURE : le passage des quantites en numeric(14,3) (section 0) prend un verrou ACCESS
-- EXCLUSIVE et REECRIT stock_overrides, mouvements, lots_achat, catalogues et prix_fournisseurs avec leurs
-- index : lectures comprises, ces tables sont bloquees jusqu'au COMMIT. Premiere application seulement :
-- un rejeu trouve les colonnes deja converties et ne reecrit rien.
-- ANCIEN CLIENT ET DECIMALES : il lit 279.75 comme un nombre et l'affiche avec un point, mais ses
-- formulaires tronquent (parseInt) : une fiche de catalogue qu'il enregistre perd ses decimales.
-- ════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ── Controle des donnees, AVANT toute ecriture ───────────────────────────────
-- Un site hors liste rendrait la ligne inaccessible (wms_verifier_acces le refuse a tous) ; un prix de lot
-- impossible fausserait le cout FIFO et bloquerait les sorties de l'article (wms_garder_lot).
-- site_id NULL n'est PAS une anomalie : il vaut 'clmtp_sable' partout (COALESCE des politiques, de l'ancien
-- client et des statistiques). Une chaine vide, elle, n'est visible d'aucun site : refusee.
-- Toutes les anomalies sont listees d'un coup, 20 valeurs au plus par table. Lecture seule, rejouee sans effet.
DO $$
DECLARE
  c_sites CONSTANT text[] := ARRAY['clmtp_sable', 'claisse_rail', 'stmf'];   -- meme liste que wms_verifier_acces
  c_prix_max CONSTANT numeric := 100000000;                                  -- meme plafond que wms_garder_lot
  c_valeurs_max CONSTANT integer := 20;
  v_table text; v_anomalies text; v_liste text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['stock_overrides', 'mouvements', 'lots_achat', 'ordres_reparation', 'catalogues', 'seuils_stock'] LOOP
    CONTINUE WHEN to_regclass('public.' || v_table) IS NULL;   -- seuils_stock : absente a la premiere application
    EXECUTE format($q$SELECT string_agg(format('%%s.site_id = %%L%%s : %%s ligne(s)', %1$L, left(x.site_id, 60),
                                               CASE WHEN x.site_id !~ '\S' THEN ' (vide)' END, x.nb), ' ; ' ORDER BY x.site_id)
                        FROM (SELECT t.site_id, count(*) AS nb FROM public.%1$I t WHERE t.site_id <> ALL ($1)
                               GROUP BY t.site_id ORDER BY t.site_id LIMIT $2) x$q$, v_table)
      INTO v_anomalies USING c_sites, c_valeurs_max;
    v_liste := concat_ws(' ; ', NULLIF(v_liste, ''), v_anomalies);
  END LOOP;
  -- Encadrement : refuse aussi NaN et l'infini (« NaN < 0 » est faux).
  SELECT string_agg(format('lots_achat.prix_unitaire = %s : %s ligne(s)', x.prix_unitaire, x.nb), ' ; ' ORDER BY x.prix_unitaire) INTO v_anomalies
    FROM (SELECT l.prix_unitaire, count(*) AS nb FROM public.lots_achat l
           WHERE NOT (l.prix_unitaire >= 0 AND l.prix_unitaire <= c_prix_max)
           GROUP BY l.prix_unitaire ORDER BY l.prix_unitaire LIMIT c_valeurs_max) x;
  v_liste := concat_ws(' ; ', NULLIF(v_liste, ''), v_anomalies);
  IF v_liste <> '' THEN
    RAISE EXCEPTION 'Migration refusée, données à corriger : %', v_liste USING ERRCODE = 'WMS09',
      HINT = format('Rien n''a été modifié. Sites acceptés : %s (ou NULL, qui vaut clmtp_sable). Prix d''un lot : entre 0 et %s. Corrigez ces lignes puis relancez.',
                    array_to_string(c_sites, ', '), c_prix_max);
  END IF;
END $$;

-- ── 0. Quantites decimales : numeric(14,3) ───────────────────────────────────
-- Metres, litres, kilos. Toutes les colonnes de quantite d'article ; restent entiers les compteurs, versions,
-- identifiants, kilometrages et le nombre de machines d'un chantier. Une colonne absente est ignoree.
-- Index, defauts et contraintes CHECK (NOT VALID compris) suivent d'eux-memes ; les vues qui lisent une de
-- ces colonnes bloqueraient l'ALTER : elles sont recreees a l'identique (options, droits, proprietaire,
-- commentaire). Une politique ou un declencheur portant sur une de ces colonnes (aucun connu) annule tout.
-- EN PREMIER : aucune ligne n'est encore modifiee par cette transaction.
DO $$
DECLARE
  c_type CONSTANT text := 'numeric(14,3)';
  v_colonnes CONSTANT jsonb := (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('oid', a.attrelid::bigint, 'num', a.attnum, 'nom', a.attname, 'type', format_type(a.atttypid, a.atttypmod))), '[]'::jsonb)
      FROM (VALUES ('stock_overrides', 'stock'), ('stock_overrides', 'seuil_min'), ('stock_overrides', 'seuil_min_equivalence'),
                   ('seuils_stock', 'seuil_min'), ('seuils_stock', 'seuil_min_equivalence'),
                   ('mouvements', 'quantite'), ('mouvements', 'stock_avant'), ('mouvements', 'stock_apres'),
                   ('lots_achat', 'qty_initiale'), ('lots_achat', 'qty_restante'),
                   ('catalogues', 'stock'), ('catalogues', 'stock_min'), ('prix_fournisseurs', 'quantite_min')) q(nom_table, colonne)
      JOIN pg_attribute a ON a.attrelid = to_regclass('public.' || q.nom_table) AND a.attname = q.colonne AND NOT a.attisdropped
     WHERE format_type(a.atttypid, a.atttypmod) <> c_type);
  v_vues jsonb; v record; d record; v_nb bigint;
BEGIN
  IF v_colonnes = '[]'::jsonb THEN RETURN; END IF;

  WITH RECURSIVE vues AS (
    SELECT r.ev_class AS vue, 1 AS niveau
      FROM jsonb_to_recordset(v_colonnes) c(oid bigint, num integer)
      JOIN pg_depend p ON p.refclassid = 'pg_class'::regclass AND p.refobjid = c.oid::oid AND p.refobjsubid = c.num AND p.classid = 'pg_rewrite'::regclass
      JOIN pg_rewrite r ON r.oid = p.objid AND r.ev_class <> p.refobjid
    UNION
    SELECT r.ev_class, x.niveau + 1
      FROM vues x
      JOIN pg_depend p ON p.refclassid = 'pg_class'::regclass AND p.refobjid = x.vue AND p.classid = 'pg_rewrite'::regclass
      JOIN pg_rewrite r ON r.oid = p.objid AND r.ev_class <> p.refobjid
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'nom', format('%I.%I', n.nspname, c.relname), 'niveau', x.niveau, 'corps', pg_get_viewdef(c.oid),
           'options', array_to_string(c.reloptions, ', '), 'proprietaire', pg_get_userbyid(c.relowner),
           'commentaire', obj_description(c.oid, 'pg_class'),
           'simple', c.relkind = 'v' AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid)
                     AND (SELECT count(*) FROM pg_rewrite r WHERE r.ev_class = c.oid) = 1
                     AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
                                      AND (a.attacl IS NOT NULL OR col_description(c.oid, a.attnum) IS NOT NULL)),
           'droits', (SELECT jsonb_agg(jsonb_build_object('role', CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee)) END,
                                                          'droit', g.privilege_type, 'cessible', g.is_grantable))
                        FROM aclexplode(c.relacl) g))), '[]'::jsonb)
    INTO v_vues
    FROM (SELECT vue, max(niveau) AS niveau FROM vues GROUP BY vue) x
    JOIN pg_class c ON c.oid = x.vue JOIN pg_namespace n ON n.oid = c.relnamespace;

  FOR v IN SELECT * FROM jsonb_to_recordset(v_vues) x(nom text, niveau integer, simple boolean) ORDER BY x.niveau DESC LOOP
    IF NOT v.simple THEN
      RAISE EXCEPTION 'La vue % dépend d''une colonne de quantité et ne peut pas être recréée à l''identique (vue matérialisée, déclencheur, règle, ou droits/commentaires par colonne) : supprimez-la, relancez ce script, puis recréez-la', v.nom
        USING ERRCODE = 'WMS09';
    END IF;
    EXECUTE format('DROP VIEW %s', v.nom);
  END LOOP;

  -- Une colonne deja numerique (hors releve de production) ne doit pas etre arrondie en silence.
  FOR v IN SELECT c.oid::oid::regclass AS nom_table, c.nom FROM jsonb_to_recordset(v_colonnes) c(oid bigint, nom text, type text)
            WHERE c.type NOT IN ('smallint', 'integer', 'bigint') LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE %I::numeric <> %I::numeric::%s', v.nom_table, v.nom, v.nom, c_type) INTO v_nb;
    IF v_nb > 0 THEN
      RAISE EXCEPTION '%.% : % valeur(s) ne tiennent pas dans % sans arrondi, rien n''est modifié', v.nom_table, v.nom, v_nb, c_type USING ERRCODE = 'WMS09';
    END IF;
  END LOOP;

  FOR v IN SELECT c.oid::oid::regclass AS nom_table, string_agg(format('ALTER COLUMN %I TYPE %s', c.nom, c_type), ', ' ORDER BY c.num) AS actions
             FROM jsonb_to_recordset(v_colonnes) c(oid bigint, num integer, nom text) GROUP BY c.oid ORDER BY c.oid LOOP
    EXECUTE format('ALTER TABLE %s %s', v.nom_table, v.actions);
  END LOOP;

  FOR v IN SELECT * FROM jsonb_to_recordset(v_vues) x(nom text, niveau integer, corps text, options text, proprietaire text, commentaire text, droits jsonb)
            ORDER BY x.niveau LOOP
    EXECUTE format('CREATE VIEW %s %s AS %s', v.nom, CASE WHEN v.options <> '' THEN 'WITH (' || v.options || ')' END, v.corps);
    -- Droits d'origine exactement : ceux que Supabase accorde par defaut a une vue neuve sont retires.
    FOR d IN SELECT DISTINCT CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee)) END AS role
               FROM pg_class c, aclexplode(c.relacl) g WHERE c.oid = v.nom::regclass AND g.grantee <> c.relowner LOOP
      EXECUTE format('REVOKE ALL ON %s FROM %s', v.nom, d.role);
    END LOOP;
    FOR d IN SELECT * FROM jsonb_to_recordset(COALESCE(NULLIF(v.droits, 'null'::jsonb), '[]'::jsonb)) x(role text, droit text, cessible boolean) LOOP
      EXECUTE format('GRANT %s ON %s TO %s%s', d.droit, v.nom, d.role, CASE WHEN d.cessible THEN ' WITH GRANT OPTION' ELSE '' END);
    END LOOP;
    IF v.commentaire IS NOT NULL THEN EXECUTE format('COMMENT ON VIEW %s IS %L', v.nom, v.commentaire); END IF;
    IF v.proprietaire <> current_user THEN EXECUTE format('ALTER VIEW %s OWNER TO %I', v.nom, v.proprietaire); END IF;
  END LOOP;
END $$;

-- ── 0 bis. Lots d'achat herites : rattachement au site de leur article ───────────
-- L'ancien client n'envoyait jamais site_id a l'insertion d'un lot : tous portent le
-- defaut 'clmtp_sable'. Tant que la cle de stock_overrides est l'article SEUL (premiere
-- application, ou apres un retour arriere), un article n'a qu'un site : son lot le suit.
-- A defaut de ligne de stock, le site est celui des receptions de l'article s'il est unique.
-- Les lots restants gardent 'clmtp_sable' (seul le site change, aucune autre colonne).
DO $$
DECLARE v_colonnes text[]; v_stock integer; v_receptions integer; v_ambigus text;
BEGIN
  SELECT ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num, ord)
               JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.num ORDER BY k.ord)
    INTO v_colonnes FROM pg_constraint c
   WHERE c.conrelid = 'public.stock_overrides'::regclass AND c.contype = 'p';
  IF v_colonnes IS NOT DISTINCT FROM ARRAY['article_id', 'site_id'] THEN RETURN; END IF;
  UPDATE public.lots_achat l SET site_id = s.site_id
    FROM public.stock_overrides s
   WHERE s.article_id = l.article_id AND s.site_id IS NOT NULL AND s.site_id <> 'clmtp_sable'
     AND COALESCE(l.site_id, 'clmtp_sable') = 'clmtp_sable'
     AND NOT EXISTS (SELECT 1 FROM public.stock_overrides s2
                      WHERE s2.article_id = s.article_id AND s2.site_id IS DISTINCT FROM s.site_id)
     -- Une reception de l'article enregistree a clmtp_sable prouve que le lot peut y avoir ete
     -- achete (identifiant partage entre deux sites) : le lot reste en place, a affecter a la main.
     AND NOT EXISTS (SELECT 1 FROM public.mouvements m
                      WHERE m.article_id = l.article_id AND m.type = 'entree'
                        AND COALESCE(m.site_id, 'clmtp_sable') = 'clmtp_sable');
  GET DIAGNOSTICS v_stock = ROW_COUNT;
  SELECT string_agg(DISTINCT left(l.article_id, 60), ', ') INTO v_ambigus
    FROM public.lots_achat l JOIN public.stock_overrides s ON s.article_id = l.article_id
   WHERE s.site_id IS NOT NULL AND s.site_id <> 'clmtp_sable' AND COALESCE(l.site_id, 'clmtp_sable') = 'clmtp_sable'
     AND EXISTS (SELECT 1 FROM public.mouvements m WHERE m.article_id = l.article_id AND m.type = 'entree'
                    AND COALESCE(m.site_id, 'clmtp_sable') = 'clmtp_sable');
  IF v_ambigus IS NOT NULL THEN
    RAISE WARNING 'lots_achat : lots laisses a clmtp_sable alors que le stock de l''article est tenu par un autre site (identifiant partage entre sites), a affecter a la main : %', v_ambigus;
  END IF;
  UPDATE public.lots_achat l SET site_id = x.site_id
    FROM (SELECT m.article_id, min(m.site_id) AS site_id FROM public.mouvements m
           WHERE m.type = 'entree' GROUP BY m.article_id
          HAVING count(DISTINCT COALESCE(m.site_id, 'clmtp_sable')) = 1) x
   WHERE x.article_id = l.article_id AND x.site_id <> 'clmtp_sable'
     AND COALESCE(l.site_id, 'clmtp_sable') = 'clmtp_sable'
     AND NOT EXISTS (SELECT 1 FROM public.stock_overrides s WHERE s.article_id = l.article_id);
  GET DIAGNOSTICS v_receptions = ROW_COUNT;
  IF v_stock + v_receptions > 0 THEN
    RAISE NOTICE 'lots_achat : % lot(s) rattache(s) au site de leur article, % au site de leurs receptions.', v_stock, v_receptions;
  END IF;
END $$;

-- ── 1. stock_overrides : site obligatoire, cle (article_id, site_id) ─────────
UPDATE public.stock_overrides SET site_id = 'clmtp_sable' WHERE site_id IS NULL;
ALTER TABLE public.stock_overrides ALTER COLUMN site_id SET NOT NULL;

DO $$
DECLARE v_pk text; v_colonnes text[];
BEGIN
  SELECT c.conname,
         ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num, ord)
               JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.num ORDER BY k.ord)
    INTO v_pk, v_colonnes
    FROM pg_constraint c
   WHERE c.conrelid = 'public.stock_overrides'::regclass AND c.contype = 'p';
  IF v_pk IS NULL OR v_colonnes <> ARRAY['article_id', 'site_id'] THEN
    -- Si une cle etrangere inconnue s'appuie sur l'ancienne cle, le DROP echoue et
    -- toute la migration est annulee : c'est voulu (rien n'est casse en silence).
    IF v_pk IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.stock_overrides DROP CONSTRAINT %I', v_pk);
    END IF;
    ALTER TABLE public.stock_overrides ADD CONSTRAINT stock_overrides_pkey PRIMARY KEY (article_id, site_id);
  END IF;
END $$;
-- La contrainte unique (article_id, site_id) d'origine est conservee : elle double
-- la cle primaire, mais le retour arriere et l'ancien client (onConflict) s'y appuient.

-- Stock jamais negatif. L'ancien client n'empechait pas une sortie superieure au
-- stock : des lignes negatives peuvent donc exister en production (non verifiable
-- d'ici). La contrainte est posee NOT VALID (elle s'applique a toute ecriture
-- nouvelle) puis validee seulement si aucune ligne existante ne la viole.
DO $$
DECLARE v_negatifs integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.stock_overrides'::regclass
                   AND conname = 'stock_overrides_stock_non_negatif') THEN
    ALTER TABLE public.stock_overrides
      ADD CONSTRAINT stock_overrides_stock_non_negatif CHECK (stock >= 0) NOT VALID;
  END IF;
  SELECT count(*) INTO v_negatifs FROM public.stock_overrides WHERE stock < 0;
  IF v_negatifs = 0 THEN
    ALTER TABLE public.stock_overrides VALIDATE CONSTRAINT stock_overrides_stock_non_negatif;
  ELSE
    RAISE WARNING 'stock_overrides : % ligne(s) a stock negatif, contrainte laissee NOT VALID. Corriger via corriger_stock() puis rejouer la migration.', v_negatifs;
  END IF;
END $$;

-- ── 2. Seuils dans une table separee ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.seuils_stock (
  article_id text NOT NULL,
  site_id text NOT NULL,
  seuil_min numeric(14,3) NOT NULL DEFAULT 2 CHECK (seuil_min >= 0),
  seuil_min_equivalence numeric(14,3) NOT NULL DEFAULT 1 CHECK (seuil_min_equivalence >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (article_id, site_id));

-- Reprise des seuils de l'ancien client, tels qu'il les LISAIT :
--   seuil_min NULL             -> minimum du catalogue du site (p.min), 0 a defaut ;
--   seuil_min_equivalence NULL -> 0 (« ?? 0 » de l'ancien client), jamais 1.
-- Tant que definir_seuil() n'existe pas (premiere application, ou retour arriere joue
-- entre-temps), stock_overrides est la source de verite : ses valeurs remplacent celles
-- de seuils_stock. Sur un simple rejeu, seuils_stock fait foi : rien n'est ecrase.
-- Les lignes de stock creees par les fonctions portent le seuil de seuils_stock, ou
-- NULL/NULL s'il n'y en a pas : un rejeu ne fabrique donc aucun seuil.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'definir_seuil') THEN
    INSERT INTO public.seuils_stock AS t (article_id, site_id, seuil_min, seuil_min_equivalence)
    SELECT s.article_id, s.site_id, GREATEST(COALESCE(s.seuil_min, c.stock_min, 0), 0), GREATEST(COALESCE(s.seuil_min_equivalence, 0), 0)
      FROM public.stock_overrides s
      LEFT JOIN public.catalogues c ON c.site_id = s.site_id AND c.article_id = s.article_id
     WHERE s.seuil_min IS NOT NULL OR s.seuil_min_equivalence IS NOT NULL
    ON CONFLICT (article_id, site_id) DO UPDATE
      SET seuil_min = EXCLUDED.seuil_min, seuil_min_equivalence = EXCLUDED.seuil_min_equivalence, updated_at = now()
      WHERE (t.seuil_min, t.seuil_min_equivalence) IS DISTINCT FROM (EXCLUDED.seuil_min, EXCLUDED.seuil_min_equivalence);
  ELSE
    INSERT INTO public.seuils_stock (article_id, site_id, seuil_min, seuil_min_equivalence)
    SELECT s.article_id, s.site_id, GREATEST(COALESCE(s.seuil_min, c.stock_min, 0), 0), GREATEST(COALESCE(s.seuil_min_equivalence, 0), 0)
      FROM public.stock_overrides s
      LEFT JOIN public.catalogues c ON c.site_id = s.site_id AND c.article_id = s.article_id
     WHERE s.seuil_min IS NOT NULL OR s.seuil_min_equivalence IS NOT NULL
    ON CONFLICT (article_id, site_id) DO NOTHING;
  END IF;
END $$;

-- numeric accepte NaN, integer non : « NaN >= 0 » est VRAI en Postgres, les CHECK ci-dessus ne l'arretent pas.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT q.nom_table, string_agg(format('%I <> ''NaN''', q.colonne), ' AND ' ORDER BY a.attnum) AS condition
             FROM (VALUES ('stock_overrides', 'stock'), ('stock_overrides', 'seuil_min'), ('stock_overrides', 'seuil_min_equivalence'),
                   ('seuils_stock', 'seuil_min'), ('seuils_stock', 'seuil_min_equivalence'),
                   ('mouvements', 'quantite'), ('mouvements', 'stock_avant'), ('mouvements', 'stock_apres'),
                   ('lots_achat', 'qty_initiale'), ('lots_achat', 'qty_restante'),
                   ('catalogues', 'stock'), ('catalogues', 'stock_min'), ('prix_fournisseurs', 'quantite_min')) q(nom_table, colonne)
             JOIN pg_attribute a ON a.attrelid = to_regclass('public.' || q.nom_table) AND a.attname = q.colonne AND NOT a.attisdropped
            WHERE NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = a.attrelid AND c.conname = q.nom_table || '_quantites_finies')
            GROUP BY q.nom_table ORDER BY q.nom_table LOOP
    EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (%s)', t.nom_table, t.nom_table || '_quantites_finies', t.condition);
  END LOOP;
END $$;

COMMENT ON COLUMN public.stock_overrides.seuil_min IS
  'DEPRECIE : source de verite = seuils_stock. Conserve pour la lecture par l''ancien client ; tenu a jour par definir_seuil() quand la ligne existe.';
COMMENT ON COLUMN public.stock_overrides.seuil_min_equivalence IS
  'DEPRECIE : source de verite = seuils_stock. Conserve pour la lecture par l''ancien client ; tenu a jour par definir_seuil() quand la ligne existe.';

ALTER TABLE public.seuils_stock ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS seuils_stock_select ON public.seuils_stock;
CREATE POLICY seuils_stock_select ON public.seuils_stock FOR SELECT
  USING ((auth.uid() IS NOT NULL) AND ((site_id = public.get_my_site()) OR public.is_admin()));
-- Ecriture par definir_seuil() UNIQUEMENT : une ecriture directe contournait la validation
-- (seuil negatif, article vide) et laissait diverger les colonnes lues par l'ancien client.
DROP POLICY IF EXISTS seuils_stock_write ON public.seuils_stock;
REVOKE ALL ON public.seuils_stock FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.seuils_stock TO authenticated;
GRANT ALL ON public.seuils_stock TO service_role;

-- ── 3. lots_achat : site obligatoire ─────────────────────────────────────────
-- Les lots herites ont ete rattaches a leur site en section 0 bis ; ceux qui restent sans
-- site prennent le defaut 'clmtp_sable'.
UPDATE public.lots_achat SET site_id = 'clmtp_sable' WHERE site_id IS NULL;
ALTER TABLE public.lots_achat ALTER COLUMN site_id SET NOT NULL;
-- Plus de site par defaut : l'ancien client n'envoie jamais site_id, son INSERT de lot est donc
-- refuse (23502) pour tous les roles. Sinon le lot passait seul (mouvement et stock refuses) et
-- celui d'un admin d'un autre site partait en silence sur clmtp_sable.
ALTER TABLE public.lots_achat ALTER COLUMN site_id DROP DEFAULT;

-- ── 4. ordres_reparation : version pour le verrou optimiste ──────────────────
ALTER TABLE public.ordres_reparation ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;

CREATE OR REPLACE FUNCTION public.wms_incrementer_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.version := OLD.version + 1;   -- toujours, y compris pour une ecriture directe de l'ancien client
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_ordres_reparation_version ON public.ordres_reparation;
CREATE TRIGGER trg_ordres_reparation_version BEFORE UPDATE ON public.ordres_reparation
  FOR EACH ROW EXECUTE FUNCTION public.wms_incrementer_version();

-- ── 4 bis. mouvements : n° de BL fournisseur et auteur ───────────────────────
-- num_bl : entrees seulement, NULL si absent. Le fournisseur existait deja (mouvements.fournisseur).
-- auteur : « Prénom Nom » du compte connecte, note par le serveur au moment de l'ecriture : l'alerte
-- de doublon doit dire QUI a saisi, meme si le compte est supprime ensuite. NULL pour l'historique.
ALTER TABLE public.mouvements ADD COLUMN IF NOT EXISTS num_bl text;
ALTER TABLE public.mouvements ADD COLUMN IF NOT EXISTS auteur text;

-- Compteur des numeros d'OR, un par jour (heure de Paris). Ecrit par creer_ordre_reparation()
-- seule : un numero attribue n'est jamais reattribue, meme si l'OR est supprime ensuite
-- (ses mouvements gardent le numero en reference). Aucun droit client, RLS sans politique.
CREATE TABLE IF NOT EXISTS public.wms_compteurs_or (
  jour text PRIMARY KEY,
  dernier integer NOT NULL CHECK (dernier >= 0));
ALTER TABLE public.wms_compteurs_or ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_compteurs_or FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.wms_compteurs_or TO service_role;

-- Anti double envoi : une ligne par validation recue avec une cle (uuid tire par le client). Un
-- renvoi de la meme cle rend le resultat enregistre ici sans rien reecrire. La cle appartient au
-- compte qui l'a envoyee. Purge : voir wms_reserver_cle. Aucun droit client, RLS sans politique.
CREATE TABLE IF NOT EXISTS public.wms_cles_operation (
  utilisateur uuid NOT NULL,
  cle uuid NOT NULL,
  fonction text NOT NULL,
  empreinte text NOT NULL,
  resultat jsonb,
  cree_le timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (utilisateur, cle));
CREATE INDEX IF NOT EXISTS wms_cles_operation_cree_le ON public.wms_cles_operation (cree_le);
ALTER TABLE public.wms_cles_operation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wms_cles_operation FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.wms_cles_operation TO service_role;

-- ── 5. Fonctions internes (jamais exposees : aucun GRANT) ────────────────────
-- Controle d'acces commun. SECURITY DEFINER contourne la RLS : chaque fonction
-- publique l'appelle donc en premier. Renvoie le role de l'appelant.
-- Un site hors de la liste est refuse a tous, admin compris : une ligne posee sur
-- « claisse_rail » + espace ne serait visible d'aucun poste.
CREATE OR REPLACE FUNCTION public.wms_verifier_acces(p_site text, p_roles text[] DEFAULT NULL, p_site_requis boolean DEFAULT true)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  c_sites CONSTANT text[] := ARRAY['clmtp_sable', 'claisse_rail', 'stmf'];
  v_role text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentification requise' USING ERRCODE = '42501', HINT = 'NON_AUTHENTIFIE';
  END IF;
  v_role := public.get_my_role();
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Compte inconnu ou désactivé' USING ERRCODE = '42501', HINT = 'COMPTE_INACTIF';
  END IF;
  IF v_role = 'lecteur' OR (p_roles IS NOT NULL AND NOT (v_role = ANY (p_roles))) THEN
    RAISE EXCEPTION 'Le rôle % n''est pas autorisé à effectuer cette opération', v_role USING ERRCODE = '42501', HINT = 'ROLE_INTERDIT';
  END IF;
  IF NOT p_site_requis THEN RETURN v_role; END IF;
  IF p_site IS NULL OR p_site !~ '\S' THEN
    RAISE EXCEPTION 'Site obligatoire' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF p_site <> ALL (c_sites) OR (NOT public.is_admin() AND p_site IS DISTINCT FROM public.get_my_site()) THEN
    RAISE EXCEPTION 'Accès refusé au site %', left(p_site, 60) USING ERRCODE = '42501', HINT = 'SITE_INTERDIT';
  END IF;
  RETURN v_role;
END $$;

-- Reserve la cle d'une operation. A appeler APRES le controle d'acces et AVANT toute ecriture.
-- Renvoie NULL si l'operation est a faire (ou sans cle), sinon le resultat du premier envoi.
-- Deux envois simultanes : le second attend ici la fin du premier (index unique), puis rend son
-- resultat, ou fait l'operation si le premier a ete annule. Un refus annule aussi la reservation.
-- p_donnees = ce que l'utilisateur a valide, SANS stock_initial (valeur de catalogue, qui peut
-- changer entre deux envois de la meme saisie).
-- Purge au passage, par petits paquets : la conservation (30 jours) doit rester superieure a celle
-- du client (src/clesOperation.js, 7 jours), sinon un renvoi tardif serait compte deux fois.
CREATE OR REPLACE FUNCTION public.wms_reserver_cle(p_fonction text, p_cle uuid, p_donnees jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  c_conservation CONSTANT interval := interval '30 days';
  c_purge_max CONSTANT integer := 100;
  v_empreinte text; v_existante public.wms_cles_operation;
BEGIN
  IF p_cle IS NULL THEN RETURN NULL; END IF;
  v_empreinte := encode(sha256(convert_to(p_donnees::text, 'UTF8')), 'hex');
  INSERT INTO public.wms_cles_operation (utilisateur, cle, fonction, empreinte)
  VALUES (auth.uid(), p_cle, p_fonction, v_empreinte) ON CONFLICT (utilisateur, cle) DO NOTHING;
  IF FOUND THEN
    DELETE FROM public.wms_cles_operation c USING (
      SELECT o.utilisateur, o.cle FROM public.wms_cles_operation o
       WHERE o.cree_le < now() - c_conservation ORDER BY o.cree_le LIMIT c_purge_max FOR UPDATE SKIP LOCKED) vieille
     WHERE c.utilisateur = vieille.utilisateur AND c.cle = vieille.cle;
    RETURN NULL;
  END IF;
  SELECT * INTO v_existante FROM public.wms_cles_operation c WHERE c.utilisateur = auth.uid() AND c.cle = p_cle;
  IF v_existante.fonction IS DISTINCT FROM p_fonction OR v_existante.empreinte IS DISTINCT FROM v_empreinte
     OR v_existante.resultat IS NULL THEN
    RAISE EXCEPTION 'Cette validation a déjà servi pour une opération différente : rien n''a été enregistré, recommencez la saisie'
      USING ERRCODE = 'WMS06', HINT = 'CLE_REUTILISEE';
  END IF;
  RETURN v_existante.resultat;
END $$;

-- Enregistre le resultat d'une operation reservee (sans effet sans cle).
CREATE OR REPLACE FUNCTION public.wms_conclure_cle(p_cle uuid, p_resultat jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF p_cle IS NOT NULL THEN
    UPDATE public.wms_cles_operation c SET resultat = p_resultat WHERE c.utilisateur = auth.uid() AND c.cle = p_cle;
  END IF;
  RETURN p_resultat;
END $$;

-- Forme d'un identifiant d'article NOUVEAU (un identifiant deja en base reste utilisable tel
-- quel) : ni vide, ni blanc en bordure (retour chariot de douchette), ni demesure. Sans ce
-- controle, « H-ESP » + CR creait un article fantome invisible a l'ecran.
CREATE OR REPLACE FUNCTION public.wms_verifier_article(p_article_id text)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF p_article_id IS NULL OR p_article_id !~ '\S' THEN
    RAISE EXCEPTION 'Article obligatoire' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF length(p_article_id) > 200 OR p_article_id ~ '^\s' OR p_article_id ~ '\s$' THEN
    RAISE EXCEPTION 'Identifiant d''article invalide (blanc ou retour à la ligne en bordure, ou plus de 200 caractères) : %', left(p_article_id, 60)
      USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
END $$;

-- N° de BL tel qu'enregistre : blancs de bord retires (espace insecable d'un copier-coller et retour
-- chariot de douchette compris), NULL si vide, 100 caracteres au plus.
CREATE OR REPLACE FUNCTION public.wms_num_bl(p_num_bl text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE
  c_longueur_max CONSTANT integer := 100;   -- meme borne que le client (src/numeroBl.js)
  v text := NULLIF(btrim(p_num_bl, E' \t\n\r\f\x0b\u00a0\u2007\u202f\ufeff'), '');
BEGIN
  IF length(v) > c_longueur_max THEN
    RAISE EXCEPTION 'N° de BL trop long (% caractères au maximum)', c_longueur_max USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  RETURN v;
END $$;

-- Forme de COMPARAISON d'un n° de BL ou d'un fournisseur : sans casse ni espaces, '' si absent.
CREATE OR REPLACE FUNCTION public.wms_cle_texte(p_texte text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(upper(regexp_replace(p_texte, '[\s\u00a0\u2007\u202f\ufeff]+', '', 'g')), '')
$$;

-- Nombre fini entre 0 et p_max, NULL si absent ou vide. « NaN > 0 » est VRAI en Postgres :
-- le controle se fait par encadrement, pas par « < 0 ».
CREATE OR REPLACE FUNCTION public.wms_nombre(p_texte text, p_max numeric, p_champ text)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE v numeric;
BEGIN
  IF p_texte IS NULL OR p_texte = '' THEN RETURN NULL; END IF;
  BEGIN
    v := p_texte::numeric;
  EXCEPTION WHEN data_exception THEN
    v := 'NaN';
  END;
  IF NOT (v >= 0 AND v <= p_max) THEN
    RAISE EXCEPTION '% : nombre entre 0 et % attendu', p_champ, p_max USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  RETURN v;
END $$;

-- Quantite au millieme (metres, litres, kilos) : NULL si absente, sinon la valeur sans zeros inutiles
-- (2.000 -> 2 : meme empreinte anti double envoi). Plus de 3 decimales : REFUS, car l'ecriture dans une
-- colonne numeric(14,3) arrondirait sans le dire. Le signe est controle par l'appelant.
-- Le plafond est celui des anciennes colonnes entieres : il tient dans numeric(14,3) et garde le retour arriere possible.
CREATE OR REPLACE FUNCTION public.wms_quantite(p_valeur numeric, p_champ text)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE c_max CONSTANT numeric := 2147483647;
BEGIN
  IF p_valeur IS NULL THEN RETURN NULL; END IF;
  -- Encadrement : refuse aussi NaN et l'infini.
  IF NOT (p_valeur >= -c_max AND p_valeur <= c_max) THEN
    RAISE EXCEPTION '% : quantité invalide ou trop grande (% au maximum)', p_champ, c_max USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF p_valeur <> round(p_valeur, 3) THEN
    RAISE EXCEPTION '% : 3 décimales au maximum', p_champ USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  RETURN trim_scale(p_valeur);
END $$;

-- Quantite lue dans du JSON : 2, 2.0, "2.000" -> 2. Une valeur illisible est rendue telle quelle.
CREATE OR REPLACE FUNCTION public.wms_quantite_json(p_valeur jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF jsonb_typeof(p_valeur) IN ('number', 'string') THEN RETURN to_jsonb(trim_scale((p_valeur #>> '{}')::numeric)); END IF;
  RETURN p_valeur;
EXCEPTION WHEN data_exception THEN
  RETURN p_valeur;
END $$;

-- Tableau JSON dont la quantite de chaque objet (champ p_champ) est mise sous sa forme unique, sans p_ignore.
CREATE OR REPLACE FUNCTION public.wms_lignes_empreinte(p_lignes jsonb, p_champ text, p_ignore text)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_agg(CASE WHEN jsonb_typeof(e.l) <> 'object' THEN e.l
                        WHEN e.l ? p_champ THEN (e.l - p_ignore) || jsonb_build_object(p_champ, public.wms_quantite_json(e.l -> p_champ))
                        ELSE e.l - p_ignore END ORDER BY e.rang)
    FROM jsonb_array_elements(p_lignes) WITH ORDINALITY e(l, rang)
$$;

-- Quantite dans un message affiche a l'utilisateur : virgule, sans zeros inutiles.
CREATE OR REPLACE FUNCTION public.wms_texte_quantite(p_valeur numeric)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT replace(trim_scale(p_valeur)::text, '.', ',')
$$;

-- Date reelle (ni texte libre, ni infinity), NULL si absente ou vide.
CREATE OR REPLACE FUNCTION public.wms_date(p_texte text, p_champ text)
RETURNS timestamptz LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE v timestamptz;
BEGIN
  IF p_texte IS NULL OR p_texte = '' THEN RETURN NULL; END IF;
  BEGIN
    v := p_texte::timestamptz;
  EXCEPTION WHEN data_exception THEN
    v := NULL;
  END;
  IF v IS NULL OR NOT isfinite(v) THEN
    RAISE EXCEPTION '% : date invalide', p_champ USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  RETURN v;
END $$;

-- Une piece d'OR est « sortie » au sens du client (veracite JavaScript) : toute valeur autre
-- que absent, null, false, 0 ou "". Sert aux lignes heritees ; les nouvelles sont booleennes.
CREATE OR REPLACE FUNCTION public.wms_piece_sortie(p_piece jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_typeof(p_piece) = 'object'
     AND COALESCE(p_piece -> 'sortie', 'null'::jsonb) NOT IN ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb)
$$;

-- Forme de la liste de pieces d'un OR : tableau d'OBJETS (un null ou un nombre faisait planter
-- la liste des OR de tout le site), identifiant en texte non vide, « sortie » absent ou booleen.
-- p_sortie_interdite : a la creation aucune piece n'est deja sortie.
CREATE OR REPLACE FUNCTION public.wms_verifier_pieces(p_pieces jsonb, p_sortie_interdite boolean)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE c_max_pieces CONSTANT integer := 500;
BEGIN
  IF p_pieces IS NULL OR jsonb_typeof(p_pieces) <> 'array' THEN
    RAISE EXCEPTION '« pieces » doit être un tableau' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF jsonb_array_length(p_pieces) > c_max_pieces THEN
    RAISE EXCEPTION 'Trop de pièces (% au maximum)', c_max_pieces USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_pieces) e(p)
              WHERE jsonb_typeof(e.p) <> 'object'
                 OR jsonb_typeof(e.p -> 'id') IS DISTINCT FROM 'string' OR (e.p ->> 'id') !~ '\S'
                 OR COALESCE(jsonb_typeof(e.p -> 'sortie'), 'null') NOT IN ('null', 'boolean')) THEN
    RAISE EXCEPTION 'Chaque pièce doit être un objet avec un identifiant « id » en texte, et « sortie » absent ou booléen' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  -- Plus de 3 decimales : refus a la saisie plutot qu'au moment de la sortie. Une quantite illisible, nulle ou
  -- hors bornes reste refusee, comme avant, par la sortie de la piece.
  PERFORM public.wms_quantite(x.q, 'Quantité de la pièce ' || left(x.id, 60))
     FROM (SELECT e.p ->> 'id' AS id, CASE WHEN jsonb_typeof(public.wms_quantite_json(e.p -> 'qte')) = 'number'
                                           THEN (public.wms_quantite_json(e.p -> 'qte') #>> '{}')::numeric END AS q
             FROM jsonb_array_elements(p_pieces) e(p)) x
    WHERE abs(x.q) <= 2147483647;
  IF p_sortie_interdite AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_pieces) e(p) WHERE public.wms_piece_sortie(e.p)) THEN
    RAISE EXCEPTION 'Une pièce ne se marque sortie que par une sortie de stock : créez l''ordre puis sortez la pièce' USING ERRCODE = 'WMS04', HINT = 'PIECE_DEJA_SORTIE';
  END IF;
END $$;

-- Verrouille (en la creant au besoin) la ligne de stock et renvoie le stock courant.
-- A la creation, le stock de depart est celui du catalogue du site s'il y figure (connu du
-- serveur) ; p_stock_initial ne sert qu'a defaut (catalogue statique de clmtp_sable, inconnu
-- du serveur). Si l'historique de l'article s'arretait sur un autre stock (ligne supprimee
-- par « retour au stock catalogue »), l'ecart est trace par un mouvement de reprise : le
-- stock reste explicable par l'historique.
DROP FUNCTION IF EXISTS public.wms_verrouiller_stock(text, text, integer);   -- quantites entieres
CREATE OR REPLACE FUNCTION public.wms_verrouiller_stock(p_site text, p_article_id text, p_stock_initial numeric)
RETURNS numeric LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_stock numeric; v_initial numeric; v_cree integer := 0; v_dernier record;
BEGIN
  PERFORM public.wms_quantite(p_stock_initial, 'Stock initial');
  SELECT s.stock INTO v_stock FROM public.stock_overrides s
   WHERE s.article_id = p_article_id AND s.site_id = p_site FOR UPDATE;
  IF FOUND THEN RETURN v_stock; END IF;

  PERFORM public.wms_verifier_article(p_article_id);
  -- Meme verrou que definir_seuil() : la creation de la ligne et la pose d'un seuil ne se croisent pas.
  PERFORM pg_advisory_xact_lock(hashtextextended('wms.stock:' || p_site || ':' || p_article_id, 0));
  LOOP
    v_initial := GREATEST(COALESCE(
      (SELECT c.stock FROM public.catalogues c WHERE c.site_id = p_site AND c.article_id = p_article_id),
      p_stock_initial, 0), 0);
    -- Colonnes de seuil depreciees : reprises de seuils_stock, sinon NULL (= pas de seuil
    -- personnalise pour l'ancien client), jamais le defaut 2/1 de la table.
    INSERT INTO public.stock_overrides (article_id, site_id, stock, seuil_min, seuil_min_equivalence)
    VALUES (p_article_id, p_site, v_initial,
            (SELECT t.seuil_min FROM public.seuils_stock t WHERE t.article_id = p_article_id AND t.site_id = p_site),
            (SELECT t.seuil_min_equivalence FROM public.seuils_stock t WHERE t.article_id = p_article_id AND t.site_id = p_site))
    ON CONFLICT (article_id, site_id) DO NOTHING;
    GET DIAGNOSTICS v_cree = ROW_COUNT;
    SELECT s.stock INTO v_stock FROM public.stock_overrides s
     WHERE s.article_id = p_article_id AND s.site_id = p_site FOR UPDATE;
    EXIT WHEN FOUND;   -- absente seulement si elle vient d'etre supprimee en parallele : on recommence
  END LOOP;

  IF v_cree = 1 THEN
    SELECT m.stock_apres, m.article_name INTO v_dernier FROM public.mouvements m
     WHERE m.article_id = p_article_id AND COALESCE(m.site_id, 'clmtp_sable') = p_site
     ORDER BY m.id DESC LIMIT 1;
    IF FOUND AND v_dernier.stock_apres <> v_stock THEN
      INSERT INTO public.mouvements (created_at, type, article_id, article_name, fournisseur, quantite, stock_avant, stock_apres,
                                     motif, reference, site_id, num_bdc, cout_fifo, prix_unitaire)
      VALUES (clock_timestamp(), CASE WHEN v_stock > v_dernier.stock_apres THEN 'entree' ELSE 'sortie' END,
              p_article_id, v_dernier.article_name, '',
              abs(v_stock - v_dernier.stock_apres), v_dernier.stock_apres, v_stock,
              'Reprise du stock catalogue (ligne de stock supprimée)', 'REPRISE', p_site, '', 0, NULL);
    END IF;
  END IF;
  RETURN v_stock;
END $$;

-- Coeur atomique d'un mouvement, SANS controle d'acces (fait par l'appelant).
-- REGLE D'ARRONDI DU COUT : prix x quantite est additionne EXACTEMENT (numeric) sur tous les lots de la sortie,
-- puis arrondi UNE fois au centime (0,005 vers le haut) en ecrivant mouvements.cout_fifo. L'ecart est donc d'un
-- demi-centime au plus par mouvement : n sorties valent le lot a n x 0,005 pres, jamais plus.
-- p_consommer_fifo est conserve dans la signature mais IGNORE : toute sortie consomme ses
-- lots, sinon un appelant sortait du stock en laissant les lots (et leur valeur) intacts.
DROP FUNCTION IF EXISTS public.wms_mouvement(text, text, text, text, integer, integer, text, text, text, text, numeric, boolean);
DROP FUNCTION IF EXISTS public.wms_mouvement(text, text, text, text, integer, integer, text, text, text, text, numeric, boolean, boolean);
DROP FUNCTION IF EXISTS public.wms_mouvement(text, text, text, text, integer, integer, text, text, text, text, numeric, boolean, boolean, text);
CREATE OR REPLACE FUNCTION public.wms_mouvement(
  p_site text, p_article_id text, p_article_name text, p_type text, p_quantite numeric,
  p_stock_initial numeric, p_motif text, p_reference text, p_num_bdc text, p_fournisseur text,
  p_prix_unitaire numeric, p_consommer_fifo boolean, p_reference_serveur boolean DEFAULT false,
  p_num_bl text DEFAULT NULL)
RETURNS public.mouvements LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  c_stock_max CONSTANT numeric := 2147483647;   -- meme plafond que wms_quantite
  c_prix_max CONSTANT numeric := 100000000;
  c_texte_max CONSTANT integer := 262144;
  v_avant numeric; v_apres numeric; v_reste numeric; v_prise numeric;
  v_quantite CONSTANT numeric := public.wms_quantite(p_quantite, 'Quantité pour ' || left(COALESCE(p_article_id, '?'), 60));
  v_cout numeric := 0; v_lot record; v_mouvement public.mouvements;
  v_num_bl text := public.wms_num_bl(p_num_bl);
BEGIN
  IF p_type IS NULL OR p_type NOT IN ('entree', 'sortie') THEN
    RAISE EXCEPTION 'Type de mouvement invalide : % (attendu entree ou sortie)', left(COALESCE(p_type, 'NULL'), 60) USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF v_quantite IS NULL OR v_quantite <= 0 THEN
    RAISE EXCEPTION 'Quantité invalide pour % : elle doit être un nombre strictement positif', left(COALESCE(p_article_id, '?'), 60) USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  -- Encadrement : refuse aussi NaN et Infinity (« NaN < 0 » est faux, « NaN > 0 » est vrai).
  IF p_prix_unitaire IS NOT NULL AND NOT (p_prix_unitaire >= 0 AND p_prix_unitaire <= c_prix_max) THEN
    RAISE EXCEPTION 'Prix unitaire invalide pour % : montant entre 0 et % attendu', left(p_article_id, 60), c_prix_max USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF GREATEST(length(p_article_name), length(p_motif), length(p_reference), length(p_num_bdc), length(p_fournisseur)) > c_texte_max THEN
    RAISE EXCEPTION 'Texte trop long (% caractères au maximum par champ)', c_texte_max USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;

  -- Refus plutot qu'oubli silencieux : un BL perdu sans le dire fausserait la recherche de doublons.
  IF p_type = 'sortie' AND v_num_bl IS NOT NULL THEN
    RAISE EXCEPTION 'Le n° de BL ne concerne que les entrées de stock' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;

  -- References ecrites par le serveur seul (correction d'inventaire, reprise) : un poste ne peut
  -- pas deguiser une entree ordinaire en correction d'inventaire.
  IF NOT p_reference_serveur AND upper(btrim(COALESCE(p_reference, ''))) IN ('INVENTAIRE', 'REPRISE', 'INITIAL') THEN
    RAISE EXCEPTION 'Référence réservée : %', upper(btrim(p_reference)) USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;

  v_avant := public.wms_verrouiller_stock(p_site, p_article_id, p_stock_initial);

  IF p_type = 'entree' THEN
    IF v_avant + v_quantite > c_stock_max THEN
      RAISE EXCEPTION 'Quantité trop grande pour % : le stock dépasserait %', left(p_article_id, 60), c_stock_max USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
    END IF;
    v_apres := v_avant + v_quantite;
    IF v_apres < 0 THEN
      -- Stock negatif herite de l'ancien client : la contrainte « stock >= 0 » refuserait l'ecriture.
      RAISE EXCEPTION 'Le stock de % est négatif (%) : régularisez-le par une correction d''inventaire avant de saisir ce mouvement', left(p_article_id, 60), public.wms_texte_quantite(v_avant)
        USING ERRCODE = 'WMS01', HINT = 'STOCK_NEGATIF',
              DETAIL = jsonb_build_object('article_id', p_article_id, 'site_id', p_site, 'stock', trim_scale(v_avant))::text;
    END IF;
  ELSE
    IF v_quantite > v_avant THEN
      RAISE EXCEPTION 'Stock insuffisant pour % : disponible %, demandé %', left(p_article_id, 60), public.wms_texte_quantite(v_avant), public.wms_texte_quantite(v_quantite)
        USING ERRCODE = 'WMS01', HINT = 'STOCK_INSUFFISANT',
              DETAIL = jsonb_build_object('article_id', p_article_id, 'site_id', p_site, 'disponible', trim_scale(v_avant), 'demande', v_quantite)::text;
    END IF;
    v_apres := v_avant - v_quantite;
    -- Valorisation FIFO sur les lots du MEME site : on consomme ce qui est disponible,
    -- une quantite non couverte par les lots est valorisee a 0.
    v_reste := v_quantite;
    FOR v_lot IN
      SELECT l.id, l.qty_restante, l.prix_unitaire FROM public.lots_achat l
       WHERE l.article_id = p_article_id AND l.site_id = p_site
         AND NOT COALESCE(l.clos, false) AND l.qty_restante > 0
       ORDER BY l.date_achat, l.id FOR UPDATE
    LOOP
      EXIT WHEN v_reste <= 0;
      v_prise := LEAST(v_reste, v_lot.qty_restante);
      UPDATE public.lots_achat SET qty_restante = qty_restante - v_prise, clos = (qty_restante - v_prise = 0)
       WHERE id = v_lot.id;
      v_cout := v_cout + v_prise * v_lot.prix_unitaire;
      v_reste := v_reste - v_prise;
    END LOOP;
  END IF;

  -- Une entree avec un prix cree le lot d'achat, mais seulement pour les roles que la politique
  -- lots_achat_write autorise a en ecrire (admin, magasinier, magasinier_preparateur). SECURITY
  -- DEFINER contourne la RLS : sans ce controle, un technicien ou un preparateur fabriquait par
  -- cette fonction un lot (donc un prix de valorisation) que la table lui refuse en direct.
  -- Pour eux l'entree est enregistree, prix conserve sur le mouvement, SANS lot : c'est le
  -- comportement de la production (l'insertion du lot y etait refusee par la RLS). Leurs ecrans
  -- (scanner, OR) n'envoient d'ailleurs aucun prix. La consommation FIFO d'une sortie, elle,
  -- reste ouverte a tous les roles : le reste d'un lot decoule du mouvement, pas d'une saisie.
  IF p_type = 'entree' AND p_prix_unitaire > 0
     AND (public.is_admin() OR public.get_my_role() IN ('magasinier', 'magasinier_preparateur')) THEN
    INSERT INTO public.lots_achat (created_at, article_id, article_name, fournisseur, date_achat, qty_initiale, qty_restante,
                                   prix_unitaire, reference_bon, notes, clos, site_id)
    VALUES (clock_timestamp(), p_article_id, COALESCE(NULLIF(btrim(p_article_name), ''), p_article_id), COALESCE(p_fournisseur, ''),
            (clock_timestamp() AT TIME ZONE 'Europe/Paris')::date, v_quantite, v_quantite,
            p_prix_unitaire, COALESCE(NULLIF(btrim(p_reference), ''), v_num_bl, ''), COALESCE(p_motif, ''), false, p_site);
  END IF;

  UPDATE public.stock_overrides SET stock = v_apres, updated_at = clock_timestamp()
   WHERE article_id = p_article_id AND site_id = p_site;

  -- created_at = heure REELLE de l'ecriture (sous verrou de la ligne de stock), pas le debut de
  -- la transaction : l'historique lu par date suit l'ordre reel des mouvements d'un article.
  INSERT INTO public.mouvements (created_at, type, article_id, article_name, fournisseur, quantite, stock_avant, stock_apres,
                                 motif, reference, site_id, num_bdc, cout_fifo, prix_unitaire, num_bl, auteur)
  VALUES (clock_timestamp(), p_type, p_article_id, COALESCE(NULLIF(btrim(p_article_name), ''), p_article_id), COALESCE(p_fournisseur, ''),
          v_quantite, v_avant, v_apres,
          COALESCE(NULLIF(btrim(p_motif), ''), CASE p_type WHEN 'entree' THEN 'Réception fournisseur' ELSE 'Consommation' END),
          COALESCE(p_reference, ''), p_site, COALESCE(p_num_bdc, ''), round(v_cout, 2), p_prix_unitaire, v_num_bl,
          (SELECT NULLIF(btrim(concat_ws(' ', u.prenom, u.nom)), '') FROM public.utilisateurs u WHERE u.auth_id = auth.uid()))
  RETURNING * INTO v_mouvement;
  RETURN v_mouvement;
END $$;

-- Garde des lots d'achat, pour TOUTE ecriture (les fonctions ci-dessus comprises) : quantites
-- et prix possibles. Pour un poste (ecriture directe), le reste d'un lot est en plus protege :
-- il n'est modifie que par une sortie de stock, sous verrou, dans la meme transaction que le
-- mouvement. Un reste ecrit en valeur absolue depuis un ecran effacait une sortie passee entre-temps.
CREATE OR REPLACE FUNCTION public.wms_garder_lot() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT (NEW.prix_unitaire >= 0 AND NEW.prix_unitaire <= 100000000) THEN
    RAISE EXCEPTION 'Lot d''achat : prix unitaire invalide' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- Encadrement par un plafond : « NaN <= 0 » est faux.
    IF NOT (NEW.qty_initiale > 0 AND NEW.qty_initiale <= 2147483647) OR NEW.qty_restante < 0 OR NEW.qty_restante > NEW.qty_initiale THEN
      RAISE EXCEPTION 'Lot d''achat : quantités impossibles (achat %, reste %)', NEW.qty_initiale, NEW.qty_restante USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
    END IF;
    -- Identifiant toujours tire de la sequence pour un poste : un id choisi reservait les
    -- prochains numeros et faisait echouer (23505) les receptions de TOUS les sites.
    IF current_user IN ('authenticated', 'anon') THEN
      NEW.id := nextval('public.lots_achat_id_seq');
    END IF;
    RETURN NEW;
  END IF;
  IF current_user IN ('authenticated', 'anon')
     AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.created_at IS DISTINCT FROM OLD.created_at) THEN
    RAISE EXCEPTION 'L''identifiant et la date de création d''un lot d''achat ne se modifient pas' USING ERRCODE = '42501', HINT = 'LOT_PROTEGE';
  END IF;
  IF NEW.qty_restante < 0 OR NEW.qty_restante > GREATEST(OLD.qty_restante, NEW.qty_initiale) THEN
    RAISE EXCEPTION 'Lot d''achat : quantités impossibles (achat %, reste %)', NEW.qty_initiale, NEW.qty_restante USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF current_user IN ('authenticated', 'anon')
     AND (NEW.qty_restante IS DISTINCT FROM OLD.qty_restante OR NEW.clos IS DISTINCT FROM OLD.clos
          OR NEW.qty_initiale IS DISTINCT FROM OLD.qty_initiale OR NEW.article_id IS DISTINCT FROM OLD.article_id
          OR NEW.site_id IS DISTINCT FROM OLD.site_id) THEN
    RAISE EXCEPTION 'Le reste d''un lot d''achat n''est modifié que par une sortie de stock' USING ERRCODE = '42501', HINT = 'LOT_PROTEGE';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_lots_achat_garde ON public.lots_achat;
CREATE TRIGGER trg_lots_achat_garde BEFORE INSERT OR UPDATE ON public.lots_achat
  FOR EACH ROW EXECUTE FUNCTION public.wms_garder_lot();

-- Suppression d'un mouvement par un non-admin : refus EXPLICITE. La politique seule renvoyait
-- « 0 ligne supprimee » sans erreur, et l'ecran retirait la ligne comme si elle etait supprimee.
CREATE OR REPLACE FUNCTION public.wms_refuser_suppression_mouvement() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') AND NOT COALESCE(public.is_admin(), false) THEN
    RAISE EXCEPTION 'Seul un administrateur peut supprimer un mouvement' USING ERRCODE = '42501', HINT = 'ROLE_INTERDIT';
  END IF;
  RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION public.wms_garder_utilisateur() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') AND NOT COALESCE(public.is_admin(), false) THEN
    RAISE EXCEPTION 'Seul un administrateur peut modifier un compte utilisateur' USING ERRCODE = '42501', HINT = 'ROLE_INTERDIT';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_mouvements_suppression ON public.mouvements;
CREATE TRIGGER trg_mouvements_suppression BEFORE DELETE ON public.mouvements
  FOR EACH STATEMENT EXECUTE FUNCTION public.wms_refuser_suppression_mouvement();

-- ── 6. Fonctions exposees au client (RPC) ────────────────────────────────────
-- p_cle (facultative) : cle anti double envoi, voir wms_reserver_cle.
-- p_num_bl (facultatif) : n° de BL du fournisseur, entrees seulement (refuse sur une sortie).
-- Anciennes signatures (sans p_cle, sans p_num_bl, quantites entieres) : CREATE OR REPLACE en ferait des surcharges (appels ambigus).
DROP FUNCTION IF EXISTS public.appliquer_mouvement(text, text, text, text, integer, integer, text, text, text, text, numeric, boolean);
DROP FUNCTION IF EXISTS public.appliquer_mouvements(text, jsonb, text, text, text, text, boolean);
DROP FUNCTION IF EXISTS public.appliquer_mouvement(text, text, text, text, integer, integer, text, text, text, text, numeric, boolean, uuid);
DROP FUNCTION IF EXISTS public.appliquer_mouvements(text, jsonb, text, text, text, text, boolean, uuid);
DROP FUNCTION IF EXISTS public.appliquer_mouvement(text, text, text, text, integer, integer, text, text, text, text, numeric, boolean, uuid, text);
DROP FUNCTION IF EXISTS public.creer_ordre_reparation(text, jsonb);
DROP FUNCTION IF EXISTS public.sortir_piece_ordre(bigint, text, integer, text, text, boolean);
DROP FUNCTION IF EXISTS public.sortir_piece_ordre(bigint, text, integer, text, text, boolean, uuid);
DROP FUNCTION IF EXISTS public.corriger_stock(text, text, integer, text, text, integer);

-- Entree ou sortie atomique. Renvoie {"mouvement": {ligne mouvements}, "stock": nombre}.
-- Quantites : 3 decimales au plus (wms_quantite), au-dela refus.
CREATE OR REPLACE FUNCTION public.appliquer_mouvement(
  p_site text, p_article_id text, p_article_name text, p_type text, p_quantite numeric,
  p_stock_initial numeric DEFAULT NULL, p_motif text DEFAULT '', p_reference text DEFAULT '',
  p_num_bdc text DEFAULT '', p_fournisseur text DEFAULT '', p_prix_unitaire numeric DEFAULT NULL,
  p_consommer_fifo boolean DEFAULT true, p_cle uuid DEFAULT NULL, p_num_bl text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_mouvement public.mouvements; v_deja jsonb;
BEGIN
  PERFORM public.wms_verifier_acces(p_site);
  v_deja := public.wms_reserver_cle('appliquer_mouvement', p_cle, jsonb_build_array(
    p_site, p_article_id, p_article_name, p_type, trim_scale(p_quantite), p_motif, p_reference, p_num_bdc, p_fournisseur,
    p_prix_unitaire, p_consommer_fifo, public.wms_num_bl(p_num_bl)));
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  v_mouvement := public.wms_mouvement(p_site, p_article_id, p_article_name, p_type, p_quantite, p_stock_initial,
                                      p_motif, p_reference, p_num_bdc, p_fournisseur, p_prix_unitaire, true, false, p_num_bl);
  RETURN public.wms_conclure_cle(p_cle, jsonb_build_object('mouvement', to_jsonb(v_mouvement), 'stock', v_mouvement.stock_apres));
END $$;

-- Lot de mouvements, tout ou rien. Chaque ligne : {article_id, article_name, quantite,
-- stock_initial?, fournisseur?, prix_unitaire?, type?, motif?, reference?, num_bdc?, num_bl?} ;
-- les champs absents d'une ligne prennent la valeur des parametres communs.
-- Verrous pris par article_id croissant : deux lots concurrents ne s'interbloquent pas.
-- Renvoie {"mouvements": [dans l'ordre des lignes recues], "stocks": {article_id: stock final}}.
CREATE OR REPLACE FUNCTION public.appliquer_mouvements(
  p_site text, p_lignes jsonb, p_type text DEFAULT NULL, p_motif text DEFAULT '', p_reference text DEFAULT '',
  p_num_bdc text DEFAULT '', p_consommer_fifo boolean DEFAULT true, p_cle uuid DEFAULT NULL, p_num_bl text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_max_lignes CONSTANT integer := 500;
  v_ligne record; v_quantite numeric; v_initial numeric; v_prix numeric; v_fifo boolean;
  v_mouvement public.mouvements; v_par_rang jsonb := '{}'::jsonb; v_stocks jsonb := '{}'::jsonb;
  v_deja jsonb;
BEGIN
  PERFORM public.wms_verifier_acces(p_site);
  IF p_lignes IS NULL OR jsonb_typeof(p_lignes) <> 'array' OR jsonb_array_length(p_lignes) = 0 THEN
    RAISE EXCEPTION 'p_lignes doit être un tableau JSON non vide' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF jsonb_array_length(p_lignes) > c_max_lignes THEN
    RAISE EXCEPTION 'Trop de lignes (% au maximum)', c_max_lignes USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  v_deja := public.wms_reserver_cle('appliquer_mouvements', p_cle, jsonb_build_array(
    p_site, p_type, p_motif, p_reference, p_num_bdc, p_consommer_fifo, public.wms_num_bl(p_num_bl),
    public.wms_lignes_empreinte(p_lignes, 'quantite', 'stock_initial')));
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  FOR v_ligne IN
    SELECT e.l, e.rang FROM jsonb_array_elements(p_lignes) WITH ORDINALITY e(l, rang)
     ORDER BY (CASE WHEN jsonb_typeof(e.l) = 'object' THEN e.l ->> 'article_id' END) COLLATE "C", e.rang
  LOOP
    BEGIN
      IF jsonb_typeof(v_ligne.l) <> 'object' THEN RAISE invalid_text_representation; END IF;
      -- Un identifiant d'article est un TEXTE : un objet ou un tableau JSON ne designe aucun article.
      IF jsonb_typeof(v_ligne.l -> 'article_id') IS DISTINCT FROM 'string' THEN RAISE invalid_text_representation; END IF;
      v_quantite := (v_ligne.l ->> 'quantite')::numeric;
      v_initial := (v_ligne.l ->> 'stock_initial')::numeric;
      v_prix := NULLIF(v_ligne.l ->> 'prix_unitaire', '')::numeric;
      v_fifo := COALESCE((v_ligne.l ->> 'consommer_fifo')::boolean, p_consommer_fifo);
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'Ligne % : objet attendu, avec article_id en texte, quantite, stock_initial et prix_unitaire numériques', v_ligne.rang
        USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
    END;
    v_mouvement := public.wms_mouvement(
      p_site, v_ligne.l ->> 'article_id', v_ligne.l ->> 'article_name', COALESCE(v_ligne.l ->> 'type', p_type),
      v_quantite, v_initial, COALESCE(v_ligne.l ->> 'motif', p_motif), COALESCE(v_ligne.l ->> 'reference', p_reference),
      COALESCE(v_ligne.l ->> 'num_bdc', p_num_bdc), v_ligne.l ->> 'fournisseur', v_prix, true, false,
      COALESCE(v_ligne.l ->> 'num_bl', p_num_bl));
    v_par_rang := v_par_rang || jsonb_build_object(v_ligne.rang::text, to_jsonb(v_mouvement));
    v_stocks := v_stocks || jsonb_build_object(v_mouvement.article_id, v_mouvement.stock_apres);
  END LOOP;
  RETURN public.wms_conclure_cle(p_cle, jsonb_build_object(
    'mouvements', (SELECT jsonb_agg(r.value ORDER BY r.key::integer) FROM jsonb_each(v_par_rang) r),
    'stocks', v_stocks));
END $$;

-- Entrees deja enregistrees avec ce n° de BL, pour ALERTER avant une nouvelle saisie (jamais un
-- blocage : un BL porte legitimement deux lots du meme article). Lecture seule. Doublon = meme site,
-- meme article, meme BL, meme fournisseur, sans casse ni espaces ; si le fournisseur manque d'un cote,
-- la ligne est rendue quand meme avec fournisseur_inconnu = true.
-- p_articles : [{article_id, fournisseur?}]. Renvoie {"total": n, "doublons": [les 20 plus recents]}.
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
           NOT bool_or(d.fournisseur <> '' AND d.fournisseur = public.wms_cle_texte(m.fournisseur)) AS fournisseur_inconnu
      FROM public.mouvements m JOIN demandes d ON d.article_id = m.article_id
     WHERE m.type = 'entree' AND m.num_bl IS NOT NULL AND COALESCE(m.site_id, 'clmtp_sable') = p_site
       AND public.wms_cle_texte(m.num_bl) = v_num_bl
       AND (d.fournisseur = '' OR public.wms_cle_texte(m.fournisseur) IN ('', d.fournisseur))
     GROUP BY m.id
  )
  SELECT jsonb_build_object(
           'total', (SELECT count(*) FROM trouves),
           'doublons', COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC, r.id DESC)
                                   FROM (SELECT * FROM trouves ORDER BY created_at DESC, id DESC LIMIT c_max_rendus) r), '[]'::jsonb))
    INTO v_resultat;
  RETURN v_resultat;
END $$;

-- Correction d'inventaire (ecran Stocks). mouvements.type n'accepte que entree/sortie :
-- l'ecart est trace comme une entree (ecart positif) ou une sortie (ecart negatif),
-- motif « Correction d'inventaire », reference 'INVENTAIRE'. Une correction a la baisse
-- consomme les lots FIFO comme toute sortie : les lots ouverts ne valorisent jamais plus de
-- pieces qu'il n'y en a en stock. Ecart nul : aucun mouvement.
-- Renvoie {"mouvement": {ligne} | null, "stock": nombre}.
CREATE OR REPLACE FUNCTION public.corriger_stock(
  p_site text, p_article_id text, p_nouveau_stock numeric, p_motif text DEFAULT '',
  p_article_name text DEFAULT NULL, p_stock_initial numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_avant numeric; v_ecart numeric; v_nouveau numeric; v_nom text; v_mouvement public.mouvements;
BEGIN
  PERFORM public.wms_verifier_acces(p_site, ARRAY['admin', 'magasinier', 'magasinier_preparateur']);
  v_nouveau := public.wms_quantite(p_nouveau_stock, 'Nouveau stock');
  IF v_nouveau IS NULL OR v_nouveau < 0 THEN
    RAISE EXCEPTION 'Le nouveau stock doit être un nombre positif ou nul' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  v_avant := public.wms_verrouiller_stock(p_site, p_article_id, p_stock_initial);
  v_ecart := v_nouveau - v_avant;
  IF v_ecart = 0 THEN
    RETURN jsonb_build_object('mouvement', NULL, 'stock', v_avant);
  END IF;
  IF abs(v_ecart) > 2147483647 THEN
    RAISE EXCEPTION 'Écart de stock trop grand' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  v_nom := COALESCE(
    NULLIF(btrim(p_article_name), ''),
    (SELECT c.nom FROM public.catalogues c WHERE c.site_id = p_site AND c.article_id = p_article_id),
    (SELECT m.article_name FROM public.mouvements m WHERE m.site_id = p_site AND m.article_id = p_article_id ORDER BY m.id DESC LIMIT 1),
    p_article_id);
  v_mouvement := public.wms_mouvement(
    p_site, p_article_id, v_nom, CASE WHEN v_ecart > 0 THEN 'entree' ELSE 'sortie' END, abs(v_ecart), NULL,
    'Correction d''inventaire' || COALESCE(' — ' || NULLIF(btrim(p_motif), ''), ''), 'INVENTAIRE', '', '', NULL, true, true);
  RETURN jsonb_build_object('mouvement', to_jsonb(v_mouvement), 'stock', v_mouvement.stock_apres);
END $$;

-- Remplace le DELETE direct de l'ecran Stocks (retour au stock catalogue / suppression
-- d'article), devenu impossible. Limite au site demande. Renvoie true si une ligne a ete supprimee.
-- La trace est ecrite a la recreation de la ligne (mouvement « Reprise du stock catalogue »).
CREATE OR REPLACE FUNCTION public.supprimer_stock(p_site text, p_article_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.wms_verifier_acces(p_site, ARRAY['admin', 'magasinier', 'magasinier_preparateur']);
  DELETE FROM public.stock_overrides WHERE article_id = p_article_id AND site_id = p_site;
  RETURN FOUND;
END $$;

-- Seuil d'alerte : n'ecrit JAMAIS le stock et ne cree jamais de ligne stock_overrides.
-- Un parametre NULL conserve la valeur existante ; a la creation de la ligne il prend
-- p_defaut_* (seuil du catalogue affiche par le poste), sinon 2 / 1. Les p_defaut_* ne
-- remplacent JAMAIS une valeur en base : un poste dont la liste est perimee n'ecrase plus
-- le seuil pose par un autre poste en modifiant l'autre champ.
DROP FUNCTION IF EXISTS public.definir_seuil(text, text, integer, integer);
DROP FUNCTION IF EXISTS public.definir_seuil(text, text, integer, integer, integer, integer);
CREATE OR REPLACE FUNCTION public.definir_seuil(
  p_article_id text, p_site_id text, p_seuil_min numeric, p_seuil_min_equivalence numeric,
  p_defaut_seuil_min numeric DEFAULT NULL, p_defaut_seuil_min_equivalence numeric DEFAULT NULL)
RETURNS public.seuils_stock LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_seuil public.seuils_stock;
BEGIN
  PERFORM public.wms_verifier_acces(p_site_id);
  PERFORM public.wms_quantite(s, 'Seuil') FROM unnest(ARRAY[p_seuil_min, p_seuil_min_equivalence, p_defaut_seuil_min, p_defaut_seuil_min_equivalence]) s;
  IF p_seuil_min < 0 OR p_seuil_min_equivalence < 0 OR p_defaut_seuil_min < 0 OR p_defaut_seuil_min_equivalence < 0 THEN
    RAISE EXCEPTION 'Les seuils doivent être positifs ou nuls' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF p_article_id IS NULL OR (
       NOT EXISTS (SELECT 1 FROM public.stock_overrides s WHERE s.article_id = p_article_id AND s.site_id = p_site_id)
       AND NOT EXISTS (SELECT 1 FROM public.seuils_stock t WHERE t.article_id = p_article_id AND t.site_id = p_site_id)) THEN
    PERFORM public.wms_verifier_article(p_article_id);
  END IF;
  -- Meme verrou que la creation de la ligne de stock : dans les deux ordres, la ligne creee
  -- en parallele porte le seuil pose ici.
  PERFORM pg_advisory_xact_lock(hashtextextended('wms.stock:' || p_site_id || ':' || p_article_id, 0));
  INSERT INTO public.seuils_stock AS s (article_id, site_id, seuil_min, seuil_min_equivalence)
  VALUES (p_article_id, p_site_id, COALESCE(p_seuil_min, p_defaut_seuil_min, 2), COALESCE(p_seuil_min_equivalence, p_defaut_seuil_min_equivalence, 1))
  ON CONFLICT (article_id, site_id) DO UPDATE
    SET seuil_min = COALESCE(p_seuil_min, s.seuil_min),
        seuil_min_equivalence = COALESCE(p_seuil_min_equivalence, s.seuil_min_equivalence),
        updated_at = now()
  RETURNING s.* INTO v_seuil;
  -- Colonnes depreciees tenues a jour pour l'ancien client, UNIQUEMENT si la ligne existe deja.
  -- Pas sur une ligne a stock negatif herite : la contrainte « stock >= 0 » (NOT VALID) s'applique
  -- a toute ecriture de la ligne et ferait echouer un seuil qui ne touche pas au stock.
  UPDATE public.stock_overrides SET seuil_min = v_seuil.seuil_min, seuil_min_equivalence = v_seuil.seuil_min_equivalence
   WHERE article_id = p_article_id AND site_id = p_site_id AND stock >= 0;
  RETURN v_seuil;
END $$;

-- Creation d'OR avec numero attribue par le serveur : OR + AAAAMMJJ (heure de Paris) + rang
-- sur 2 chiffres, 3 chiffres et plus au-dela de 99. Le rang suit le compteur du jour ET le plus
-- grand rang deja present (OR crees par l'ancien client) ; un numero mal forme ou demesure en
-- base est ignore : il ne peut pas bloquer la numerotation.
-- p_donnees : machine (obligatoire), immat, type_panne (ou typePanne), technicien, technicien2,
-- priorite, description, pieces (tableau), notes, statut, kilometrage, heures_moteur, type_compteur.
CREATE OR REPLACE FUNCTION public.creer_ordre_reparation(p_site text, p_donnees jsonb, p_cle uuid DEFAULT NULL)
RETURNS public.ordres_reparation LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_essais_max CONSTANT integer := 50;
  d jsonb := COALESCE(p_donnees, '{}'::jsonb);
  v_prefixe text; v_max integer; v_rang integer; v_essai integer := 0; v_ordre public.ordres_reparation;
  v_km integer; v_heures numeric; v_deja jsonb;
BEGIN
  PERFORM public.wms_verifier_acces(p_site);
  IF jsonb_typeof(d) <> 'object' OR (d ->> 'machine') IS NULL OR (d ->> 'machine') !~ '\S'
     OR jsonb_typeof(COALESCE(d -> 'pieces', '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'p_donnees doit être un objet avec « machine » renseignée et « pieces » en tableau' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  PERFORM public.wms_verifier_pieces(COALESCE(d -> 'pieces', '[]'::jsonb), true);
  v_km := round(public.wms_nombre(d ->> 'kilometrage', 2147483647, 'kilometrage'))::integer;
  v_heures := public.wms_nombre(d ->> 'heures_moteur', 10000000, 'heures_moteur');

  -- Hors de la boucle : son bloc unique_violation annulerait la reservation avec l'essai rate.
  v_deja := public.wms_reserver_cle('creer_ordre_reparation', p_cle, jsonb_build_array(p_site,
    CASE WHEN jsonb_typeof(d -> 'pieces') = 'array' THEN d || jsonb_build_object('pieces', public.wms_lignes_empreinte(d -> 'pieces', 'qte', 'qte')) ELSE d END));
  IF v_deja IS NOT NULL THEN RETURN jsonb_populate_record(NULL::public.ordres_reparation, v_deja); END IF;

  PERFORM pg_advisory_xact_lock(hashtext('clmtp_wms.numero_or'));
  v_prefixe := 'OR' || to_char(clock_timestamp() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD');
  LOOP
    v_essai := v_essai + 1;
    BEGIN
      SELECT COALESCE(max(substr(o.numero, length(v_prefixe) + 1)::integer), 0) INTO v_max
        FROM public.ordres_reparation o WHERE o.numero ~ ('^' || v_prefixe || '[0-9]{2,6}$');
      INSERT INTO public.wms_compteurs_or AS c (jour, dernier) VALUES (v_prefixe, v_max + 1)
      ON CONFLICT (jour) DO UPDATE SET dernier = GREATEST(c.dernier, v_max) + 1
      RETURNING c.dernier INTO v_rang;
      INSERT INTO public.ordres_reparation (numero, statut, machine, immat, type_panne, technicien, technicien2, priorite,
                                            description, pieces, notes, site_id, kilometrage, heures_moteur, type_compteur)
      VALUES (v_prefixe || CASE WHEN v_rang < 100 THEN lpad(v_rang::text, 2, '0') ELSE v_rang::text END,
              COALESCE(NULLIF(d ->> 'statut', ''), 'ouvert'), d ->> 'machine', COALESCE(d ->> 'immat', ''),
              COALESCE(d ->> 'type_panne', d ->> 'typePanne', ''), COALESCE(d ->> 'technicien', ''),
              COALESCE(d ->> 'technicien2', ''), COALESCE(NULLIF(d ->> 'priorite', ''), 'normale'),
              COALESCE(d ->> 'description', ''), COALESCE(d -> 'pieces', '[]'::jsonb), COALESCE(d ->> 'notes', ''), p_site,
              v_km, v_heures, COALESCE(NULLIF(d ->> 'type_compteur', ''), 'km'))
      RETURNING * INTO v_ordre;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      -- Numero ou identifiant deja pris par une ligne inseree hors de cette fonction : le compteur
      -- et l'insertion sont annules ensemble (aucun numero perdu), puis nouvel essai.
      IF v_essai >= c_essais_max THEN RAISE; END IF;
    END;
  END LOOP;
  PERFORM public.wms_conclure_cle(p_cle, to_jsonb(v_ordre));
  RETURN v_ordre;
END $$;

-- Mise a jour d'OR sous verrou optimiste. p_modifs ne contient QUE les champs a changer, parmi :
-- statut, machine, immat, type_panne (ou typePanne), technicien, technicien2, priorite, description,
-- pieces, notes, date_cloture (ou dateCloture), kilometrage, heures_moteur, type_compteur.
-- statut, priorite et machine ne se vident pas ; une piece deja sortie du stock est figee
-- (ni retiree, ni demarquee, ni requantifiee) et aucune piece ne se marque « sortie » par ici.
-- Renvoie la ligne a jour (version incrementee). WMS02 si la version a change entre-temps.
CREATE OR REPLACE FUNCTION public.maj_ordre_reparation(p_id bigint, p_version_attendue integer, p_modifs jsonb)
RETURNS public.ordres_reparation LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_champs CONSTANT text[] := ARRAY['statut', 'machine', 'immat', 'type_panne', 'technicien', 'technicien2', 'priorite',
    'description', 'pieces', 'notes', 'date_cloture', 'kilometrage', 'heures_moteur', 'type_compteur'];
  m jsonb := COALESCE(p_modifs, '{}'::jsonb);
  v_ordre public.ordres_reparation; v_inconnus text; v_km integer; v_heures numeric; v_cloture timestamptz;
BEGIN
  PERFORM public.wms_verifier_acces(NULL, NULL, false);
  IF p_id IS NULL OR p_version_attendue IS NULL OR jsonb_typeof(m) <> 'object' THEN
    RAISE EXCEPTION 'p_id, p_version_attendue et p_modifs (objet JSON) sont obligatoires' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF m ? 'typePanne' THEN m := (m - 'typePanne') || jsonb_build_object('type_panne', m -> 'typePanne'); END IF;
  IF m ? 'dateCloture' THEN m := (m - 'dateCloture') || jsonb_build_object('date_cloture', m -> 'dateCloture'); END IF;
  SELECT string_agg(left(k, 40), ', ') INTO v_inconnus FROM jsonb_object_keys(m) k WHERE k <> ALL (c_champs);
  IF v_inconnus IS NOT NULL OR (m ? 'pieces' AND jsonb_typeof(m -> 'pieces') <> 'array') THEN
    RAISE EXCEPTION 'Champs non modifiables ou invalides : %', COALESCE(v_inconnus, 'pieces (tableau attendu)') USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF (m ? 'statut' AND jsonb_typeof(m -> 'statut') <> 'string') OR (m ? 'priorite' AND jsonb_typeof(m -> 'priorite') <> 'string')
     OR (m ? 'machine' AND (jsonb_typeof(m -> 'machine') <> 'string' OR (m ->> 'machine') !~ '\S')) THEN
    RAISE EXCEPTION 'statut, priorité et machine sont obligatoires : ils ne peuvent pas être vidés' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF m ? 'pieces' THEN PERFORM public.wms_verifier_pieces(m -> 'pieces', false); END IF;
  v_km := round(public.wms_nombre(m ->> 'kilometrage', 2147483647, 'kilometrage'))::integer;
  v_heures := public.wms_nombre(m ->> 'heures_moteur', 10000000, 'heures_moteur');
  v_cloture := public.wms_date(m ->> 'date_cloture', 'date_cloture');

  -- L'OR d'un autre site est « introuvable » pour un non-admin, exactement comme un id inexistant
  -- (ni son existence ni son site ne sont reveles), et sa ligne n'est pas verrouillee.
  SELECT * INTO v_ordre FROM public.ordres_reparation o
   WHERE o.id = p_id AND (public.is_admin() OR COALESCE(o.site_id, 'clmtp_sable') = public.get_my_site()) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ordre de réparation % introuvable', p_id USING ERRCODE = 'WMS03', HINT = 'ORDRE_INTROUVABLE';
  END IF;
  PERFORM public.wms_verifier_acces(COALESCE(v_ordre.site_id, 'clmtp_sable'));
  IF v_ordre.version <> p_version_attendue THEN
    RAISE EXCEPTION 'L''ordre % a été modifié par un autre poste (version % attendue, version % en base)', v_ordre.numero, p_version_attendue, v_ordre.version
      USING ERRCODE = 'WMS02', HINT = 'CONFLIT_VERSION',
            DETAIL = jsonb_build_object('id', p_id, 'version_attendue', p_version_attendue, 'version_actuelle', v_ordre.version)::text;
  END IF;
  IF m = '{}'::jsonb THEN RETURN v_ordre; END IF;

  -- Pieces sorties : meme ensemble (identifiant, quantite, nombre d'occurrences) avant et apres.
  IF m ? 'pieces' AND EXISTS (
       SELECT 1 FROM (
         SELECT e.p -> 'id' AS id, e.p -> 'qte' AS qte, 1 AS sens
           FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_ordre.pieces) = 'array' THEN v_ordre.pieces ELSE '[]'::jsonb END) e(p)
          WHERE public.wms_piece_sortie(e.p)
         UNION ALL
         SELECT e.p -> 'id', e.p -> 'qte', -1
           FROM jsonb_array_elements(m -> 'pieces') e(p)
          WHERE public.wms_piece_sortie(e.p)) x
        GROUP BY x.id, x.qte HAVING sum(x.sens) <> 0) THEN
    RAISE EXCEPTION 'Les pièces déjà sorties de l''ordre % sont figées : elles ne peuvent être ni retirées, ni démarquées, ni requantifiées, et une pièce ne se marque sortie que par une sortie de stock', v_ordre.numero
      USING ERRCODE = 'WMS04', HINT = 'PIECE_DEJA_SORTIE';
  END IF;

  UPDATE public.ordres_reparation o SET
    statut        = CASE WHEN m ? 'statut' THEN m ->> 'statut' ELSE o.statut END,
    machine       = CASE WHEN m ? 'machine' THEN m ->> 'machine' ELSE o.machine END,
    immat         = CASE WHEN m ? 'immat' THEN COALESCE(m ->> 'immat', '') ELSE o.immat END,
    type_panne    = CASE WHEN m ? 'type_panne' THEN COALESCE(m ->> 'type_panne', '') ELSE o.type_panne END,
    technicien    = CASE WHEN m ? 'technicien' THEN COALESCE(m ->> 'technicien', '') ELSE o.technicien END,
    technicien2   = CASE WHEN m ? 'technicien2' THEN COALESCE(m ->> 'technicien2', '') ELSE o.technicien2 END,
    priorite      = CASE WHEN m ? 'priorite' THEN m ->> 'priorite' ELSE o.priorite END,
    description   = CASE WHEN m ? 'description' THEN COALESCE(m ->> 'description', '') ELSE o.description END,
    pieces        = CASE WHEN m ? 'pieces' THEN m -> 'pieces' ELSE o.pieces END,
    notes         = CASE WHEN m ? 'notes' THEN COALESCE(m ->> 'notes', '') ELSE o.notes END,
    date_cloture  = CASE WHEN m ? 'date_cloture' THEN v_cloture ELSE o.date_cloture END,
    kilometrage   = CASE WHEN m ? 'kilometrage' THEN v_km ELSE o.kilometrage END,
    heures_moteur = CASE WHEN m ? 'heures_moteur' THEN v_heures ELSE o.heures_moteur END,
    type_compteur = CASE WHEN m ? 'type_compteur' THEN COALESCE(NULLIF(m ->> 'type_compteur', ''), 'km') ELSE o.type_compteur END
  WHERE o.id = p_id
  RETURNING * INTO v_ordre;
  RETURN v_ordre;
END $$;

-- Sortie d'une piece deja inscrite sur un OR : stock + mouvement + marquage de la piece
-- (sortie:true, dateSortie) dans la MEME transaction. La quantite est lue dans l'OR (pieces[].qte),
-- pas envoyee par le client. Pas de version attendue : la piece est modifiee sous verrou de ligne,
-- deux postes peuvent sortir deux pieces differentes sans conflit ; la meme piece ne sort qu'une fois.
-- Refusee sur un OR termine ou annule (WMS05) : le rouvrir d'abord. Consomme les lots FIFO.
-- Renvoie {"ordre": {ligne a jour}, "mouvement": {ligne}, "stock": nombre}.
CREATE OR REPLACE FUNCTION public.sortir_piece_ordre(
  p_ordre_id bigint, p_article_id text, p_stock_initial numeric DEFAULT NULL, p_article_name text DEFAULT NULL,
  p_fournisseur text DEFAULT NULL, p_consommer_fifo boolean DEFAULT true, p_cle uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ordre public.ordres_reparation; v_site text; v_piece jsonb; v_index integer; v_quantite numeric;
  v_mouvement public.mouvements; v_deja jsonb;
BEGIN
  PERFORM public.wms_verifier_acces(NULL, NULL, false);
  SELECT * INTO v_ordre FROM public.ordres_reparation o
   WHERE o.id = p_ordre_id AND (public.is_admin() OR COALESCE(o.site_id, 'clmtp_sable') = public.get_my_site()) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ordre de réparation % introuvable', COALESCE(p_ordre_id::text, 'NULL') USING ERRCODE = 'WMS03', HINT = 'ORDRE_INTROUVABLE';
  END IF;
  v_site := COALESCE(v_ordre.site_id, 'clmtp_sable');
  PERFORM public.wms_verifier_acces(v_site);
  -- Avant l'etat de l'ordre et de la piece : un renvoi les trouve deja changes par le premier envoi.
  v_deja := public.wms_reserver_cle('sortir_piece_ordre', p_cle, jsonb_build_array(
    p_ordre_id, p_article_id, p_article_name, p_fournisseur, p_consommer_fifo));
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  IF v_ordre.statut IN ('termine', 'annule') THEN
    RAISE EXCEPTION 'L''ordre % est % : aucune sortie de stock tant qu''il n''est pas rouvert', v_ordre.numero,
      CASE v_ordre.statut WHEN 'termine' THEN 'terminé' ELSE 'annulé' END USING ERRCODE = 'WMS05', HINT = 'ORDRE_CLOS';
  END IF;

  -- Premiere occurrence non sortie de la piece ; a defaut une occurrence deja sortie.
  SELECT e.p, (e.rang - 1)::integer INTO v_piece, v_index
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_ordre.pieces) = 'array' THEN v_ordre.pieces ELSE '[]'::jsonb END)
         WITH ORDINALITY e(p, rang)
   WHERE jsonb_typeof(e.p) = 'object' AND e.p ->> 'id' = p_article_id
   ORDER BY public.wms_piece_sortie(e.p), e.rang
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La pièce % ne figure pas sur l''ordre %', left(COALESCE(p_article_id, 'NULL'), 60), v_ordre.numero USING ERRCODE = 'WMS03', HINT = 'PIECE_INTROUVABLE';
  END IF;
  IF public.wms_piece_sortie(v_piece) THEN
    RAISE EXCEPTION 'La pièce % est déjà sortie pour l''ordre %', left(p_article_id, 60), v_ordre.numero USING ERRCODE = 'WMS04', HINT = 'PIECE_DEJA_SORTIE';
  END IF;
  BEGIN
    v_quantite := (v_piece ->> 'qte')::numeric;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    v_quantite := NULL;   -- refuse plus bas par wms_mouvement (quantite invalide)
  END;

  v_mouvement := public.wms_mouvement(
    v_site, p_article_id, COALESCE(NULLIF(btrim(p_article_name), ''), v_piece ->> 'name'), 'sortie', v_quantite, p_stock_initial,
    'OR ' || v_ordre.numero || ' — ' || COALESCE(v_ordre.machine, ''), v_ordre.numero, '',
    COALESCE(p_fournisseur, v_piece ->> 'fournisseur'), NULL, true);

  UPDATE public.ordres_reparation o
     SET pieces = jsonb_set(o.pieces, ARRAY[v_index::text], v_piece || jsonb_build_object(
           'sortie', true, 'dateSortie', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
   WHERE o.id = p_ordre_id
  RETURNING * INTO v_ordre;
  RETURN public.wms_conclure_cle(p_cle, jsonb_build_object(
    'ordre', to_jsonb(v_ordre), 'mouvement', to_jsonb(v_mouvement), 'stock', v_mouvement.stock_apres));
END $$;

-- ── 7. Droits d'execution ────────────────────────────────────────────────────
-- Supabase accorde EXECUTE a anon/authenticated par defaut sur toute nouvelle fonction :
-- on retire tout (PUBLIC, anon, authenticated) puis on n'ouvre que les fonctions RPC.
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature, p.proname FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('wms_incrementer_version', 'wms_verifier_acces', 'wms_verrouiller_stock', 'wms_mouvement',
                                'wms_verifier_article', 'wms_nombre', 'wms_date', 'wms_garder_lot', 'wms_refuser_suppression_mouvement', 'wms_garder_utilisateur',
                                'wms_piece_sortie', 'wms_verifier_pieces', 'wms_reserver_cle', 'wms_conclure_cle',
                                'wms_num_bl', 'wms_cle_texte', 'chercher_doublons_bl',
                                'wms_quantite', 'wms_quantite_json', 'wms_lignes_empreinte', 'wms_texte_quantite',
                                'appliquer_mouvement', 'appliquer_mouvements', 'corriger_stock', 'supprimer_stock',
                                'definir_seuil', 'creer_ordre_reparation', 'maj_ordre_reparation', 'sortir_piece_ordre')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    IF f.proname NOT LIKE 'wms\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.signature);
    END IF;
  END LOOP;
END $$;

-- Fonctions d'identite heritees (SECURITY DEFINER, search_path = public) : pg_temp implicite est
-- cherche en PREMIER pour les tables, une table temporaire « utilisateurs » y usurpait un role.
-- pg_temp est place explicitement en dernier ; la fonction trigger n'est appelable par personne.
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature, p.prorettype = 'trigger'::regtype AS declencheur FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('get_my_role', 'get_my_site', 'is_admin', 'prevent_utilisateurs_priv_self_escalation')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', f.signature);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f.signature);
    IF f.declencheur THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f.signature);
    END IF;
  END LOOP;
END $$;

-- ── 8. Droits de table et politiques ─────────────────────────────────────────
-- Generique : vaut aussi pour les tables de production absentes de la baseline de test.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM authenticated;
-- MAINTAIN (PostgreSQL 17, compris dans GRANT ALL) : autorise LOCK ... ACCESS EXCLUSIVE, VACUUM FULL,
-- CLUSTER, REINDEX. Un lecteur figeait ainsi le stock de tous les sites.
DO $$ BEGIN
  IF current_setting('server_version_num')::integer >= 170000 THEN
    EXECUTE 'REVOKE MAINTAIN ON ALL TABLES IN SCHEMA public FROM authenticated';
  END IF;
END $$;
-- setval() exige UPDATE sur la sequence : sans ce retrait, n'importe quel compte (lecteur compris)
-- repositionnait un compteur et bloquait les ecritures de tous les sites. USAGE (nextval) reste.
REVOKE UPDATE ON ALL SEQUENCES IN SCHEMA public FROM authenticated;
REVOKE ALL ON public.wms_compteurs_or FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.wms_cles_operation FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.seuils_stock FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON public.seuils_stock FROM authenticated;

-- utilisateurs : seul un admin modifie une fiche. La politique d'origine laisse chacun modifier
-- la sienne (nom, email), lecteur et compte desactive compris ; le client ne le fait jamais.
-- Refus EXPLICITE par declencheur (la politique reste celle d'origine).
DROP TRIGGER IF EXISTS trg_utilisateurs_garde ON public.utilisateurs;
CREATE TRIGGER trg_utilisateurs_garde BEFORE UPDATE ON public.utilisateurs
  FOR EACH ROW EXECUTE FUNCTION public.wms_garder_utilisateur();

-- ordres_reparation : creation et modification par les fonctions UNIQUEMENT (numero attribue par
-- le serveur, verrou optimiste, pieces sorties figees). Une ecriture directe renumerotait un OR,
-- bloquait la numerotation de tous les sites ou re-sortait une piece. La suppression reste directe.
REVOKE INSERT, UPDATE ON public.ordres_reparation FROM authenticated;
DROP POLICY IF EXISTS ordres_reparation_write ON public.ordres_reparation;
DROP POLICY IF EXISTS ordres_reparation_delete ON public.ordres_reparation;
CREATE POLICY ordres_reparation_delete ON public.ordres_reparation FOR DELETE
  USING ((auth.uid() IS NOT NULL) AND (public.get_my_role() <> 'lecteur')
         AND ((COALESCE(site_id, 'clmtp_sable') = public.get_my_site()) OR public.is_admin()));

-- stock_overrides : lecture seule pour le client, ecriture uniquement par les fonctions.
REVOKE INSERT, UPDATE, DELETE ON public.stock_overrides FROM authenticated;
DROP POLICY IF EXISTS stock_overrides_write ON public.stock_overrides;

-- mouvements : historique ecrit uniquement par les fonctions (un INSERT direct permettrait
-- de fabriquer un historique incoherent avec le stock), jamais modifie, supprimable par un admin seul
-- (refus explicite pour les autres : declencheur trg_mouvements_suppression).
REVOKE INSERT, UPDATE ON public.mouvements FROM authenticated;
DROP POLICY IF EXISTS mouvements_write ON public.mouvements;
DROP POLICY IF EXISTS mouvements_delete_admin ON public.mouvements;
CREATE POLICY mouvements_delete_admin ON public.mouvements FOR DELETE
  USING ((auth.uid() IS NOT NULL) AND public.is_admin());

-- lots_achat : memes roles qu'avant, desormais cloisonnes par site (admin : tous les sites).
-- Le nouveau client DOIT envoyer site_id a l'insertion d'un lot (defaut 'clmtp_sable' sinon).
-- Quantites, prix et reste des lots : declencheur trg_lots_achat_garde.
DROP POLICY IF EXISTS lots_achat_select ON public.lots_achat;
CREATE POLICY lots_achat_select ON public.lots_achat FOR SELECT
  USING ((auth.uid() IS NOT NULL) AND (public.is_admin()
         OR (public.get_my_role() IN ('magasinier', 'magasinier_preparateur') AND site_id = public.get_my_site())));
DROP POLICY IF EXISTS lots_achat_write ON public.lots_achat;
CREATE POLICY lots_achat_write ON public.lots_achat FOR ALL
  USING ((auth.uid() IS NOT NULL) AND (public.is_admin()
         OR (public.get_my_role() IN ('magasinier', 'magasinier_preparateur') AND site_id = public.get_my_site())))
  WITH CHECK ((auth.uid() IS NOT NULL) AND (public.is_admin()
         OR (public.get_my_role() IN ('magasinier', 'magasinier_preparateur') AND site_id = public.get_my_site())));

-- ── 9. Statistiques (STATS_SETUP.sql) ─────────────────────────────────────────
-- Elles convertissaient les quantites en BIGINT : une somme decimale y serait arrondie en silence. Le type
-- rendu change, d'ou DROP puis CREATE. Chaque fonction n'est refaite que si elle est deja installee.
-- Les corrections ecrites par le serveur (references INVENTAIRE et REPRISE) ne sont pas des consommations : exclues
-- des quantites, couts et nombres de sorties. COALESCE : une sortie heritee a reference NULL reste comptee.
-- stats_top_consommateurs ne les voit pas (jointure sur le n° d'OR). Aucune de ces fonctions ne compte les entrees.
-- Rejouer STATS_SETUP.sql APRES cette migration echoue ou retablit l'ancien calcul : ne pas le faire.
DO $stats$
BEGIN
  IF to_regprocedure('public.stats_top_produits(integer,text,integer)') IS NOT NULL THEN
    DROP FUNCTION public.stats_top_produits(integer, text, integer);
    CREATE FUNCTION public.stats_top_produits(p_days integer DEFAULT 90, p_site text DEFAULT NULL, p_limit integer DEFAULT 20)
    RETURNS TABLE(article_id text, article_name text, total_qte numeric, total_cout numeric, nb_sorties bigint)
    LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $f$
    BEGIN
      IF NOT is_admin() THEN RAISE EXCEPTION 'Accès réservé aux administrateurs'; END IF;
      RETURN QUERY
      SELECT m.article_id, max(m.article_name), sum(m.quantite)::numeric, COALESCE(sum(m.cout_fifo), 0), count(*)::bigint
        FROM mouvements m
       WHERE m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND (p_days IS NULL OR m.created_at >= now() - make_interval(days => p_days))
         AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site)
       GROUP BY m.article_id ORDER BY 3 DESC LIMIT p_limit;
    END $f$;
  END IF;

  IF to_regprocedure('public.stats_top_consommateurs(integer,text,text,integer)') IS NOT NULL THEN
    DROP FUNCTION public.stats_top_consommateurs(integer, text, text, integer);
    CREATE FUNCTION public.stats_top_consommateurs(p_days integer DEFAULT 90, p_site text DEFAULT NULL, p_dim text DEFAULT 'machine', p_limit integer DEFAULT 15)
    RETURNS TABLE(label text, total_qte numeric, total_cout numeric, nb_or bigint)
    LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $f$
    BEGIN
      IF NOT is_admin() THEN RAISE EXCEPTION 'Accès réservé aux administrateurs'; END IF;
      RETURN QUERY
      SELECT COALESCE(NULLIF(CASE WHEN p_dim = 'technicien' THEN o.technicien ELSE o.machine END, ''), '(non renseigné)'),
             sum(m.quantite)::numeric, COALESCE(sum(m.cout_fifo), 0), count(DISTINCT o.numero)::bigint
        FROM mouvements m JOIN ordres_reparation o ON o.numero = m.reference
       WHERE m.type = 'sortie' AND m.reference <> '' AND (p_days IS NULL OR m.created_at >= now() - make_interval(days => p_days))
         AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site)
       GROUP BY 1 ORDER BY 3 DESC LIMIT p_limit;
    END $f$;
  END IF;

  IF to_regprocedure('public.stats_sorties_mensuel(integer,text)') IS NOT NULL THEN
    DROP FUNCTION public.stats_sorties_mensuel(integer, text);
    CREATE FUNCTION public.stats_sorties_mensuel(p_months integer DEFAULT 12, p_site text DEFAULT NULL)
    RETURNS TABLE(mois date, total_qte numeric, total_cout numeric)
    LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $f$
    BEGIN
      IF NOT is_admin() THEN RAISE EXCEPTION 'Accès réservé aux administrateurs'; END IF;
      RETURN QUERY
      WITH months AS (
        SELECT generate_series(date_trunc('month', now()) - make_interval(months => p_months - 1),
                               date_trunc('month', now()), interval '1 month')::date AS mois)
      SELECT mm.mois, COALESCE(sum(m.quantite), 0)::numeric, COALESCE(sum(m.cout_fifo), 0)
        FROM months mm
        LEFT JOIN mouvements m ON m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND date_trunc('month', m.created_at)::date = mm.mois
         AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site)
       GROUP BY mm.mois ORDER BY mm.mois;
    END $f$;
  END IF;

  IF to_regprocedure('public.stats_par_site(integer)') IS NOT NULL THEN
    DROP FUNCTION public.stats_par_site(integer);
    CREATE FUNCTION public.stats_par_site(p_days integer DEFAULT 90)
    RETURNS TABLE(site text, total_qte numeric, total_cout numeric, nb_or bigint)
    LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $f$
    BEGIN
      IF NOT is_admin() THEN RAISE EXCEPTION 'Accès réservé aux administrateurs'; END IF;
      RETURN QUERY
      WITH s AS (
        SELECT COALESCE(m.site_id, 'clmtp_sable') AS lieu, sum(m.quantite) AS q, sum(m.cout_fifo) AS c
          FROM mouvements m WHERE m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND (p_days IS NULL OR m.created_at >= now() - make_interval(days => p_days))
         GROUP BY 1),
      o AS (
        SELECT COALESCE(r.site_id, 'clmtp_sable') AS lieu, count(*) AS n
          FROM ordres_reparation r WHERE (p_days IS NULL OR r.created_at >= now() - make_interval(days => p_days))
         GROUP BY 1)
      SELECT COALESCE(s.lieu, o.lieu), COALESCE(s.q, 0)::numeric, COALESCE(s.c, 0), COALESCE(o.n, 0)::bigint
        FROM s FULL OUTER JOIN o ON o.lieu = s.lieu;
    END $f$;
  END IF;

  IF to_regprocedure('public.stats_kpi(text)') IS NOT NULL THEN
    DROP FUNCTION public.stats_kpi(text);
    CREATE FUNCTION public.stats_kpi(p_site text DEFAULT NULL)
    RETURNS TABLE(sorties_mois numeric, cout_mois numeric, nb_or_mois bigint, ref_top_id text, ref_top_name text, ref_top_qte numeric)
    LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $f$
    DECLARE d timestamptz := date_trunc('month', now());
    BEGIN
      IF NOT is_admin() THEN RAISE EXCEPTION 'Accès réservé aux administrateurs'; END IF;
      RETURN QUERY
      SELECT (SELECT COALESCE(sum(m.quantite), 0)::numeric FROM mouvements m
               WHERE m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND m.created_at >= d AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site)),
             (SELECT COALESCE(sum(m.cout_fifo), 0) FROM mouvements m
               WHERE m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND m.created_at >= d AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site)),
             (SELECT count(*)::bigint FROM ordres_reparation r
               WHERE r.created_at >= d AND (p_site IS NULL OR COALESCE(r.site_id, 'clmtp_sable') = p_site)),
             t.article, t.nom, t.qte
        FROM (SELECT m.article_id AS article, max(m.article_name) AS nom, sum(m.quantite)::numeric AS qte
                FROM mouvements m WHERE m.type = 'sortie' AND COALESCE(m.reference, '') NOT IN ('INVENTAIRE', 'REPRISE') AND m.created_at >= d AND (p_site IS NULL OR COALESCE(m.site_id, 'clmtp_sable') = p_site)
               GROUP BY m.article_id ORDER BY 3 DESC LIMIT 1) t;
    END $f$;
  END IF;
END $stats$;
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('stats_top_produits', 'stats_top_consommateurs', 'stats_sorties_mensuel', 'stats_par_site', 'stats_kpi')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.signature);
  END LOOP;
END $$;

COMMIT;
