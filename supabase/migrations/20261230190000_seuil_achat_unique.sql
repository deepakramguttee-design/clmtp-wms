-- Seuil -1 = achat unique : aucun reapprovisionnement prevu, donc aucune alerte. Tout autre negatif reste refuse.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT conname, conrelid::regclass AS t FROM pg_constraint
            WHERE conrelid IN ('public.seuils_stock'::regclass, 'public.stock_overrides'::regclass) AND contype = 'c'
              AND pg_get_constraintdef(oid) ~ '^CHECK \(+seuil_min >= ' LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.t, r.conname);
  END LOOP;
END $$;
ALTER TABLE public.seuils_stock DROP CONSTRAINT IF EXISTS seuils_stock_seuil_min_valide;
ALTER TABLE public.seuils_stock ADD CONSTRAINT seuils_stock_seuil_min_valide CHECK (seuil_min >= 0 OR seuil_min = -1);

CREATE OR REPLACE FUNCTION public.definir_seuil(
  p_article_id text, p_site_id text, p_seuil_min numeric, p_seuil_min_equivalence numeric,
  p_defaut_seuil_min numeric DEFAULT NULL, p_defaut_seuil_min_equivalence numeric DEFAULT NULL)
RETURNS public.seuils_stock LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_seuil public.seuils_stock;
BEGIN
  PERFORM public.wms_verifier_acces(p_site_id);
  PERFORM public.wms_quantite(s, 'Seuil') FROM unnest(ARRAY[p_seuil_min, p_seuil_min_equivalence, p_defaut_seuil_min, p_defaut_seuil_min_equivalence]) s;
  IF (p_seuil_min < 0 AND p_seuil_min <> -1) OR p_seuil_min_equivalence < 0 OR (p_defaut_seuil_min < 0 AND p_defaut_seuil_min <> -1) OR p_defaut_seuil_min_equivalence < 0 THEN
    RAISE EXCEPTION 'Le seuil doit être positif, nul, ou -1 pour un achat unique' USING ERRCODE = '22023', HINT = 'PARAMETRE_INVALIDE';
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
