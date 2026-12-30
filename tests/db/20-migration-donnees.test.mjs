// Test ADVERSE : la migration face aux donnees existantes de la production.
// Jeu realiste (40 stocks sur 2 sites, 15 lots, 19 OR aux numeros reels, mouvements) + cas sales
// plausibles, puis : zero perte / zero changement de valeur, rejeu, retour arriere, re-migration,
// et comportement de l'ANCIEN client (ecritures directes) une fois la migration passee.
// Chaque attente decoule d'une regle metier ou de securite, pas du code actuel.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { demarrerBase, listerMigrations } from './harness.mjs'

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const DOSSIER_RETOUR = path.join(RACINE, 'supabase', 'rollback')
const lire = chemin => fs.readFileSync(chemin, 'utf8').replace(/^\uFEFF/, '')
const CODES_DOCUMENTES = new Set(['42501', '22023', 'WMS01', 'WMS02', 'WMS03', 'WMS04'])
// Supabase accorde par defaut tout a anon/authenticated sur les objets crees dans public :
// on le reproduit pour que la migration soit jugee dans les conditions de la production.
const PRIVILEGES_PAR_DEFAUT_SUPABASE = `
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;`

// ── Requetes de l'ANCIEN client (src/db.js du commit en production) ───────────
const UPSERT_STOCK = `INSERT INTO public.stock_overrides (article_id, stock, site_id) VALUES ($1, $2, $3)
  ON CONFLICT (article_id, site_id) DO UPDATE SET stock = EXCLUDED.stock`
const UPSERT_STOCK_SANS_SITE = `INSERT INTO public.stock_overrides (article_id, stock) VALUES ($1, $2)
  ON CONFLICT (article_id) DO UPDATE SET stock = EXCLUDED.stock`
const UPSERT_SEUIL = `INSERT INTO public.stock_overrides (article_id, site_id, seuil_min, seuil_min_equivalence) VALUES ($1, $2, $3, $4)
  ON CONFLICT (article_id, site_id) DO UPDATE SET seuil_min = EXCLUDED.seuil_min, seuil_min_equivalence = EXCLUDED.seuil_min_equivalence`
const INSERT_MOUVEMENT = `INSERT INTO public.mouvements (type, article_id, article_name, fournisseur, quantite, stock_avant, stock_apres,
  motif, reference, num_bdc, cout_fifo, prix_unitaire, site_id) VALUES ('sortie', $1, 'Article', '', $2, $3, $4, 'Consommation', $5, '', 0, NULL, $6) RETURNING *`
const INSERT_LOT_SANS_SITE = `INSERT INTO public.lots_achat (article_id, article_name, fournisseur, date_achat, qty_initiale, qty_restante,
  prix_unitaire, devise, reference_bon, notes, clos) VALUES ($1, 'Article', '', '2026-12-01', 3, 3, 9.5, 'EUR', $2, '', false) RETURNING *`

// ── Outils ───────────────────────────────────────────────────────────────────
/** Execute des scripts SQL entiers sur une connexion DEDIEE (un echec ne pollue pas le pool). Renvoie les avis. */
async function executerScripts(base, textes) {
  const client = new pg.Client(base.connexion)
  const avis = []
  client.on('notice', a => avis.push(a))
  await client.connect()
  try {
    for (const texte of textes) await client.query(texte)
    return avis
  } catch (erreur) {
    await client.query('ROLLBACK').catch(() => {})
    throw erreur
  } finally {
    await client.end()
  }
}
const migrer = base => executerScripts(base, listerMigrations().map(lire))
const revenirEnArriere = base => executerScripts(base,
  fs.readdirSync(DOSSIER_RETOUR).filter(n => n.endsWith('.sql')).sort().reverse().map(n => lire(path.join(DOSSIER_RETOUR, n))))

async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(`SELECT * FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')})`, valeurs)
  const ligne = rows[0]
  return Object.keys(ligne).length === 1 && nom in ligne ? ligne[nom] : ligne
}
/** Comme l'ancien client : l'erreur est constatee, pas propagee. */
async function tenter(client, texte, params = []) {
  try { return { ok: true, res: await client.query(texte, params) } } catch (e) { return { ok: false, code: e.code, message: e.message } }
}
/** Execute fn dans une transaction TOUJOURS annulee : sonde un comportement sans modifier la base. */
const sonder = (base, qui, fn) => base.commeUtilisateur(qui, async c => {
  await c.query('BEGIN')
  try { return await fn(c) } finally { await c.query('ROLLBACK') }
})
const refuse = (promesse, code) => assert.rejects(promesse, e => {
  assert.equal(typeof e.code, 'string', e.message)
  if (code) assert.equal(e.code, code, e.message)
  return true
})
const sans = (ligne, ...champs) => Object.fromEntries(Object.entries(ligne).filter(([c]) => !champs.includes(c)))
const TABLES = { stock_overrides: 'article_id', mouvements: 'id', lots_achat: 'id', ordres_reparation: 'id', catalogues: 'id', or_temps_passe: 'id', utilisateurs: 'id' }
async function instantane(base) {
  const etat = {}
  for (const [table, ordre] of Object.entries(TABLES))
    etat[table] = (await base.sql(`SELECT to_jsonb(t) AS l FROM public.${table} t ORDER BY ${ordre}, 1`)).map(r => r.l)
  return etat
}
const colonnesCle = async base => (await base.sql(`
  SELECT array_agg(a.attname::text ORDER BY k.ord) AS colonnes
    FROM pg_constraint c, unnest(c.conkey) WITH ORDINALITY k(num, ord), pg_attribute a
   WHERE c.conrelid = 'public.stock_overrides'::regclass AND c.contype = 'p' AND a.attrelid = c.conrelid AND a.attnum = k.num`))[0].colonnes
const contrainteValidee = async base => (await base.sql(
  `SELECT convalidated FROM pg_constraint WHERE conname = 'stock_overrides_stock_non_negatif'`))[0]?.convalidated
const droitsOuverts = async base => (await base.sql(`SELECT
  (SELECT count(*)::int FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'p')
      AND has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')) AS anon_tables,
  (SELECT count(*)::int FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
      AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege('anon', c.oid, 'USAGE, SELECT, UPDATE') ELSE false END) AS anon_sequences,
  (SELECT count(*)::int FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
      AND has_table_privilege('authenticated', c.oid, 'TRUNCATE, REFERENCES, TRIGGER')) AS authenticated_dangereux,
  (SELECT count(*)::int FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prorettype <> 'trigger'::regtype
      AND has_function_privilege('anon', p.oid, 'EXECUTE')) AS anon_fonctions,
  (SELECT count(*)::int FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'wms\\_%'
      AND p.prorettype <> 'trigger'::regtype AND has_function_privilege('authenticated', p.oid, 'EXECUTE')) AS authenticated_internes`))[0]
const AUCUN_DROIT = { anon_tables: 0, anon_sequences: 0, authenticated_dangereux: 0, anon_fonctions: 0, authenticated_internes: 0 }
const pause = ms => new Promise(r => setTimeout(r, ms))

async function creerEquipe(base) {
  return {
    magSable: await base.creerUtilisateur({ role: 'magasinier', site: 'clmtp_sable' }),
    magCr: await base.creerUtilisateur({ role: 'magasinier', site: 'claisse_rail' }),
    techSable: await base.creerUtilisateur({ role: 'technicien', site: 'clmtp_sable' }),
    lecteurSable: await base.creerUtilisateur({ role: 'lecteur', site: 'clmtp_sable' }),
    adminSable: await base.creerUtilisateur({ role: 'admin', site: 'clmtp_sable' }),
  }
}
/** Ce qu'un utilisateur lit a travers la RLS (l'ancien client continue de LIRE apres la migration). */
const vue = (base, qui) => base.commeUtilisateur(qui, async c => ({
  stock: (await c.query(`SELECT article_id, stock, seuil_min, seuil_min_equivalence FROM public.stock_overrides ORDER BY article_id`)).rows,
  mouvements: (await c.query(`SELECT id FROM public.mouvements ORDER BY id`)).rows.map(l => l.id),
  ordres: (await c.query(`SELECT id, numero, statut, pieces FROM public.ordres_reparation ORDER BY id`)).rows,
  lots: (await c.query(`SELECT id, article_id FROM public.lots_achat ORDER BY id`)).rows,
}))

/** Jeu de production : 40 stocks (26 + 14), 15 lots SANS site (l'ancien client ne l'envoie jamais), 19 OR, 60 mouvements. */
async function semer(base, { sale }) {
  await base.sql(`
    INSERT INTO public.stock_overrides (article_id, stock, site_id, updated_at)
    SELECT 'SAB-' || lpad(g::text, 4, '0'), (g * 7) % 23 + 5, 'clmtp_sable', timestamptz '2026-03-01 08:00:00+01' + g * interval '1 day' FROM generate_series(1, 26) g;
    INSERT INTO public.stock_overrides (article_id, stock, site_id, updated_at)
    SELECT 'CR-' || lpad(g::text, 4, '0'), (g * 5) % 17 + 5, 'claisse_rail', timestamptz '2026-04-01 09:30:00+02' + g * interval '1 day' FROM generate_series(1, 14) g;
    UPDATE public.stock_overrides SET seuil_min = 10, seuil_min_equivalence = 3 WHERE article_id IN ('SAB-0004', 'SAB-0008', 'CR-0006');
    UPDATE public.stock_overrides SET seuil_min = 0, seuil_min_equivalence = 0 WHERE article_id IN ('SAB-0012', 'CR-0009');
    UPDATE public.stock_overrides SET stock = 10 WHERE article_id = 'SAB-0001';
    UPDATE public.stock_overrides SET stock = 5 WHERE article_id = 'SAB-0002';
    UPDATE public.stock_overrides SET stock = 8 WHERE article_id = 'CR-0003';
    INSERT INTO public.lots_achat (article_id, article_name, fournisseur, date_achat, qty_initiale, qty_restante, prix_unitaire, reference_bon, clos, created_at) VALUES
      ('SAB-0001', 'Filtre à huile', 'ACME', '2026-01-10', 6, 6, 12.5, 'BL-101', false, '2026-01-10 10:00+01'),
      ('SAB-0001', 'Filtre à huile', 'ACME', '2026-02-01', 10, 4, 13, 'BL-102', false, '2026-02-01 10:00+01'),
      ('SAB-0002', 'Plaquette', 'ACME', '2026-01-15', 5, 5, 8.4, 'BL-103', false, '2026-01-15 10:00+01'),
      ('CR-0003', 'Semelle de frein', 'RAILTECH', '2026-04-02', 8, 8, 40, 'BL-CR-7', false, '2026-04-02 10:00+02'),
      ('CR-0003', 'Semelle de frein', 'RAILTECH', '2026-05-02', 4, 4, 42, 'BL-CR-9', false, '2026-05-02 10:00+02'),
      ('CR-0007', 'Attelage', 'RAILTECH', '2026-04-10', 2, 2, 99.99, 'BL-CR-8', false, '2026-04-10 10:00+02');
    INSERT INTO public.lots_achat (article_id, article_name, fournisseur, date_achat, qty_initiale, qty_restante, prix_unitaire, reference_bon, clos)
    SELECT 'SAB-' || lpad(g::text, 4, '0'), 'Pièce ' || g, 'ACME', date '2026-02-01' + g, g, g % 4, 1.5 * g, 'BL-' || (200 + g), g % 4 = 0 FROM generate_series(10, 18) g;
    INSERT INTO public.ordres_reparation (numero, statut, machine, immat, type_panne, technicien, technicien2, priorite, description, pieces, notes,
                                          site_id, kilometrage, heures_moteur, type_compteur, created_at, date_cloture)
    SELECT 'OR202607' || lpad((6 + g / 3)::text, 2, '0') || lpad((g % 3 + 1)::text, 2, '0'),
           (ARRAY['ouvert', 'en_cours', 'en_attente', 'termine', 'annule'])[g % 5 + 1], 'Machine ' || g, 'AB-' || g || '-CD', 'Frein', 'Tech ' || g % 4, '',
           (ARRAY['urgente', 'haute', 'normale'])[g % 3 + 1], 'Description ' || g,
           CASE WHEN g = 0 THEN '[{"id":"SAB-0002","name":"Plaquette","fournisseur":"ACME","qte":2,"sortie":false}]'::jsonb
                ELSE jsonb_build_array(jsonb_build_object('id', 'SAB-' || lpad((g + 4)::text, 4, '0'), 'name', 'Pièce ' || g, 'qte', g % 3 + 1,
                                                          'sortie', g % 2 = 1, 'dateSortie', '2026-07-10T08:00:00.000Z')) END,
           'Note ' || g, CASE WHEN g % 2 = 0 THEN 'clmtp_sable' ELSE 'claisse_rail' END, 1000 * g, g * 1.5, CASE WHEN g % 2 = 0 THEN 'km' ELSE 'h' END,
           timestamptz '2026-07-06 07:00:00+02' + g * interval '8 hours', CASE WHEN g % 5 = 3 THEN timestamptz '2026-07-20 17:00:00+02' END
      FROM generate_series(0, 18) g;
    INSERT INTO public.mouvements (type, article_id, article_name, fournisseur, quantite, stock_avant, stock_apres, motif, reference, site_id,
                                   num_bdc, cout_fifo, prix_unitaire, created_at)
    SELECT CASE WHEN g % 3 = 0 THEN 'entree' ELSE 'sortie' END,
           CASE WHEN g % 2 = 0 THEN 'SAB-' || lpad((g % 26 + 1)::text, 4, '0') ELSE 'CR-' || lpad((g % 14 + 1)::text, 4, '0') END,
           'Article ' || g, 'ACME', g % 5 + 1, 20, CASE WHEN g % 3 = 0 THEN 21 + g % 5 ELSE 19 - g % 5 END,
           CASE WHEN g % 3 = 0 THEN 'Réception fournisseur' ELSE 'Consommation' END, 'REF-' || g,
           CASE WHEN g % 2 = 0 THEN 'clmtp_sable' ELSE 'claisse_rail' END, CASE WHEN g % 7 = 0 THEN 'BDC-' || g ELSE '' END,
           CASE WHEN g % 3 = 0 THEN 0 ELSE round(g * 1.37, 2) END, CASE WHEN g % 3 = 0 THEN 12.5 END,
           timestamptz '2026-05-01 08:00:00+02' + g * interval '3 hours'
      FROM generate_series(1, 59) g;
    INSERT INTO public.mouvements (type, article_id, article_name, fournisseur, quantite, stock_avant, stock_apres, motif, reference, site_id, prix_unitaire)
    VALUES ('entree', 'CR-0003', 'Semelle de frein', 'RAILTECH', 8, 0, 8, 'Réception fournisseur', 'BL-CR-7', 'claisse_rail', 40);
    INSERT INTO public.catalogues (site_id, article_id, nom, sku, categorie, fournisseur, stock, stock_min, prix_ht)
    SELECT 'claisse_rail', 'CR-' || lpad(g::text, 4, '0'), 'Article rail ' || g, 'SKU' || g, 'Rail', 'RAILTECH', 3, g % 4, 10.5 * g FROM generate_series(1, 14) g;
    INSERT INTO public.or_temps_passe (or_id, type, technicien, date, duree_heures, description, statut)
    SELECT o.id::text, 'Révision', o.technicien, '2026-07-10', 1.5, 'Temps', 'termine' FROM public.ordres_reparation o
     WHERE o.numero IN ('OR2026070601', 'OR2026070602', 'OR2026070701');`)
  if (!sale) return
  // Cas sales plausibles : site absent, stock negatif (l'ancien client le permettait), seuils NULL poses a la main,
  // doublon logique (casse + espace), identifiant exotique, lot a qty_restante > qty_initiale.
  // Un site inconnu fait refuser la migration : voir 26-stats-et-controles.test.mjs.
  await base.sql(`
    INSERT INTO public.stock_overrides (article_id, stock, site_id, seuil_min, seuil_min_equivalence, updated_at) VALUES
      ('SAB-SANS-SITE', 6, NULL, 2, 1, '2026-02-02 10:00+01'), ('SAB-SANS-SITE-2', 10, NULL, 4, 2, '2026-02-03 10:00+01'),
      ('SAB-NEG', -3, 'clmtp_sable', 2, 1, '2026-02-04 10:00+01'), ('SAB-ZERO-SEUIL', 0, 'clmtp_sable', 0, 0, '2026-02-05 10:00+01'),
      ('SAB-NULLS', 4, 'clmtp_sable', NULL, NULL, '2026-02-06 10:00+01'), ('SAB-EQ-NULL', 9, 'clmtp_sable', 5, NULL, '2026-02-07 10:00+01'),
      ('sab-0001 ', 3, 'clmtp_sable', 2, 1, '2026-02-08 10:00+01'), ('CR-É 12/7''x"', 2, 'claisse_rail', 2, 1, '2026-02-09 10:00+01'),
      ('SAB-MAX', 2147483647, 'clmtp_sable', 2, 1, '2026-02-10 10:00+01');
    INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, reference_bon, clos, site_id) VALUES
      ('SAB-SANS-SITE-2', 'Joint', '2026-01-05', 5, 7, 3, 'BL-S1', false, NULL),
      ('SAB-SANS-SITE-2', 'Joint', '2026-02-05', 4, 4, 5, 'BL-S2', NULL, 'clmtp_sable'),
      ('SAB-0020', 'Vis', '2026-03-05', 2, 0, 1, 'BL-S3', false, 'clmtp_sable');
    INSERT INTO public.ordres_reparation (numero, machine, site_id, pieces, statut) VALUES
      ('OR2026070601-BIS', 'Doublon manuel', 'clmtp_sable', '[]', 'ouvert'),
      ('OR2026063001', 'Sans site', NULL, '[{"id":"SAB-0003","qte":1,"sortie":false}]', 'en_cours'),
      ('or-ancien-7', 'Pieces nulles', 'claisse_rail', NULL, 'termine');
    INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id, cout_fifo, fournisseur, motif) VALUES
      ('sortie', 'SAB-SANS-SITE', 'Sans site', 2, 8, 6, NULL, NULL, NULL, NULL),
      ('sortie', 'SAB-NEG', 'Negatif', 5, 2, -3, 'clmtp_sable', 0, '', 'Consommation');`)
}
const prefixeDuJour = async base => (await base.sql(`SELECT 'OR' || to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD') AS p`))[0].p
/** getNextORNumero + createOrdreSite de l'ancien client : numero calcule cote client, insertion directe. */
async function creerOrdreAncienClient(c, prefixe, site, machine) {
  const { rows } = await c.query(`SELECT numero FROM public.ordres_reparation WHERE numero LIKE $1 ORDER BY numero DESC LIMIT 1`, [prefixe + '%'])
  const rang = rows[0] ? (parseInt(rows[0].numero.slice(prefixe.length)) || 0) : 0
  return (await c.query(`INSERT INTO public.ordres_reparation (numero, statut, machine, priorite, pieces, site_id)
    VALUES ($1, 'ouvert', $2, 'normale', '[]', $3) RETURNING *`, [prefixe + String(rang + 1).padStart(2, '0'), machine, site])).rows[0]
}

// ═════════════════════════════════════════════════════════════════════════════
describe('jeu realiste + cas sales : migration, rejeu, ancien client', () => {
  let base, u, avant, vuAvant
  before(async () => {
    base = await demarrerBase({ migration: false })
    await base.sql(PRIVILEGES_PAR_DEFAUT_SUPABASE)
    u = await creerEquipe(base)
    await semer(base, { sale: true })
    avant = await instantane(base)
    vuAvant = {}
    for (const [nom, qui] of Object.entries(u)) vuAvant[nom] = await vue(base, qui)
  })
  after(() => base?.arreter())

  describe('migration', () => {
    test('elle s\'applique, signale le stock negatif herite et ferme tous les droits ouverts par defaut', async () => {
      const avis = await migrer(base)
      assert.ok(avis.some(a => a.severity === 'WARNING' && /n[ée]gatif/i.test(a.message)), 'aucun avertissement sur le stock negatif')
      assert.deepEqual(await colonnesCle(base), ['article_id', 'site_id'])
      assert.deepEqual(await droitsOuverts(base), AUCUN_DROIT)
    })

    test('zero perte et zero changement de valeur sur les 7 tables', async () => {
      const apres = await instantane(base)
      const parCle = lignes => [...lignes].sort((a, b) => (a.article_id + '\0' + a.site_id < b.article_id + '\0' + b.site_id ? -1 : 1))
      assert.deepEqual(parCle(apres.stock_overrides), parCle(avant.stock_overrides.map(l => ({ ...l, site_id: l.site_id ?? 'clmtp_sable' }))))
      // num_bl et auteur sont ajoutees par la migration : vides sur tout l'historique, le reste est intact.
      assert.deepEqual(apres.mouvements, avant.mouvements.map(m => ({ ...m, num_bl: null, auteur: null, destination_type: null, destination_ordre_id: null,
        destination_chantier_id: null, destination_texte: null, destination_libelle: null, destination_prevu: null,
        retour_de: null, lots_pris: null, auteur_id: null })))
      // num_bl est ajoutee aussi aux lots, vide sur l'historique. site_id : seul le NULL doit etre comble ; le reste est intact.
      assert.deepEqual(apres.lots_achat.map(l => sans(l, 'site_id')), avant.lots_achat.map(l => ({ ...sans(l, 'site_id'), num_bl: null, date_inconnue: false })))
      assert.ok(apres.lots_achat.every(l => l.site_id), 'lot sans site apres migration')
      assert.equal(apres.lots_achat.find(l => l.reference_bon === 'BL-S1').site_id, 'clmtp_sable')
      assert.deepEqual(apres.ordres_reparation.map(o => sans(o, 'version', 'technicien3')), avant.ordres_reparation)
      assert.ok(apres.ordres_reparation.every(o => o.version === 1 && o.technicien3 === ''))
      for (const table of ['catalogues', 'utilisateurs']) assert.deepEqual(apres[table], avant[table], table)
      // personne_id (chrono de tablette) est ajoutee : vide sur tout l'historique.
      assert.deepEqual(apres.or_temps_passe, avant.or_temps_passe.map(t => ({ ...t, personne_id: null })))
    })

    test('chaque seuil existant est repris tel quel, aucun seuil n\'est fabrique', async () => {
      const seuils = new Map((await base.sql(`SELECT * FROM public.seuils_stock`)).map(s => [s.article_id + '|' + s.site_id, s]))
      let attendus = 0
      for (const l of avant.stock_overrides) {
        const cle = l.article_id + '|' + (l.site_id ?? 'clmtp_sable')
        if (l.seuil_min == null && l.seuil_min_equivalence == null) { assert.equal(seuils.has(cle), false, cle); continue }
        attendus++
        assert.ok(seuils.has(cle), `seuil perdu : ${cle}`)
        if (l.seuil_min != null) assert.equal(seuils.get(cle).seuil_min, l.seuil_min, cle)
        if (l.seuil_min_equivalence != null) assert.equal(seuils.get(cle).seuil_min_equivalence, l.seuil_min_equivalence, cle)
      }
      assert.equal(seuils.size, attendus)
    })

    test('un seuil d\'equivalence NULL valait 0 pour l\'ancien client (?? 0) : il ne devient pas 1', async () => {
      const [s] = await base.sql(`SELECT seuil_min, seuil_min_equivalence FROM public.seuils_stock WHERE article_id = 'SAB-EQ-NULL'`)
      assert.deepEqual(s, { seuil_min: 5, seuil_min_equivalence: 0 })
    })

    test('chaque utilisateur lit apres la migration exactement ce qu\'il lisait avant (stock, seuils, mouvements) et tous les OR', async () => {
      for (const [nom, qui] of Object.entries(u)) {
        const apres = await vue(base, qui)
        for (const table of ['stock', 'mouvements']) assert.deepEqual(apres[table], vuAvant[nom][table], `${nom} / ${table}`)
        const lus = new Set(apres.ordres.map(o => JSON.stringify(o)))
        assert.ok(vuAvant[nom].ordres.every(o => lus.has(JSON.stringify(o))), `${nom} / ordres`)
      }
    })

    test('le magasinier claisse_rail voit toujours les lots des articles de son site', async () => {
      // Avant : il les voyait (aucun cloisonnement). L'ancien client n'envoyait jamais site_id : ses lots portent
      // 'clmtp_sable' par defaut alors que l'article n'est stocke QUE sur claisse_rail (cle article_id seule).
      const siens = vuAvant.magCr.lots.filter(l => l.article_id.startsWith('CR-'))
      assert.equal(siens.length, 3)
      const apres = await vue(base, u.magCr)
      assert.deepEqual(apres.lots.filter(l => l.article_id.startsWith('CR-')), siens)
    })

    test('une sortie claisse_rail est valorisee sur les lots achetes par claisse_rail avant la migration', async () => {
      const sortie = await sonder(base, u.magCr, c => rpc(c, 'appliquer_mouvement', {
        p_site: 'claisse_rail', p_article_id: 'CR-0003', p_article_name: 'Semelle de frein', p_type: 'sortie', p_quantite: 2 }))
      assert.equal(Number(sortie.mouvement.cout_fifo), 80)   // 2 x 40 (lot BL-CR-7, recu par le mouvement d'entree claisse_rail)
    })

    test('article a stock negatif herite : definir_seuil (qui n\'ecrit jamais le stock) fonctionne', async () => {
      const seuil = await sonder(base, u.magSable, c => rpc(c, 'definir_seuil', {
        p_article_id: 'SAB-NEG', p_site_id: 'clmtp_sable', p_seuil_min: 4, p_seuil_min_equivalence: 1 }))
      assert.deepEqual([seuil.seuil_min, seuil.seuil_min_equivalence], [4, 1])
    })

    test('article a stock negatif herite : une reception aboutit ou echoue avec une erreur du contrat, pas une violation brute', async () => {
      const erreur = await sonder(base, u.magSable, c => rpc(c, 'appliquer_mouvement', {
        p_site: 'clmtp_sable', p_article_id: 'SAB-NEG', p_article_name: 'Negatif', p_type: 'entree', p_quantite: 1 })).then(() => null, e => e)
      if (erreur) assert.ok(CODES_DOCUMENTES.has(erreur.code), `erreur hors contrat ${erreur.code} : ${erreur.message}`)
    })

    test('le stock negatif se regularise par corriger_stock, la sortie y est refusee proprement', async () => {
      const corrige = await sonder(base, u.magSable, c => rpc(c, 'corriger_stock', { p_site: 'clmtp_sable', p_article_id: 'SAB-NEG', p_nouveau_stock: 0 }))
      assert.deepEqual([corrige.stock, corrige.mouvement.type, corrige.mouvement.quantite], [0, 'entree', 3])
      await refuse(sonder(base, u.magSable, c => rpc(c, 'appliquer_mouvement', {
        p_site: 'clmtp_sable', p_article_id: 'SAB-NEG', p_article_name: 'Negatif', p_type: 'sortie', p_quantite: 1 })), 'WMS01')
    })

    test('12 postes sortent 1 piece d\'un article repris sans site (stock 10, lot a qty_restante > qty_initiale) : 10 passent, 2 refusees', async () => {
      const resultats = await Promise.allSettled(Array.from({ length: 12 }, () => base.commeUtilisateur(u.magSable, c => rpc(c, 'appliquer_mouvement', {
        p_site: 'clmtp_sable', p_article_id: 'SAB-SANS-SITE-2', p_article_name: 'Joint', p_type: 'sortie', p_quantite: 1 }))))
      const reussies = resultats.filter(r => r.status === 'fulfilled').map(r => r.value)
      assert.equal(reussies.length, 10)
      assert.ok(resultats.filter(r => r.status === 'rejected').every(r => r.reason.code === 'WMS01'))
      assert.deepEqual(reussies.map(r => r.stock).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
      assert.equal(reussies.reduce((somme, r) => somme + Number(r.mouvement.cout_fifo), 0), 7 * 3 + 3 * 5)
      assert.deepEqual(await base.sql(`SELECT reference_bon, qty_restante, clos FROM public.lots_achat WHERE article_id = 'SAB-SANS-SITE-2' ORDER BY date_achat`),
        [{ reference_bon: 'BL-S1', qty_restante: 0, clos: true }, { reference_bon: 'BL-S2', qty_restante: 1, clos: false }])
    })

    test('rejouee deux fois : rien ne change (donnees, seuils, politiques, contrainte)', async () => {
      const etat = async () => ({
        donnees: await instantane(base),
        seuils: await base.sql(`SELECT * FROM public.seuils_stock ORDER BY article_id, site_id`),
        politiques: await base.sql(`SELECT tablename, policyname, cmd, qual, with_check FROM pg_policies WHERE schemaname = 'public' ORDER BY 1, 2`),
        cle: await colonnesCle(base), validee: await contrainteValidee(base), droits: await droitsOuverts(base),
      })
      const reference = await etat()
      await migrer(base)
      await migrer(base)
      assert.deepEqual(await etat(), reference)
    })
  })

  describe('ancien client (onglet reste ouvert) apres la migration', () => {
    const stock = async article => (await base.sql(`SELECT stock FROM public.stock_overrides WHERE article_id = $1`, [article]))[0]?.stock

    test('upsert direct du stock : erreur explicite pour tous les roles, aucune valeur modifiee, aucune ligne creee', async () => {
      const reference = await stock('SAB-0005')
      for (const qui of [u.magSable, u.techSable, u.adminSable]) {
        await base.commeUtilisateur(qui, async c => {
          await refuse(c.query(UPSERT_STOCK, ['SAB-0005', 999, 'clmtp_sable']), '42501')
          await refuse(c.query(UPSERT_STOCK, ['SAB-INEDIT', 3, 'clmtp_sable']), '42501')
          await refuse(c.query(UPSERT_STOCK_SANS_SITE, ['SAB-0005', 999]))
          await refuse(c.query(`UPDATE public.stock_overrides SET stock = 0 WHERE article_id = 'SAB-0005'`), '42501')
          await refuse(c.query(`DELETE FROM public.stock_overrides WHERE article_id = 'SAB-0005'`), '42501')
        })
      }
      assert.deepEqual([await stock('SAB-0005'), await stock('SAB-INEDIT')], [reference, undefined])
    })

    test('upsert direct d\'un seuil : erreur explicite, plus aucune ligne stock=0 fabriquee, seuils intacts', async () => {
      await base.commeUtilisateur(u.magSable, async c => {
        await refuse(c.query(UPSERT_SEUIL, ['SAB-CATALOGUE', 'clmtp_sable', 4, 0]), '42501')
        await refuse(c.query(UPSERT_SEUIL, ['SAB-0004', 'clmtp_sable', 1, 1]), '42501')
      })
      assert.equal(await stock('SAB-CATALOGUE'), undefined)
      assert.deepEqual(await base.sql(`SELECT s.seuil_min AS ancien, t.seuil_min AS nouveau FROM public.stock_overrides s
        JOIN public.seuils_stock t USING (article_id, site_id) WHERE article_id = 'SAB-0004'`), [{ ancien: 10, nouveau: 10 }])
    })

    test('insertion et modification directes d\'un mouvement : erreur explicite', async () => {
      const [{ n }] = await base.sql(`SELECT count(*)::int AS n FROM public.mouvements`)
      await base.commeUtilisateur(u.magSable, async c => {
        await refuse(c.query(INSERT_MOUVEMENT, ['SAB-0005', 1, 9, 8, 'ANCIEN', 'clmtp_sable']), '42501')
        await refuse(c.query(`UPDATE public.mouvements SET quantite = 0 WHERE site_id = 'clmtp_sable'`), '42501')
      })
      assert.equal((await base.sql(`SELECT count(*)::int AS n FROM public.mouvements`))[0].n, n)
    })

    test('suppression d\'un mouvement par un magasinier : refus EXPLICITE, pas un succes silencieux a 0 ligne', async () => {
      // L'ancien client (et le nouveau) retire la ligne de l'ecran des que la requete ne renvoie pas d'erreur.
      const [{ id }] = await base.sql(`SELECT id FROM public.mouvements WHERE site_id = 'clmtp_sable' ORDER BY id LIMIT 1`)
      await refuse(base.commeUtilisateur(u.magSable, c => c.query(`DELETE FROM public.mouvements WHERE id = $1`, [id])))
      assert.equal((await base.sql(`SELECT count(*)::int AS n FROM public.mouvements WHERE id = $1`, [id]))[0].n, 1)
    })

    test('sortie de stock par l\'ancien ecran : refusee, donc AUCUNE trace (les lots FIFO ne sont pas consommes)', async () => {
      // Ordre reel de l'ancien client : consommerFIFO (UPDATE direct des lots, erreurs ignorees), puis mouvement, puis stock.
      const lots = () => base.sql(`SELECT id, qty_restante, clos FROM public.lots_achat WHERE article_id = 'SAB-0001' ORDER BY id`)
      const reference = await lots()
      const issue = await base.commeUtilisateur(u.magSable, async c => {
        const ouverts = (await c.query(`SELECT * FROM public.lots_achat WHERE article_id = 'SAB-0001' AND clos = false AND qty_restante > 0
          ORDER BY date_achat, created_at`)).rows
        let reste = 3
        for (const lot of ouverts) {
          if (reste <= 0) break
          const prise = Math.min(reste, lot.qty_restante)
          await tenter(c, `UPDATE public.lots_achat SET qty_restante = $1, clos = $2 WHERE id = $3`, [lot.qty_restante - prise, lot.qty_restante === prise, lot.id])
          reste -= prise
        }
        return { mouvement: await tenter(c, INSERT_MOUVEMENT, ['SAB-0001', 3, 10, 7, '', 'clmtp_sable']), stock: await tenter(c, UPSERT_STOCK, ['SAB-0001', 7, 'clmtp_sable']) }
      })
      assert.deepEqual([issue.mouvement.code, issue.stock.code, await stock('SAB-0001')], ['42501', '42501', 10])
      assert.deepEqual(await lots(), reference, 'lots consommes alors que la sortie a ete refusee : valorisation FIFO faussee')
    })

    test('sortie d\'une piece d\'OR par l\'ancien ecran : refusee, donc la piece ne peut pas etre marquee sortie', async () => {
      // handleSortirPiece : mouvement (refuse), stock (refuse), puis updateOrdre reecrit pieces avec sortie:true.
      const [ordre] = await base.sql(`SELECT * FROM public.ordres_reparation WHERE numero = 'OR2026070601'`)
      const pieces = ordre.pieces.map(p => (p.id === 'SAB-0002' ? { ...p, sortie: true, dateSortie: new Date().toISOString() } : p))
      const issue = await base.commeUtilisateur(u.techSable, async c => ({
        mouvement: await tenter(c, INSERT_MOUVEMENT, ['SAB-0002', 2, 5, 3, ordre.numero, 'clmtp_sable']),
        stock: await tenter(c, UPSERT_STOCK, ['SAB-0002', 3, 'clmtp_sable']),
        ordre: await tenter(c, `UPDATE public.ordres_reparation SET statut = $1, machine = $2, pieces = $3, notes = $4 WHERE id = $5`,
          [ordre.statut, ordre.machine, JSON.stringify(pieces), ordre.notes, ordre.id]),
      }))
      assert.deepEqual([issue.mouvement.code, issue.stock.code, await stock('SAB-0002')], ['42501', '42501', 5])
      const [{ sortie, mouvements }] = await base.sql(`SELECT (o.pieces -> 0 ->> 'sortie')::boolean AS sortie,
        (SELECT count(*)::int FROM public.mouvements m WHERE m.reference = o.numero AND m.article_id = 'SAB-0002') AS mouvements
        FROM public.ordres_reparation o WHERE o.id = $1`, [ordre.id])
      assert.ok(!sortie || mouvements > 0, 'piece marquee sortie sans mouvement ni decrement de stock')
    })

    test('lot cree sans site_id : erreur explicite hors clmtp_sable (jamais range en silence sur un autre site)', async () => {
      await refuse(base.commeUtilisateur(u.magCr, c => c.query(INSERT_LOT_SANS_SITE, ['CR-0001', 'BL-ANCIEN-CR'])), '42501')
      // Sur clmtp_sable le defaut est le bon site : accepte tel quel, ou refuse explicitement si les lots passent par une fonction.
      const issue = await base.commeUtilisateur(u.magSable, c => tenter(c, INSERT_LOT_SANS_SITE, ['SAB-0006', 'BL-ANCIEN-SAB']))
      if (issue.ok) assert.equal(issue.res.rows[0].site_id, 'clmtp_sable')
      else assert.equal(issue.code, '42501', issue.message)
    })

    test('numeros d\'OR : 8 anciens clients et 8 appels serveur en meme temps, avec un numero sale du jour', async () => {
      const prefixe = await prefixeDuJour(base)
      // OR du jour deja crees par l'ancien client avant la bascule, dont une saisie manuelle au numero sale.
      await base.sql(`INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Ancien 1', 'clmtp_sable'),
        ($2, 'Ancien 2', 'clmtp_sable'), ($3, 'Saisie manuelle', 'clmtp_sable')`, [prefixe + '01', prefixe + '02', prefixe + '02-BIS'])
      const resultats = await Promise.allSettled(Array.from({ length: 16 }, (_, i) => {
        const [qui, site] = i % 4 < 2 ? [u.techSable, 'clmtp_sable'] : [u.magCr, 'claisse_rail']
        return base.commeUtilisateur(qui, c => (i % 2
          ? rpc(c, 'creer_ordre_reparation', { p_site: site, p_donnees: { machine: 'Serveur ' + i } })
          : creerOrdreAncienClient(c, prefixe, site, 'Ancien ' + i)))
      }))
      const serveur = resultats.filter((_, i) => i % 2), anciens = resultats.filter((_, i) => i % 2 === 0)
      assert.deepEqual(serveur.map(r => r.status), Array(8).fill('fulfilled'), serveur.find(r => r.reason)?.reason?.message)
      assert.ok(serveur.every(r => new RegExp(`^${prefixe}\\d{2,}$`).test(r.value.numero) && r.value.version === 1))
      assert.ok(anciens.every(r => r.status === 'fulfilled' || ['23505', '42501'].includes(r.reason.code)),
        'ancien client : echec autre qu\'un doublon ou un refus explicite')
      const numeros = resultats.filter(r => r.status === 'fulfilled').map(r => r.value.numero)
      assert.equal(new Set(numeros).size, numeros.length)
    })
  })

  describe('retour arriere sur donnees sales', () => {
    test('il passe meme s\'il reste un stock negatif herite, et rend la main a l\'ancien client', async () => {
      assert.equal((await base.sql(`SELECT stock FROM public.stock_overrides WHERE article_id = 'SAB-NEG'`))[0].stock, -3)
      await revenirEnArriere(base)
      assert.equal((await base.sql(`SELECT stock FROM public.stock_overrides WHERE article_id = 'SAB-NEG'`))[0].stock, -3)
      await base.commeUtilisateur(u.magSable, c => c.query(UPSERT_STOCK, ['SAB-NEG', -4, 'clmtp_sable']))
    })
  })
})

// ═════════════════════════════════════════════════════════════════════════════
describe('retour arriere puis re-migration (jeu propre)', () => {
  let base, u
  const ligne = async (table, article) => (await base.sql(`SELECT * FROM public.${table} WHERE article_id = $1`, [article]))[0]
  before(async () => {
    base = await demarrerBase({ migration: false })
    await base.sql(PRIVILEGES_PAR_DEFAUT_SUPABASE)
    u = await creerEquipe(base)
    await semer(base, { sale: false })
    await migrer(base)
  })
  after(() => base?.arreter())

  test('activite du nouveau client, puis retour arriere joue deux fois : aucune donnee perdue ni modifiee', async () => {
    const [{ id: ordreId }] = await base.sql(`SELECT id FROM public.ordres_reparation WHERE numero = 'OR2026070601'`)
    const mouvement = (article, type, quantite, extra = {}) => ({ p_site: 'clmtp_sable', p_article_id: article, p_article_name: article, p_type: type, p_quantite: quantite, ...extra })
    await base.commeUtilisateur(u.magSable, async c => {
      await rpc(c, 'appliquer_mouvement', mouvement('SAB-0001', 'entree', 4, { p_prix_unitaire: 14, p_reference: 'BL-200' }))
      await rpc(c, 'appliquer_mouvement', mouvement('SAB-0002', 'sortie', 1))
      await rpc(c, 'appliquer_mouvement', mouvement('SAB-NOUVEAU', 'entree', 1, { p_stock_initial: 12 }))
      await rpc(c, 'corriger_stock', { p_site: 'clmtp_sable', p_article_id: 'SAB-0003', p_nouveau_stock: 7, p_motif: 'inventaire' })
      await rpc(c, 'definir_seuil', { p_article_id: 'SAB-0004', p_site_id: 'clmtp_sable', p_seuil_min: 9, p_seuil_min_equivalence: 4 })
      await rpc(c, 'definir_seuil', { p_article_id: 'SAB-ORPHELIN', p_site_id: 'clmtp_sable', p_seuil_min: 6, p_seuil_min_equivalence: 2 })
    })
    await base.commeUtilisateur(u.techSable, async c => {
      const cree = await rpc(c, 'creer_ordre_reparation', { p_site: 'clmtp_sable', p_donnees: { machine: 'Pelle 9', pieces: [] } })
      await rpc(c, 'maj_ordre_reparation', { p_id: cree.id, p_version_attendue: 1, p_modifs: { statut: 'en_cours' } })
      await rpc(c, 'sortir_piece_ordre', { p_ordre_id: ordreId, p_article_id: 'SAB-0002' })
    })
    const migre = await instantane(base)
    const seuils = new Map((await base.sql(`SELECT * FROM public.seuils_stock`)).map(s => [s.article_id + '|' + s.site_id, s]))
    await revenirEnArriere(base)
    await revenirEnArriere(base)
    const apres = await instantane(base)
    assert.deepEqual(await colonnesCle(base), ['article_id'])
    for (const table of ['mouvements', 'lots_achat', 'catalogues', 'utilisateurs']) assert.deepEqual(apres[table], migre[table], table)
    assert.deepEqual(apres.or_temps_passe, migre.or_temps_passe.map(t => sans(t, 'personne_id')))
    assert.deepEqual(apres.ordres_reparation, migre.ordres_reparation.map(o => sans(o, 'version', 'technicien3')))
    // Stock intact ; les colonnes de seuil relues par l'ancien client portent la derniere valeur saisie.
    assert.deepEqual(apres.stock_overrides, migre.stock_overrides.map(l => {
      const s = seuils.get(l.article_id + '|' + l.site_id)
      return s ? { ...l, seuil_min: s.seuil_min, seuil_min_equivalence: s.seuil_min_equivalence } : l
    }))
    assert.deepEqual([(await ligne('stock_overrides', 'SAB-0001')).stock, (await ligne('stock_overrides', 'SAB-0002')).stock, (await ligne('stock_overrides', 'SAB-0003')).stock,
      (await ligne('stock_overrides', 'SAB-NOUVEAU')).stock, (await ligne('stock_overrides', 'SAB-0004')).seuil_min], [14, 2, 7, 13, 9])
    // Un seuil pose sur un article sans ligne de stock n'est pas detruit par le retour arriere.
    assert.deepEqual(sans(await ligne('seuils_stock', 'SAB-ORPHELIN'), 'updated_at'), { article_id: 'SAB-ORPHELIN', site_id: 'clmtp_sable', seuil_min: 6, seuil_min_equivalence: 2 })
    assert.equal((await base.sql(`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname NOT IN
      ('get_my_role', 'get_my_site', 'is_admin', 'agit_tous_sites', 'prevent_utilisateurs_priv_self_escalation')`))[0].n, 0)
  })

  test('apres le retour arriere, l\'ancien client ecrit comme avant ; anon reste ferme', async () => {
    const prefixe = await prefixeDuJour(base)
    await base.commeUtilisateur(u.magSable, async c => {
      await c.query(UPSERT_STOCK, ['SAB-0001', 99, 'clmtp_sable'])
      await c.query(UPSERT_SEUIL, ['SAB-0004', 'clmtp_sable', 3, 0])
      await c.query(UPSERT_SEUIL, ['SAB-ORPHELIN', 'clmtp_sable', 5, 0])   // ancien comportement : cree la ligne stock = 0
      const { rows: [m] } = await c.query(INSERT_MOUVEMENT, ['SAB-0001', 1, 100, 99, 'RB-1', 'clmtp_sable'])
      assert.equal((await c.query(`DELETE FROM public.mouvements WHERE id = $1`, [m.id])).rowCount, 1)
      await c.query(INSERT_MOUVEMENT, ['SAB-0001', 1, 100, 99, 'RB-2', 'clmtp_sable'])
      assert.equal((await c.query(INSERT_LOT_SANS_SITE, ['SAB-0001', 'BL-RB'])).rows[0].site_id, 'clmtp_sable')
    })
    await base.commeUtilisateur(u.techSable, async c => {
      const ordre = await creerOrdreAncienClient(c, prefixe, 'clmtp_sable', 'Pelle retour')
      assert.equal('version' in ordre, false)
      assert.equal((await c.query(`UPDATE public.ordres_reparation SET statut = 'en_cours', pieces = '[]' WHERE id = $1`, [ordre.id])).rowCount, 1)
    })
    assert.deepEqual([(await ligne('stock_overrides', 'SAB-0001')).stock, (await ligne('stock_overrides', 'SAB-ORPHELIN')).stock], [99, 0])
    await refuse(base.commeAnonyme(c => c.query(`SELECT 1 FROM public.stock_overrides`)), '42501')
    await refuse(base.commeAnonyme(c => c.query(`SELECT 1 FROM public.seuils_stock`)), '42501')
  })

  test('la re-migration ne change aucune donnee et reprend les valeurs ecrites par l\'ancien client', async () => {
    const reference = await instantane(base)
    await migrer(base)
    const apres = await instantane(base)
    assert.deepEqual([await colonnesCle(base), await contrainteValidee(base)], [['article_id', 'site_id'], true])
    for (const table of ['stock_overrides', 'mouvements', 'lots_achat', 'catalogues', 'utilisateurs']) assert.deepEqual(apres[table], reference[table], table)
    assert.deepEqual(apres.or_temps_passe, reference.or_temps_passe.map(t => ({ ...t, personne_id: null })))
    assert.deepEqual(apres.ordres_reparation.map(o => sans(o, 'version', 'technicien3')), reference.ordres_reparation)
    assert.ok(apres.ordres_reparation.every(o => o.version === 1 && o.technicien3 === ''))
    const s = await ligne('seuils_stock', 'SAB-0004')
    assert.deepEqual([s.seuil_min, s.seuil_min_equivalence], [3, 0])
    assert.deepEqual(await droitsOuverts(base), AUCUN_DROIT)
  })

  test('seuil modifie par l\'ancien client pendant le retour arriere : c\'est lui qui fait foi, les deux sources ne divergent pas', async () => {
    const divergents = await base.sql(`SELECT s.article_id, s.seuil_min AS colonne, t.seuil_min AS table_seuils, s.seuil_min_equivalence AS colonne_eq,
        t.seuil_min_equivalence AS table_seuils_eq
      FROM public.stock_overrides s JOIN public.seuils_stock t USING (article_id, site_id)
     WHERE (s.seuil_min, s.seuil_min_equivalence) IS DISTINCT FROM (t.seuil_min, t.seuil_min_equivalence)`)
    assert.deepEqual(divergents, [])
    const s = await ligne('seuils_stock', 'SAB-ORPHELIN')
    assert.deepEqual([s.seuil_min, s.seuil_min_equivalence], [5, 0])
  })

  test('apres re-migration : fonctions operationnelles sous concurrence, ancien client de nouveau refuse', async () => {
    const resultats = await Promise.all(Array.from({ length: 20 }, () => base.commeUtilisateur(u.magSable, c => rpc(c, 'appliquer_mouvement', {
      p_site: 'clmtp_sable', p_article_id: 'SAB-0001', p_article_name: 'Filtre à huile', p_type: 'sortie', p_quantite: 1 }))))
    assert.deepEqual(resultats.map(r => r.stock).sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => 79 + i))
    assert.equal((await ligne('stock_overrides', 'SAB-0001')).stock, 79)
    await refuse(base.commeUtilisateur(u.magSable, c => c.query(UPSERT_STOCK, ['SAB-0001', 500, 'clmtp_sable'])), '42501')
    await refuse(base.commeAnonyme(c => rpc(c, 'appliquer_mouvement', { p_site: 'clmtp_sable', p_article_id: 'SAB-0001', p_article_name: 'x', p_type: 'entree', p_quantite: 1 })), '42501')
  })
})

// ═════════════════════════════════════════════════════════════════════════════
describe('volume et ecritures concurrentes PENDANT la migration', () => {
  const POSTES = 12
  let base, mags, bornes, empreinteAvant, seuilsAvant, journaux, dureeMs
  const empreinte = async () => (await base.sql(`SELECT
    (SELECT md5(string_agg(concat_ws('|', article_id, site_id, trim_scale(stock::numeric), trim_scale(seuil_min::numeric), trim_scale(seuil_min_equivalence::numeric), updated_at), ',' ORDER BY article_id))
       FROM public.stock_overrides WHERE article_id LIKE 'VOL-%') AS stock,
    -- Colonnes ajoutees par la migration : retirees seulement si elles sont vides (une valeur fabriquee change l'empreinte).
    (SELECT md5(string_agg(((to_jsonb(m) || jsonb_build_object('quantite', trim_scale(m.quantite::numeric), 'stock_avant', trim_scale(m.stock_avant::numeric), 'stock_apres', trim_scale(m.stock_apres::numeric))) - CASE WHEN to_jsonb(m) ->> 'num_bl' IS NULL AND to_jsonb(m) ->> 'auteur' IS NULL
          AND NOT EXISTS (SELECT 1 FROM jsonb_each_text(to_jsonb(m)) d WHERE (d.key LIKE 'destination\\_%' OR d.key IN ('retour_de', 'lots_pris', 'auteur_id')) AND d.value IS NOT NULL)
        THEN ARRAY['num_bl', 'auteur', 'destination_type', 'destination_ordre_id', 'destination_chantier_id', 'destination_texte', 'destination_libelle', 'destination_prevu',
          'retour_de', 'lots_pris', 'auteur_id'] ELSE '{}'::text[] END)::text, ',' ORDER BY m.id)) FROM public.mouvements m WHERE m.id <= $1) AS mouvements,
    (SELECT md5(string_agg(((to_jsonb(l) || jsonb_build_object('qty_initiale', trim_scale(l.qty_initiale::numeric), 'qty_restante', trim_scale(l.qty_restante::numeric), 'prix_unitaire', trim_scale(l.prix_unitaire))) - 'site_id' - CASE WHEN to_jsonb(l) ->> 'num_bl' IS NULL THEN 'num_bl' ELSE '' END - CASE WHEN to_jsonb(l) ->> 'date_inconnue' = 'false' THEN 'date_inconnue' ELSE '' END)::text, ',' ORDER BY l.id)) FROM public.lots_achat l WHERE l.id <= $2) AS lots,
    (SELECT md5(string_agg((to_jsonb(o) - 'version' - 'technicien3')::text, ',' ORDER BY o.id)) FROM public.ordres_reparation o WHERE o.id <= $3) AS ordres,
    (SELECT count(*)::int FROM public.stock_overrides WHERE article_id LIKE 'VOL-%') AS nb_stocks,
    (SELECT count(*)::int FROM public.mouvements WHERE id <= $1) AS nb_mouvements`, [bornes.m, bornes.l, bornes.o]))[0]
  const empreinteSeuils = async table => (await base.sql(`SELECT md5(string_agg(concat_ws('|', article_id, site_id, trim_scale(seuil_min::numeric), trim_scale(seuil_min_equivalence::numeric)), ','
    ORDER BY article_id)) AS e FROM public.${table} WHERE article_id LIKE 'VOL-%'`))[0].e

  before(async () => {
    base = await demarrerBase({ migration: false })
    mags = { clmtp_sable: await base.creerUtilisateur({ role: 'magasinier', site: 'clmtp_sable' }), claisse_rail: await base.creerUtilisateur({ role: 'magasinier', site: 'claisse_rail' }) }
    await base.sql(`
      INSERT INTO public.stock_overrides (article_id, stock, site_id, seuil_min, seuil_min_equivalence, updated_at)
      SELECT 'VOL-' || lpad(g::text, 6, '0'), g % 500, CASE WHEN g % 3 = 0 THEN 'claisse_rail' ELSE 'clmtp_sable' END, g % 7, g % 3,
             timestamptz '2026-01-01' + g * interval '1 minute' FROM generate_series(1, 20000) g;
      INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id, cout_fifo, reference)
      SELECT CASE WHEN g % 2 = 0 THEN 'entree' ELSE 'sortie' END, 'VOL-' || lpad((g % 20000 + 1)::text, 6, '0'), 'Article ' || g, g % 9 + 1, 50, 50 + g % 9,
             CASE WHEN (g % 20000 + 1) % 3 = 0 THEN 'claisse_rail' ELSE 'clmtp_sable' END, (g % 100) / 4.0, 'R' || g FROM generate_series(1, 60000) g;
      INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire)
      SELECT 'VOL-' || lpad(g::text, 6, '0'), 'Article ' || g, date '2026-01-01' + g % 300, 10, g % 11, g % 50 + 0.25 FROM generate_series(1, 8000) g;
      INSERT INTO public.ordres_reparation (numero, machine, site_id, statut, pieces)
      SELECT 'OR' || to_char(date '2025-01-01' + g / 50, 'YYYYMMDD') || lpad((g % 50 + 1)::text, 2, '0'), 'Machine ' || g,
             CASE WHEN g % 3 = 0 THEN 'claisse_rail' ELSE 'clmtp_sable' END, 'termine',
             jsonb_build_array(jsonb_build_object('id', 'VOL-' || lpad((g + 1)::text, 6, '0'), 'qte', 1, 'sortie', true)) FROM generate_series(0, 2999) g;
      INSERT INTO public.stock_overrides (article_id, stock, site_id)
      SELECT 'W-' || lpad(g::text, 2, '0'), 0, CASE WHEN g % 2 = 0 THEN 'claisse_rail' ELSE 'clmtp_sable' END FROM generate_series(1, ${POSTES}) g;`)
    bornes = (await base.sql(`SELECT (SELECT max(id) FROM public.mouvements) AS m, (SELECT max(id) FROM public.lots_achat) AS l, (SELECT max(id) FROM public.ordres_reparation) AS o`))[0]
    empreinteAvant = await empreinte()
    seuilsAvant = await empreinteSeuils('stock_overrides')
  })
  after(() => base?.arreter())

  test('12 postes de l\'ancien client ecrivent en boucle pendant que la migration passe sur 20 000 stocks et 60 000 mouvements', async () => {
    const etat = { migre: false }
    const poste = i => {
      const site = i % 2 === 0 ? 'claisse_rail' : 'clmtp_sable', article = 'W-' + String(i).padStart(2, '0')
      const journal = { article, site, stock: null, seuil: null, mouvements: 0, inattendues: [], dernierTour: null }
      const noter = r => { if (!r.ok && r.code !== '42501') journal.inattendues.push(`${r.code} ${r.message}`); return r }
      return base.commeUtilisateur(mags[site], async c => {
        for (let n = 1; n <= 200000; n++) {
          const posterieur = etat.migre   // lu AVANT d'ecrire : ce tour est alors entierement posterieur a la migration
          const tour = [noter(await tenter(c, UPSERT_STOCK, [article, n, site])), noter(await tenter(c, UPSERT_SEUIL, [article, site, n % 50, n % 5])),
            noter(await tenter(c, INSERT_MOUVEMENT, [article, 1, n, n - 1, article + '-' + n, site]))]
          if (tour[0].ok) journal.stock = n
          if (tour[1].ok) journal.seuil = [n % 50, n % 5]
          if (tour[2].ok) journal.mouvements++
          if (posterieur) { journal.dernierTour = tour.map(r => r.code ?? 'SUCCES'); break }
        }
        return journal
      })
    }
    const enCours = Array.from({ length: POSTES }, (_, i) => poste(i + 1))
    await pause(400)
    const debut = Date.now()
    await migrer(base)
    dureeMs = Date.now() - debut
    etat.migre = true
    journaux = await Promise.all(enCours)
    assert.ok(dureeMs < 20000, `migration trop longue sous charge : ${dureeMs} ms`)
    for (const j of journaux) {
      assert.ok(j.stock >= 1 && j.mouvements >= 1, `${j.article} n'a rien ecrit avant la migration`)
      assert.deepEqual(j.inattendues, [], `${j.article} : erreur autre qu'un refus explicite`)
      assert.deepEqual(j.dernierTour, ['42501', '42501', '42501'], `${j.article} : ecriture directe encore acceptee apres la migration`)
    }
  })

  test('aucune ecriture acquittee avant la bascule n\'est perdue, aucune ligne existante n\'a change', async () => {
    for (const j of journaux) {
      const [reel] = await base.sql(`SELECT s.stock, t.seuil_min, t.seuil_min_equivalence,
          (SELECT count(*)::int FROM public.mouvements m WHERE m.article_id = s.article_id) AS mouvements
        FROM public.stock_overrides s LEFT JOIN public.seuils_stock t USING (article_id, site_id) WHERE s.article_id = $1`, [j.article])
      assert.deepEqual(reel, { stock: j.stock, seuil_min: j.seuil[0], seuil_min_equivalence: j.seuil[1], mouvements: j.mouvements }, j.article)
    }
    assert.deepEqual(await empreinte(), empreinteAvant)
    assert.equal(await empreinteSeuils('seuils_stock'), seuilsAvant)
    assert.equal(await contrainteValidee(base), true)
  })

  test('200 sorties par 40 connexions sur un article migre (stock 150) : 150 passent, 50 refusees, chaine de stock continue', async () => {
    const resultats = (await Promise.all(Array.from({ length: 40 }, () => base.commeUtilisateur(mags.claisse_rail, async c => {
      const issues = []
      for (let k = 0; k < 5; k++) {
        issues.push(await rpc(c, 'appliquer_mouvement', { p_site: 'claisse_rail', p_article_id: 'VOL-000150', p_article_name: 'Article', p_type: 'sortie', p_quantite: 1 })
          .then(r => r.stock, e => e.code))
      }
      return issues
    })))).flat()
    assert.equal(resultats.filter(r => r === 'WMS01').length, 50)
    assert.deepEqual(resultats.filter(r => typeof r === 'number').sort((a, b) => a - b), Array.from({ length: 150 }, (_, i) => i))
    const [fin] = await base.sql(`SELECT (SELECT stock FROM public.stock_overrides WHERE article_id = 'VOL-000150') AS stock,
      (SELECT count(*)::int FROM public.mouvements WHERE article_id = 'VOL-000150' AND id > $1 AND stock_avant - stock_apres = 1) AS mouvements`, [bornes.m])
    assert.deepEqual(fin, { stock: 0, mouvements: 150 })
  })
})
