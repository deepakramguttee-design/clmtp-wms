-- Roles « responsable_atelier » et « responsable_materiel » (demande du 30/12/2026) : memes droits, sur les 3 sites, sans
-- etre administrateurs. Ils ont : OR et heures de tous, sorties, location, pret, parc, demandes de devis. Ils n'ont pas : lots, prix fournisseurs,
-- taux horaires, statistiques, comptes, correction de stock, suppression d'un OR.
-- Les objets existants sont relus puis modifies a l'endroit voulu. Un texte attendu absent arrete tout : rien n'est applique.

ALTER TABLE public.utilisateurs DROP CONSTRAINT IF EXISTS utilisateurs_role_check;
ALTER TABLE public.utilisateurs ADD CONSTRAINT utilisateurs_role_check CHECK (role = ANY (ARRAY[
  'admin', 'technicien', 'responsable_atelier', 'responsable_materiel', 'magasinier', 'preparateur', 'magasinier_preparateur', 'lecteur']));

/* Compte actif qui agit sur les 3 sites. */
CREATE OR REPLACE FUNCTION public.agit_tous_sites() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(public.get_my_role() IN ('admin', 'responsable_atelier', 'responsable_materiel'), false)
$$;
REVOKE ALL ON FUNCTION public.agit_tous_sites() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.agit_tous_sites() FROM anon;
GRANT EXECUTE ON FUNCTION public.agit_tous_sites() TO authenticated, service_role;

DO $migration$
DECLARE
  c_site CONSTANT text := 'public.is_admin() OR COALESCE(o.site_id';
  c_equipe CONSTANT text := 'IN (''admin'', ''magasinier'')';
  r record; v_avant text; v_apres text; v_qual text; v_check text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('wms_verifier_acces', 'NOT public.is_admin() AND p_site', 'NOT public.agit_tous_sites() AND p_site'),
    ('wms_site_ordre_visible', c_site, 'public.agit_tous_sites() OR COALESCE(o.site_id'),
    ('wms_heures_modifiables', c_site, 'public.agit_tous_sites() OR COALESCE(o.site_id'),
    ('arreter_chrono', c_site, 'public.agit_tous_sites() OR COALESCE(o.site_id'),
    ('maj_ordre_reparation', c_site, 'public.agit_tous_sites() OR COALESCE(o.site_id'),
    ('sortir_piece_ordre', c_site, 'public.agit_tous_sites() OR COALESCE(o.site_id'),
    ('rendre_piece', 'WHEN v_role <> ''admin'' THEN', 'WHEN NOT public.agit_tous_sites() THEN'),
    ('demarrer_chrono', c_equipe, 'IN (''admin'', ''magasinier'', ''responsable_atelier'', ''responsable_materiel'')'),
    ('saisir_heures', c_equipe, 'IN (''admin'', ''magasinier'', ''responsable_atelier'', ''responsable_materiel'')'),
    ('wms_chrono_arretable', c_equipe, 'IN (''admin'', ''magasinier'', ''responsable_atelier'', ''responsable_materiel'')'),
    ('wms_heures_modifiables', c_equipe, 'IN (''admin'', ''magasinier'', ''responsable_atelier'', ''responsable_materiel'')'),
    ('tablette_saisir_heures', c_equipe, 'IN (''admin'', ''magasinier'', ''responsable_atelier'', ''responsable_materiel'')'),
    ('tablette_corriger_heures', c_equipe, 'IN (''admin'', ''magasinier'', ''responsable_atelier'', ''responsable_materiel'')')
  ) AS t(fonction, ancien, nouveau) LOOP
    SELECT pg_get_functiondef(p.oid) INTO STRICT v_avant FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname = r.fonction;
    CONTINUE WHEN strpos(v_avant, r.nouveau) > 0 AND strpos(v_avant, r.ancien) = 0;   -- deja fait
    v_apres := replace(v_avant, r.ancien, r.nouveau);
    IF v_apres = v_avant THEN RAISE EXCEPTION 'Fonction % : texte attendu absent (%)', r.fonction, r.ancien; END IF;
    EXECUTE v_apres;
  END LOOP;

  -- Donnees de chaque site. catalogues_write reste reservee au site du compte.
  FOR r IN SELECT p.* FROM pg_policies p WHERE p.schemaname = 'public' AND p.policyname IN (
      'stock_overrides_select', 'seuils_stock_select', 'mouvements_select', 'catalogues_select',
      'locations_select', 'locations_write', 'prets_select', 'prets_write', 'bons_commande_select', 'bons_commande_write',
      'bons_commande_lignes_select', 'bons_commande_lignes_write', 'ddv_fournisseurs_select', 'ddv_fournisseurs_write') LOOP
    v_qual := replace(r.qual, 'is_admin()', 'agit_tous_sites()');
    v_check := replace(r.with_check, 'is_admin()', 'agit_tous_sites()');
    IF strpos(v_qual, 'agit_tous_sites()') = 0 THEN RAISE EXCEPTION 'Regle % : texte attendu absent', r.policyname; END IF;
    EXECUTE format('ALTER POLICY %I ON public.%I USING (%s)', r.policyname, r.tablename, v_qual)
      || CASE WHEN v_check IS NOT NULL THEN format(' WITH CHECK (%s)', v_check) ELSE '' END;
  END LOOP;

  -- Parc et outillage : memes droits que le magasin.
  FOR r IN SELECT p.* FROM pg_policies p WHERE p.schemaname = 'public' AND p.policyname IN (
      'parc_vehicules_insert', 'parc_vehicules_update', 'parc_vehicules_delete', 'equipements_delete') LOOP
    v_qual := regexp_replace(r.qual, 'is_admin\(\)', 'agit_tous_sites()');
    v_check := regexp_replace(r.with_check, 'is_admin\(\)', 'agit_tous_sites()');
    IF strpos(concat(v_qual, v_check), 'agit_tous_sites()') = 0 THEN RAISE EXCEPTION 'Regle % : texte attendu absent', r.policyname; END IF;
    EXECUTE format('ALTER POLICY %I ON public.%I', r.policyname, r.tablename)
      || CASE WHEN v_qual IS NOT NULL THEN format(' USING (%s)', v_qual) ELSE '' END
      || CASE WHEN v_check IS NOT NULL THEN format(' WITH CHECK (%s)', v_check) ELSE '' END;
  END LOOP;

  -- Une table presente sans sa regle : la base n'est pas celle attendue. (La base de test n'a pas toutes les tables.)
  FOR r IN SELECT * FROM (VALUES ('stock_overrides', 1), ('seuils_stock', 1), ('mouvements', 1), ('catalogues', 1), ('locations', 2),
      ('prets', 2), ('bons_commande', 2), ('bons_commande_lignes', 2), ('ddv_fournisseurs', 2), ('parc_vehicules', 3), ('equipements', 1)
    ) AS t(nom, attendu) WHERE to_regclass('public.' || t.nom) IS NOT NULL LOOP
    IF (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = r.nom
          AND concat(p.qual, p.with_check) LIKE '%agit_tous_sites()%') <> r.attendu THEN
      RAISE EXCEPTION 'Table % : regles modifiees inattendues, migration annulee', r.nom;
    END IF;
  END LOOP;
END $migration$;

-- Supprimer un OR : jamais pour ces roles.
ALTER POLICY ordres_reparation_delete ON public.ordres_reparation USING (
  auth.uid() IS NOT NULL AND public.get_my_role() NOT IN ('lecteur', 'responsable_atelier', 'responsable_materiel')
  AND (COALESCE(site_id, 'clmtp_sable') = public.get_my_site() OR public.is_admin()));
