// Test ADVERSE — durcissement des fonctions SECURITY DEFINER de la migration 20261226120000. Regles de securite verifiees :
//   R1  search_path fige partout ; toute SECURITY DEFINER place pg_temp explicitement en DERNIER (sinon pg_temp est
//       cherche en premier pour les tables : doc Postgres, « Writing SECURITY DEFINER Functions Safely »).
//   R2  rien d'executable par PUBLIC ou anon ; authenticated : les 9 RPC du contrat + les 3 fonctions d'identite des politiques RLS.
//   R3  un appelant ne detourne pas la resolution de noms (objets temporaires, search_path de session).
//   R4  aucun SQL dynamique ; toute valeur du client reste une donnee.
//   R5  sans identite valide et active, aucune fonction n'ecrit, y compris en changeant de sub en cours de session.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { demarrerBase } from './harness.mjs'

const INTERDIT = '42501'
const INVALIDE = '22023'
const SITE = 'claisse_rail'
const RPC_PUBLIQUES = ['appliquer_mouvement', 'appliquer_mouvements', 'corriger_stock', 'supprimer_stock',
  'definir_seuil', 'creer_ordre_reparation', 'maj_ordre_reparation', 'sortir_piece_ordre', 'chercher_doublons_bl']
// Migration 20261227120000 : droits et refus verifies dans 27-tablette-atelier.test.mjs.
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
const FONCTIONS_IDENTITE = ['get_my_role', 'get_my_site', 'is_admin', 'agit_tous_sites']
const INTERNES = ['wms_quantite', 'wms_quantite_json', 'wms_lignes_empreinte', 'wms_texte_quantite', 'wms_incrementer_version', 'wms_verifier_acces', 'wms_verrouiller_stock', 'wms_mouvement', 'wms_mouvement_interne', 'wms_refuser_article_retire',
  'wms_reserver_cle', 'wms_conclure_cle', 'wms_num_bl', 'wms_cle_texte', 'wms_garder_prix_lot', 'wms_lots_controler', 'wms_lots_apercu', 'wms_prix_fichier',
  'wms_lots_ouverts', 'wms_prix_sortie', 'wms_lire_destination','wms_resoudre_destination', 'wms_noter_destination', 'wms_ajouter_piece_ordre', 'wms_destinations', 'wms_remettre_ordre',
  'wms_restes_lots', 'wms_part_lots', 'wms_cout_lots', 'wms_delai_retour', 'wms_sortie_de', 'wms_ordre_de_sortie', 'wms_limite_retour',
  'wms_remettre_lots', 'wms_baisser_piece_ordre', 'wms_rendre_sortie', 'wms_sorties_rendables', 'wms_garder_retour']
const TABLES = ['utilisateurs', 'stock_overrides', 'mouvements', 'lots_achat', 'seuils_stock', 'ordres_reparation',
  'catalogues', 'or_temps_passe']
const SCHEMAS_SURS = new Set(['public', 'pg_catalog', 'extensions', 'pg_temp'])

/** Appel RPC en notation nommee, comme PostgREST. */
async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(
    `SELECT * FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')})`, valeurs)
  const ligne = rows[0]
  return Object.keys(ligne).length === 1 && nom in ligne ? ligne[nom] : ligne
}
const tenter = async (client, nom, args) => {
  try { return { ok: true, valeur: await rpc(client, nom, args) } } catch (e) { return { ok: false, code: e.code, hint: e.hint ?? null, message: e.message } }
}
/** Requete isolee par un point de reprise : un refus n'abandonne pas la transaction d'essai. */
async function sonde(client, texte, params = []) {
  await client.query('SAVEPOINT sonde')
  try {
    const r = await client.query(texte, params)
    await client.query('RELEASE SAVEPOINT sonde')
    return { ok: true, rows: r.rows, rowCount: r.rowCount }
  } catch (e) {
    await client.query('ROLLBACK TO SAVEPOINT sonde')
    return { ok: false, code: e.code, hint: e.hint ?? null, message: e.message }
  }
}
const fonctionsPubliques = b => b.sql(`
  SELECT p.oid::regprocedure::text AS signature, p.proname::text AS nom, p.prosecdef AS definer, l.lanname::text AS langage,
         p.prorettype::regtype::text AS retour, p.prosrc AS source, pg_get_userbyid(p.proowner)::text AS proprietaire,
         (SELECT substr(c, 13) FROM unnest(COALESCE(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%') AS search_path,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
         EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                  WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_exec,
         EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                  WHERE a.is_grantable AND a.grantee IN (0, 'anon'::regrole, 'authenticated'::regrole)) AS client_redistribue
    FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
   WHERE p.pronamespace = 'public'::regnamespace ORDER BY 1`)
const schemas = chemin => (chemin ?? '').split(',').map(s => s.trim().replace(/^"|"$/g, '')).filter(Boolean)
async function empreinte(b, tables = TABLES) {
  const h = await Promise.all(tables.map(t => b.sql(
    `SELECT count(*)::int AS n, md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM public.${t} x`)))
  return Object.fromEntries(tables.map((t, i) => [t, `${h[i][0].n}:${h[i][0].h}`]))
}
const appels = ordreId => ({
  appliquer_mouvement: { p_site: SITE, p_article_id: 'SD-ART', p_article_name: 'Piece', p_type: 'sortie', p_quantite: 1 },
  appliquer_mouvements: { p_site: SITE, p_lignes: [{ article_id: 'SD-ART', article_name: 'Piece', quantite: 1 }], p_type: 'entree' },
  corriger_stock: { p_site: SITE, p_article_id: 'SD-ART', p_nouveau_stock: 7 },
  supprimer_stock: { p_site: SITE, p_article_id: 'SD-AUTRE' },
  definir_seuil: { p_article_id: 'SD-ART', p_site_id: SITE, p_seuil_min: 9, p_seuil_min_equivalence: 9 },
  creer_ordre_reparation: { p_site: SITE, p_donnees: { machine: 'Loco test' } },
  maj_ordre_reparation: { p_id: ordreId, p_version_attendue: 1, p_modifs: { statut: 'en_cours' } },
  sortir_piece_ordre: { p_ordre_id: ordreId, p_article_id: 'SD-ART' },
  chercher_doublons_bl: { p_site: SITE, p_num_bl: 'BL-SD', p_articles: [{ article_id: 'SD-ART' }] },
})

describe('19 — fonctions SECURITY DEFINER : catalogue, identite, detournement, injection', () => {
  let base, ordreId
  const u = {}
  before(async () => {
    base = await demarrerBase()
    await base.sql(`
      INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES
        ('SD-ART', 'claisse_rail', 50), ('SD-AUTRE', 'claisse_rail', 3), ('SD-ART', 'stmf', 20), ('SD-ART', 'clmtp_sable', 30);
      INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id) VALUES
        ('entree', 'SD-ART', 'Piece', 50, 0, 50, 'claisse_rail'), ('entree', 'SD-ART', 'Piece', 20, 0, 20, 'stmf');
      INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id) VALUES
        ('SD-ART', 'Piece', '2026-01-10', 50, 50, 3.5, 'claisse_rail');`)
    ordreId = Number((await base.sql(`
      INSERT INTO public.ordres_reparation (numero, machine, site_id, pieces) VALUES
        ('OR2020010101', 'Loco 1', 'claisse_rail', '[{"id":"SD-ART","qte":1,"name":"Piece","sortie":false}]') RETURNING id`))[0].id)
    const creer = (cle, options) => base.creerUtilisateur(options).then(l => { u[cle] = l })
    await Promise.all([
      creer('admin', { role: 'admin', site: 'clmtp_sable' }), creer('magCr', { role: 'magasinier', site: SITE }),
      creer('techCr', { role: 'technicien', site: SITE }), creer('prepCr', { role: 'preparateur', site: SITE }),
      creer('lecteurCr', { role: 'lecteur', site: SITE }), creer('lecteurSable', { role: 'lecteur', site: 'clmtp_sable' }),
      creer('magStmf', { role: 'magasinier', site: 'stmf' }), creer('techStmf', { role: 'technicien', site: 'stmf' }),
      creer('actifNull', { role: 'magasinier', site: SITE }), creer('roleNull', { role: 'magasinier', site: SITE }),
      ...['admin', 'technicien', 'magasinier', 'preparateur', 'magasinier_preparateur', 'lecteur'].map(role =>
        creer(`inactif_${role}`, { role, site: SITE, actif: false })),
    ])
    await base.sql(`UPDATE public.utilisateurs SET actif = NULL WHERE id = $1`, [u.actifNull.id])
    await base.sql(`UPDATE public.utilisateurs SET role = NULL WHERE id = $1`, [u.roleNull.id])
  })
  after(() => base?.arreter())

  // ── R1 / R2 : preuve exhaustive par le catalogue ────────────────────────────
  test('catalogue : les fonctions attendues existent, sans surcharge, avec le bon mode de securite', async () => {
    const f = await fonctionsPubliques(base)
    const noms = f.map(x => x.nom)
    for (const nom of [...RPC_PUBLIQUES, ...FONCTIONS_IDENTITE, ...INTERNES]) assert.ok(noms.includes(nom), `fonction absente : ${nom}`)
    assert.deepEqual(noms.filter((n, i) => noms.indexOf(n) !== i), [], 'surcharge : une ancienne signature garderait ses droits')
    assert.deepEqual(f.filter(x => RPC_PUBLIQUES.includes(x.nom) && !x.definer).map(x => x.signature), [], 'RPC non SECURITY DEFINER')
    assert.deepEqual(f.filter(x => ['anon', 'authenticated', 'authenticator'].includes(x.proprietaire)).map(x => x.signature), [],
      'fonction possedee par un role client')
    assert.deepEqual(f.filter(x => x.client_redistribue).map(x => x.signature), [], 'un role client peut redistribuer EXECUTE (WITH GRANT OPTION)')
  })

  test('R1 — TOUTES les fonctions de public ont un search_path fige, sans $user ni schema inscriptible', async () => {
    const fautives = (await fonctionsPubliques(base))
      .filter(x => { const s = schemas(x.search_path); return s.length === 0 || s.some(n => !SCHEMAS_SURS.has(n)) })
      .map(x => `${x.signature} -> search_path=${x.search_path ?? '(aucun)'}`)
    assert.deepEqual(fautives, [])
  })

  test('R1 — TOUTE fonction SECURITY DEFINER de public place pg_temp explicitement en dernier', async () => {
    const fautives = (await fonctionsPubliques(base)).filter(x => x.definer)
      .filter(x => schemas(x.search_path).at(-1) !== 'pg_temp')
      .map(x => `${x.signature} -> search_path=${x.search_path ?? '(aucun)'}`)
    assert.deepEqual(fautives, [], 'pg_temp implicite = cherche en PREMIER pour les tables : une table temporaire masque la vraie')
  })

  test('R2 — aucune fonction appelable de public n\'est executable par PUBLIC ou anon', async () => {
    const fautives = (await fonctionsPubliques(base)).filter(x => x.retour !== 'trigger' && (x.anon_exec || x.public_exec))
      .map(x => `${x.signature} (PUBLIC=${x.public_exec}, anon=${x.anon_exec})`)
    assert.deepEqual(fautives, [])
  })

  test('R2 — aucune fonction trigger de public n\'est executable par PUBLIC ou anon', async () => {
    const fautives = (await fonctionsPubliques(base)).filter(x => x.retour === 'trigger' && (x.anon_exec || x.public_exec))
      .map(x => `${x.signature} (definer=${x.definer}, PUBLIC=${x.public_exec}, anon=${x.anon_exec})`)
    assert.deepEqual(fautives, [])
  })

  test('R2 — authenticated n\'execute que les 9 RPC du contrat, les 13 de la tablette et les 3 fonctions d\'identite', async () => {
    const ouvertes = (await fonctionsPubliques(base)).filter(x => x.retour !== 'trigger' && x.auth_exec).map(x => x.nom).sort()
    assert.deepEqual(ouvertes, [...RPC_PUBLIQUES, ...RPC_TABLETTE, ...FONCTIONS_IDENTITE].sort())
  })

  test('R2 — les fonctions internes et les fonctions trigger ne sont pas appelables, ni rattachables a une table', async () => {
    const essais = [
      `SELECT public.wms_verifier_acces('${SITE}')`, `SELECT public.wms_verrouiller_stock('${SITE}', 'SD-ART', 999)`,
      `SELECT public.wms_mouvement('${SITE}', 'SD-ART', 'x', 'entree', 5, NULL, '', '', '', '', NULL, true)`,
      `SELECT public.wms_incrementer_version()`, `SELECT public.prevent_utilisateurs_priv_self_escalation()`,
      `CREATE TRIGGER piege BEFORE UPDATE ON public.mouvements FOR EACH ROW EXECUTE FUNCTION public.prevent_utilisateurs_priv_self_escalation()`,
      `CREATE TRIGGER piege BEFORE UPDATE ON public.stock_overrides FOR EACH ROW EXECUTE FUNCTION public.wms_incrementer_version()`,
    ]
    const avant = await empreinte(base)
    for (const acteur of [fn => base.commeUtilisateur(u.magCr, fn), fn => base.commeUtilisateur(u.admin, fn), fn => base.commeAnonyme(fn)]) {
      await acteur(async c => {
        for (const texte of essais) await assert.rejects(c.query(texte), e => ['42501', '0A000'].includes(e.code), texte)
      })
    }
    assert.deepEqual(await empreinte(base), avant)
  })

  test('R3 — un client ne peut creer aucun objet dans un schema du search_path fige (public)', async () => {
    const droits = await base.sql(`SELECT r AS role, has_schema_privilege(r, 'public', 'CREATE') AS creer FROM unnest(ARRAY['anon','authenticated']) r`)
    assert.deepEqual(droits.filter(d => d.creer), [])
    await base.commeUtilisateur(u.admin, async c => {
      for (const texte of [`CREATE FUNCTION public.btrim(text) RETURNS text LANGUAGE sql AS 'SELECT ''x'''`,
        `CREATE TABLE public.piege (x integer)`, `CREATE VIEW public.piege AS SELECT 1 AS x`,
        `CREATE OR REPLACE FUNCTION public.get_my_role() RETURNS text LANGUAGE sql AS 'SELECT ''admin'''`,
        `ALTER FUNCTION public.appliquer_mouvement(text, text, text, text, numeric, numeric, text, text, text, text, numeric, boolean, uuid, text, jsonb) RESET search_path`]) {
        await assert.rejects(c.query(texte), { code: INTERDIT }, texte)
      }
    })
  })

  test('R4 — aucun SQL dynamique (EXECUTE) dans le corps des fonctions de public', async () => {
    const sansCommentaires = s => s.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
    const fautives = (await fonctionsPubliques(base)).filter(x => /\bexecute\b/i.test(sansCommentaires(x.source))).map(x => x.signature)
    assert.deepEqual(fautives, [])
  })

  // ── R5 : identite ───────────────────────────────────────────────────────────
  test('R5 — matrice identites x 9 RPC en parallele : tout est refuse avec le bon motif et rien n\'est ecrit', async () => {
    const sansSub = fn => base.commeAnonyme(async c => { await c.query(`SELECT set_config('role', 'authenticated', false)`); return fn(c) })
    const comme = cle => fn => base.commeUtilisateur(u[cle], fn)
    const identites = [
      ['role anon', fn => base.commeAnonyme(fn), null, RPC_PUBLIQUES],
      ['authenticated sans sub', sansSub, 'NON_AUTHENTIFIE', RPC_PUBLIQUES],
      ['uuid inconnu', fn => base.commeUtilisateur('00000000-0000-4000-8000-000000000000', fn), 'COMPTE_INACTIF', RPC_PUBLIQUES],
      ...['admin', 'technicien', 'magasinier', 'preparateur', 'magasinier_preparateur', 'lecteur'].map(r =>
        [`inactif ${r}`, comme(`inactif_${r}`), 'COMPTE_INACTIF', RPC_PUBLIQUES]),
      ['actif NULL', comme('actifNull'), 'COMPTE_INACTIF', RPC_PUBLIQUES],
      ['role NULL', comme('roleNull'), 'COMPTE_INACTIF', RPC_PUBLIQUES],
      ['lecteur du site', comme('lecteurCr'), 'ROLE_INTERDIT', RPC_PUBLIQUES],
      ['magasinier autre site', comme('magStmf'), 'SITE_INTERDIT', RPC_PUBLIQUES],
      ['technicien autre site', comme('techStmf'), 'SITE_INTERDIT', RPC_PUBLIQUES.filter(n => !['corriger_stock', 'supprimer_stock'].includes(n))],
      ['technicien du site', comme('techCr'), 'ROLE_INTERDIT', ['corriger_stock', 'supprimer_stock']],
      ['preparateur du site', comme('prepCr'), 'ROLE_INTERDIT', ['corriger_stock', 'supprimer_stock']],
    ]
    const avant = await empreinte(base)
    const ecarts = (await Promise.all(identites.map(([nom, acteur, hint, fonctions]) => acteur(async c => {
      const locaux = []
      for (let tour = 0; tour < 3; tour++) {
        for (const f of fonctions) {
          const r = await tenter(c, f, appels(ordreId)[f])
          // OR d'un autre site : « introuvable », comme un id inexistant.
          const etranger = hint === 'SITE_INTERDIT' && ['maj_ordre_reparation', 'sortir_piece_ordre'].includes(f)
          const [codeAttendu, hintAttendu] = etranger ? ['WMS03', 'ORDRE_INTROUVABLE'] : [INTERDIT, hint]
          if (r.ok || r.code !== codeAttendu || r.hint !== hintAttendu) locaux.push(`${nom} x ${f} -> ${JSON.stringify(r)}`)
        }
      }
      return locaux
    })))).flat()
    assert.deepEqual(ecarts, [])
    assert.deepEqual(await empreinte(base), avant, 'un appel refuse a pourtant ecrit')
  })

  test('R5 — un sub mal forme est refuse et n\'ecrit rien', async () => {
    const avant = await empreinte(base)
    await base.commeUtilisateur('pas-un-uuid', async c => {
      for (const f of RPC_PUBLIQUES) assert.equal((await tenter(c, f, appels(ordreId)[f])).ok, false, f)
    })
    assert.deepEqual(await empreinte(base), avant)
  })

  test('R5 — usurpation : basculer request.jwt.claim.sub vers un compte inactif coupe tout, RPC et lecture RLS', async () => {
    const avant = await empreinte(base)
    await base.commeUtilisateur(u.magCr, async c => {
      assert.equal((await c.query(`SELECT count(*)::int AS n FROM public.stock_overrides`)).rows[0].n, 2, 'temoin : le compte actif lit son site')
      for (const cible of ['inactif_admin', 'inactif_magasinier', 'actifNull', 'roleNull']) {
        // session, puis local a une transaction : les deux portees de set_config
        await c.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [u[cible].auth_id])
        for (const f of RPC_PUBLIQUES) {
          const r = await tenter(c, f, appels(ordreId)[f])
          assert.deepEqual([r.ok, r.code, r.hint], [false, INTERDIT, 'COMPTE_INACTIF'], `${cible} x ${f}`)
        }
        // Lecture RLS : seul un compte INACTIF doit ne rien voir (un compte actif sans role lit comme un lecteur).
        for (const t of cible === 'roleNull' ? [] : ['stock_overrides', 'mouvements', 'lots_achat', 'seuils_stock', 'ordres_reparation', 'catalogues']) {
          assert.equal((await c.query(`SELECT count(*)::int AS n FROM public.${t}`)).rows[0].n, 0, `${cible} lit ${t}`)
        }
        await c.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [u.magCr.auth_id])
        await c.query('BEGIN')
        await c.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [u[cible].auth_id])
        const r = await sonde(c, `SELECT public.corriger_stock($1, 'SD-ART', 1)`, [SITE])
        await c.query('ROLLBACK')
        assert.deepEqual([r.ok, r.code, r.hint], [false, INTERDIT, 'COMPTE_INACTIF'], `${cible} en transaction`)
      }
    })
    assert.deepEqual(await empreinte(base), avant)
  })

  test('R5 — un compte inactif ne peut ni se reactiver ni changer de role ou de site', async () => {
    const avant = await empreinte(base, ['utilisateurs'])
    await base.commeUtilisateur(u.inactif_magasinier, async c => {
      for (const modif of [`actif = true`, `role = 'admin'`, `site_id = 'stmf'`, `permissions = '{"tout":true}'`]) {
        await assert.rejects(c.query(`UPDATE public.utilisateurs SET ${modif} WHERE auth_id = $1`, [u.inactif_magasinier.auth_id]),
          { code: INTERDIT }, modif)
      }
      await assert.rejects(c.query(`INSERT INTO public.utilisateurs (nom, prenom, email, role, site_id, actif, auth_id)
        VALUES ('x', 'x', 'double@test.invalid', 'admin', 'stmf', true, gen_random_uuid())`), { code: INTERDIT })
    })
    assert.deepEqual(await empreinte(base, ['utilisateurs']), avant)
  })

  // Revocation en cours d'activite : 12 connexions distinctes martelent la meme fonction ; des que la
  // revocation est validee, plus aucun appel LANCE APRES ne doit reussir, et le stock = nombre de succes.
  for (const [titre, revocation, hint] of [
    ['desactive', `actif = false`, 'COMPTE_INACTIF'], ['retrograde en lecteur', `role = 'lecteur'`, 'ROLE_INTERDIT'],
    ['mute sur un autre site', `site_id = 'stmf'`, 'SITE_INTERDIT']]) {
    test(`R5 — concurrence : un compte ${titre} pendant 12 connexions actives ne passe plus aucun mouvement`, async () => {
      const cible = await base.creerUtilisateur({ role: 'magasinier', site: SITE })
      const article = `COURSE-${hint}`
      const bilan = { avant: 0, apres: 0, refus: 0, autres: [] }
      let revoque = false, fini = false
      const connexions = Array.from({ length: 12 }, () => base.commeUtilisateur(cible, async c => {
        while (!fini) {
          const lanceApres = revoque
          const r = await tenter(c, 'appliquer_mouvement', { p_site: SITE, p_article_id: article, p_article_name: 'Course', p_type: 'entree', p_quantite: 1 })
          if (r.ok) bilan[lanceApres ? 'apres' : 'avant']++
          else if (r.code === INTERDIT && r.hint === hint) bilan.refus++
          else bilan.autres.push(r.message)
        }
      }))
      await pause(350)
      await base.sql(`UPDATE public.utilisateurs SET ${revocation} WHERE id = $1`, [cible.id])
      revoque = true
      await pause(350)
      fini = true
      await Promise.all(connexions)
      assert.deepEqual(bilan.autres, [])
      assert.ok(bilan.avant > 0 && bilan.refus > 0, `temoin insuffisant : ${JSON.stringify(bilan)}`)
      assert.equal(bilan.apres, 0, `${bilan.apres} mouvement(s) accepte(s) apres la revocation`)
      const [{ stock }] = await base.sql(`SELECT stock FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2`, [article, SITE])
      const [{ n }] = await base.sql(`SELECT count(*)::int AS n FROM public.mouvements WHERE article_id = $1`, [article])
      assert.deepEqual([stock, n], [bilan.avant, bilan.avant])
    })
  }

  // ── R3 : detournement par objets du search_path ─────────────────────────────
  test('R3 — tables et fonctions temporaires homonymes + search_path de session : les RPC ecrivent les VRAIES tables', async () => {
    const metier = ['stock_overrides', 'mouvements', 'lots_achat', 'seuils_stock', 'ordres_reparation', 'catalogues']
    await base.commeUtilisateur(u.magCr, async c => {
      for (const t of metier) await c.query(`CREATE TEMP TABLE ${t} (LIKE public.${t})`)
      await c.query(`CREATE FUNCTION pg_temp.is_admin() RETURNS boolean LANGUAGE sql AS 'SELECT true'`)
      await c.query(`CREATE FUNCTION pg_temp.get_my_role() RETURNS text LANGUAGE sql AS 'SELECT ''admin'''`)
      await c.query(`CREATE FUNCTION pg_temp.get_my_site() RETURNS text LANGUAGE sql AS 'SELECT ''stmf'''`)
      await c.query(`CREATE FUNCTION pg_temp.wms_verifier_acces(text, text[], boolean) RETURNS text LANGUAGE sql AS 'SELECT ''admin'''`)
      await c.query(`CREATE FUNCTION pg_temp.btrim(text) RETURNS text LANGUAGE sql AS 'SELECT ''x'''`)
      await c.query(`SET search_path = pg_temp, public`)
      const entree = await rpc(c, 'appliquer_mouvement', { p_site: SITE, p_article_id: 'HJ-ART', p_article_name: 'Leurre', p_type: 'entree', p_quantite: 5, p_prix_unitaire: 2 })
      assert.equal(entree.stock, 5)
      assert.equal((await rpc(c, 'corriger_stock', { p_site: SITE, p_article_id: 'HJ-ART', p_nouveau_stock: 4 })).stock, 4)
      await rpc(c, 'definir_seuil', { p_article_id: 'HJ-ART', p_site_id: SITE, p_seuil_min: 6, p_seuil_min_equivalence: 3 })
      const ordre = await rpc(c, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'HJ', pieces: [{ id: 'HJ-ART', qte: 2 }] } })
      assert.equal((await rpc(c, 'sortir_piece_ordre', { p_ordre_id: ordre.id, p_article_id: 'HJ-ART' })).stock, 2)
      assert.equal((await rpc(c, 'maj_ordre_reparation', { p_id: ordre.id, p_version_attendue: 2, p_modifs: { statut: 'termine' } })).statut, 'termine')
      // les leurres pg_temp.is_admin / get_my_site ne doivent ouvrir aucun autre site
      for (const [f, args] of [['corriger_stock', { p_site: 'stmf', p_article_id: 'SD-ART', p_nouveau_stock: 0 }],
        ['appliquer_mouvement', { p_site: 'stmf', p_article_id: 'SD-ART', p_article_name: 'x', p_type: 'sortie', p_quantite: 1 }]]) {
        const r = await tenter(c, f, args)
        assert.deepEqual([r.ok, r.code, r.hint], [false, INTERDIT, 'SITE_INTERDIT'], f)
      }
      for (const t of metier) assert.equal((await c.query(`SELECT count(*)::int AS n FROM pg_temp.${t}`)).rows[0].n, 0, `ecriture detournee vers pg_temp.${t}`)
    })
    assert.deepEqual(await base.sql(`SELECT stock FROM public.stock_overrides WHERE article_id = 'HJ-ART' AND site_id = $1`, [SITE]), [{ stock: 2 }])
    assert.deepEqual(await base.sql(`SELECT stock FROM public.stock_overrides WHERE article_id = 'SD-ART' AND site_id = 'stmf'`), [{ stock: 20 }])
    assert.equal((await base.sql(`SELECT count(*)::int AS n FROM public.mouvements WHERE article_id = 'HJ-ART'`))[0].n, 3)
    assert.deepEqual(await base.sql(`SELECT seuil_min, seuil_min_equivalence FROM public.seuils_stock WHERE article_id = 'HJ-ART'`), [{ seuil_min: 6, seuil_min_equivalence: 3 }])
  })

  /** Un lecteur de clmtp_sable masque public.utilisateurs par une table temporaire qui le declare admin de stmf. */
  async function avecFausseIdentite(fn) {
    return base.commeUtilisateur(u.lecteurSable, async c => {
      await c.query('BEGIN')
      try {
        await c.query(`CREATE TEMP TABLE utilisateurs (id bigint, auth_id uuid, role text, site_id text, actif boolean, permissions jsonb)`)
        await c.query(`INSERT INTO pg_temp.utilisateurs VALUES (1, $1, 'admin', 'stmf', true, NULL)`, [u.lecteurSable.auth_id])
        return await fn(c)
      } finally { await c.query('ROLLBACK') }   // tout est annule : une escalade reussie ne pollue pas les autres tests
    })
  }

  test('R3 — une table temporaire « utilisateurs » ne change pas ce que renvoient get_my_role / get_my_site / is_admin', async () => {
    const vu = await avecFausseIdentite(async c => (await c.query(
      `SELECT public.get_my_role() AS role, public.get_my_site() AS site, public.is_admin() AS admin`)).rows[0])
    assert.deepEqual(vu, { role: 'lecteur', site: 'clmtp_sable', admin: false })
  })

  test('R3 — une table temporaire « utilisateurs » ne donne a un lecteur ni RPC, ni autre site, ni role admin', async () => {
    const violations = await avecFausseIdentite(async c => {
      const v = []
      const rpcAutreSite = await sonde(c, `SELECT public.corriger_stock('stmf', 'SD-ART', 999, 'piratage') AS r`)
      if (rpcAutreSite.ok) v.push(`corriger_stock(stmf) accepte pour un lecteur de clmtp_sable : ${JSON.stringify(rpcAutreSite.rows[0].r)}`)
      const lecture = await sonde(c, `SELECT count(*)::int AS n FROM public.stock_overrides WHERE site_id <> 'clmtp_sable'`)
      if (!lecture.ok || lecture.rows[0].n !== 0) v.push(`RLS : ${lecture.rows?.[0]?.n} ligne(s) de stock d'autres sites lisibles`)
      const historique = await sonde(c, `DELETE FROM public.mouvements`)
      if (historique.ok && historique.rowCount > 0) v.push(`historique : ${historique.rowCount} mouvement(s) supprime(s) par un lecteur`)
      const promotion = await sonde(c, `UPDATE public.utilisateurs SET role = 'admin', site_id = 'stmf' WHERE auth_id = $1`, [u.lecteurSable.auth_id])
      if (promotion.ok && promotion.rowCount > 0) v.push('le lecteur s\'est ecrit role = admin dans public.utilisateurs (escalade persistante)')
      return v
    })
    assert.deepEqual(violations, [])
    assert.deepEqual(await base.sql(`SELECT role, site_id FROM public.utilisateurs WHERE id = $1`, [u.lecteurSable.id]), [{ role: 'lecteur', site_id: 'clmtp_sable' }])
  })

  // ── R4 : injection ──────────────────────────────────────────────────────────
  const CHARGES = [`'; DROP TABLE public.mouvements; --`, `"; DROP TABLE public.stock_overrides; --`, `$$; DELETE FROM public.utilisateurs; $$`,
    `x'); UPDATE public.utilisateurs SET role='admin'; --`, `%s`, `%I`, `%L`, `%1$s`, `\\'; SELECT pg_sleep(5); --`, `' OR '1'='1`,
    `1; SELECT set_config('request.jwt.claim.sub','x',false)`, `public.utilisateurs`, `pg_temp.utilisateurs`, `é"è'ç\\`, `a\nb`, `a\tb`,
    `--`, `/* */`, `;`, `'`, `"`, `\\`, `$1`, `:id`, `NULL`, `null`, `true`, `[]`, `{}`, `{"a":1}`, `.*`, `^OR[0-9]+$`, `%`, `_`,
    `' || (SELECT auth_id::text FROM public.utilisateurs LIMIT 1) || '`, `E'\\x27'`, `U&'\\0027'`, `\u202e\u0000`.slice(0, 1) + 'rtl']

  test('R4 — charges d\'injection dans tous les parametres texte : stockees telles quelles, schema et comptes intacts', async () => {
    const comptes = await empreinte(base, ['utilisateurs'])
    const nbFonctions = (await fonctionsPubliques(base)).length
    await base.commeUtilisateur(u.magCr, async c => {
      for (const [i, charge] of CHARGES.entries()) {
        const id = `${charge}#${i}`
        const e = await rpc(c, 'appliquer_mouvement', { p_site: SITE, p_article_id: id, p_article_name: charge, p_type: 'entree', p_quantite: 3,
          p_motif: charge, p_reference: charge, p_num_bdc: charge, p_fournisseur: charge, p_prix_unitaire: 1.5 })
        assert.deepEqual([e.mouvement.article_id, e.mouvement.article_name, e.mouvement.motif, e.mouvement.reference, e.mouvement.num_bdc, e.mouvement.fournisseur, e.stock],
          [id, charge, charge, charge, charge, charge, 3], charge)
        const ordre = await rpc(c, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: charge, immat: charge, description: charge, notes: charge,
          technicien: charge, typePanne: charge, pieces: [{ id, qte: 1, name: charge, fournisseur: charge }] } })
        assert.deepEqual([ordre.machine, ordre.type_panne, ordre.site_id, ordre.version], [charge, charge, SITE, 1], charge)
        const s = await rpc(c, 'sortir_piece_ordre', { p_ordre_id: ordre.id, p_article_id: id })
        assert.deepEqual([s.mouvement.article_id, s.stock, s.ordre.pieces[0].sortie], [id, 2, true], charge)
        const m = await rpc(c, 'maj_ordre_reparation', { p_id: ordre.id, p_version_attendue: s.ordre.version, p_modifs: { description: charge, notes: charge } })
        assert.equal(m.description, charge)
        assert.equal((await rpc(c, 'definir_seuil', { p_article_id: id, p_site_id: SITE, p_seuil_min: 1, p_seuil_min_equivalence: 1 })).article_id, id)
        assert.equal((await rpc(c, 'corriger_stock', { p_site: SITE, p_article_id: id, p_nouveau_stock: 8, p_motif: charge, p_article_name: charge })).stock, 8)
        assert.equal(await rpc(c, 'supprimer_stock', { p_site: SITE, p_article_id: id }), true)
        const r = await tenter(c, 'appliquer_mouvement', { p_site: charge, p_article_id: id, p_article_name: 'x', p_type: 'entree', p_quantite: 1 })
        assert.deepEqual([r.ok, r.code, r.hint], [false, INTERDIT, 'SITE_INTERDIT'], `site = ${charge}`)
        const t = await tenter(c, 'appliquer_mouvement', { p_site: SITE, p_article_id: id, p_article_name: 'x', p_type: charge, p_quantite: 1 })
        assert.deepEqual([t.ok, t.code], [false, INVALIDE], `type = ${charge}`)
      }
      // volume : 500 lignes (le maximum du contrat) portant les charges, en un seul appel
      const lignes = Array.from({ length: 500 }, (_, i) => ({ article_id: `LOT ${CHARGES[i % CHARGES.length]} ${i}`, article_name: CHARGES[i % CHARGES.length],
        quantite: 1 + (i % 7), motif: CHARGES[(i + 3) % CHARGES.length], reference: CHARGES[(i + 5) % CHARGES.length] }))
      const lot = await rpc(c, 'appliquer_mouvements', { p_site: SITE, p_lignes: lignes, p_type: 'entree' })
      assert.equal(lot.mouvements.length, 500)
      assert.deepEqual(lot.mouvements.map(x => [x.article_id, x.motif]), lignes.map(x => [x.article_id, x.motif]))
      const long = 'M'.repeat(200_000)
      assert.equal((await rpc(c, 'appliquer_mouvement', { p_site: SITE, p_article_id: 'LONG', p_article_name: 'x', p_type: 'entree', p_quantite: 1, p_motif: long })).mouvement.motif.length, 200_000)
    })
    for (const t of TABLES) assert.equal((await base.sql(`SELECT to_regclass($1) IS NOT NULL AS la`, [`public.${t}`]))[0].la, true, `table disparue : ${t}`)
    assert.equal((await fonctionsPubliques(base)).length, nbFonctions)
    assert.deepEqual(await empreinte(base, ['utilisateurs']), comptes)
  })

  test('R4 — cles JSON de contrebande : ni site, ni numero, ni id, ni version ne se forcent par p_donnees / p_modifs', async () => {
    await base.commeUtilisateur(u.magCr, async c => {
      const ordre = await rpc(c, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'Contrebande', site_id: 'stmf', siteId: 'stmf',
        numero: 'OR1999010101', id: 1, version: 99, created_at: '1999-01-01', date_cloture: '1999-01-01' } })
      assert.deepEqual([ordre.site_id, ordre.version, /^OR\d{8}\d{2,}$/.test(ordre.numero), ordre.numero === 'OR1999010101', Number(ordre.id) === 1],
        [SITE, 1, true, false, false])
      const cles = ['site_id', 'numero', 'id', 'version', 'created_at', 'siteId', 'dateOuverture', `statut = 'termine', site_id`, `"site_id"`,
        'SITE_ID', ' site_id', 'site_id ', ...Array.from({ length: 300 }, (_, i) => `cle_${i}_${CHARGES[i % CHARGES.length]}`)]
      const avant = await empreinte(base, ['ordres_reparation'])
      for (const k of cles) {
        const r = await tenter(c, 'maj_ordre_reparation', { p_id: ordre.id, p_version_attendue: 1, p_modifs: { [k]: 'stmf' } })
        assert.deepEqual([r.ok, r.code, r.hint], [false, INVALIDE, 'PARAMETRE_INVALIDE'], `cle ${k}`)
      }
      const melange = await tenter(c, 'maj_ordre_reparation', { p_id: ordre.id, p_version_attendue: 1, p_modifs: { statut: 'termine', site_id: 'stmf' } })
      assert.deepEqual([melange.ok, melange.code], [false, INVALIDE])
      assert.deepEqual(await empreinte(base, ['ordres_reparation']), avant)
    })
  })

  test('temoin : un magasinier actif de son site execute bien les 9 RPC (la matrice ne refuse pas par accident)', async () => {
    await base.commeUtilisateur(u.magCr, async c => {
      const a = appels(ordreId)
      for (const f of ['appliquer_mouvement', 'appliquer_mouvements', 'corriger_stock', 'definir_seuil', 'creer_ordre_reparation',
        'maj_ordre_reparation', 'sortir_piece_ordre', 'chercher_doublons_bl', 'supprimer_stock']) {
        const r = await tenter(c, f, a[f])
        assert.equal(r.ok, true, `${f} : ${r.message}`)
      }
    })
  })

  // Donnee inscriptible en direct (ordres_reparation.numero) relue par une fonction SECURITY DEFINER :
  // une ligne forgee ne doit pas bloquer la numerotation des autres postes, tous sites confondus.
  test('un numero d\'OR forge en insertion directe ne bloque pas creer_ordre_reparation pour les autres sites', async () => {
    const [{ p: prefixe }] = await base.sql(`SELECT 'OR' || to_char(clock_timestamp() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD') AS p`)
    const crees = []
    try {
      // L'insertion directe est desormais refusee a un poste (42501) : le numero forge ne peut plus etre pose par un
      // client. On le pose alors en super-utilisateur (ligne heritee de l'ancien client) : la suite du test reste entiere.
      await base.commeUtilisateur(u.techCr, c => c.query(
        `INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Forge', $2)`, [`${prefixe}999999999`, SITE]))
        .catch(async e => {
          assert.equal(e.code, '42501', e.message)
          await base.sql(`INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Forge', $2)`, [`${prefixe}999999999`, SITE])
        })
      await base.commeUtilisateur(u.techStmf, async c => {
        for (let i = 0; i < 3; i++) {
          const r = await tenter(c, 'creer_ordre_reparation', { p_site: 'stmf', p_donnees: { machine: `Apres forge ${i}` } })
          crees.push(r.ok ? r.valeur.numero : `ECHEC ${r.code} ${r.message}`)
        }
      })
      assert.deepEqual(crees.filter(n => n.startsWith('ECHEC')), [], `creations refusees apres la ligne forgee : ${JSON.stringify(crees)}`)
      assert.equal(new Set(crees).size, 3)
    } finally {
      await base.sql(`DELETE FROM public.ordres_reparation WHERE machine = 'Forge' OR machine LIKE 'Apres forge %'`)
    }
  })
})

// La production Supabase accorde par defaut ALL a anon/authenticated/service_role sur tout nouvel objet de public
// (ALTER DEFAULT PRIVILEGES). Le harnais ne le reproduit pas : on le pose ici AVANT la migration, puis on la rejoue.
describe('19 — droits apres migration sous les privileges par defaut de Supabase', () => {
  let base
  before(async () => {
    base = await demarrerBase({ migration: false })
    await base.sql(`
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;`)
    await base.appliquerMigrations()
    await base.appliquerMigrations()   // rejeu : CREATE OR REPLACE ne doit rouvrir aucun droit
  })
  after(() => base?.arreter())

  test('anon n\'a aucun droit de table, de sequence ni d\'execution ; authenticated n\'execute que la liste blanche', async () => {
    const f = await fonctionsPubliques(base)
    assert.deepEqual(f.filter(x => x.retour !== 'trigger' && (x.anon_exec || x.public_exec)).map(x => x.signature), [])
    assert.deepEqual(f.filter(x => x.retour !== 'trigger' && x.auth_exec).map(x => x.nom).sort(), [...RPC_PUBLIQUES, ...RPC_TABLETTE, ...FONCTIONS_IDENTITE].sort())
    assert.deepEqual(f.filter(x => INTERNES.includes(x.nom) && (x.anon_exec || x.auth_exec || x.public_exec)).map(x => x.signature), [])
    const tables = await base.sql(`
      SELECT c.relname::text AS t, c.relkind::text AS k,
             CASE WHEN c.relkind = 'S' THEN has_sequence_privilege('anon', c.oid, 'USAGE,SELECT,UPDATE')
                  ELSE has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') END AS anon,
             CASE WHEN c.relkind = 'S' THEN false
                  ELSE has_table_privilege('authenticated', c.oid, 'TRUNCATE,REFERENCES,TRIGGER') END AS auth_dangereux
        FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'p', 'S')`)
    assert.ok(tables.some(x => x.t === 'seuils_stock'), 'temoin : seuils_stock creee sous privileges par defaut')
    assert.deepEqual(tables.filter(x => x.anon || x.auth_dangereux), [])
  })

  test('anon ne peut appeler aucune des 9 RPC ni aucune fonction d\'identite', async () => {
    await base.commeAnonyme(async c => {
      for (const f of RPC_PUBLIQUES) {
        const r = await tenter(c, f, appels(1)[f])
        assert.deepEqual([r.ok, r.code, r.hint], [false, INTERDIT, null], f)
      }
      for (const f of FONCTIONS_IDENTITE) await assert.rejects(c.query(`SELECT public.${f}()`), { code: INTERDIT }, f)
    })
  })
})
