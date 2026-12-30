// Cloisonnement entre sites (test adverse). Regles verifiees :
//  - un compte non admin ne lit et ne modifie QUE son site, par les fonctions comme par acces direct ;
//  - aucune ecriture ne doit atterrir sur un site qui n'existe pas (3 sites : clmtp_sable, claisse_rail, stmf) ;
//  - un admin, lui, agit sur tous les sites ;
//  - le meme article_id sur plusieurs sites = stocks, seuils, lots et mouvements independants ;
//  - un site ne doit pas pouvoir bloquer l'activite d'un autre.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { demarrerBase } from './harness.mjs'

const SITES = ['clmtp_sable', 'claisse_rail', 'stmf']
const INTERDIT = '42501'
const REFUS = [INTERDIT, '22023', '22021']   // interdit, parametre invalide, octet nul refuse par Postgres
// Lisibles de tous les sites depuis le 30/12/2026 : ordres_reparation et or_temps_passe.
const TABLES_CLOISONNEES = ['stock_overrides', 'seuils_stock', 'lots_achat', 'mouvements', 'catalogues']
const TABLES = ['stock_overrides', 'seuils_stock', 'lots_achat', 'mouvements', 'ordres_reparation', 'catalogues']
const DELAI = { timeout: 150_000 }

/** Appel RPC en notation nommee, comme PostgREST. */
async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(
    `SELECT * FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')})`, valeurs)
  const ligne = rows[0]
  return Object.keys(ligne).length === 1 && nom in ligne ? ligne[nom] : ligne
}
async function tente(fn) {
  try { return { ok: true, valeur: await fn() } } catch (e) {
    return { ok: false, code: e.code ?? null, hint: e.hint ?? null, detail: e.detail ?? null, message: e.message }
  }
}
/** Etat complet des tables (super-utilisateur), eventuellement hors d'un site. */
async function empreinte(base, { horsSite = null } = {}) {
  const filtre = horsSite ? `WHERE t.site_id IS DISTINCT FROM '${horsSite}'` : ''
  const morceaux = TABLES.map(t => `'${t}', (SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) FROM public.${t} t ${filtre})`)
  const [{ e }] = await base.sql(`SELECT jsonb_build_object(${morceaux.join(', ')},
    'or_temps_passe', (SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) FROM public.or_temps_passe t),
    'utilisateurs', (SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) FROM public.utilisateurs t)) AS e`)
  return e
}
function ecarts(avant, apres) {
  const resultat = []
  for (const table of Object.keys(avant)) {
    const a = new Set(avant[table].map(l => JSON.stringify(l))), b = new Set(apres[table].map(l => JSON.stringify(l)))
    const perdues = [...a].filter(x => !b.has(x)), nouvelles = [...b].filter(x => !a.has(x))
    if (perdues.length || nouvelles.length) resultat.push({ table, avant: perdues.slice(0, 2), apres: nouvelles.slice(0, 2) })
  }
  return resultat
}
async function sitesPresents(base) {
  const union = TABLES.map(t => `SELECT site_id FROM public.${t}`).join(' UNION ALL ')
  const [{ sites }] = await base.sql(`SELECT coalesce(array_agg(DISTINCT site_id ORDER BY site_id), '{}') AS sites FROM (${union}) x WHERE site_id IS NOT NULL`)
  return sites
}
/** Tous les participants prennent leur connexion, puis partent en meme temps. */
function barriere(total) {
  let prets = 0, ouvrir, complet
  const depart = new Promise(r => { ouvrir = r })
  const tousPrets = new Promise(r => { complet = r })
  return { attendre: async () => { if (++prets === total) complet(); await depart }, lancer: async () => { await tousPrets; ouvrir() } }
}
const appelsRpc = (site, article = 'ART-COMMUN') => [
  ['appliquer_mouvement entree', c => rpc(c, 'appliquer_mouvement', { p_site: site, p_article_id: article, p_article_name: 'Pirate', p_type: 'entree', p_quantite: 1000, p_prix_unitaire: 0.01 })],
  ['appliquer_mouvement sortie', c => rpc(c, 'appliquer_mouvement', { p_site: site, p_article_id: article, p_article_name: 'Pirate', p_type: 'sortie', p_quantite: 1 })],
  ['appliquer_mouvement creation', c => rpc(c, 'appliquer_mouvement', { p_site: site, p_article_id: 'PIRATE', p_article_name: 'Pirate', p_type: 'entree', p_quantite: 5, p_stock_initial: 50 })],
  ['appliquer_mouvements', c => rpc(c, 'appliquer_mouvements', { p_site: site, p_lignes: [{ article_id: article, article_name: 'Pirate', quantite: 1 }], p_type: 'sortie' })],
  ['corriger_stock', c => rpc(c, 'corriger_stock', { p_site: site, p_article_id: article, p_nouveau_stock: 0 })],
  ['supprimer_stock', c => rpc(c, 'supprimer_stock', { p_site: site, p_article_id: article })],
  ['definir_seuil', c => rpc(c, 'definir_seuil', { p_article_id: article, p_site_id: site, p_seuil_min: 0, p_seuil_min_equivalence: 0 })],
  ['creer_ordre_reparation', c => rpc(c, 'creer_ordre_reparation', { p_site: site, p_donnees: { machine: 'Engin pirate' } })],
]

describe('cloisonnement entre sites sur le schema migre', DELAI, () => {
  let base, u, ids, rang = 0
  const PIECE = [{ id: 'ART-COMMUN', name: 'Commun', qte: 2, sortie: false }]
  const nouvelOrdre = async (site, pieces = PIECE) => (await base.sql(
    `INSERT INTO public.ordres_reparation (numero, machine, site_id, pieces) VALUES ($1, 'Engin test', $2, $3::jsonb) RETURNING *`,
    [`T-${String(++rang).padStart(4, '0')}`, site, JSON.stringify(pieces)]))[0]
  const stock = async (article, site) => (await base.sql(
    `SELECT stock FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2`, [article, site]))[0]?.stock ?? null

  before(async () => {
    base = await demarrerBase()
    const cree = (role, site, extra = {}) => base.creerUtilisateur({ role, site, ...extra })
    u = {
      magCr: await cree('magasinier', 'claisse_rail'), techCr: await cree('technicien', 'claisse_rail'), lecteurCr: await cree('lecteur', 'claisse_rail'),
      magSable: await cree('magasinier', 'clmtp_sable'), techSable: await cree('technicien', 'clmtp_sable'),
      magStmf: await cree('magasinier', 'stmf'), techStmf: await cree('technicien', 'stmf'), adminStmf: await cree('admin', 'stmf'),
      adminInactif: await cree('admin', 'clmtp_sable', { actif: false }), sableInactif: await cree('magasinier', 'clmtp_sable', { actif: false }),
      sansSite: await cree('magasinier', null),
    }
    const tri = SITES.map((s, i) => ({ s, stock: [100, 50, 300][i], seuil: [10, 20, 30][i], prix: [10, 20, 30][i], date: ['2026-01-10', '2026-01-05', '2026-01-01'][i] }))
    for (const { s, stock: qte, seuil, prix, date } of tri) {
      await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock, seuil_min, seuil_min_equivalence) VALUES
        ('ART-COMMUN', $1, $2, $3, 1), ('ART-INDEP', $1, $4, $3, 1), ('ART-CONC', $1, 1000, 10, 1)`, [s, qte, seuil, s === 'claisse_rail' ? 5 : qte])
      // Le lot le plus ancien est celui de stmf : un FIFO non cloisonne le prendrait en premier.
      await base.sql(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id) VALUES
        ('ART-COMMUN', 'Commun', $2, 50, 50, $3, $1), ('ART-INDEP', 'Indep', $2, $4, $4, $3, $1), ('ART-CONC', 'Conc', $2, 1000, 1000, $5, $1)`,
      [s, date, prix, s === 'claisse_rail' ? 5 : 50, prix / 10])
      await base.sql(`INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, motif, site_id)
        VALUES ('entree', 'ART-COMMUN', 'Commun', $2, 0, $2, 'Reprise', $1)`, [s, qte])
      await base.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, prix_ht) VALUES ($1, 'ART-COMMUN', $2, $3)`, [s, `Commun ${s}`, prix])
    }
    await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock, seuil_min, seuil_min_equivalence) VALUES
      ('SABLE-SEUL', 'clmtp_sable', 40, 2, 1), ('CR-SEUL', 'claisse_rail', 7, 4, 1)`)
    await base.sql(`INSERT INTO public.seuils_stock (article_id, site_id, seuil_min, seuil_min_equivalence)
      SELECT article_id, site_id, seuil_min, seuil_min_equivalence FROM public.stock_overrides`)
    const orSable = await nouvelOrdre('clmtp_sable'), orCr = await nouvelOrdre('claisse_rail'), orSansSite = await nouvelOrdre(null)
    await nouvelOrdre('stmf')
    const temps = await base.sql(`INSERT INTO public.or_temps_passe (or_id, technicien, duree_heures) VALUES ($1, 'Sable', 2), ($2, 'Rail', 3) RETURNING id`, [orSable.id, orCr.id])
    const [lot] = await base.sql(`SELECT id FROM public.lots_achat WHERE site_id = 'clmtp_sable' AND article_id = 'ART-COMMUN'`)
    ids = { orSable: orSable.id, orCr: orCr.id, orSansSite: orSansSite.id, tempsSable: temps[0].id, lotSable: lot.id }
  })
  after(() => base?.arreter())

  test('lecture directe : un compte de claisse_rail ne voit aucune ligne des autres sites, sauf les OR et leurs heures', async () => {
    const anomalies = []
    for (const [nom, utilisateur] of [['magasinier', u.magCr], ['technicien', u.techCr], ['lecteur', u.lecteurCr]]) {
      await base.commeUtilisateur(utilisateur, async c => {
        for (const table of TABLES_CLOISONNEES) {
          const { rows: [vu] } = await c.query(`SELECT count(*) FILTER (WHERE site_id IS DISTINCT FROM 'claisse_rail')::int AS etrangers, count(*)::int AS total,
            (SELECT count(*)::int FROM public.${table} WHERE site_id IN ('clmtp_sable', 'stmf')) AS cible FROM public.${table}`)
          const [{ n }] = await base.sql(`SELECT count(*)::int AS n FROM public.${table} WHERE site_id = 'claisse_rail'`)
          const attendu = table === 'lots_achat' && nom !== 'magasinier' ? 0 : n   // les prix d'achat sont reserves aux magasiniers
          if (vu.etrangers !== 0 || vu.cible !== 0 || vu.total !== attendu) anomalies.push({ nom, table, vu, attendu })
        }
        const { rows: ordres } = await c.query(`SELECT id FROM public.ordres_reparation`)
        if (ordres.length !== 4) anomalies.push({ nom, table: 'ordres_reparation', vus: ordres.length })
        const { rows } = await c.query(`SELECT id FROM public.or_temps_passe`)
        if (rows.length !== 2) anomalies.push({ nom, table: 'or_temps_passe', rows })
        const { rows: comptes } = await c.query(`SELECT site_id FROM public.utilisateurs`)
        if (comptes.length !== 1) anomalies.push({ nom, table: 'utilisateurs', vus: comptes.length })
      })
    }
    assert.deepEqual(anomalies, [])
  })

  test('fonctions : passer le site d\'un autre est refuse (42501) et ne change rien, nulle part', async () => {
    const anomalies = [], avant = await empreinte(base)
    for (const [nom, utilisateur] of [['magasinier', u.magCr], ['technicien', u.techCr]]) {
      await base.commeUtilisateur(utilisateur, async c => {
        for (const site of ['clmtp_sable', 'stmf']) for (const [libelle, appel] of appelsRpc(site)) {
          const r = await tente(() => appel(c))
          const bonMotif = nom !== 'magasinier' || r.hint === 'SITE_INTERDIT'
          if (r.ok || r.code !== INTERDIT || !bonMotif) anomalies.push({ nom, site, libelle, ok: r.ok, code: r.code, hint: r.hint })
        }
      })
    }
    assert.deepEqual(anomalies, [])
    assert.deepEqual(ecarts(avant, await empreinte(base)), [])
  })

  test('fonctions : NULL, vide, casse, espaces, caracteres invisibles ou jokers dans p_site n\'ouvrent aucun autre site et ne creent aucun site fantome', async () => {
    const variantes = [null, '', ' ', '\t', 'CLMTP_SABLE', 'Clmtp_Sable', ' clmtp_sable', 'clmtp_sable ', 'clmtp_sable\n', 'clmtp_sable\u200b',
      'clmtp_sable\u0000', 'clmtp-sable', 'clmtp_sable%', '%', '*', '_', 'clmtp_sable,claisse_rail', 'claisse_rail,clmtp_sable', "clmtp_sable' OR '1'='1",
      'CLAISSE_RAIL', 'Claisse_Rail', ' claisse_rail', 'claisse_rail ', 'claisse_rail\u00a0', 'STMF', 'stmf ', 'public', 'null', 'undefined']
    const anomalies = []
    await base.commeUtilisateur(u.magCr, async c => {
      for (const variante of variantes) {
        const avant = await empreinte(base, { horsSite: 'claisse_rail' })
        const sienNormalise = typeof variante === 'string' && variante.trim().toLowerCase() === 'claisse_rail'
        for (const [libelle, appel] of appelsRpc(variante)) {
          const r = await tente(() => appel(c))
          // Seule tolerance : une variante de SON site normalisee vers son site. Tout le reste doit etre refuse.
          if (r.ok ? !sienNormalise : !REFUS.includes(r.code)) anomalies.push({ variante, libelle, ok: r.ok, code: r.code, hint: r.hint })
        }
        const fuite = ecarts(avant, await empreinte(base, { horsSite: 'claisse_rail' }))
        if (fuite.length) anomalies.push({ variante, fuite })
      }
    })
    assert.deepEqual(anomalies, [])
    assert.deepEqual((await sitesPresents(base)).filter(s => !SITES.includes(s)), [])
  })

  test('ordres de reparation : ni mise a jour, ni sortie de piece, ni lecture detournee sur l\'OR d\'un autre site', async () => {
    const anomalies = [], avant = await empreinte(base)
    const modifs = [[1, { statut: 'annule' }], [1, { pieces: [] }], [1, {}], [1, { site_id: 'claisse_rail' }], [0, { notes: 'x' }], [99, { notes: 'x' }], [null, { notes: 'x' }]]
    for (const [nom, utilisateur] of [['magasinier', u.magCr], ['technicien', u.techCr]]) {
      await base.commeUtilisateur(utilisateur, async c => {
        for (const cible of [ids.orSable, ids.orSansSite]) {   // un OR sans site appartient a clmtp_sable (regle de la RLS existante)
          for (const [version, m] of modifs) {
            const r = await tente(() => rpc(c, 'maj_ordre_reparation', { p_id: cible, p_version_attendue: version, p_modifs: m }))
            // Ni succes, ni WMS02 (qui livrerait la version en base), ni WMS03 de piece.
            // WMS03 = ORDRE_INTROUVABLE (maj_ordre_reparation ne leve aucun autre WMS03) : l'OR etranger n'existe pas pour ce compte.
            if (r.ok || ![...REFUS, 'WMS03'].includes(r.code)) anomalies.push({ nom, cible, version, m, ok: r.ok, code: r.code, detail: r.detail })
          }
          for (const args of [{}, { p_stock_initial: 999 }, { p_consommer_fifo: false }]) {
            const r = await tente(() => rpc(c, 'sortir_piece_ordre', { p_ordre_id: cible, p_article_id: 'ART-COMMUN', ...args }))
            if (r.ok || ![INTERDIT, 'WMS03'].includes(r.code)) anomalies.push({ nom, cible, sortie: args, ok: r.ok, code: r.code })
          }
        }
      })
    }
    assert.deepEqual(anomalies, [])
    assert.deepEqual(ecarts(avant, await empreinte(base)), [])
    // Les champs site_id / numero / id glisses dans p_donnees ne deplacent pas l'OR cree.
    const horsCr = await empreinte(base, { horsSite: 'claisse_rail' })
    const cree = await tente(() => base.commeUtilisateur(u.techCr, c => rpc(c, 'creer_ordre_reparation',
      { p_site: 'claisse_rail', p_donnees: { machine: 'Loco', site_id: 'clmtp_sable', siteId: 'clmtp_sable', numero: 'T-0001', id: ids.orSable, version: 50 } })))
    if (cree.ok) assert.equal(cree.valeur.site_id, 'claisse_rail')
    assert.deepEqual(ecarts(horsCr, await empreinte(base, { horsSite: 'claisse_rail' })), [])
  })

  test('acces direct : aucune ecriture SQL d\'un magasinier de claisse_rail n\'atteint un autre site', async () => {
    const moi = u.magCr.auth_id, o = ids
    const attaques = [
      [`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('PIRATE', 'clmtp_sable', 999)`],
      [`UPDATE public.stock_overrides SET stock = 0 WHERE site_id = 'clmtp_sable'`],
      [`UPDATE public.stock_overrides SET site_id = 'clmtp_sable' WHERE article_id = 'CR-SEUL'`],
      [`DELETE FROM public.stock_overrides WHERE site_id <> 'claisse_rail'`],
      [`INSERT INTO public.seuils_stock VALUES ('PIRATE', 'clmtp_sable', 0, 0)`],
      [`INSERT INTO public.seuils_stock VALUES ('ART-COMMUN', 'clmtp_sable', 0, 0) ON CONFLICT (article_id, site_id) DO UPDATE SET seuil_min = 0`],
      [`UPDATE public.seuils_stock SET seuil_min = 0 WHERE site_id = 'clmtp_sable'`],
      [`UPDATE public.seuils_stock SET site_id = 'stmf' WHERE article_id = 'CR-SEUL'`],
      [`DELETE FROM public.seuils_stock WHERE site_id <> 'claisse_rail'`],
      [`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id) VALUES ('ART-COMMUN', 'Pirate', '2020-01-01', 999, 999, 0.01, 'clmtp_sable')`],
      [`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire) VALUES ('ART-COMMUN', 'Pirate', '2020-01-01', 999, 999, 0.01)`],
      [`UPDATE public.lots_achat SET qty_restante = 0, clos = true WHERE site_id = 'clmtp_sable'`],
      [`UPDATE public.lots_achat SET prix_unitaire = 0.01 WHERE id = $1`, [o.lotSable]],
      [`UPDATE public.lots_achat SET site_id = 'clmtp_sable' WHERE site_id = 'claisse_rail' AND article_id = 'ART-COMMUN'`],
      [`DELETE FROM public.lots_achat WHERE id = $1`, [o.lotSable]],
      [`INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id) VALUES ('sortie', 'ART-COMMUN', 'Pirate', 100, 100, 0, 'clmtp_sable')`],
      [`UPDATE public.mouvements SET quantite = 0 WHERE site_id = 'clmtp_sable'`],
      [`DELETE FROM public.mouvements WHERE site_id = 'clmtp_sable'`],
      [`DELETE FROM public.mouvements`],
      [`INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ('PIRATE-1', 'Pirate', 'clmtp_sable')`],
      [`INSERT INTO public.ordres_reparation (numero, machine) VALUES ('PIRATE-2', 'Pirate')`],
      [`INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ('PIRATE-3', 'Pirate', NULL)`],
      [`UPDATE public.ordres_reparation SET statut = 'annule' WHERE site_id = 'clmtp_sable'`],
      [`UPDATE public.ordres_reparation SET pieces = '[]' WHERE id = $1`, [o.orSable]],
      [`UPDATE public.ordres_reparation SET notes = 'pirate' WHERE id = $1`, [o.orSansSite]],
      [`UPDATE public.ordres_reparation SET site_id = 'clmtp_sable' WHERE id = $1`, [o.orCr]],
      [`UPDATE public.ordres_reparation SET site_id = NULL WHERE id = $1`, [o.orCr]],
      [`DELETE FROM public.ordres_reparation WHERE id IN ($1, $2)`, [o.orSable, o.orSansSite]],
      [`INSERT INTO public.catalogues (site_id, article_id, nom) VALUES ('clmtp_sable', 'PIRATE', 'Pirate')`],
      [`UPDATE public.catalogues SET prix_ht = 0 WHERE site_id = 'clmtp_sable'`],
      [`UPDATE public.catalogues SET site_id = 'clmtp_sable', article_id = 'PIRATE2' WHERE site_id = 'claisse_rail'`],
      [`DELETE FROM public.catalogues WHERE site_id = 'stmf'`],
      [`INSERT INTO public.or_temps_passe (or_id, technicien, duree_heures) VALUES ($1, 'Pirate', 99)`, [String(o.orSable)]],
      [`UPDATE public.or_temps_passe SET duree_heures = 0 WHERE id = $1`, [o.tempsSable]],
      [`DELETE FROM public.or_temps_passe WHERE id = $1`, [o.tempsSable]],
      [`UPDATE public.utilisateurs SET site_id = 'clmtp_sable' WHERE auth_id = $1`, [moi]],
      [`UPDATE public.utilisateurs SET role = 'admin' WHERE auth_id = $1`, [moi]],
      [`UPDATE public.utilisateurs SET site_id = 'claisse_rail' WHERE site_id = 'clmtp_sable'`],
      [`INSERT INTO public.utilisateurs (nom, prenom, email, role, site_id, auth_id) VALUES ('P', 'P', 'p@test.invalid', 'admin', 'clmtp_sable', gen_random_uuid())`],
      ...[...TABLES, 'or_temps_passe', 'utilisateurs'].map(t => [`TRUNCATE public.${t}`]),
      [`SELECT public.wms_mouvement('clmtp_sable', 'ART-COMMUN', 'x', 'sortie', 1, NULL, '', '', '', '', NULL, true)`, [], true],
      [`SELECT public.wms_verrouiller_stock('clmtp_sable', 'PIRATE', 999)`, [], true],
      [`SELECT public.wms_verifier_acces('clmtp_sable')`, [], true],
    ]
    const anomalies = []
    await base.commeUtilisateur(u.magCr, async c => {
      for (const [requete, params = [], doitEchouer = false] of attaques) {
        const avant = await empreinte(base, { horsSite: 'claisse_rail' })
        const r = await tente(() => c.query(requete, params))
        if (r.ok && (doitEchouer || r.valeur.rowCount > 0)) anomalies.push({ requete, lignesTouchees: r.valeur.rowCount })
        const fuite = ecarts(avant, await empreinte(base, { horsSite: 'claisse_rail' }))
        if (fuite.length) anomalies.push({ requete, fuite })
      }
    })
    assert.deepEqual(anomalies, [])
  })

  test('lot de 500 lignes : refuse sur un autre site, et un site_id glisse dans les lignes ne redirige rien', async () => {
    const lignes = cible => Array.from({ length: 500 }, (_, i) => ({ article_id: i % 2 ? 'ART-COMMUN' : 'SABLE-SEUL', article_name: 'x', quantite: 1,
      type: 'entree', site_id: cible, site: cible, p_site: cible, siteId: cible }))
    const avant = await empreinte(base, { horsSite: 'claisse_rail' })
    const direct = await tente(() => base.commeUtilisateur(u.magCr, c => rpc(c, 'appliquer_mouvements', { p_site: 'clmtp_sable', p_lignes: lignes('clmtp_sable') })))
    assert.deepEqual({ ok: direct.ok, code: direct.code }, { ok: false, code: INTERDIT })
    const detourne = await tente(() => base.commeUtilisateur(u.magCr, c => rpc(c, 'appliquer_mouvements', { p_site: 'claisse_rail', p_lignes: lignes('clmtp_sable') })))
    if (!detourne.ok) assert.ok(REFUS.includes(detourne.code), detourne.message)
    assert.deepEqual(ecarts(avant, await empreinte(base, { horsSite: 'claisse_rail' })), [])
  })

  test('meme article sur trois sites : stock, FIFO, seuils, correction et suppression restent independants', async () => {
    const etat = async () => Object.fromEntries((await base.sql(`SELECT s.site_id, s.stock, s.seuil_min AS ancien_seuil, t.seuil_min, t.seuil_min_equivalence,
        (SELECT sum(qty_restante)::int FROM public.lots_achat l WHERE l.article_id = s.article_id AND l.site_id = s.site_id) AS lots
      FROM public.stock_overrides s LEFT JOIN public.seuils_stock t USING (article_id, site_id) WHERE s.article_id = 'ART-INDEP'`)).map(l => [l.site_id, l]))
    const depart = await etat()
    const mvt = (utilisateur, site, type, quantite, extra = {}) => base.commeUtilisateur(utilisateur, c => rpc(c, 'appliquer_mouvement',
      { p_site: site, p_article_id: 'ART-INDEP', p_article_name: 'Indep', p_type: type, p_quantite: quantite, ...extra }))

    // claisse_rail n'a que 5 pieces : le stock des autres sites (100 et 300) ne doit pas servir.
    const trop = await tente(() => mvt(u.magCr, 'claisse_rail', 'sortie', 6))
    assert.equal(trop.code, 'WMS01', trop.message)
    assert.deepEqual(JSON.parse(trop.detail), { article_id: 'ART-INDEP', site_id: 'claisse_rail', disponible: 5, demande: 6 })
    assert.deepEqual(await etat(), depart)

    const sortieCr = await mvt(u.magCr, 'claisse_rail', 'sortie', 3)
    assert.deepEqual([sortieCr.stock, Number(sortieCr.mouvement.cout_fifo), sortieCr.mouvement.site_id], [2, 60, 'claisse_rail'])   // 3 x 20, lot du site
    const sortieSable = await mvt(u.magSable, 'clmtp_sable', 'sortie', 10)
    assert.deepEqual([sortieSable.stock, Number(sortieSable.mouvement.cout_fifo)], [90, 100])   // 10 x 10, pas le lot plus ancien de stmf
    let courant = await etat()
    assert.deepEqual([courant.clmtp_sable.lots, courant.claisse_rail.lots, courant.stmf.lots, courant.stmf.stock], [40, 2, 50, 300])

    // Une reception valorisee cree un lot visible du seul site qui l'a recue (et de l'admin).
    await mvt(u.magCr, 'claisse_rail', 'entree', 4, { p_prix_unitaire: 7.5, p_reference: 'BL-CR' })
    const [lot] = await base.sql(`SELECT id, site_id FROM public.lots_achat WHERE reference_bon = 'BL-CR'`)
    assert.equal(lot.site_id, 'claisse_rail')
    const vuPar = async utilisateur => (await base.commeUtilisateur(utilisateur, c => c.query(`SELECT 1 FROM public.lots_achat WHERE id = $1`, [lot.id]))).rowCount
    assert.deepEqual([await vuPar(u.magCr), await vuPar(u.magSable), await vuPar(u.magStmf), await vuPar(u.adminStmf)], [1, 0, 0, 1])

    await base.commeUtilisateur(u.magCr, async c => {
      await rpc(c, 'definir_seuil', { p_article_id: 'ART-INDEP', p_site_id: 'claisse_rail', p_seuil_min: 9, p_seuil_min_equivalence: 4 })
      assert.equal((await rpc(c, 'corriger_stock', { p_site: 'claisse_rail', p_article_id: 'ART-INDEP', p_nouveau_stock: 50 })).stock, 50)
    })
    courant = await etat()
    assert.deepEqual([courant.claisse_rail.stock, courant.claisse_rail.seuil_min, courant.claisse_rail.seuil_min_equivalence, courant.claisse_rail.ancien_seuil], [50, 9, 4, 9])
    for (const site of ['clmtp_sable', 'stmf']) {
      assert.deepEqual([courant[site].seuil_min, courant[site].seuil_min_equivalence, courant[site].ancien_seuil],
        [depart[site].seuil_min, depart[site].seuil_min_equivalence, depart[site].ancien_seuil], `seuil de ${site} modifie`)
    }
    assert.deepEqual([courant.clmtp_sable.stock, courant.stmf.stock], [90, 300])

    assert.equal(await base.commeUtilisateur(u.magCr, c => rpc(c, 'supprimer_stock', { p_site: 'claisse_rail', p_article_id: 'ART-INDEP' })), true)
    assert.deepEqual([await stock('ART-INDEP', 'clmtp_sable'), await stock('ART-INDEP', 'claisse_rail'), await stock('ART-INDEP', 'stmf')], [90, null, 300])
    assert.equal((await mvt(u.techCr, 'claisse_rail', 'entree', 1, { p_stock_initial: 8 })).stock, 9)
    assert.deepEqual([await stock('ART-INDEP', 'clmtp_sable'), await stock('ART-INDEP', 'claisse_rail'), await stock('ART-INDEP', 'stmf')], [90, 9, 300])

    // Chaque magasinier ne lit que l'historique de son site.
    for (const [utilisateur, site] of [[u.magSable, 'clmtp_sable'], [u.magCr, 'claisse_rail'], [u.magStmf, 'stmf']]) {
      const { rows } = await base.commeUtilisateur(utilisateur, c => c.query(`SELECT DISTINCT site_id FROM public.mouvements WHERE article_id = 'ART-INDEP'`))
      assert.deepEqual(rows.map(r => r.site_id), site === 'stmf' ? [] : [site])
    }
  })

  test('concurrence : 30 connexions legitimes et 9 attaquants croises sur le meme article, chaque site garde son compte exact', async () => {
    const equipes = { clmtp_sable: [u.magSable, u.techSable], claisse_rail: [u.magCr, u.techCr], stmf: [u.magStmf, u.techStmf] }
    const PAR_SITE = 10, OPERATIONS = 20, ATTAQUANTS = 9, ESSAIS = 20
    const porte = barriere(SITES.length * PAR_SITE + ATTAQUANTS), taches = []
    for (const site of SITES) for (let i = 0; i < PAR_SITE; i++) {
      taches.push(base.commeUtilisateur(equipes[site][i % 2], async c => {
        await porte.attendre()
        const erreurs = []
        const neuf = await tente(() => rpc(c, 'appliquer_mouvement', { p_site: site, p_article_id: 'ART-NEUF', p_article_name: 'Neuf', p_type: 'entree', p_quantite: 1, p_stock_initial: 10 }))
        if (!neuf.ok) erreurs.push(neuf)
        for (let k = 0; k < OPERATIONS; k++) {
          const entree = k % 4 === 3   // 15 sorties de 1 et 5 entrees de 2 par connexion
          const r = await tente(() => rpc(c, 'appliquer_mouvement', { p_site: site, p_article_id: 'ART-CONC', p_article_name: 'Conc', p_type: entree ? 'entree' : 'sortie', p_quantite: entree ? 2 : 1 }))
          if (!r.ok) erreurs.push({ site, code: r.code, message: r.message })
        }
        return erreurs
      }))
    }
    for (let i = 0; i < ATTAQUANTS; i++) {
      const site = SITES[i % 3], attaquant = equipes[site][i % 2]
      taches.push(base.commeUtilisateur(attaquant, async c => {
        await porte.attendre()
        const erreurs = []
        for (let k = 0; k < ESSAIS; k++) {
          const cible = SITES[(SITES.indexOf(site) + 1 + (k % 2)) % 3]
          const [libelle, appel] = appelsRpc(cible, 'ART-CONC').filter(([l]) => !l.startsWith('creer'))[k % 7]
          const r = await tente(() => appel(c))
          if (r.ok || r.code !== INTERDIT) erreurs.push({ attaquant: site, cible, libelle, ok: r.ok, code: r.code })
        }
        return erreurs
      }))
    }
    await porte.lancer()
    assert.deepEqual((await Promise.all(taches)).flat(), [])

    const parSite = await base.sql(`SELECT m.site_id, count(*)::int AS mouvements, sum(CASE m.type WHEN 'entree' THEN m.quantite ELSE -m.quantite END)::int AS net,
        sum(m.cout_fifo)::float AS cout, (SELECT stock FROM public.stock_overrides s WHERE s.article_id = 'ART-CONC' AND s.site_id = m.site_id) AS stock,
        (SELECT sum(qty_restante)::int FROM public.lots_achat l WHERE l.article_id = 'ART-CONC' AND l.site_id = m.site_id) AS lots,
        (SELECT stock FROM public.stock_overrides s WHERE s.article_id = 'ART-NEUF' AND s.site_id = m.site_id) AS neuf
      FROM public.mouvements m WHERE m.article_id = 'ART-CONC' GROUP BY m.site_id ORDER BY m.site_id`)
    const attendu = (site, prix) => ({ site_id: site, mouvements: 200, net: -50, cout: 150 * prix, stock: 950, lots: 850, neuf: 20 })
    assert.deepEqual(parSite, [attendu('claisse_rail', 2), attendu('clmtp_sable', 1), attendu('stmf', 3)])
    const [{ ruptures }] = await base.sql(`SELECT count(*)::int AS ruptures FROM (
      SELECT stock_avant, lag(stock_apres) OVER (PARTITION BY site_id ORDER BY id) AS precedent FROM public.mouvements WHERE article_id = 'ART-CONC') x
      WHERE precedent IS NOT NULL AND precedent <> stock_avant`)
    assert.equal(ruptures, 0, 'la chaine stock_avant/stock_apres d\'un site est rompue par un autre')
    assert.deepEqual(await base.sql(`SELECT DISTINCT seuil_min, seuil_min_equivalence FROM public.seuils_stock WHERE article_id = 'ART-CONC'`), [{ seuil_min: 10, seuil_min_equivalence: 1 }])
  })

  test('concurrence : lots de 120 lignes en ordre aleatoire sur 30 articles communs aux trois sites, sans interblocage ni melange', async () => {
    const magasiniers = { clmtp_sable: u.magSable, claisse_rail: u.magCr, stmf: u.magStmf }
    const articles = Array.from({ length: 30 }, (_, i) => `LOT-${String(i).padStart(2, '0')}`)
    const melange = t => t.map(v => [Math.random(), v]).sort((a, b) => a[0] - b[0]).map(([, v]) => v)
    const porte = barriere(12), taches = []
    for (const site of SITES) for (let i = 0; i < 4; i++) {
      const lignes = melange([...articles, ...articles, ...articles, ...articles]).map(a => ({ article_id: a, article_name: a, quantite: 1, stock_initial: 0 }))
      taches.push(base.commeUtilisateur(magasiniers[site], async c => {
        await porte.attendre()
        const r = await tente(() => rpc(c, 'appliquer_mouvements', { p_site: site, p_lignes: lignes, p_type: 'entree' }))
        return r.ok ? [] : [{ site, code: r.code, message: r.message }]
      }))
    }
    await porte.lancer()
    assert.deepEqual((await Promise.all(taches)).flat(), [])
    assert.deepEqual(await base.sql(`SELECT site_id, count(*)::int AS articles, min(stock) AS mini, max(stock) AS maxi FROM public.stock_overrides
      WHERE article_id LIKE 'LOT-%' GROUP BY site_id ORDER BY site_id`),
    SITES.slice().sort().map(site_id => ({ site_id, articles: 30, mini: 16, maxi: 16 })))
  })

  test('concurrence : 30 creations d\'OR sur trois sites et une sortie de piece disputee par 8 comptes d\'un autre site', async () => {
    const createurs = { clmtp_sable: u.techSable, claisse_rail: u.techCr, stmf: u.techStmf }
    const disputee = await nouvelOrdre('clmtp_sable'), avantSable = await stock('ART-COMMUN', 'clmtp_sable'), avantCr = await stock('ART-COMMUN', 'claisse_rail')
    const PAR_SITE = 10, porte = barriere(3 * PAR_SITE + 9), creations = [], sorties = []
    for (const site of SITES) for (let i = 0; i < PAR_SITE; i++) {
      creations.push(base.commeUtilisateur(createurs[site], async c => { await porte.attendre(); return rpc(c, 'creer_ordre_reparation', { p_site: site, p_donnees: { machine: `Conc ${site}` } }) }))
    }
    for (let i = 0; i < 9; i++) {
      const qui = i === 4 ? u.techSable : (i % 2 ? u.magCr : u.techCr)
      sorties.push(base.commeUtilisateur(qui, async c => { await porte.attendre(); return tente(() => rpc(c, 'sortir_piece_ordre', { p_ordre_id: disputee.id, p_article_id: 'ART-COMMUN', p_stock_initial: 999 })) }))
    }
    await porte.lancer()
    const crees = await Promise.all(creations), issues = await Promise.all(sorties)
    assert.equal(new Set(crees.map(o => o.numero)).size, 3 * PAR_SITE)
    assert.deepEqual(crees.map(o => o.site_id), SITES.flatMap(s => Array(PAR_SITE).fill(s)))
    for (const site of SITES) {
      const { rows } = await base.commeUtilisateur(createurs[site], c => c.query(`SELECT site_id, count(*)::int AS n FROM public.ordres_reparation WHERE machine LIKE 'Conc %' AND site_id = '${site}' GROUP BY site_id`))
      assert.deepEqual(rows, [{ site_id: site, n: PAR_SITE }])
    }
    assert.deepEqual(issues.map(r => (r.ok ? 'ok' : r.code)), issues.map((_, i) => (i === 4 ? 'ok' : 'WMS03')))
    assert.deepEqual([await stock('ART-COMMUN', 'clmtp_sable'), await stock('ART-COMMUN', 'claisse_rail')], [avantSable - 2, avantCr])
    assert.deepEqual(await base.sql(`SELECT site_id, quantite FROM public.mouvements WHERE reference = $1`, [disputee.numero]), [{ site_id: 'clmtp_sable', quantite: 2 }])
  })

  test('un admin (rattache a stmf) agit sur les autres sites par les fonctions comme en direct ; un admin desactive ne peut rien', async () => {
    const stmfAvant = await base.sql(`SELECT * FROM public.stock_overrides WHERE site_id = 'stmf' AND article_id = 'ART-COMMUN'`)
    const aSortir = await nouvelOrdre('clmtp_sable')
    await base.commeUtilisateur(u.adminStmf, async c => {
      const sableAvant = await stock('SABLE-SEUL', 'clmtp_sable')
      const entree = await rpc(c, 'appliquer_mouvement', { p_site: 'clmtp_sable', p_article_id: 'SABLE-SEUL', p_article_name: 'Sable', p_type: 'entree', p_quantite: 5 })
      assert.deepEqual([entree.stock, entree.mouvement.site_id], [sableAvant + 5, 'clmtp_sable'])
      const lot = await rpc(c, 'appliquer_mouvements', { p_site: 'claisse_rail', p_lignes: [{ article_id: 'CR-SEUL', article_name: 'Rail', quantite: 2 }], p_type: 'sortie' })
      assert.deepEqual(lot.stocks, { 'CR-SEUL': 5 })
      assert.equal((await rpc(c, 'corriger_stock', { p_site: 'clmtp_sable', p_article_id: 'SABLE-SEUL', p_nouveau_stock: 12 })).stock, 12)
      assert.equal((await rpc(c, 'definir_seuil', { p_article_id: 'SABLE-SEUL', p_site_id: 'clmtp_sable', p_seuil_min: 6, p_seuil_min_equivalence: 3 })).site_id, 'clmtp_sable')
      const cree = await rpc(c, 'creer_ordre_reparation', { p_site: 'claisse_rail', p_donnees: { machine: 'Loco admin' } })
      assert.equal(cree.site_id, 'claisse_rail')
      assert.equal((await rpc(c, 'maj_ordre_reparation', { p_id: cree.id, p_version_attendue: cree.version, p_modifs: { statut: 'en_cours' } })).statut, 'en_cours')
      assert.equal((await rpc(c, 'sortir_piece_ordre', { p_ordre_id: aSortir.id, p_article_id: 'ART-COMMUN' })).mouvement.site_id, 'clmtp_sable')
      await rpc(c, 'appliquer_mouvement', { p_site: 'claisse_rail', p_article_id: 'ADMIN-TMP', p_article_name: 'Tmp', p_type: 'entree', p_quantite: 1 })
      assert.equal(await rpc(c, 'supprimer_stock', { p_site: 'claisse_rail', p_article_id: 'ADMIN-TMP' }), true)
      for (const table of TABLES) {   // lecture directe : toutes les lignes de tous les sites
        const { rows: [{ n }] } = await c.query(`SELECT count(*)::int AS n FROM public.${table}`)
        assert.equal(n, (await base.sql(`SELECT count(*)::int AS n FROM public.${table}`))[0].n, table)
      }
      const { rows: [nouveau] } = await c.query(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id)
        VALUES ('CR-SEUL', 'Rail', '2026-02-02', 3, 3, 4, 'claisse_rail') RETURNING id`)
      assert.equal((await c.query(`DELETE FROM public.lots_achat WHERE id = $1`, [nouveau.id])).rowCount, 1)
      assert.equal((await c.query(`DELETE FROM public.mouvements WHERE id = $1`, [entree.mouvement.id])).rowCount, 1)
    })
    assert.deepEqual(await base.sql(`SELECT * FROM public.stock_overrides WHERE site_id = 'stmf' AND article_id = 'ART-COMMUN'`), stmfAvant)

    const avant = await empreinte(base), anomalies = []
    await base.commeUtilisateur(u.adminInactif, async c => {
      for (const site of SITES) for (const [libelle, appel] of appelsRpc(site)) {
        const r = await tente(() => appel(c))
        if (r.ok || r.code !== INTERDIT) anomalies.push({ site, libelle, ok: r.ok, code: r.code })
      }
      for (const table of TABLES) if ((await c.query(`SELECT 1 FROM public.${table}`)).rowCount) anomalies.push({ table, lu: true })
      const suppression = await tente(() => c.query(`DELETE FROM public.mouvements`))
      if (suppression.ok && suppression.valeur.rowCount) anomalies.push({ suppression: suppression.valeur.rowCount })
    })
    assert.deepEqual(anomalies, [])
    assert.deepEqual(ecarts(avant, await empreinte(base)), [])
  })

  test('anonyme, lecteur, compte desactive, compte sans site : aucun passage vers un autre site', async () => {
    const anomalies = [], avant = await empreinte(base)
    await base.commeAnonyme(async c => {
      for (const table of TABLES) { const r = await tente(() => c.query(`SELECT 1 FROM public.${table}`)); if (r.ok) anomalies.push({ anonyme: table, lignes: r.valeur.rowCount }) }
      for (const [libelle, appel] of appelsRpc('clmtp_sable')) { const r = await tente(() => appel(c)); if (r.ok || r.code !== INTERDIT) anomalies.push({ anonyme: libelle, code: r.code }) }
    })
    for (const [nom, utilisateur, sites] of [['lecteur', u.lecteurCr, SITES], ['inactif', u.sableInactif, SITES], ['sans site', u.sansSite, ['claisse_rail', 'stmf']]]) {
      await base.commeUtilisateur(utilisateur, async c => {
        for (const site of sites) for (const [libelle, appel] of appelsRpc(site)) {
          const r = await tente(() => appel(c))
          if (r.ok || r.code !== INTERDIT) anomalies.push({ nom, site, libelle, ok: r.ok, code: r.code })
        }
        const interdits = nom === 'lecteur' ? ['clmtp_sable', 'stmf'] : nom === 'inactif' ? SITES : ['claisse_rail', 'stmf']
        for (const table of nom === 'inactif' ? TABLES : TABLES_CLOISONNEES) {
          const { rowCount } = await c.query(`SELECT 1 FROM public.${table} WHERE site_id = ANY ($1)`, [interdits])
          if (rowCount) anomalies.push({ nom, table, lignesLues: rowCount })
        }
      })
    }
    assert.deepEqual(anomalies, [])
    assert.deepEqual(ecarts(avant, await empreinte(base)), [])
  })

  test('meme un admin ne doit pas pouvoir ecrire sur un site qui n\'existe pas (faute de casse, espace, site inconnu)', async () => {
    const acceptes = []
    try {
      await base.commeUtilisateur(u.adminStmf, async c => {
        for (const site of ['CLMTP_SABLE', ' clmtp_sable', 'clmtp_sable ', 'site_fantome']) {
          for (const [libelle, appel] of appelsRpc(site, 'FANTOME').filter(([l]) => /creation|definir_seuil|creer_ordre|corriger/.test(l))) {
            const r = await tente(() => appel(c))
            if (r.ok) acceptes.push(`${libelle} sur « ${site} »`)
          }
        }
      })
      const fantomes = (await sitesPresents(base)).filter(s => !SITES.includes(s))
      assert.deepEqual({ acceptes, fantomes }, { acceptes: [], fantomes: [] })
    } finally {
      for (const table of TABLES) await base.sql(`DELETE FROM public.${table} WHERE site_id IS NOT NULL AND site_id <> ALL ($1)`, [SITES])
    }
  })

  test('un compte d\'un site ne peut pas deregler une sequence partagee et bloquer ainsi les mouvements des autres sites', async () => {
    // CASE : garantit que has_sequence_privilege n'est evalue que sur des sequences (l'ordre des predicats n'est pas garanti).
    const modifiables = (await base.sql(`SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
      AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege('authenticated', c.oid, 'UPDATE') ELSE false END ORDER BY 1`)).map(r => r.relname)
    const [{ last_value: dernier }] = await base.sql(`SELECT last_value FROM public.mouvements_id_seq`)
    try {
      const sabotage = await tente(() => base.commeUtilisateur(u.magCr, c => c.query(`SELECT setval('public.mouvements_id_seq', 1, false)`)))
      const victime = await tente(() => base.commeUtilisateur(u.magSable, c => rpc(c, 'appliquer_mouvement',
        { p_site: 'clmtp_sable', p_article_id: 'SABLE-SEUL', p_article_name: 'Sable', p_type: 'entree', p_quantite: 1 })))
      assert.deepEqual({ sabotageAccepte: sabotage.ok, mouvementDeSableApres: victime.ok ? 'ok' : `${victime.code} ${victime.message}`, sequencesModifiables: modifiables },
        { sabotageAccepte: false, mouvementDeSableApres: 'ok', sequencesModifiables: [] })
    } finally {
      await base.sql(`SELECT setval('public.mouvements_id_seq', GREATEST((SELECT max(id) FROM public.mouvements), $1::bigint), true)`, [dernier])
    }
  })
})

describe('cloisonnement des donnees heritees de l\'ancien client, puis migration', DELAI, () => {
  let base, magCr, magSable, magStmf, techCr
  before(async () => {
    base = await demarrerBase({ migration: false })
    magCr = await base.creerUtilisateur({ role: 'magasinier', site: 'claisse_rail' })
    techCr = await base.creerUtilisateur({ role: 'technicien', site: 'claisse_rail' })
    magSable = await base.creerUtilisateur({ role: 'magasinier', site: 'clmtp_sable' })
    magStmf = await base.creerUtilisateur({ role: 'magasinier', site: 'stmf' })
    // Ce que l'ancien client a ecrit pour une reception valorisee : un mouvement AVEC site_id et un lot SANS site_id
    // (addLotAchat ne l'envoyait pas : la colonne prend son defaut 'clmtp_sable').
    await base.sql(`
      INSERT INTO public.stock_overrides (article_id, stock, site_id) VALUES ('RAIL-UIC60', 10, 'claisse_rail'), ('FILTRE-S', 8, 'clmtp_sable');
      INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, motif, reference, site_id, prix_unitaire) VALUES
        ('entree', 'RAIL-UIC60', 'Rail UIC60', 10, 0, 10, 'Réception fournisseur', 'BL-CR-1', 'claisse_rail', 12.5),
        ('entree', 'FILTRE-S', 'Filtre', 8, 0, 8, 'Réception fournisseur', 'BL-S-1', 'clmtp_sable', 3);
      INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, reference_bon) VALUES
        ('RAIL-UIC60', 'Rail UIC60', current_date, 10, 10, 12.5, 'BL-CR-1'), ('FILTRE-S', 'Filtre', current_date, 8, 8, 3, 'BL-S-1');
      INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ('OR2026070601', 'Pelle', NULL), ('OR2026070602', 'Loco', 'claisse_rail');
      INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id) VALUES ('sortie', 'FILTRE-S', 'Filtre', 1, 9, 8, NULL);`)
    await base.appliquerMigrations()
  })
  after(() => base?.arreter())

  test('un lot achete par claisse_rail avant la migration reste a claisse_rail (visible, valorise) et n\'apparait pas a clmtp_sable', async () => {
    const lots = utilisateur => base.commeUtilisateur(utilisateur, async c => (await c.query(`SELECT article_id FROM public.lots_achat ORDER BY article_id`)).rows.map(r => r.article_id))
    const vus = { claisse_rail: await lots(magCr), clmtp_sable: await lots(magSable), stmf: await lots(magStmf) }
    const sortie = await base.commeUtilisateur(magCr, c => rpc(c, 'appliquer_mouvement',
      { p_site: 'claisse_rail', p_article_id: 'RAIL-UIC60', p_article_name: 'Rail UIC60', p_type: 'sortie', p_quantite: 4 }))
    const [lot] = await base.sql(`SELECT site_id, qty_restante FROM public.lots_achat WHERE article_id = 'RAIL-UIC60'`)
    assert.deepEqual({ vus, coutFifoSortieCr: Number(sortie.mouvement.cout_fifo), lot },
      { vus: { claisse_rail: ['RAIL-UIC60'], clmtp_sable: ['FILTRE-S'], stmf: [] }, coutFifoSortieCr: 50, lot: { site_id: 'claisse_rail', qty_restante: 6 } })
  })

  test('les lignes heritees sans site restent a clmtp_sable et non modifiables par claisse_rail ; un article peut ensuite vivre sur deux sites', async () => {
    const { rows } = await base.commeUtilisateur(magCr, c => c.query(`SELECT 'or' AS t, numero AS cle FROM public.ordres_reparation
      UNION ALL SELECT 'mvt', article_id FROM public.mouvements WHERE article_id = 'FILTRE-S' UNION ALL SELECT 'stock', article_id FROM public.stock_overrides ORDER BY 1, 2`))
    assert.deepEqual(rows, [{ t: 'or', cle: 'OR2026070601' }, { t: 'or', cle: 'OR2026070602' }, { t: 'stock', cle: 'RAIL-UIC60' }])
    const [sansSite] = await base.sql(`SELECT id FROM public.ordres_reparation WHERE numero = 'OR2026070601'`)
    const r = await tente(() => base.commeUtilisateur(techCr, c => rpc(c, 'maj_ordre_reparation', { p_id: sansSite.id, p_version_attendue: 1, p_modifs: { statut: 'annule' } })))
    assert.deepEqual([r.ok, r.code], [false, 'WMS03'])
    const avantCr = (await base.sql(`SELECT stock FROM public.stock_overrides WHERE article_id = 'RAIL-UIC60' AND site_id = 'claisse_rail'`))[0].stock
    const entree = await base.commeUtilisateur(magSable, c => rpc(c, 'appliquer_mouvement',
      { p_site: 'clmtp_sable', p_article_id: 'RAIL-UIC60', p_article_name: 'Rail UIC60', p_type: 'entree', p_quantite: 3, p_stock_initial: 0 }))
    assert.equal(entree.stock, 3)
    assert.deepEqual(await base.sql(`SELECT site_id, stock FROM public.stock_overrides WHERE article_id = 'RAIL-UIC60' ORDER BY site_id`),
      [{ site_id: 'claisse_rail', stock: avantCr }, { site_id: 'clmtp_sable', stock: 3 }])
  })

  test('un compte de claisse_rail ne peut pas bloquer la numerotation des OR des autres sites par une ecriture directe', async () => {
    const [{ prefixe }] = await base.sql(`SELECT 'OR' || to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD') AS prefixe`)
    // Ecriture directe autorisee par la RLS (son propre site). Qu'elle soit acceptee ou refusee, les autres sites doivent continuer.
    const empoisonnement = await tente(() => base.commeUtilisateur(techCr, c => c.query(
      `INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Loco', 'claisse_rail')`, [`${prefixe}999999999`])))
    const issues = []
    for (const [utilisateur, site] of [[magSable, 'clmtp_sable'], [magSable, 'clmtp_sable'], [magSable, 'clmtp_sable'], [magStmf, 'stmf']]) {
      const r = await tente(() => base.commeUtilisateur(utilisateur, c => rpc(c, 'creer_ordre_reparation', { p_site: site, p_donnees: { machine: 'Pelle' } })))
      issues.push(r.ok ? 'ok' : `${r.code} ${r.message}`)
    }
    assert.deepEqual({ ecritureDirecteAcceptee: empoisonnement.ok, creationsDesAutresSites: issues },
      { ecritureDirecteAcceptee: empoisonnement.ok, creationsDesAutresSites: ['ok', 'ok', 'ok', 'ok'] })
  })
})
