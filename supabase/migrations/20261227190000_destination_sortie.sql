-- Destination d'une sortie : OR, chantier ou autre. S'applique APRÈS 20261227180000_articles_retires.sql. Rejouable.
-- Si 20261226120000 ou 20261227120000 est rejouée seule, rejouer aussi ce fichier : elles recréent les anciennes
-- signatures à côté des nouvelles (appels ambigus).
-- Retour arrière : supabase/rollback/20261227190000_destination_sortie.down.sql
--
-- p_destination : {"type":"or","id":12} | {"type":"chantier","id":"<uuid>"} | {"type":"chantier","nom":"..."} |
--   {"type":"autre","texte":"..."}. « texte » est facultatif sur un OR ou un chantier. Une destination par validation.
-- SORTIE VERS UN OR : la quantité prise consomme d'abord ce qui est prévu et non sorti pour cet article. Prévu 5, pris
-- 2 : 2 sortis, 3 encore prévus. Prévu 2, pris 5 : 5 sortis. Sorti sur l'OR = somme des mouvements, toujours.
-- Aucune clé étrangère vers l'OR ou le chantier : le libellé figé garde l'historique lisible après suppression.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.mouvements
  ADD COLUMN IF NOT EXISTS destination_type text, ADD COLUMN IF NOT EXISTS destination_ordre_id bigint,
  ADD COLUMN IF NOT EXISTS destination_chantier_id uuid, ADD COLUMN IF NOT EXISTS destination_texte text,
  ADD COLUMN IF NOT EXISTS destination_libelle text,
  ADD COLUMN IF NOT EXISTS destination_prevu numeric(14,3);   -- part déjà prévue sur l'OR : rendue au prévu si le mouvement est supprimé
ALTER TABLE public.mouvements DROP CONSTRAINT IF EXISTS mouvements_destination_valide;
ALTER TABLE public.mouvements ADD CONSTRAINT mouvements_destination_valide CHECK (COALESCE(CASE
  WHEN destination_type IS NULL THEN num_nonnulls(destination_ordre_id, destination_chantier_id, destination_texte, destination_libelle, destination_prevu) = 0
  WHEN type <> 'sortie' OR destination_libelle !~ '\S' THEN false
  WHEN destination_type = 'or' THEN destination_ordre_id IS NOT NULL AND destination_chantier_id IS NULL
  WHEN destination_type = 'chantier' THEN destination_ordre_id IS NULL
  WHEN destination_type = 'autre' THEN destination_ordre_id IS NULL AND destination_chantier_id IS NULL AND destination_texte ~ '\S'
  END, false));

-- Contrôle la forme et rend une écriture unique : {type, id?, nom?, texte?}. NULL si absente.
CREATE OR REPLACE FUNCTION public.wms_lire_destination(p_destination jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE
  c_texte_max CONSTANT integer := 500;
  d CONSTANT jsonb := CASE WHEN jsonb_typeof(p_destination) = 'object' THEN jsonb_strip_nulls(p_destination) ELSE p_destination END;
  v_type text; v_id jsonb; v_nom text; v_texte text;   -- id : nombre pour un OR (bigint), texte pour un chantier (uuid)
BEGIN
  IF d IS NULL OR d = 'null'::jsonb THEN RETURN NULL; END IF;
  IF jsonb_typeof(d) = 'object' THEN
    v_type := d ->> 'type';
    v_nom := NULLIF(regexp_replace(d ->> 'nom', '^\s+|\s+$', '', 'g'), '');
    v_texte := NULLIF(regexp_replace(d ->> 'texte', '^\s+|\s+$', '', 'g'), '');
    IF v_type = 'or' AND (d ->> 'id') ~ '^[0-9]{1,18}$' THEN
      v_id := to_jsonb((d ->> 'id')::bigint);
    ELSIF v_type = 'chantier' AND (d ->> 'id') ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
      v_id := to_jsonb((d ->> 'id')::uuid);
    END IF;
    IF v_type IN ('or', 'chantier') AND d ? 'id' AND v_id IS NULL THEN
      RAISE EXCEPTION 'Identifiant % invalide : %', CASE v_type WHEN 'or' THEN 'd''ordre de réparation' ELSE 'de chantier' END, left(d ->> 'id', 60)
        USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
    END IF;
  END IF;
  IF v_type IS NULL OR v_type NOT IN ('or', 'chantier', 'autre')
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(d) k WHERE k <> ALL (CASE v_type WHEN 'or' THEN ARRAY['type', 'id', 'texte']
                  WHEN 'chantier' THEN ARRAY['type', 'id', 'nom', 'texte'] ELSE ARRAY['type', 'texte'] END))
     OR (v_type = 'or' AND v_id IS NULL)
     OR COALESCE(jsonb_typeof(d -> 'nom'), 'string') <> 'string' OR COALESCE(jsonb_typeof(d -> 'texte'), 'string') <> 'string'
     OR length(v_nom) > c_texte_max OR length(v_texte) > c_texte_max THEN
    RAISE EXCEPTION 'Destination invalide : ordre de réparation, chantier ou autre attendu (texte de % caractères au maximum)', c_texte_max
      USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF (v_type = 'autre' AND v_texte IS NULL) OR (v_type = 'chantier' AND v_id IS NULL AND v_nom IS NULL) THEN
    RAISE EXCEPTION '%', CASE v_type WHEN 'autre' THEN 'Précisez pour quoi la pièce est prise' ELSE 'Indiquez le nom du chantier' END
      USING ERRCODE = '22023', HINT = 'DESTINATION_TEXTE_REQUIS';
  END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object('type', v_type, 'id', v_id, 'nom', CASE WHEN v_id IS NULL THEN v_nom END, 'texte', v_texte));
END $$;

-- Vérifie l'OR (et le verrouille) ou le chantier sur le site du mouvement, admin compris, et ajoute le libellé à figer.
CREATE OR REPLACE FUNCTION public.wms_resoudre_destination(p_site text, p_destination jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_id CONSTANT text := p_destination ->> 'id'; v_ordre public.ordres_reparation; v_libelle text; v_statut text;
BEGIN
  IF p_destination IS NULL THEN RETURN NULL; END IF;
  IF p_destination ->> 'type' = 'or' THEN
    SELECT * INTO v_ordre FROM public.ordres_reparation o WHERE o.id = v_id::bigint AND COALESCE(o.site_id, 'clmtp_sable') = p_site FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Ordre de réparation % introuvable', v_id USING ERRCODE = 'WMS03', HINT = 'ORDRE_INTROUVABLE';
    END IF;
    IF v_ordre.statut IN ('termine', 'annule') THEN
      RAISE EXCEPTION 'L''ordre % est % : aucune sortie de stock tant qu''il n''est pas rouvert', v_ordre.numero,
        CASE v_ordre.statut WHEN 'termine' THEN 'terminé' ELSE 'annulé' END USING ERRCODE = 'WMS05', HINT = 'ORDRE_CLOS';
    END IF;
    RETURN p_destination || jsonb_build_object('libelle', v_ordre.numero, 'machine', COALESCE(v_ordre.machine, ''));
  END IF;
  IF p_destination ->> 'type' = 'chantier' AND v_id IS NOT NULL THEN
    SELECT COALESCE(NULLIF(btrim(c.nom), ''), 'Chantier ' || c.id), c.statut INTO v_libelle, v_statut FROM public.chantiers c
     WHERE c.id = v_id::uuid AND COALESCE(c.site_id, 'clmtp_sable') = p_site;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Chantier % introuvable', v_id USING ERRCODE = 'WMS03', HINT = 'CHANTIER_INTROUVABLE';
    END IF;
    IF v_statut IN ('termine', 'annule') THEN
      RAISE EXCEPTION 'Le chantier % est % : aucune nouvelle sortie', left(v_libelle, 100),
        CASE v_statut WHEN 'termine' THEN 'terminé' ELSE 'annulé' END USING ERRCODE = 'WMS05', HINT = 'CHANTIER_CLOS';
    END IF;
  END IF;
  RETURN p_destination || jsonb_build_object('libelle', COALESCE(v_libelle, p_destination ->> 'nom', p_destination ->> 'texte'));
END $$;

-- Quantité des lots ouverts, à lire AVANT la sortie. Verrouille la ligne de stock d'abord, comme wms_mouvement :
-- aucune autre sortie ne passe entre cette lecture et la nôtre.
CREATE OR REPLACE FUNCTION public.wms_lots_ouverts(p_site text, p_article_id text)
RETURNS numeric LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.stock_overrides s WHERE s.article_id = p_article_id AND s.site_id = p_site FOR UPDATE;
  RETURN (SELECT COALESCE(sum(l.qty_restante), 0) FROM public.lots_achat l
           WHERE l.article_id = p_article_id AND l.site_id = p_site AND NOT COALESCE(l.clos, false) AND l.qty_restante > 0);
END $$;

-- Prix UNITAIRE d'une pièce sortie, écrit sur l'OR. L'écran arrondit prix x qte au centime : 10 décimales redonnent cout_fifo.
-- Aucun lot : p_sans_lot. Lots insuffisants ou lot sans prix (cout_fifo NULL) : null, inconnu, jamais un prix trop bas.
CREATE OR REPLACE FUNCTION public.wms_prix_sortie(p_mouvement public.mouvements, p_lots numeric, p_sans_lot jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(CASE WHEN p_lots = 0 THEN p_sans_lot
                       WHEN p_lots >= p_mouvement.quantite THEN to_jsonb(trim_scale(round(p_mouvement.cout_fifo / p_mouvement.quantite, 10))) END, 'null'::jsonb)
$$;

-- Inscrit sur l'OR (déjà verrouillé) la pièce de ce mouvement, sortie. Rend la part qui était prévue.
CREATE OR REPLACE FUNCTION public.wms_ajouter_piece_ordre(p_ordre_id bigint, p_mouvement public.mouvements, p_lots numeric)
RETURNS numeric LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_pieces jsonb := '[]'; v_reste numeric := p_mouvement.quantite; v_qte numeric; v_place integer; v_modele jsonb; v_prix jsonb; e record;
BEGIN
  FOR e IN SELECT x.p FROM public.ordres_reparation o
             CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.pieces) = 'array' THEN o.pieces ELSE '[]'::jsonb END) WITH ORDINALITY x(p, rang)
            WHERE o.id = p_ordre_id ORDER BY x.rang
  LOOP
    v_qte := NULL;
    IF v_reste > 0 AND jsonb_typeof(e.p) = 'object' AND e.p ->> 'id' = p_mouvement.article_id AND NOT public.wms_piece_sortie(e.p)
       AND jsonb_typeof(public.wms_quantite_json(e.p -> 'qte')) = 'number' THEN
      v_qte := (public.wms_quantite_json(e.p -> 'qte') #>> '{}')::numeric;
    END IF;
    IF v_qte > 0 THEN
      IF v_place IS NULL THEN v_place := jsonb_array_length(v_pieces); v_modele := e.p; END IF;
      IF v_qte > v_reste THEN v_pieces := v_pieces || jsonb_build_array(e.p || jsonb_build_object('qte', trim_scale(v_qte - v_reste))); END IF;
      v_reste := GREATEST(v_reste - v_qte, 0);
    ELSE
      v_pieces := v_pieces || jsonb_build_array(e.p);
    END IF;
  END LOOP;
  v_prix := public.wms_prix_sortie(p_mouvement, p_lots, CASE WHEN v_modele IS NOT NULL THEN v_modele -> 'prix'
                 ELSE (SELECT to_jsonb(c.prix_ht) FROM public.catalogues c
                        WHERE c.site_id = p_mouvement.site_id AND c.article_id = p_mouvement.article_id AND c.prix_ht > 0) END);
  v_pieces := jsonb_insert(v_pieces, ARRAY[COALESCE(v_place, jsonb_array_length(v_pieces))::text],
    COALESCE(v_modele, jsonb_build_object('id', p_mouvement.article_id, 'name', p_mouvement.article_name, 'fournisseur', p_mouvement.fournisseur))
    -- mouvement_id et prix_prevu : pour retirer la bonne ligne et rendre le prix prévu si le mouvement est supprimé.
    || jsonb_build_object('qte', trim_scale(p_mouvement.quantite), 'sortie', true, 'prix', v_prix,
                          'mouvement_id', p_mouvement.id, 'prix_prevu', v_modele -> 'prix',
                          'dateSortie', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
  PERFORM public.wms_verifier_pieces(v_pieces, false);   -- 500 pièces au plus : au-delà l'OR ne serait plus modifiable
  UPDATE public.ordres_reparation o SET pieces = v_pieces WHERE o.id = p_ordre_id;
  RETURN p_mouvement.quantite - v_reste;
END $$;

-- Écrit la destination sur un mouvement qui vient d'être fait, et la pièce sur l'OR. Sans destination : rien ne change.
-- Vers un OR, reference = n° d'OR (statistiques et retours en dépendent) ; une autre référence saisie passe dans le motif.
CREATE OR REPLACE FUNCTION public.wms_noter_destination(p_mouvement public.mouvements, p_destination jsonb, p_lots numeric, OUT mouvement public.mouvements, OUT ordre jsonb)
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_or CONSTANT boolean := p_destination ->> 'type' = 'or'; v_id CONSTANT bigint := CASE WHEN p_destination ->> 'type' = 'or' THEN (p_destination ->> 'id')::bigint END; v_prevu numeric;
BEGIN
  mouvement := p_mouvement;
  IF p_destination IS NULL THEN RETURN; END IF;
  IF v_or THEN
    v_prevu := public.wms_ajouter_piece_ordre(v_id, p_mouvement, p_lots);
    SELECT to_jsonb(o) INTO ordre FROM public.ordres_reparation o WHERE o.id = v_id;
  END IF;
  UPDATE public.mouvements m SET
    destination_type = p_destination ->> 'type', destination_ordre_id = CASE WHEN v_or THEN v_id END,
    destination_chantier_id = CASE WHEN NOT v_or THEN (p_destination ->> 'id')::uuid END, destination_texte = p_destination ->> 'texte',
    destination_libelle = p_destination ->> 'libelle', destination_prevu = v_prevu,
    reference = CASE WHEN v_or THEN p_destination ->> 'libelle' ELSE m.reference END,
    motif = CASE WHEN NOT v_or THEN m.motif
                 ELSE CASE WHEN m.motif = 'Consommation' THEN 'OR ' || (p_destination ->> 'libelle') || ' — ' || (p_destination ->> 'machine') ELSE m.motif END
                      || CASE WHEN btrim(m.reference) IN ('', p_destination ->> 'libelle') THEN '' ELSE ' (réf. ' || btrim(m.reference) || ')' END END
   WHERE m.id = p_mouvement.id RETURNING m.* INTO mouvement;
END $$;

-- Mouvement supprimé (admin) : la pièce n'est plus sortie sur l'OR ; sa part prévue redevient à sortir. Le stock, lui,
-- n'est pas rendu par une suppression (comportement d'origine). SECURITY DEFINER : un compte n'écrit pas les OR.
CREATE OR REPLACE FUNCTION public.wms_remettre_ordre() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_pieces jsonb; v_index integer; v_piece jsonb;
BEGIN
  SELECT o.pieces INTO v_pieces FROM public.ordres_reparation o WHERE o.id = OLD.destination_ordre_id FOR UPDATE;
  IF NOT FOUND OR jsonb_typeof(v_pieces) IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
  SELECT e.p, (e.rang - 1)::integer INTO v_piece, v_index FROM jsonb_array_elements(v_pieces) WITH ORDINALITY e(p, rang)
   WHERE public.wms_piece_sortie(e.p) AND e.p ->> 'id' = OLD.article_id AND public.wms_quantite_json(e.p -> 'qte') = to_jsonb(trim_scale(OLD.quantite))
   ORDER BY CASE WHEN e.p ->> 'mouvement_id' = OLD.id::text THEN 0 WHEN e.p ->> 'mouvement_id' IS NULL THEN 1 ELSE 2 END, e.rang DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.ordres_reparation o
     SET pieces = CASE WHEN OLD.destination_prevu > 0
                       THEN jsonb_set(v_pieces, ARRAY[v_index::text], (v_piece - ARRAY['dateSortie', 'mouvement_id', 'prix_prevu'])
                              || CASE WHEN v_piece ? 'prix_prevu' THEN jsonb_build_object('prix', v_piece -> 'prix_prevu') ELSE '{}'::jsonb END || jsonb_build_object('sortie', false, 'qte', trim_scale(OLD.destination_prevu)))
                       ELSE v_pieces - v_index END
   WHERE o.id = OLD.destination_ordre_id;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_mouvements_remettre_ordre ON public.mouvements;
CREATE TRIGGER trg_mouvements_remettre_ordre AFTER DELETE ON public.mouvements
  FOR EACH ROW WHEN (OLD.destination_type = 'or') EXECUTE FUNCTION public.wms_remettre_ordre();

DROP FUNCTION IF EXISTS public.appliquer_mouvement(text, text, text, text, numeric, numeric, text, text, text, text, numeric, boolean, uuid, text);
DROP FUNCTION IF EXISTS public.appliquer_mouvements(text, jsonb, text, text, text, text, boolean, uuid, text);
DROP FUNCTION IF EXISTS public.tablette_sortir(text, jsonb, uuid, text, text, text);

CREATE OR REPLACE FUNCTION public.appliquer_mouvement(
  p_site text, p_article_id text, p_article_name text, p_type text, p_quantite numeric,
  p_stock_initial numeric DEFAULT NULL, p_motif text DEFAULT '', p_reference text DEFAULT '',
  p_num_bdc text DEFAULT '', p_fournisseur text DEFAULT '', p_prix_unitaire numeric DEFAULT NULL,
  p_consommer_fifo boolean DEFAULT true, p_cle uuid DEFAULT NULL, p_num_bl text DEFAULT NULL,
  p_destination jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_mouvement public.mouvements; v_deja jsonb; v_ordre jsonb; v_note record; v_lots numeric;
  v_dest jsonb := public.wms_lire_destination(p_destination);
BEGIN
  PERFORM public.wms_verifier_acces(p_site);
  v_deja := public.wms_reserver_cle('appliquer_mouvement', p_cle, jsonb_build_array(
    p_site, p_article_id, p_article_name, p_type, trim_scale(p_quantite), p_motif, p_reference, p_num_bdc, p_fournisseur,
    p_prix_unitaire, p_consommer_fifo, public.wms_num_bl(p_num_bl)) || CASE WHEN v_dest IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('destination', v_dest)) END);
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  IF v_dest IS NOT NULL AND p_type IS DISTINCT FROM 'sortie' THEN
    RAISE EXCEPTION 'Une destination ne concerne que les sorties de stock' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  v_dest := public.wms_resoudre_destination(p_site, v_dest);
  IF v_dest ->> 'type' = 'or' THEN v_lots := public.wms_lots_ouverts(p_site, p_article_id); END IF;
  v_mouvement := public.wms_mouvement(p_site, p_article_id, p_article_name, p_type, p_quantite, p_stock_initial,
                                      p_motif, p_reference, p_num_bdc, p_fournisseur, p_prix_unitaire, true, false, p_num_bl);
  SELECT * INTO v_note FROM public.wms_noter_destination(v_mouvement, v_dest, v_lots);
  v_mouvement := v_note.mouvement; v_ordre := v_note.ordre;
  RETURN public.wms_conclure_cle(p_cle, CASE WHEN v_ordre IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('ordre', v_ordre) END || jsonb_build_object('mouvement', to_jsonb(v_mouvement), 'stock', v_mouvement.stock_apres));
END $$;

CREATE OR REPLACE FUNCTION public.appliquer_mouvements(
  p_site text, p_lignes jsonb, p_type text DEFAULT NULL, p_motif text DEFAULT '', p_reference text DEFAULT '',
  p_num_bdc text DEFAULT '', p_consommer_fifo boolean DEFAULT true, p_cle uuid DEFAULT NULL, p_num_bl text DEFAULT NULL,
  p_destination jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_max_lignes CONSTANT integer := 500;
  v_ligne record; v_quantite numeric; v_initial numeric; v_prix numeric; v_fifo boolean;
  v_mouvement public.mouvements; v_par_rang jsonb := '{}'::jsonb; v_stocks jsonb := '{}'::jsonb;
  v_deja jsonb; v_ordre jsonb; v_note record; v_lots numeric; v_dest jsonb := public.wms_lire_destination(p_destination);
BEGIN
  PERFORM public.wms_verifier_acces(p_site);
  IF p_lignes IS NULL OR jsonb_typeof(p_lignes) <> 'array' OR jsonb_array_length(p_lignes) = 0 THEN
    RAISE EXCEPTION 'p_lignes doit être un tableau JSON non vide' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF jsonb_array_length(p_lignes) > c_max_lignes THEN
    RAISE EXCEPTION 'Trop de lignes (% au maximum)', c_max_lignes USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lignes) e(l) WHERE jsonb_typeof(e.l) = 'object' AND e.l ? 'destination') THEN
    RAISE EXCEPTION 'La destination se donne une fois pour toute la validation (p_destination), pas par ligne' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF v_dest IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_lignes) e(l)
       WHERE jsonb_typeof(e.l) = 'object' AND COALESCE(e.l ->> 'type', p_type) IS DISTINCT FROM 'sortie') THEN
    RAISE EXCEPTION 'Une destination ne concerne que les sorties de stock' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  v_deja := public.wms_reserver_cle('appliquer_mouvements', p_cle, jsonb_build_array(
    p_site, p_type, p_motif, p_reference, p_num_bdc, p_consommer_fifo, public.wms_num_bl(p_num_bl),
    public.wms_lignes_empreinte(p_lignes, 'quantite', 'stock_initial')) || CASE WHEN v_dest IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('destination', v_dest)) END);
  IF v_deja IS NOT NULL THEN RETURN v_deja; END IF;
  v_dest := public.wms_resoudre_destination(p_site, v_dest);   -- OR verrouillé avant les stocks, comme sortir_piece_ordre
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
    IF v_dest ->> 'type' = 'or' THEN v_lots := public.wms_lots_ouverts(p_site, v_ligne.l ->> 'article_id'); END IF;
    v_mouvement := public.wms_mouvement(
      p_site, v_ligne.l ->> 'article_id', v_ligne.l ->> 'article_name', COALESCE(v_ligne.l ->> 'type', p_type),
      v_quantite, v_initial, COALESCE(v_ligne.l ->> 'motif', p_motif), COALESCE(v_ligne.l ->> 'reference', p_reference),
      COALESCE(v_ligne.l ->> 'num_bdc', p_num_bdc), v_ligne.l ->> 'fournisseur', v_prix, true, false,
      COALESCE(v_ligne.l ->> 'num_bl', p_num_bl));
    SELECT * INTO v_note FROM public.wms_noter_destination(v_mouvement, v_dest, v_lots);
  v_mouvement := v_note.mouvement; v_ordre := v_note.ordre;
    v_par_rang := v_par_rang || jsonb_build_object(v_ligne.rang::text, to_jsonb(v_mouvement));
    v_stocks := v_stocks || jsonb_build_object(v_mouvement.article_id, v_mouvement.stock_apres);
  END LOOP;
  RETURN public.wms_conclure_cle(p_cle, CASE WHEN v_ordre IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('ordre', v_ordre) END || jsonb_build_object(
    'mouvements', (SELECT jsonb_agg(r.value ORDER BY r.key::integer) FROM jsonb_each(v_par_rang) r),
    'stocks', v_stocks));
END $$;

CREATE OR REPLACE FUNCTION public.sortir_piece_ordre(
  p_ordre_id bigint, p_article_id text, p_stock_initial numeric DEFAULT NULL, p_article_name text DEFAULT NULL,
  p_fournisseur text DEFAULT NULL, p_consommer_fifo boolean DEFAULT true, p_cle uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ordre public.ordres_reparation; v_site text; v_piece jsonb; v_index integer; v_quantite numeric;
  v_mouvement public.mouvements; v_deja jsonb; v_lots numeric;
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

  v_lots := public.wms_lots_ouverts(v_site, p_article_id);
  v_mouvement := public.wms_mouvement(
    v_site, p_article_id, COALESCE(NULLIF(btrim(p_article_name), ''), v_piece ->> 'name'), 'sortie', v_quantite, p_stock_initial,
    'OR ' || v_ordre.numero || ' — ' || COALESCE(v_ordre.machine, ''), v_ordre.numero, '',
    COALESCE(p_fournisseur, v_piece ->> 'fournisseur'), NULL, true);

  UPDATE public.mouvements m SET destination_type = 'or', destination_ordre_id = v_ordre.id, destination_libelle = v_ordre.numero, destination_prevu = m.quantite
   WHERE m.id = v_mouvement.id RETURNING m.* INTO v_mouvement;
  UPDATE public.ordres_reparation o
     SET pieces = jsonb_set(o.pieces, ARRAY[v_index::text], v_piece || jsonb_build_object(
           'prix', public.wms_prix_sortie(v_mouvement, v_lots, v_piece -> 'prix'), 'mouvement_id', v_mouvement.id, 'prix_prevu', v_piece -> 'prix',
           'sortie', true, 'dateSortie', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
   WHERE o.id = p_ordre_id
  RETURNING * INTO v_ordre;
  RETURN public.wms_conclure_cle(p_cle, jsonb_build_object(
    'ordre', to_jsonb(v_ordre), 'mouvement', to_jsonb(v_mouvement), 'stock', v_mouvement.stock_apres));
END $$;

CREATE OR REPLACE FUNCTION public.tablette_sortir(
  p_jeton text, p_lignes jsonb, p_cle uuid, p_motif text DEFAULT '', p_reference text DEFAULT '', p_num_bdc text DEFAULT '',
  p_destination jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record; v_resultat jsonb; v_dest jsonb := public.wms_lire_destination(p_destination);
BEGIN
  PERFORM public.wms_tablette_appelante();
  IF p_lignes IS NULL OR jsonb_typeof(p_lignes) <> 'array' THEN
    RAISE EXCEPTION 'p_lignes doit être un tableau JSON non vide' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lignes) e(l) WHERE COALESCE(e.l ->> 'type', 'sortie') <> 'sortie') THEN
    RAISE EXCEPTION 'Une tablette d''atelier ne fait que des sorties de stock' USING ERRCODE = '42501', HINT = 'ROLE_INTERDIT';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lignes) e(l)
              CROSS JOIN LATERAL jsonb_object_keys(CASE WHEN jsonb_typeof(e.l) = 'object' THEN e.l ELSE '{}'::jsonb END) k
              WHERE k <> ALL (ARRAY['article_id', 'article_name', 'quantite', 'fournisseur', 'motif', 'reference', 'num_bdc', 'type'])) THEN
    RAISE EXCEPTION 'Champ non autorisé dans une sortie depuis une tablette' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
  END IF;
  -- Un element qui n'est pas un objet garde sa forme : appliquer_mouvements le refuse avec son message.
  SELECT * INTO v FROM public.wms_debuter_tablette(p_jeton, 'tablette_sortir', p_cle, jsonb_build_array(p_motif, p_reference, p_num_bdc,
    CASE WHEN NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_lignes) e(l) WHERE jsonb_typeof(e.l) <> 'object')
         THEN public.wms_lignes_empreinte(p_lignes, 'quantite', 'stock_initial') ELSE p_lignes END) || CASE WHEN v_dest IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('destination', v_dest)) END);
  IF v.deja IS NOT NULL THEN RETURN v.deja; END IF;
  IF v_dest IS NULL THEN
    RAISE EXCEPTION 'Indiquez pour quoi la pièce est prise : un ordre de réparation, un chantier ou autre' USING ERRCODE = '22023', HINT = 'DESTINATION_REQUISE';
  END IF;
  PERFORM public.wms_exiger_articles(v.site, (SELECT array_agg(e.l ->> 'article_id') FROM jsonb_array_elements(p_lignes) e(l) WHERE jsonb_typeof(e.l -> 'article_id') = 'string'));
  v_resultat := public.appliquer_mouvements(p_site => v.site, p_lignes => p_lignes, p_type => 'sortie', p_motif => p_motif,
                                            p_reference => p_reference, p_num_bdc => p_num_bdc, p_destination => p_destination);
  RETURN public.wms_conclure_tablette(v.tablette, v.personne, v.site, 'tablette_sortir', p_cle,
    jsonb_build_object('mouvements', (SELECT jsonb_agg(m.l -> 'id' ORDER BY m.rang) FROM jsonb_array_elements(v_resultat -> 'mouvements') WITH ORDINALITY m(l, rang))),
    v_resultat);
END $$;

-- {"ordres": [{id, libelle, engin}], "chantiers": [{id, libelle}]} : ni budget, ni client.
CREATE OR REPLACE FUNCTION public.wms_destinations(p_site text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  RETURN jsonb_build_object(
    'ordres', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'libelle', o.numero, 'engin', COALESCE(o.machine, '')) ORDER BY o.id DESC)
                          FROM public.ordres_reparation o WHERE COALESCE(o.site_id, 'clmtp_sable') = p_site AND COALESCE(o.statut, 'ouvert') NOT IN ('termine', 'annule')), '[]'::jsonb),
    'chantiers', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'libelle', COALESCE(NULLIF(btrim(c.nom), ''), 'Chantier ' || c.id)) ORDER BY c.nom, c.id)
                             FROM public.chantiers c WHERE COALESCE(c.site_id, 'clmtp_sable') = p_site AND c.statut = 'en_cours'), '[]'::jsonb));
END $$;
CREATE OR REPLACE FUNCTION public.lister_destinations(p_site text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.wms_verifier_acces(p_site);
  RETURN public.wms_destinations(p_site);
END $$;
-- Ne prolonge pas la session.
CREATE OR REPLACE FUNCTION public.tablette_lister_destinations(p_jeton text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.wms_lire_session(p_jeton);
  RETURN public.wms_destinations(v.site);
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature, p.proname FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('wms_lots_ouverts', 'wms_prix_sortie', 'wms_lire_destination', 'wms_resoudre_destination', 'wms_noter_destination', 'wms_ajouter_piece_ordre', 'wms_destinations', 'wms_remettre_ordre', 'appliquer_mouvement', 'appliquer_mouvements', 'sortir_piece_ordre', 'tablette_sortir', 'lister_destinations', 'tablette_lister_destinations')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    IF f.proname NOT LIKE 'wms\_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.signature); END IF;
  END LOOP;
END $$;

COMMIT;
