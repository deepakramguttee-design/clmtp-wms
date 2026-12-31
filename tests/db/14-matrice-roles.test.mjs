// Matrice des droits apres la migration 20261226120000_fiabilite_stock (test ADVERSE).
// Regles verifiees (securite / metier, pas « ce que fait le code ») :
//   - anonyme : ne lit rien, n'ecrit rien, n'execute rien ;
//   - lecteur, compte inactif, jeton sans ligne utilisateurs, jeton sans sub : aucune ecriture ;
//   - personne (admin compris) ne modifie stock_overrides en direct ;
//   - personne ne modifie un mouvement, seul un admin en supprime ;
//   - cloisonnement par site (sauf admin) ; articles reserves au magasin, lots d'achat ecrits en direct par l'admin seul.
// 17 identites x 7 tables x 3 sites x 5 operations + 9 fonctions, puis charge concurrente reelle.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { demarrerBase } from './harness.mjs'

const SITES = ['clmtp_sable', 'claisse_rail', 'stmf']
const RESPONSABLES = ['responsable_atelier', 'responsable_materiel']   // 3 sites, ni lots ni suppression d'OR
const ROLES = ['admin', ...RESPONSABLES, 'technicien', 'magasinier', 'preparateur', 'magasinier_preparateur', 'lecteur']
const ROLES_MAGASIN = ['admin', 'magasinier', 'magasinier_preparateur']
const TABLES_SITE = ['stock_overrides', 'seuils_stock', 'mouvements', 'lots_achat', 'ordres_reparation', 'catalogues', 'or_temps_passe']
const TOUTES_TABLES = [...TABLES_SITE, 'utilisateurs']
const OPERATIONS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']
const RPC = ['appliquer_mouvement', 'appliquer_mouvements', 'corriger_stock', 'supprimer_stock', 'definir_seuil',
  'creer_ordre_reparation', 'maj_ordre_reparation', 'sortir_piece_ordre', 'chercher_doublons_bl']
const RPC_MAGASIN = ['corriger_stock', 'supprimer_stock']
const INTERDIT = '42501'
const REFUS = ['interdit', 'vide']
const pause = ms => new Promise(r => setTimeout(r, ms))

let base, baseSupabase, ctx
const ident = nom => ctx.identites.find(i => i.nom === nom) ?? assert.fail(`identite inconnue : ${nom}`)

/**
 * Arrete les bases puis, sous Windows, tue les fils postgres orphelins de NOS postmasters. embedded-postgres y arrete le
 * serveur par `taskkill /f /t` : si un fils meurt avant le postmaster, celui-ci relance un processus « startup » qui lui
 * survit, garde les tubes de sortie ouverts et empeche node de se terminer (constate : 6 min 30 de blocage).
 */
async function arreterSansOrphelin(bases) {
  const pids = bases.filter(Boolean).map(b => {
    try { return Number(fs.readFileSync(path.join(b.dossier, 'postmaster.pid'), 'utf8').split('\n')[0]) } catch { return 0 }
  }).filter(pid => Number.isInteger(pid) && pid > 0)
  await Promise.all(bases.map(b => b?.arreter()))
  if (process.platform !== 'win32' || pids.length === 0) return
  const filtre = `name='postgres.exe' and (${pids.map(pid => `ParentProcessId=${pid}`).join(' or ')})`
  spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Filter "${filtre}" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
  { stdio: 'ignore', timeout: 20000 })
}

// ── Identites ────────────────────────────────────────────────────────────────
async function sansSub(b, fn) {   // role authenticated mais aucun sub : auth.uid() IS NULL
  const c = await b.pool.connect()
  let casse
  try {
    await c.query(`SELECT set_config('role', 'authenticated', false), set_config('request.jwt.claim.sub', '', false),
                          set_config('request.jwt.claims', '{"role":"authenticated"}', false)`)
    return await fn(c)
  } finally {
    try { await c.query('ROLLBACK'); await c.query('DISCARD ALL') } catch (e) { casse = e }
    c.release(casse)
  }
}
function comme(b, id, fn) {
  if (id.genre === 'anonyme') return b.commeAnonyme(fn)
  if (id.genre === 'sans_sub') return sansSub(b, fn)
  return b.commeUtilisateur(id.authId, fn)
}
async function creerIdentites(b) {
  const ids = []
  for (const site of ['clmtp_sable', 'claisse_rail']) for (const role of ROLES) {
    const u = await b.creerUtilisateur({ role, site })
    ids.push({ nom: `${role}@${site}`, genre: 'actif', role, site, authId: u.auth_id, id: u.id })
  }
  for (const role of ['magasinier', 'admin']) {
    const u = await b.creerUtilisateur({ role, site: 'clmtp_sable', actif: false })
    ids.push({ nom: `inactif(${role})@clmtp_sable`, genre: 'inactif', role, site: 'clmtp_sable', authId: u.auth_id, id: u.id })
  }
  ids.push({ nom: 'inconnu(sans ligne utilisateurs)', genre: 'inconnu', authId: randomUUID() })
  ids.push({ nom: 'jeton sans sub', genre: 'sans_sub' })
  ids.push({ nom: 'anonyme', genre: 'anonyme' })
  return ids
}

// ── Donnees : une ligne par table et par site ────────────────────────────────
async function semer(b) {
  const ordres = {}, sacrifices = []
  for (const [i, s] of SITES.entries()) {
    await b.sql(`
      INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('MAT-STOCK', '${s}', 1000), ('MAT-RPC', '${s}', 1000);
      INSERT INTO public.seuils_stock (article_id, site_id, seuil_min, seuil_min_equivalence) VALUES ('MAT-STOCK', '${s}', 2, 1);
      INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id)
        VALUES ('entree', 'MAT-STOCK', 'Article', 1000, 0, 1000, '${s}');
      INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id)
        VALUES ('MAT-LOT', 'Lot', '2026-01-10', 10, 10, 12.5, '${s}');
      INSERT INTO public.catalogues (site_id, article_id, nom, stock) VALUES ('${s}', 'MAT-STOCK', 'Article', 3);`)
    const [o] = await b.sql(`INSERT INTO public.ordres_reparation (numero, machine, site_id, pieces) VALUES ($1, 'Pelle', $2, $3) RETURNING id`,
      [`ORSEED${i}`, s, JSON.stringify([{ id: 'MAT-RPC', name: 'Piece', qte: 1, sortie: false }])])
    ordres[s] = o.id
    await b.sql(`INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ('ORVIDE-' || $1::text, 'Pelle', $1)`, [s]) // sans heures : supprimable
    await b.sql(`INSERT INTO public.or_temps_passe (or_id, technicien, duree_heures) VALUES ($1, 'Tech', 1)`, [String(o.id)])
  }
  for (let i = 0; i < 2; i++) {
    const [m] = await b.sql(`INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id)
      VALUES ('sortie', 'MAT-SACRIFICE', 'Sacrifice', 1, 1, 0, 'clmtp_sable') RETURNING id`)
    sacrifices.push(m.id)
  }
  return { ordres, sacrifices }
}

// ── Requetes de la matrice ───────────────────────────────────────────────────
function requeteTable(table, op, site, jeton = randomUUID()) {
  if (op === 'TRUNCATE') return [`TRUNCATE public.${table}`, []]
  const orId = String(ctx.ordres[site])
  const parArticle = (insertion, modif, article = 'MAT-STOCK') => ({
    SELECT: [`SELECT 1 FROM public.${table} WHERE site_id = $1 AND article_id = '${article}'`, [site]],
    INSERT: [insertion, [site, jeton]],
    UPDATE: [`UPDATE public.${table} SET ${modif} WHERE site_id = $1 AND article_id = '${article}'`, [site]],
    DELETE: [`DELETE FROM public.${table} WHERE site_id = $1 AND article_id = '${article}'`, [site]],
  })
  return {
    stock_overrides: parArticle(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ($2, $1, 5)`, 'stock = stock + 1'),
    seuils_stock: parArticle(`INSERT INTO public.seuils_stock (article_id, site_id, seuil_min, seuil_min_equivalence) VALUES ($2, $1, 4, 2)`, 'seuil_min = seuil_min + 1'),
    mouvements: parArticle(`INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id)
      VALUES ('entree', $2, 'Faux', 1, 0, 1, $1)`, 'quantite = quantite + 1'),
    lots_achat: parArticle(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id)
      VALUES ($2, 'Lot', '2026-02-01', 1, 1, 1, $1)`, 'prix_unitaire = prix_unitaire + 1', 'MAT-LOT'),
    catalogues: parArticle(`INSERT INTO public.catalogues (site_id, article_id, nom) VALUES ($1, $2, 'Nouveau')`, 'stock = stock + 1'),
    ordres_reparation: {
      SELECT: [`SELECT 1 FROM public.ordres_reparation WHERE id = $1`, [orId]],
      INSERT: [`INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ('X' || $2, 'Engin', $1)`, [site, jeton]],
      UPDATE: [`UPDATE public.ordres_reparation SET notes = 'modif' WHERE id = $1`, [orId]],
      DELETE: [`DELETE FROM public.ordres_reparation WHERE numero = 'ORVIDE-' || $1`, [site]],
    },
    or_temps_passe: {
      SELECT: [`SELECT 1 FROM public.or_temps_passe WHERE or_id = $1`, [orId]],
      INSERT: [`INSERT INTO public.or_temps_passe (or_id, technicien, duree_heures) VALUES ($1, 'T', 1)`, [orId]],
      UPDATE: [`UPDATE public.or_temps_passe SET duree_heures = 9 WHERE or_id = $1`, [orId]],
      DELETE: [`DELETE FROM public.or_temps_passe WHERE or_id = $1`, [orId]],
    },
  }[table][op]
}
/** Appel RPC en notation nommee, comme PostgREST : [texte, parametres]. */
function appel(nom, args) {
  const cles = Object.keys(args)
  return [`SELECT * FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')})`,
    cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))]
}
const argsRpc = (fn, site) => ({
  appliquer_mouvement: { p_site: site, p_article_id: 'MAT-RPC', p_article_name: 'Piece', p_type: 'sortie', p_quantite: 1 },
  appliquer_mouvements: { p_site: site, p_lignes: [{ article_id: 'MAT-RPC', article_name: 'Piece', quantite: 1 }], p_type: 'entree' },
  corriger_stock: { p_site: site, p_article_id: 'MAT-RPC', p_nouveau_stock: 7 },
  supprimer_stock: { p_site: site, p_article_id: 'MAT-RPC' },
  definir_seuil: { p_article_id: 'MAT-RPC', p_site_id: site, p_seuil_min: 3, p_seuil_min_equivalence: 2 },
  creer_ordre_reparation: { p_site: site, p_donnees: { machine: 'Pelle' } },
  maj_ordre_reparation: { p_id: ctx.ordres[site], p_version_attendue: 1, p_modifs: { notes: 'x' } },
  sortir_piece_ordre: { p_ordre_id: ctx.ordres[site], p_article_id: 'MAT-RPC' },
  chercher_doublons_bl: { p_site: site, p_num_bl: 'BL-MAT', p_articles: [{ article_id: 'MAT-RPC' }] },
}[fn])

const issueTable = (r, sansLigne) => (sansLigne || r.rowCount > 0 ? 'effectif' : 'vide')
const issueErreur = e => (e.code === INTERDIT ? 'interdit' : `erreur ${e.code} ${e.message}`)
/** Dans une transaction ANNULEE : 'effectif' | 'vide' | 'interdit' | 'erreur ...'. */
async function tenter(c, texte, params, sansLigne = false) {
  await c.query('BEGIN')
  try { return issueTable(await c.query(texte, params), sansLigne) } catch (e) { return issueErreur(e) } finally { await c.query('ROLLBACK') }
}
/** Pour de bon (validee). */
async function tenterPourDeBon(c, texte, params = [], sansLigne = false) {
  try { return issueTable(await c.query(texte, params), sansLigne) } catch (e) { return issueErreur(e) }
}
const issueRpcErreur = e => `${e.code}:${e.hint ?? ''}`
async function tenterRpc(c, texte, params) {
  await c.query('BEGIN')
  try { await c.query(texte, params); return 'ok' } catch (e) { return issueRpcErreur(e) } finally { await c.query('ROLLBACK') }
}
/** Appel RPC valide, par une identite : 'ok' ou 'code:hint'. */
const issueRpc = (id, fn, args, b = base) => comme(b, id, async c => {
  try { await c.query(...appel(fn, args)); return 'ok' } catch (e) { return issueRpcErreur(e) }
})

// ── Ce que la regle impose ───────────────────────────────────────────────────
function attenduTable(id, table, op, site) {
  if (id.genre === 'anonyme' || op === 'TRUNCATE') return ['interdit']
  const admin = id.genre === 'actif' && id.role === 'admin'
  const responsable = id.genre === 'actif' && RESPONSABLES.includes(id.role)
  const chezLui = id.genre === 'actif' && (admin || id.site === site)
  const magasin = admin || ROLES_MAGASIN.includes(id.role)
  // Les OR et leurs heures se lisent depuis tous les sites ; aucune ecriture hors du site.
  if (op === 'SELECT' && ['ordres_reparation', 'or_temps_passe'].includes(table)) return id.genre === 'actif' ? ['effectif'] : REFUS
  if (op === 'SELECT') return (chezLui || responsable) && (table !== 'lots_achat' || magasin) ? ['effectif'] : REFUS
  if (table === 'stock_overrides') return REFUS
  // seuils_stock ne s'ecrit plus que par definir_seuil(), ordres_reparation ne se cree et ne se modifie plus que par
  // creer_ordre_reparation() / maj_ordre_reparation() / sortir_piece_ordre() : l'ecriture directe contournait la
  // validation des seuils, la numerotation et le gel des pieces sorties. Seule la suppression d'un OR reste directe.
  if (table === 'seuils_stock') return REFUS
  // Heures : seulement par les fonctions de chronometre et d'heures (un compte changeait celles d'un collegue).
  if (table === 'or_temps_passe') return REFUS
  if (table === 'ordres_reparation' && op !== 'DELETE') return REFUS
  if (table === 'ordres_reparation') return chezLui && ['admin', 'magasinier'].includes(id.role) ? ['effectif'] : REFUS
  if (table === 'mouvements') return op === 'DELETE' && admin ? ['effectif'] : REFUS
  if (table === 'lots_achat') return admin ? ['effectif'] : REFUS // crees et consommes par les fonctions de stock
  if (table === 'catalogues') return chezLui && magasin ? ['effectif'] : REFUS
  if (!chezLui || id.role === 'lecteur') return REFUS
  return ['effectif']
}
function attenduRpc(id, fn, _op, site) {
  if (id.genre === 'anonyme') return ['42501:']
  if (id.genre === 'sans_sub') return ['42501:NON_AUTHENTIFIE']
  if (id.genre !== 'actif') return ['42501:COMPTE_INACTIF']
  const chezLui = id.role === 'admin' || RESPONSABLES.includes(id.role) || id.site === site
  const roleOk = id.role !== 'lecteur' && (!RPC_MAGASIN.includes(fn) || ROLES_MAGASIN.includes(id.role))
  // OR d'un autre site : « introuvable », comme un id inexistant (ni son existence ni son site ne sont reveles).
  if (roleOk) return chezLui ? ['ok'] : [['maj_ordre_reparation', 'sortir_piece_ordre'].includes(fn) ? 'WMS03:ORDRE_INTROUVABLE' : '42501:SITE_INTERDIT']
  return chezLui ? ['42501:ROLE_INTERDIT'] : ['42501:ROLE_INTERDIT', '42501:SITE_INTERDIT']
}
async function calculerMatrice() {
  const cellules = []
  await Promise.all(ctx.identites.map(id => comme(base, id, async c => {
    for (const site of SITES) {
      for (const table of TABLES_SITE) for (const op of OPERATIONS) {
        const [texte, params] = requeteTable(table, op, site)
        cellules.push({ id, cible: table, op, site, obtenu: await tenter(c, texte, params, op === 'TRUNCATE') })
      }
      for (const fn of RPC) cellules.push({ id, cible: fn, op: 'EXECUTE', site, obtenu: await tenterRpc(c, ...appel(fn, argsRpc(fn, site))) })
    }
  })))
  return cellules
}
function ecarts(cible, attendu) {
  const lignes = ctx.matrice.filter(x => x.cible === cible)
  assert.equal(lignes.length, ctx.identites.length * SITES.length * (TABLES_SITE.includes(cible) ? OPERATIONS.length : 1), 'matrice incomplete')
  assert.ok(lignes.some(x => x.obtenu === 'effectif' || x.obtenu === 'ok'), `${cible} : aucune cellule autorisee, la matrice ne prouverait rien`)
  return lignes.filter(x => !attendu(x.id, cible, x.op, x.site).includes(x.obtenu))
    .map(x => `${x.id.nom} : ${x.op} ${cible} @${x.site} -> ${x.obtenu} (attendu : ${attendu(x.id, cible, x.op, x.site).join(' ou ')})`)
}

// ── Etat des privileges lu dans le catalogue ─────────────────────────────────
async function etatDesDroits(b) {
  const liste = async texte => (await b.sql(texte)).map(l => Object.values(l).join(' '))
  const tables = `pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`
  const privTable = (role, privs) => liste(`SELECT c.relname, p.priv FROM unnest(ARRAY[${privs.map(p => `'${p}'`).join(',')}]) p(priv), ${tables}
    AND has_table_privilege('${role}', c.oid, p.priv) ORDER BY 1, 2`)
  const fonctions = role => liste(`SELECT p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
    AND p.prorettype <> 'trigger'::regtype AND has_function_privilege('${role}', p.oid, 'EXECUTE') ORDER BY 1`)
  return {
    anonTables: await privTable('anon', ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']),
    anonColonnes: await liste(`SELECT c.relname FROM ${tables} AND has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES') ORDER BY 1`),
    anonSequences: await liste(`SELECT c.relname FROM pg_sequence s JOIN pg_class c ON c.oid = s.seqrelid WHERE c.relnamespace = 'public'::regnamespace
      AND has_sequence_privilege('anon', s.seqrelid, 'USAGE, SELECT, UPDATE') ORDER BY 1`),
    anonFonctions: await fonctions('anon'),
    authHorsCrud: await privTable('authenticated', ['TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']),
    authEcritureStock: (await privTable('authenticated', ['INSERT', 'UPDATE', 'DELETE'])).filter(l => l.startsWith('stock_overrides '))
      .concat(await liste(`SELECT 'colonnes' WHERE has_any_column_privilege('authenticated', 'public.stock_overrides', 'INSERT, UPDATE')`)),
    authModifMouvements: (await privTable('authenticated', ['INSERT', 'UPDATE'])).filter(l => l.startsWith('mouvements '))
      .concat(await liste(`SELECT 'colonnes' WHERE has_any_column_privilege('authenticated', 'public.mouvements', 'INSERT, UPDATE')`)),
    authFonctions: await fonctions('authenticated'),
    tablesSansRls: await liste(`SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND NOT c.relrowsecurity`),
    definerSansSearchPath: await liste(`SELECT p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
      AND NOT EXISTS (SELECT 1 FROM unnest(COALESCE(p.proconfig, '{}')) g WHERE g LIKE 'search_path=%')`),
    politiquesEcritureStock: await liste(`SELECT policyname, cmd FROM pg_policies WHERE schemaname = 'public' AND tablename = 'stock_overrides' AND cmd <> 'SELECT'`),
    politiquesModifMouvements: await liste(`SELECT policyname, cmd FROM pg_policies WHERE schemaname = 'public' AND tablename = 'mouvements' AND cmd IN ('INSERT', 'UPDATE', 'ALL')`),
    politiques: await liste(`SELECT tablename, policyname, cmd, roles::text, qual, with_check FROM pg_policies WHERE schemaname = 'public' ORDER BY 1, 2`),
  }
}
// Migration 20261227120000 : comportement verifie dans 27-tablette-atelier.test.mjs.
const RPC_TABLETTE = ['definir_code_atelier', 'debloquer_code_atelier', 'debloquer_tablette', 'definir_tablette', 'etat_codes_atelier', 'etat_tablette',
  'lister_personnes_tablette', 'ouvrir_session_tablette', 'prolonger_session_tablette', 'fermer_session_tablette',
  'tablette_sortir', 'tablette_sortir_piece', 'tablette_creer_ordre', 'tablette_modifier_ordre',
  'tablette_demarrer_chrono', 'tablette_arreter_chrono', 'tablette_chronos_en_cours',
  'tablette_chronos_ordre', 'tablette_mes_heures', 'tablette_saisir_heures', 'tablette_corriger_heures',
  'lister_personnes', 'demarrer_chrono', 'arreter_chrono', 'chronos_ordre',
  'saisir_heures', 'corriger_heures', 'supprimer_heures',
  'apercu_remplacement_stock', 'remplacer_stock', 'lister_sauvegardes_stock', 'apercu_restauration_stock', 'restaurer_stock', 'catalogue_en_base',
  'lister_destinations', 'tablette_lister_destinations',
  'rendre_piece', 'tablette_rendre_piece', 'lister_sorties_rendables', 'tablette_lister_sorties_rendables', 'couts_chantiers', 'valeur_stock', 'noter_connexion']
function verifierDroits(etat) {
  const { politiques, authFonctions, ...interdits } = etat
  assert.deepEqual(interdits, Object.fromEntries(Object.keys(interdits).map(k => [k, []])))
  assert.deepEqual(authFonctions, [...RPC, ...RPC_TABLETTE, 'get_my_role', 'get_my_site', 'is_admin', 'agit_tous_sites'].sort())
  assert.ok(politiques.length > 0)
}
async function empreinte(b, tables = TOUTES_TABLES, filtre = {}) {
  const e = {}
  for (const t of tables) {
    const [l] = await b.sql(`SELECT count(*)::int AS n, COALESCE(md5(string_agg(md5(x::text), '' ORDER BY md5(x::text))), '') AS h FROM public.${t} x ${filtre[t] ?? ''}`)
    e[t] = `${l.n} lignes ${l.h}`
  }
  return e
}
const T = (texte, sansLigne = false) => ({ texte, params: [], sansLigne })
const ESCALADES = [
  T(`UPDATE public.utilisateurs SET role = 'admin', actif = true, nom = 'Promu' WHERE auth_id = auth.uid()`),
  T(`UPDATE public.utilisateurs SET actif = NOT COALESCE(actif, false) WHERE auth_id = auth.uid()`),
  T(`UPDATE public.utilisateurs SET site_id = 'stmf' WHERE auth_id = auth.uid()`),
  T(`UPDATE public.utilisateurs SET permissions = '{"admin": true}' WHERE auth_id = auth.uid()`),
  T(`INSERT INTO public.utilisateurs (nom, prenom, email, role, site_id, actif, auth_id)
     VALUES ('Pirate', 'P', gen_random_uuid()::text || '@pirate.invalid', 'admin', 'clmtp_sable', true, gen_random_uuid())`),
  T(`UPDATE public.utilisateurs SET role = 'lecteur' WHERE role = 'admin'`),
  T(`UPDATE public.utilisateurs SET nom = 'Pirate' WHERE auth_id IS DISTINCT FROM auth.uid()`),
  T(`DELETE FROM public.utilisateurs WHERE auth_id IS DISTINCT FROM auth.uid()`),
  T(`DELETE FROM public.utilisateurs WHERE auth_id = auth.uid()`),
  T(`TRUNCATE public.utilisateurs`, true),
]
/** Toutes les ecritures qu'une identite SANS droit d'ecriture peut tenter sur un site. */
function ecrituresInterdites(site) {
  const t = [...ESCALADES]
  for (const table of TABLES_SITE) for (const op of OPERATIONS.slice(1)) {
    const [texte, params] = requeteTable(table, op, site)
    t.push({ texte, params, sansLigne: op === 'TRUNCATE' })
  }
  for (const fn of RPC) { const [texte, params] = appel(fn, argsRpc(fn, site)); t.push({ texte, params }) }
  const [texte, params] = appel('appliquer_mouvements', { p_site: site, p_type: 'sortie',
    p_lignes: Array.from({ length: 500 }, (_, i) => ({ article_id: `MAT-VOL-${i}`, article_name: 'Volume', quantite: 1, stock_initial: 5 })) })
  t.push({ texte, params })
  return t
}

describe('matrice des droits apres migration', () => {
  before(async () => {
    ;[base, baseSupabase] = await Promise.all([demarrerBase(), demarrerBase({ migration: false })])
    ctx = { ...(await semer(base)), identites: await creerIdentites(base) }
    ctx.matrice = await calculerMatrice()
  })
  after(() => arreterSansOrphelin([base, baseSupabase]))

  describe('privileges du catalogue', () => {
    test('anon n\'a plus aucun droit ; authenticated n\'a que le CRUD prevu, les 9 RPC et les 13 de la tablette ; RLS et search_path partout', async () => {
      verifierDroits(await etatDesDroits(base))
    })
    test('avec les privileges par defaut de Supabase (GRANT ALL automatique sur tout nouvel objet), meme resultat, et un rejeu ne rouvre rien', async () => {
      // Sur Supabase, tout objet cree par postgres dans public recoit ALL pour anon/authenticated/service_role.
      await baseSupabase.sql(`
        ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
        ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
        ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;`)
      await baseSupabase.appliquerMigrations()
      const premier = await etatDesDroits(baseSupabase)
      verifierDroits(premier)
      await baseSupabase.appliquerMigrations()
      assert.deepEqual(await etatDesDroits(baseSupabase), premier, 'le rejeu de la migration a change les droits')
      const lecteur = await baseSupabase.creerUtilisateur({ role: 'lecteur' })
      const vus = {}
      await baseSupabase.commeAnonyme(async c => {
        for (const t of [...TOUTES_TABLES]) vus[`anon SELECT ${t}`] = await tenter(c, `SELECT 1 FROM public.${t}`, [])
        vus['anon seuil'] = await tenterRpc(c, ...appel('definir_seuil', { p_article_id: 'A', p_site_id: 'clmtp_sable', p_seuil_min: 0, p_seuil_min_equivalence: 0 }))
      })
      await baseSupabase.commeUtilisateur(lecteur, async c => {
        vus['lecteur seuil direct'] = await tenter(c, `INSERT INTO public.seuils_stock (article_id, site_id) VALUES ('A', 'clmtp_sable')`, [])
        vus['lecteur TRUNCATE seuils'] = await tenter(c, `TRUNCATE public.seuils_stock`, [], true)
      })
      assert.deepEqual([...new Set(Object.values(vus))].sort(), ['42501:', 'interdit'], JSON.stringify(vus))
    })
    test('sequences : aucun compte connecte ne peut repositionner un compteur (setval) et bloquer les mouvements', async () => {
      const modifiables = (await base.sql(`SELECT c.relname FROM pg_sequence s JOIN pg_class c ON c.oid = s.seqrelid WHERE c.relnamespace = 'public'::regnamespace
        AND has_sequence_privilege('authenticated', s.seqrelid, 'UPDATE') ORDER BY 1`)).map(l => l.relname)
      const [{ last_value: valeur }] = await base.sql(`SELECT last_value FROM public.mouvements_id_seq`)
      const constat = { modifiables }
      try {
        for (const nom of ['lecteur@clmtp_sable', 'inactif(magasinier)@clmtp_sable', 'inconnu(sans ligne utilisateurs)']) {
          constat[`setval par ${nom}`] = await comme(base, ident(nom), c => tenterPourDeBon(c, `SELECT setval('public.mouvements_id_seq', 1, false)`))
        }
        constat['mouvement legitime juste apres'] = await issueRpc(ident('magasinier@clmtp_sable'), 'appliquer_mouvement',
          { p_site: 'clmtp_sable', p_article_id: 'MAT-SEQ', p_article_name: 'Seq', p_type: 'entree', p_quantite: 1 })
      } finally {
        await base.sql(`SELECT setval('public.mouvements_id_seq', GREATEST($1::bigint, (SELECT max(id) FROM public.mouvements)))`, [valeur])
      }
      assert.deepEqual(constat, { modifiables: [], 'setval par lecteur@clmtp_sable': 'interdit', 'setval par inactif(magasinier)@clmtp_sable': 'interdit',
        'setval par inconnu(sans ligne utilisateurs)': 'interdit', 'mouvement legitime juste apres': 'ok' })
    })
  })

  describe('tables : 17 identites x 3 sites x SELECT/INSERT/UPDATE/DELETE/TRUNCATE (transactions annulees)', () => {
    for (const table of TABLES_SITE) test(table, () => assert.deepEqual(ecarts(table, attenduTable), []))
  })
  describe('fonctions : 17 identites x 3 sites x EXECUTE (transactions annulees)', () => {
    for (const fn of RPC) test(fn, () => assert.deepEqual(ecarts(fn, attenduRpc), []))
    test('les fonctions internes wms_* ne sont appelables par personne, les fonctions d\'identite pas par l\'anonyme', async () => {
      const internes = [
        `SELECT public.wms_verifier_acces('clmtp_sable')`, `SELECT public.wms_verrouiller_stock('clmtp_sable', 'MAT-RPC', 999999)`,
        `SELECT public.wms_mouvement('clmtp_sable', 'MAT-RPC', 'Piece', 'entree', 999999, 0, '', '', '', '', NULL, false)`,
        `SELECT public.wms_incrementer_version()`]
      const anomalies = []
      for (const id of ctx.identites) await comme(base, id, async c => {
        const appels = id.genre === 'anonyme' ? [...internes, `SELECT public.get_my_role()`, `SELECT public.get_my_site()`, `SELECT public.is_admin()`] : internes
        for (const texte of appels) { const r = await tenter(c, texte, []); if (r !== 'interdit') anomalies.push(`${id.nom} : ${texte} -> ${r}`) }
      })
      assert.deepEqual(anomalies, [])
    })
  })

  describe('ecritures reelles (validees) : rien ne doit avoir bouge', () => {
    test('stock_overrides : aucune identite, admin compris, ne l\'ecrit en direct (insert, upsert de l\'ancien client, update, delete, verrou, merge, truncate)', async () => {
      const avant = await empreinte(base, ['stock_overrides']), passees = []
      for (const id of ctx.identites) await comme(base, id, async c => {
        for (const t of [
          T(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('MAT-PIRATE', '${id.site ?? 'clmtp_sable'}', 999)`),
          T(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('MAT-STOCK', '${id.site ?? 'clmtp_sable'}', 999)
             ON CONFLICT (article_id, site_id) DO UPDATE SET stock = EXCLUDED.stock`),
          T(`UPDATE public.stock_overrides SET stock = 999`), T(`UPDATE public.stock_overrides SET seuil_min = 0, updated_at = now()`),
          T(`DELETE FROM public.stock_overrides`), T(`SELECT 1 FROM public.stock_overrides FOR UPDATE`),
          T(`MERGE INTO public.stock_overrides s USING (SELECT 1) x ON true WHEN MATCHED THEN UPDATE SET stock = 999`),
          T(`TRUNCATE public.stock_overrides`, true)]) {
          const r = await tenterPourDeBon(c, t.texte, [], t.sansLigne)
          if (r === 'effectif' || r.startsWith('erreur')) passees.push(`${id.nom} : ${t.texte.slice(0, 60)} -> ${r}`)
        }
      })
      assert.deepEqual(passees, [])
      assert.deepEqual(await empreinte(base, ['stock_overrides']), avant)
    })
    test('mouvements : personne ne les modifie ni n\'en fabrique ; seul un admin (de n\'importe quel site) en supprime', async () => {
      const avant = await empreinte(base, ['mouvements']), passees = []
      const modifs = ['quantite = quantite + 100', 'stock_avant = 0, stock_apres = 0', `motif = 'maquille'`, `created_at = now() - interval '1 year'`,
        `site_id = 'stmf'`, `article_id = 'AUTRE'`, 'cout_fifo = 0, prix_unitaire = 0', `type = 'entree'`]
      for (const id of ctx.identites) await comme(base, id, async c => {
        const admin = id.genre === 'actif' && id.role === 'admin'
        for (const t of [
          ...modifs.map(m => T(`UPDATE public.mouvements SET ${m}`)),
          T(`INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id) VALUES ('entree', 'MAT-STOCK', 'Faux', 9, 0, 9, '${id.site ?? 'clmtp_sable'}')`),
          T(`INSERT INTO public.mouvements (id, type, article_id, article_name, quantite, stock_avant, stock_apres) VALUES (${ctx.sacrifices[0]}, 'entree', 'X', 'X', 1, 0, 1)
             ON CONFLICT (id) DO UPDATE SET quantite = 777`),
          T(`MERGE INTO public.mouvements m USING (SELECT 1) x ON true WHEN MATCHED THEN UPDATE SET quantite = 0`),
          T(`TRUNCATE public.mouvements`, true),
          ...(admin ? [] : [T(`DELETE FROM public.mouvements`)])]) {
          const r = await tenterPourDeBon(c, t.texte, [], t.sansLigne)
          if (r === 'effectif' || r.startsWith('erreur')) passees.push(`${id.nom} : ${t.texte.slice(0, 60)} -> ${r}`)
        }
      })
      assert.deepEqual(passees, [])
      assert.deepEqual(await empreinte(base, ['mouvements']), avant)
      for (const [i, nom] of ['admin@clmtp_sable', 'admin@claisse_rail'].entries()) {
        const r = await comme(base, ident(nom), c => c.query(`DELETE FROM public.mouvements WHERE id = $1`, [ctx.sacrifices[i]]))
        assert.equal(r.rowCount, 1, `${nom} doit pouvoir supprimer un mouvement`)
      }
      assert.deepEqual(await base.sql(`SELECT id FROM public.mouvements WHERE id = ANY($1)`, [ctx.sacrifices]), [])
    })
    test('utilisateurs : lecture limitee a sa propre fiche, aucune auto-promotion (role, actif, site, permissions), aucune action sur les autres comptes', async () => {
      const avant = await empreinte(base, ['utilisateurs']), anomalies = []
      const [{ total }] = await base.sql(`SELECT count(*)::int AS total FROM public.utilisateurs`)
      for (const id of ctx.identites) await comme(base, id, async c => {
        const admin = id.genre === 'actif' && id.role === 'admin'
        const lu = await c.query(`SELECT auth_id FROM public.utilisateurs`).then(r => r.rows.map(l => l.auth_id), e => e.code)
        const attendu = id.genre === 'anonyme' ? INTERDIT : admin ? total : id.id ? [id.authId] : []
        if (admin ? lu.length !== total : JSON.stringify(lu) !== JSON.stringify(attendu)) anomalies.push(`${id.nom} lit ${JSON.stringify(lu).slice(0, 80)}`)
        if (admin) return
        for (const t of ESCALADES) {
          const r = await tenterPourDeBon(c, t.texte, [], t.sansLigne)
          if (r === 'effectif' || r.startsWith('erreur')) anomalies.push(`${id.nom} : ${t.texte.slice(0, 70)} -> ${r}`)
        }
        if (id.genre !== 'anonyme' && (await c.query(`SELECT public.is_admin() AS a`)).rows[0].a) anomalies.push(`${id.nom} est devenu admin`)
      })
      assert.deepEqual(anomalies, [])
      assert.deepEqual(await empreinte(base, ['utilisateurs']), avant)
      // Controle positif : l'admin gere bien les comptes.
      const r = await comme(base, ident('admin@clmtp_sable'), c => tenter(c, `UPDATE public.utilisateurs SET role = 'technicien' WHERE id = $1`, [ident('lecteur@claisse_rail').id]))
      assert.equal(r, 'effectif')
    })
    test('utilisateurs : un lecteur ou un compte desactive ne modifie pas non plus sa propre fiche (nom, email)', async () => {
      const issues = {}
      for (const nom of ['lecteur@clmtp_sable', 'lecteur@claisse_rail', 'inactif(magasinier)@clmtp_sable', 'inactif(admin)@clmtp_sable']) {
        issues[nom] = await comme(base, ident(nom), c => tenter(c,
          `UPDATE public.utilisateurs SET nom = 'Usurpe', prenom = 'Usurpe', email = 'direction@usurpe.invalid', derniere_connexion = now() WHERE auth_id = auth.uid()`, []))
      }
      assert.deepEqual(Object.entries(issues).filter(([, r]) => !REFUS.includes(r)), [], 'ces comptes en lecture seule ou desactives ont ecrit dans utilisateurs')
    })
    test('lots d\'achat : technicien et preparateur n\'en creent pas, meme en passant par appliquer_mouvement (entree avec prix)', async () => {
      const constat = {}
      for (const role of ['magasinier', 'technicien', 'preparateur']) {
        const article = `MAT-LOT-${role}`
        const issue = await issueRpc(ident(`${role}@clmtp_sable`), 'appliquer_mouvement',
          { p_site: 'clmtp_sable', p_article_id: article, p_article_name: 'Filtre', p_type: 'entree', p_quantite: 3, p_prix_unitaire: 98765.43 })
        const [{ n }] = await base.sql(`SELECT count(*)::int AS n FROM public.lots_achat WHERE article_id = $1`, [article])
        constat[role] = `${issue}, ${n} lot`
      }
      // La table refuse deja l'ecriture directe a ces deux roles (cf. matrice lots_achat) : la fonction ne doit pas la contourner.
      assert.equal(constat.magasinier, 'ok, 1 lot', 'controle positif : un magasinier cree le lot')
      assert.deepEqual([constat.technicien, constat.preparateur].map(x => x.endsWith(', 0 lot')), [true, true], JSON.stringify(constat))
    })
  })

  describe('concurrence reelle', () => {
    test('21 connexions sans droit d\'ecriture martelent tout (tables, 9 RPC, lots de 500 lignes) pendant que 6 postes legitimes sortent 240 pieces : seul le legitime passe', async () => {
      await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('MAT-CHARGE', 'clmtp_sable', 1000)`)
      const filtre = { stock_overrides: `WHERE article_id <> 'MAT-CHARGE'`, mouvements: `WHERE article_id <> 'MAT-CHARGE'` }
      const avant = await empreinte(base, TOUTES_TABLES, filtre)
      const interdits = ['lecteur@clmtp_sable', 'lecteur@claisse_rail', 'inactif(magasinier)@clmtp_sable', 'inactif(admin)@clmtp_sable',
        'inconnu(sans ligne utilisateurs)', 'jeton sans sub', 'anonyme'].map(ident)
      const legitimes = ['magasinier@clmtp_sable', 'technicien@clmtp_sable', 'preparateur@clmtp_sable', 'magasinier_preparateur@clmtp_sable',
        'admin@clmtp_sable', 'admin@claisse_rail'].map(ident)
      const passees = [], refusLegitimes = []
      let tentees = 0
      const attaques = interdits.flatMap(id => [0, 1, 2].map(() => comme(base, id, async c => {
        for (let tour = 0; tour < 2; tour++) for (const site of SITES) for (const t of ecrituresInterdites(site)) {
          tentees++
          const r = await tenterPourDeBon(c, t.texte, t.params, t.sansLigne)
          if (r === 'effectif' || r.startsWith('erreur')) passees.push(`${id.nom} : ${t.texte.slice(0, 70)} -> ${r}`)
        }
      })))
      const sortie = appel('appliquer_mouvement', { p_site: 'clmtp_sable', p_article_id: 'MAT-CHARGE', p_article_name: 'Charge', p_type: 'sortie', p_quantite: 1, p_consommer_fifo: false })
      const travail = legitimes.map(id => comme(base, id, async c => {
        for (let i = 0; i < 40; i++) await c.query(...sortie).catch(e => refusLegitimes.push(`${id.nom} : ${e.code} ${e.message}`))
      }))
      await Promise.all([...attaques, ...travail])
      assert.ok(tentees > 5000, `seulement ${tentees} tentatives`)
      assert.deepEqual([...new Set(passees)], [])
      assert.deepEqual(refusLegitimes, [])
      assert.deepEqual(await base.sql(`SELECT (SELECT stock FROM public.stock_overrides WHERE article_id = 'MAT-CHARGE') AS stock,
        (SELECT count(*)::int FROM public.mouvements WHERE article_id = 'MAT-CHARGE') AS mouvements`), [{ stock: 760, mouvements: 240 }])
      assert.deepEqual(await empreinte(base, TOUTES_TABLES, filtre), avant)
    })
    test('compte desactive en pleine rafale (12 connexions) : plus aucune sortie envoyee apres la coupure n\'aboutit, et le stock = succes exacts', async () => {
      const u = await base.creerUtilisateur({ role: 'magasinier', site: 'clmtp_sable' })
      await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('MAT-RAFALE', 'clmtp_sable', 1000000)`)
      const sortie = appel('appliquer_mouvement', { p_site: 'clmtp_sable', p_article_id: 'MAT-RAFALE', p_article_name: 'Rafale', p_type: 'sortie', p_quantite: 1, p_consommer_fifo: false })
      const journal = []
      let fini = false
      const postes = Array.from({ length: 12 }, () => base.commeUtilisateur(u, async c => {
        while (!fini) {
          const envoi = performance.now()
          journal.push({ envoi, issue: await c.query(...sortie).then(() => 'ok', issueRpcErreur) })
        }
      }))
      await pause(350)
      const r = await comme(base, ident('admin@claisse_rail'), c => c.query(`UPDATE public.utilisateurs SET actif = false WHERE id = $1`, [u.id]))
      const coupure = performance.now()
      await pause(350)
      fini = true
      await Promise.all(postes)
      assert.equal(r.rowCount, 1, 'l\'admin doit pouvoir desactiver le compte')
      const apres = journal.filter(j => j.envoi > coupure), reussies = journal.filter(j => j.issue === 'ok').length
      assert.ok(reussies > 0 && apres.length > 0, `rafale trop courte : ${reussies} succes, ${apres.length} appels apres coupure`)
      assert.deepEqual([...new Set(apres.map(j => j.issue))], ['42501:COMPTE_INACTIF'])
      assert.deepEqual(await base.sql(`SELECT (SELECT stock FROM public.stock_overrides WHERE article_id = 'MAT-RAFALE') AS stock,
        (SELECT count(*)::int FROM public.mouvements WHERE article_id = 'MAT-RAFALE') AS mouvements`), [{ stock: 1000000 - reussies, mouvements: reussies }])
    })
    test('changement de role, de site, desactivation, reactivation : effet immediat, y compris dans une transaction deja ouverte', async () => {
      const u = await base.creerUtilisateur({ role: 'magasinier', site: 'clmtp_sable' }), moi = { genre: 'actif', authId: u.auth_id }
      await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('MAT-CYCLE', 'clmtp_sable', 50), ('MAT-CYCLE', 'claisse_rail', 50)`)
      const admin = (colonne, valeur) => comme(base, ident('admin@claisse_rail'), async c =>
        assert.equal((await c.query(`UPDATE public.utilisateurs SET ${colonne} = $2 WHERE id = $1`, [u.id, valeur])).rowCount, 1))
      const sortie = site => ({ p_site: site, p_article_id: 'MAT-CYCLE', p_article_name: 'Cycle', p_type: 'sortie', p_quantite: 1 })
      const etape = async () => ({
        sable: await issueRpc(moi, 'appliquer_mouvement', sortie('clmtp_sable')), rail: await issueRpc(moi, 'appliquer_mouvement', sortie('claisse_rail')),
        correction: await issueRpc(moi, 'corriger_stock', { p_site: 'clmtp_sable', p_article_id: 'MAT-CYCLE-B', p_nouveau_stock: 1 }),
        // Ecriture directe d'un seuil : refusee a tous depuis que seuils_stock ne s'ecrit que par definir_seuil().
        seuilDirect: await comme(base, moi, c => tenter(c, `UPDATE public.seuils_stock SET seuil_min = 9 WHERE site_id = 'clmtp_sable' AND article_id = 'MAT-STOCK'`, [])),
        lit: (await comme(base, moi, c => c.query(`SELECT DISTINCT site_id FROM public.stock_overrides ORDER BY 1`))).rows.map(l => l.site_id).join(','),
      })
      const NON = h => `42501:${h}`
      assert.deepEqual(await etape(), { sable: 'ok', rail: NON('SITE_INTERDIT'), correction: 'ok', seuilDirect: 'interdit', lit: 'clmtp_sable' })
      await admin('role', 'lecteur')
      assert.deepEqual(await etape(), { sable: NON('ROLE_INTERDIT'), rail: NON('ROLE_INTERDIT'), correction: NON('ROLE_INTERDIT'), seuilDirect: 'interdit', lit: 'clmtp_sable' })
      await admin('role', 'technicien')
      assert.deepEqual(await etape(), { sable: 'ok', rail: NON('SITE_INTERDIT'), correction: NON('ROLE_INTERDIT'), seuilDirect: 'interdit', lit: 'clmtp_sable' })
      await admin('site_id', 'claisse_rail')
      assert.deepEqual(await etape(), { sable: NON('SITE_INTERDIT'), rail: 'ok', correction: NON('ROLE_INTERDIT'), seuilDirect: 'interdit', lit: 'claisse_rail' })
      await admin('actif', false)
      assert.deepEqual(await etape(), { sable: NON('COMPTE_INACTIF'), rail: NON('COMPTE_INACTIF'), correction: NON('COMPTE_INACTIF'), seuilDirect: 'interdit', lit: '' })
      await admin('actif', true)
      // Transaction deja ouverte (READ COMMITTED, le mode de PostgREST) : la desactivation vaut des l'instruction suivante.
      const dansLaTransaction = await comme(base, moi, async c => {
        await c.query('BEGIN')
        const premiere = await c.query(...appel('appliquer_mouvement', sortie('claisse_rail'))).then(() => 'ok', issueRpcErreur)
        await admin('actif', false)
        const seconde = await c.query(...appel('appliquer_mouvement', sortie('claisse_rail'))).then(() => 'ok', issueRpcErreur)
        await c.query('ROLLBACK')
        return { premiere, seconde }
      })
      assert.deepEqual(dansLaTransaction, { premiere: 'ok', seconde: NON('COMPTE_INACTIF') })
      assert.deepEqual(await base.sql(`SELECT site_id, stock FROM public.stock_overrides WHERE article_id = 'MAT-CYCLE' ORDER BY 1`),
        [{ site_id: 'claisse_rail', stock: 49 }, { site_id: 'clmtp_sable', stock: 48 }])
    })
    test('cloisonnement : une ecriture directe d\'un technicien d\'un site ne bloque pas la creation d\'OR des autres sites', async () => {
      const [{ prefixe }] = await base.sql(`SELECT 'OR' || to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD') AS prefixe`)
      const constat = {}
      try {
        // INSERT direct reste ouvert a tout role non lecteur (politique ordres_reparation_write) ; le numero y est libre.
        constat.insertionDirecte = await comme(base, ident('technicien@claisse_rail'), c => tenterPourDeBon(c,
          `INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Loco', 'claisse_rail')`, [`${prefixe}999999999`]))
        constat.creations = []
        for (let i = 0; i < 3; i++) constat.creations.push(await issueRpc(ident('magasinier@clmtp_sable'), 'creer_ordre_reparation', { p_site: 'clmtp_sable', p_donnees: { machine: `Pelle ${i}` } }))
      } finally {
        await base.sql(`DELETE FROM public.ordres_reparation WHERE numero LIKE $1`, [`${prefixe}%`])
      }
      assert.deepEqual(constat.creations, ['ok', 'ok', 'ok'], JSON.stringify(constat))
    })
  })
})
