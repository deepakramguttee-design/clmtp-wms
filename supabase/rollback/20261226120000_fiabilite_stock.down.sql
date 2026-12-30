-- ════════════════════════════════════════════════════════════════════════════
-- Retour arriere de 20261226120000_fiabilite_stock.sql.
-- Objectif : rendre le schema de nouveau utilisable par l'ANCIEN client (ecritures
-- directes sur stock_overrides et mouvements, numero d'OR calcule cote client).
-- Rejouable. Conserve stocks, mouvements, lots d'achat, OR, catalogues et seuils, mais SUPPRIME DEFINITIVEMENT :
--   - la table wms_compteurs_or (dernier numéro d'OR attribué par jour). CONSÉQUENCE : le numéro d'un OR
--     supprimé peut être réattribué après le retour arrière, y compris si la migration est rejouée ensuite. Les
--     mouvements de l'OR supprimé portent toujours ce numéro en référence : ils se rattacheraient au nouvel OR ;
--   - la table wms_cles_operation (anti double envoi) : une validation restée sans réponse avant le retour
--     arrière et renvoyée après une nouvelle migration serait comptée deux fois ;
--   - la colonne version de ordres_reparation (verrou optimiste) : elle repart à 1 si la migration est rejouée.
-- Pour garder ces valeurs, exporter ces deux tables et cette colonne AVANT de lancer ce script.
--
-- Volontairement NON restaure (aucun client n'en depend, les rendre rouvrirait une faille) :
--   - les droits de table/sequence de anon ;
--   - TRUNCATE / REFERENCES / TRIGGER pour authenticated ;
--   - UPDATE sur les sequences (setval) pour authenticated : USAGE suffit a l'ancien client ;
--   - le search_path « public, pg_temp » des fonctions d'identite (meme comportement, sans la
--     faille de la table temporaire) et le retrait d'EXECUTE sur leur fonction trigger ;
--   - l'ecriture directe de seuils_stock (l'ancien client ne connait pas cette table).
-- Volontairement CONSERVE :
--   - la table seuils_stock : ses valeurs sont DEPLACEES dans les colonnes de seuil de
--     stock_overrides quand la ligne de stock existe (l'ancien client en redevient le seul
--     auteur, et une nouvelle migration les reprendra a jour). Un seuil sans ligne de stock
--     n'a pas d'equivalent dans l'ancien schema : il reste dans seuils_stock, rien n'est perdu ;
--   - les colonnes num_bl et auteur de mouvements, avec leurs valeurs : les n° de BL saisis ne se
--     retrouvent nulle part ailleurs. Facultatives et sans contrainte, elles ne genent pas l'ancien
--     client (il ne les envoie pas : NULL) ; une nouvelle migration les reprend telles quelles ;
--   - les fonctions stats_* avec un total numerique : elles rendent les memes nombres sur des entiers,
--     hors corrections INVENTAIRE et REPRISE, qui restent exclues des sorties.
-- REFUSE aussi s'il existe une quantite non entiere (stock, mouvement, lot, seuil, catalogue, piece d'OR) :
-- l'ancien schema est entier, et ce script n'arrondit jamais.
-- VERROU : comme a l'aller, le retour en integer REECRIT ces tables sous ACCESS EXCLUSIVE jusqu'au COMMIT.
-- REFUSE (tout est annule) si un article est desormais stocke sur plusieurs sites : la cle
-- d'origine (article_id seul) est alors impossible, or l'ancien client en depend (upsert
-- « onConflict: article_id » -> 42P10 sur TOUS les articles ; « Reinitialiser » d'un admin
-- supprimait le stock des autres sites). Voir le message d'erreur pour la marche a suivre.
-- ════════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- Garde-fou AVANT toute modification : article stocke sur plusieurs sites.
DO $$
DECLARE v_nb integer; v_liste text;
BEGIN
  SELECT count(*), string_agg(left(d.article_id, 60), ', ' ORDER BY d.article_id) FILTER (WHERE d.rang <= 20)
    INTO v_nb, v_liste
    FROM (SELECT article_id, row_number() OVER (ORDER BY article_id) AS rang
            FROM public.stock_overrides GROUP BY article_id HAVING count(*) > 1) d;
  IF v_nb > 0 THEN
    RAISE EXCEPTION 'Retour arrière refusé : % article(s) stocké(s) sur plusieurs sites (%). L''ancien client ne sait pas les gérer.', v_nb, v_liste
      USING ERRCODE = 'WMS09', HINT = 'Deux issues : (1) republier un ancien client corrigé (setStockOverride avec site_id et onConflict article_id,site_id ; deleteStockOverride filtré par site_id) et conserver la migration ; (2) exporter puis supprimer les lignes de stock en double (un seul site par article) et relancer ce script.';
  END IF;
END $$;

-- Garde-fou AVANT toute modification : quantite que l'ancien schema (integer) ne peut pas porter.
DO $$
DECLARE c_max CONSTANT numeric := 2147483647; v record; v_nb bigint; v_exemples text; v_liste text;
BEGIN
  FOR v IN SELECT q.nom_table, q.colonne, CASE WHEN q.nom_table = 'prix_fournisseurs' OR NOT EXISTS (
                    SELECT 1 FROM pg_attribute x WHERE x.attrelid = a.attrelid AND x.attname = 'article_id') THEN 'id' ELSE 'article_id' END AS repere
             FROM (VALUES ('stock_overrides', 'stock'), ('stock_overrides', 'seuil_min'), ('stock_overrides', 'seuil_min_equivalence'),
                   ('seuils_stock', 'seuil_min'), ('seuils_stock', 'seuil_min_equivalence'),
                   ('mouvements', 'quantite'), ('mouvements', 'stock_avant'), ('mouvements', 'stock_apres'),
                   ('lots_achat', 'qty_initiale'), ('lots_achat', 'qty_restante'),
                   ('catalogues', 'stock'), ('catalogues', 'stock_min'), ('prix_fournisseurs', 'quantite_min')) q(nom_table, colonne)
             JOIN pg_attribute a ON a.attrelid = to_regclass('public.' || q.nom_table) AND a.attname = q.colonne AND NOT a.attisdropped LOOP
    EXECUTE format('SELECT count(*), string_agg(left(%1$I::text, 60) || '' : '' || %2$I::text, '', '' ORDER BY %1$I) FILTER (WHERE rang <= 5)
                      FROM (SELECT %1$I, %2$I, row_number() OVER (ORDER BY %1$I) AS rang FROM public.%3$I
                             WHERE %2$I::numeric <> trunc(%2$I::numeric) OR NOT (%2$I::numeric BETWEEN -$1 AND $1)) x',
                   v.repere, v.colonne, v.nom_table) INTO v_nb, v_exemples USING c_max;
    IF v_nb > 0 THEN v_liste := concat_ws(' ; ', v_liste, format('%s.%s : %s ligne(s) (%s)', v.nom_table, v.colonne, v_nb, v_exemples)); END IF;
  END LOOP;
  SELECT count(*), string_agg(o.numero, ', ' ORDER BY o.id) FILTER (WHERE o.rang <= 5) INTO v_nb, v_exemples
    FROM (SELECT r.id, r.numero, row_number() OVER (ORDER BY r.id) AS rang FROM public.ordres_reparation r
           WHERE jsonb_typeof(r.pieces) = 'array' AND EXISTS (
             SELECT 1 FROM jsonb_array_elements(r.pieces) e(p)
              WHERE CASE WHEN jsonb_typeof(e.p -> 'qte') = 'number' OR e.p ->> 'qte' ~ '^\s*[0-9]+[.][0-9]+\s*$'
                         THEN (e.p ->> 'qte')::numeric <> trunc((e.p ->> 'qte')::numeric) ELSE false END)) o;
  IF v_nb > 0 THEN v_liste := concat_ws(' ; ', v_liste, format('pièces d''OR : %s ordre(s) (%s)', v_nb, v_exemples)); END IF;
  IF v_liste IS NOT NULL THEN
    RAISE EXCEPTION 'Retour arrière refusé : des quantités ne sont pas entières, l''ancien schéma les fausserait. %', v_liste
      USING ERRCODE = 'WMS09', HINT = 'Rien n''a été modifié et rien n''est arrondi. Gardez la migration, ou exportez puis corrigez ces quantités à la main avant de relancer ce script.';
  END IF;
END $$;

-- ── Fonctions et verrou optimiste ────────────────────────────────────────────
-- Declencheurs d'abord : leurs fonctions ne se suppriment pas tant qu'ils existent.
DROP TRIGGER IF EXISTS trg_lots_achat_garde ON public.lots_achat;
DROP TRIGGER IF EXISTS trg_mouvements_suppression ON public.mouvements;
DROP TRIGGER IF EXISTS trg_utilisateurs_garde ON public.utilisateurs;
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('appliquer_mouvement', 'appliquer_mouvements', 'corriger_stock', 'supprimer_stock',
                                'definir_seuil', 'creer_ordre_reparation', 'maj_ordre_reparation', 'sortir_piece_ordre',
                                'wms_mouvement', 'wms_verrouiller_stock', 'wms_verifier_acces', 'wms_verifier_article',
                                'wms_nombre', 'wms_date', 'wms_garder_lot', 'wms_refuser_suppression_mouvement', 'wms_garder_utilisateur',
                                'wms_piece_sortie', 'wms_verifier_pieces', 'wms_reserver_cle', 'wms_conclure_cle',
                                'wms_num_bl', 'wms_cle_texte', 'chercher_doublons_bl',
                                'wms_quantite', 'wms_quantite_json', 'wms_lignes_empreinte', 'wms_texte_quantite')
  LOOP
    EXECUTE format('DROP FUNCTION %s', f.signature);
  END LOOP;
END $$;
DROP TABLE IF EXISTS public.wms_compteurs_or;
DROP TABLE IF EXISTS public.wms_cles_operation;
DROP TRIGGER IF EXISTS trg_ordres_reparation_version ON public.ordres_reparation;
DROP FUNCTION IF EXISTS public.wms_incrementer_version();
ALTER TABLE public.ordres_reparation DROP COLUMN IF EXISTS version;

-- ── Seuils : retour des valeurs dans les colonnes de l'ancien client ─────────
-- La contrainte « stock >= 0 » tombe AVANT : posee NOT VALID, elle s'applique a toute ecriture
-- d'une ligne, et ferait echouer ce retour des seuils sur un stock negatif herite.
ALTER TABLE public.stock_overrides DROP CONSTRAINT IF EXISTS stock_overrides_stock_non_negatif;
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT k.conrelid::regclass AS nom_table, k.conname FROM pg_constraint k
            WHERE k.connamespace = 'public'::regnamespace AND k.contype = 'c' AND k.conname LIKE '%\_quantites\_finies' LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', c.nom_table, c.conname);
  END LOOP;
END $$;

-- ── Quantites : retour en integer ────────────────────────────────────────────
-- Exact : le garde-fou du debut a verifie que toutes les valeurs sont entieres. Les vues dependantes sont
-- recreees a l'identique, comme a l'aller.
DO $$
DECLARE
  c_type CONSTANT text := 'integer';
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
DO $$ BEGIN
  IF to_regclass('public.seuils_stock') IS NOT NULL THEN
    UPDATE public.stock_overrides s
       SET seuil_min = t.seuil_min, seuil_min_equivalence = t.seuil_min_equivalence
      FROM public.seuils_stock t
     WHERE t.article_id = s.article_id AND t.site_id = s.site_id;
    DELETE FROM public.seuils_stock t USING public.stock_overrides s
     WHERE t.article_id = s.article_id AND t.site_id = s.site_id;
  END IF;
END $$;
COMMENT ON COLUMN public.stock_overrides.seuil_min IS NULL;
COMMENT ON COLUMN public.stock_overrides.seuil_min_equivalence IS NULL;

-- ── stock_overrides : ecriture directe retablie ──────────────────────────────
GRANT INSERT, UPDATE, DELETE ON public.stock_overrides TO authenticated;
DROP POLICY IF EXISTS stock_overrides_write ON public.stock_overrides;
CREATE POLICY stock_overrides_write ON public.stock_overrides FOR ALL
  USING ((auth.uid() IS NOT NULL) AND (get_my_role() <> 'lecteur') AND ((COALESCE(site_id, 'clmtp_sable') = get_my_site()) OR is_admin()))
  WITH CHECK ((auth.uid() IS NOT NULL) AND (get_my_role() <> 'lecteur') AND ((COALESCE(site_id, 'clmtp_sable') = get_my_site()) OR is_admin()));

-- Cle primaire d'origine (article_id seul) : l'ancien client en depend (setStockOverride fait son
-- upsert « onConflict: article_id »). Le garde-fou du debut garantit qu'aucun article n'est stocke
-- sur plusieurs sites ; le test ci-dessous reste par securite.
DO $$
DECLARE v_pk text; v_nb_colonnes integer; v_doublons integer;
BEGIN
  SELECT c.conname, cardinality(c.conkey) INTO v_pk, v_nb_colonnes FROM pg_constraint c
   WHERE c.conrelid = 'public.stock_overrides'::regclass AND c.contype = 'p';
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.stock_overrides'::regclass
                   AND conname = 'stock_overrides_article_site_unique') THEN
    ALTER TABLE public.stock_overrides ADD CONSTRAINT stock_overrides_article_site_unique UNIQUE (article_id, site_id);
  END IF;
  SELECT count(*) INTO v_doublons FROM (SELECT 1 FROM public.stock_overrides GROUP BY article_id HAVING count(*) > 1) d;
  IF v_doublons > 0 THEN
    RAISE EXCEPTION 'stock_overrides : % article(s) présent(s) sur plusieurs sites, retour arrière impossible.', v_doublons USING ERRCODE = 'WMS09';
  ELSIF v_pk IS NULL OR v_nb_colonnes <> 1 THEN
    IF v_pk IS NOT NULL THEN EXECUTE format('ALTER TABLE public.stock_overrides DROP CONSTRAINT %I', v_pk); END IF;
    ALTER TABLE public.stock_overrides ADD CONSTRAINT stock_overrides_pkey PRIMARY KEY (article_id);
    ALTER TABLE public.stock_overrides ALTER COLUMN site_id DROP NOT NULL;
  END IF;
END $$;

-- ── mouvements : politique d'ecriture d'origine ──────────────────────────────
GRANT INSERT, UPDATE ON public.mouvements TO authenticated;
DROP POLICY IF EXISTS mouvements_delete_admin ON public.mouvements;
DROP POLICY IF EXISTS mouvements_write ON public.mouvements;
CREATE POLICY mouvements_write ON public.mouvements FOR ALL
  USING ((auth.uid() IS NOT NULL) AND (get_my_role() <> 'lecteur') AND ((COALESCE(site_id, 'clmtp_sable') = get_my_site()) OR is_admin()))
  WITH CHECK ((auth.uid() IS NOT NULL) AND (get_my_role() <> 'lecteur') AND ((COALESCE(site_id, 'clmtp_sable') = get_my_site()) OR is_admin()));

-- ── ordres_reparation : ecriture directe retablie (numero calcule par l'ancien client) ──
GRANT INSERT, UPDATE ON public.ordres_reparation TO authenticated;
DROP POLICY IF EXISTS ordres_reparation_delete ON public.ordres_reparation;
DROP POLICY IF EXISTS ordres_reparation_write ON public.ordres_reparation;
CREATE POLICY ordres_reparation_write ON public.ordres_reparation FOR ALL
  USING ((auth.uid() IS NOT NULL) AND (get_my_role() <> 'lecteur') AND ((COALESCE(site_id, 'clmtp_sable') = get_my_site()) OR is_admin()))
  WITH CHECK ((auth.uid() IS NOT NULL) AND (get_my_role() <> 'lecteur') AND ((COALESCE(site_id, 'clmtp_sable') = get_my_site()) OR is_admin()));

-- ── lots_achat : politiques d'origine (sans cloisonnement par site) ──────────
ALTER TABLE public.lots_achat ALTER COLUMN site_id DROP NOT NULL;
ALTER TABLE public.lots_achat ALTER COLUMN site_id SET DEFAULT 'clmtp_sable';
DROP POLICY IF EXISTS lots_achat_select ON public.lots_achat;
CREATE POLICY lots_achat_select ON public.lots_achat FOR SELECT
  USING (is_admin() OR get_my_role() IN ('magasinier', 'magasinier_preparateur'));
DROP POLICY IF EXISTS lots_achat_write ON public.lots_achat;
CREATE POLICY lots_achat_write ON public.lots_achat FOR ALL
  USING ((auth.uid() IS NOT NULL) AND get_my_role() IN ('admin', 'magasinier', 'magasinier_preparateur'))
  WITH CHECK ((auth.uid() IS NOT NULL) AND get_my_role() IN ('admin', 'magasinier', 'magasinier_preparateur'));

COMMIT;
