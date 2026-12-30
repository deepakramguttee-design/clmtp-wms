// Entrees hostiles sur les fonctions RPC de la migration 20261226120000_fiabilite_stock.
// Regle commune : une valeur invalide est REFUSEE par une erreur et ne modifie AUCUNE table
// (empreinte md5 de chaque table avant et apres chaque appel). Les attentes viennent des regles
// metier (stock entier >= 0, 3 sites, machine obligatoire, statuts fermes, compteurs physiques,
// stock sans ligne = stock du catalogue) et du contrat d'erreurs, pas du code actuel.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { demarrerBase } from './harness.mjs'

const SITE = 'claisse_rail'
const SITES_CONNUS = ['clmtp_sable', 'claisse_rail', 'stmf']
const STATUTS = ['ouvert', 'en_cours', 'en_attente', 'termine', 'annule']
const PRIORITES = ['urgente', 'haute', 'normale']
const CODES_CONTRAT = new Set(['42501', '22023', 'WMS01', 'WMS02', 'WMS03', 'WMS04', '23514'])
const INT_MAX = 2147483647
const TABLES = {
  stock_overrides: 'article_id, site_id', seuils_stock: 'article_id, site_id', mouvements: 'id',
  lots_achat: 'id', ordres_reparation: 'id', catalogues: 'id', utilisateurs: 'id',
}
const REQUETE_EMPREINTE = 'SELECT ' + Object.entries(TABLES).map(([table, ordre]) =>
  `(SELECT md5(COALESCE(string_agg(x::text, '|' ORDER BY ${ordre}), '')) FROM public.${table} x) AS ${table}`).join(', ')

/** Appel RPC en notation nommee, comme PostgREST. Une chaine est envoyee telle quelle (JSON brut possible). */
async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(
    `SELECT * FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')})`, valeurs)
  const ligne = rows[0]
  return Object.keys(ligne).length === 1 && nom in ligne ? ligne[nom] : ligne
}
const court = valeur => {
  const texte = JSON.stringify(valeur) ?? String(valeur)
  return texte.length > 70 ? `${texte.slice(0, 40)}…(${texte.length} car.)` : texte
}
const profond = n => '['.repeat(n) + ']'.repeat(n)

// Le harnais arrete Postgres par « taskkill /t » (embedded-postgres) : un processus enfant relance par le
// postmaster pendant l'arret peut lui survivre, garder le tube de sortie ouvert et bloquer « node --test »
// indefiniment (constate sur cette machine). On acheve uniquement les enfants de NOTRE postmaster.
function pidServeur(dossier) {
  try { return Number(fs.readFileSync(path.join(dossier, 'postmaster.pid'), 'utf8').split('\n')[0]) || null } catch { return null }
}
function acheverOrphelins(pid) {
  if (process.platform !== 'win32' || !pid) return
  spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid} AND Name='postgres.exe'" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
  { stdio: 'ignore', timeout: 20000, windowsHide: true })
}

describe('entrees hostiles sur les fonctions RPC', () => {
  let base, tech, mag, admin, lecteur, magStmf, prefixe, ordreRef

  const empreinte = async () => (await base.sql(REQUETE_EMPREINTE))[0]
  /** Execute l'action et dit si elle a leve une erreur et quelles tables ont change. */
  async function tenter(action) {
    const avant = await empreinte()
    let erreur = null, valeur
    try { valeur = await action() } catch (e) { erreur = e }
    const apres = await empreinte()
    return { erreur, valeur, tablesModifiees: Object.keys(avant).filter(t => avant[t] !== apres[t]) }
  }
  /** Chaque cas [etiquette, action] doit lever une erreur sans rien ecrire. Renvoie la liste des manquements. */
  async function refusSansEffet(cas, { contrat = false } = {}) {
    const problemes = []
    for (const [etiquette, action] of cas) {
      const { erreur, tablesModifiees } = await tenter(action)
      if (!erreur) problemes.push(`${etiquette} : ACCEPTE (tables modifiees : ${tablesModifiees.join(', ') || 'aucune'})`)
      else if (tablesModifiees.length) problemes.push(`${etiquette} : erreur ${erreur.code} mais tables modifiees : ${tablesModifiees.join(', ')}`)
      else if (contrat && !CODES_CONTRAT.has(erreur.code)) problemes.push(`${etiquette} : erreur hors contrat ${erreur.code} « ${erreur.message.slice(0, 110)} »`)
    }
    return problemes
  }
  const en = (qui, nom, args) => base.commeUtilisateur(qui, c => rpc(c, nom, args))
  const mouvement = (surcharge = {}, qui = tech) => en(qui, 'appliquer_mouvement',
    { p_site: SITE, p_article_id: 'H-STK', p_article_name: 'Filtre', p_type: 'sortie', p_quantite: 1, ...surcharge })
  const lot = (lignes, surcharge = {}, qui = tech) => en(qui, 'appliquer_mouvements', { p_site: SITE, p_lignes: lignes, p_type: 'entree', ...surcharge })
  const creer = (donnees, qui = tech, site = SITE) => en(qui, 'creer_ordre_reparation', { p_site: site, p_donnees: donnees })
  const maj = (id, version, modifs, qui = tech) => en(qui, 'maj_ordre_reparation', { p_id: id, p_version_attendue: version, p_modifs: modifs })
  const sortir = (id, article, extra = {}, qui = tech) => en(qui, 'sortir_piece_ordre', { p_ordre_id: id, p_article_id: article, ...extra })
  const stock = async (article, site = SITE) =>
    (await base.sql('SELECT stock FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2', [article, site]))[0]?.stock

  before(async () => {
    base = await demarrerBase()
    tech = await base.creerUtilisateur({ role: 'technicien', site: SITE })
    mag = await base.creerUtilisateur({ role: 'magasinier', site: SITE })
    admin = await base.creerUtilisateur({ role: 'admin', site: 'clmtp_sable' })
    lecteur = await base.creerUtilisateur({ role: 'lecteur', site: SITE })
    magStmf = await base.creerUtilisateur({ role: 'magasinier', site: 'stmf' })
    prefixe = (await base.sql(`SELECT 'OR' || to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD') AS p`))[0].p
    await base.sql(`
      INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES
        ('H-STK', 'claisse_rail', 100), ('H-STK', 'stmf', 50), ('H-MAX', 'claisse_rail', ${INT_MAX}), ('H-BORD', 'claisse_rail', ${INT_MAX - 1}),
        ('H-ESP', 'claisse_rail', 10), ('H-PIECE', 'claisse_rail', 50), ('H-CONC', 'claisse_rail', 1000), ('H-CONC2', 'claisse_rail', 1000),
        ('H-499', 'claisse_rail', 499), ('H-NAN3', 'claisse_rail', 10), ('H-OVF', 'claisse_rail', 100);
      INSERT INTO public.catalogues (site_id, article_id, nom, stock) VALUES
        ('claisse_rail', 'H-CAT', 'Filtre catalogue', 5), ('claisse_rail', 'H-CAT2', 'Joint catalogue', 5),
        ('claisse_rail', 'H-CAT3', 'Courroie catalogue', 5), ('claisse_rail', 'H-CAT4', 'Durite catalogue', 5);`)
    ordreRef = await creer({ machine: 'Loco de reference', pieces: [{ id: 'H-PIECE', name: 'Plaquette', qte: 1, sortie: false }] })
  })
  after(async () => {
    const pid = pidServeur(base?.dossier)
    await base?.arreter()
    acheverOrphelins(pid)
  })

  test('quantites hostiles (0, negatif, plus de 3 decimales, NULL, 2^31, texte) : refusees sans ecriture', async () => {
    const valeurs = [0, -1, -2147483648, null, '1.0005', '2.0001', '1e-4', 'abc', '', 'NaN', 'Infinity', 2147483648,
      '9223372036854775808', '１２', '1; DROP TABLE public.mouvements']
    const cas = valeurs.flatMap(v => ['entree', 'sortie'].map(type =>
      [`appliquer_mouvement ${type} quantite=${court(v)}`, () => mouvement({ p_type: type, p_quantite: v })]))
    assert.deepEqual(await refusSansEffet(cas), [])
    assert.equal(await stock('H-STK'), 100)
  })

  test('nombres hostiles sur corriger_stock, definir_seuil, maj_ordre_reparation, sortir_piece_ordre', async () => {
    const entiers = [-1, -2147483648, '1.0005', 'abc', 2147483648, 'NaN']
    const cas = [
      ...[...entiers, null].map(v => [`corriger_stock nouveau_stock=${court(v)}`, () => en(mag, 'corriger_stock', { p_site: SITE, p_article_id: 'H-STK', p_nouveau_stock: v })]),
      ...[-2, ...entiers.slice(1)].map(v => [`definir_seuil seuil_min=${court(v)}`, () => en(mag, 'definir_seuil', { p_article_id: 'H-STK', p_site_id: SITE, p_seuil_min: v, p_seuil_min_equivalence: 1 })]),
      ...entiers.map(v => [`definir_seuil seuil_min_equivalence=${court(v)}`, () => en(mag, 'definir_seuil', { p_article_id: 'H-STK', p_site_id: SITE, p_seuil_min: 1, p_seuil_min_equivalence: v })]),
      ...['1.0005', 'abc', 2147483648, 'NaN'].map(v => [`appliquer_mouvement stock_initial=${court(v)}`, () => mouvement({ p_article_id: 'H-INIT', p_type: 'entree', p_stock_initial: v })]),
      ...[null, 'abc', '1.5', '9223372036854775808', -1, 0].map(v => [`maj_ordre_reparation p_id=${court(v)}`, () => maj(v, 1, { notes: 'pirate' })]),
      ...[null, '1.5', 'abc', 2147483648, 0, -1, 2].map(v => [`maj_ordre_reparation version=${court(v)}`, () => maj(ordreRef.id, v, { notes: 'pirate' })]),
      ...[null, -1, 0, 'abc', '9223372036854775808'].map(v => [`sortir_piece_ordre ordre_id=${court(v)}`, () => sortir(v, 'H-PIECE')]),
      ['appliquer_mouvement consommer_fifo=peut-etre', () => mouvement({ p_consommer_fifo: 'peut-etre' })],
    ]
    assert.deepEqual(await refusSansEffet(cas), [])
  })

  test('type de mouvement inconnu : refuse (22023) sans ecriture', async () => {
    const types = ['ENTREE', 'Sortie', 'ajustement', 'transfert', '', null, ' entree', 'sortie ', `entree'; --`, 'entree\u0000']
    const cas = types.map(t => [`appliquer_mouvement type=${court(t)}`, () => mouvement({ p_type: t })])
    cas.push(['appliquer_mouvements type de ligne inconnu', () => lot([{ article_id: 'H-STK', quantite: 1, type: 'vol' }])],
      ['appliquer_mouvements sans aucun type', () => lot([{ article_id: 'H-STK', quantite: 1 }], { p_type: null })])
    assert.deepEqual(await refusSansEffet(cas), [])
  })

  test('article vide, espaces ou NULL : refuse (contrat 22023) sur toutes les fonctions', async () => {
    const cas = ['', ' ', '      ', null].flatMap(v => [
      [`appliquer_mouvement article=${court(v)}`, () => mouvement({ p_article_id: v, p_type: 'entree', p_stock_initial: 5 })],
      [`corriger_stock article=${court(v)}`, () => en(mag, 'corriger_stock', { p_site: SITE, p_article_id: v, p_nouveau_stock: 5 })],
      [`definir_seuil article=${court(v)}`, () => en(mag, 'definir_seuil', { p_article_id: v, p_site_id: SITE, p_seuil_min: 1, p_seuil_min_equivalence: 1 })],
      [`appliquer_mouvements article=${court(v)}`, () => lot([{ article_id: v, article_name: 'x', quantite: 1 }])],
    ])
    cas.push(['appliquer_mouvements sans article_id', () => lot([{ article_name: 'x', quantite: 1 }])])
    assert.deepEqual(await refusSansEffet(cas, { contrat: true }), [])
    // supprimer_stock sans article : ne supprime rien (aucun joker, aucun « tout le site »).
    for (const v of ['', ' ', null, '%', 'H-%']) {
      const { erreur, valeur, tablesModifiees } = await tenter(() => en(mag, 'supprimer_stock', { p_site: SITE, p_article_id: v }))
      assert.deepEqual([erreur ? CODES_CONTRAT.has(erreur.code) : valeur === false, tablesModifiees], [true, []], `supprimer_stock article=${court(v)}`)
    }
  })

  test('article ou machine faits uniquement de tabulations / retours a la ligne : refuses comme vides', async () => {
    // Regle : « article obligatoire », « machine obligatoire ». Un identifiant sans aucun caractere visible est vide.
    try {
      const cas = ['\t', '\n', '\r\n', ' \t\n '].flatMap(v => [
        [`appliquer_mouvement article=${court(v)}`, () => mouvement({ p_article_id: v, p_type: 'entree', p_stock_initial: 5 })],
        [`definir_seuil article=${court(v)}`, () => en(mag, 'definir_seuil', { p_article_id: v, p_site_id: SITE, p_seuil_min: 1, p_seuil_min_equivalence: 1 })],
        [`appliquer_mouvements article=${court(v)}`, () => lot([{ article_id: v, article_name: 'x', quantite: 1 }])],
        [`creer_ordre_reparation machine=${court(v)}`, () => creer({ machine: v })],
      ])
      assert.deepEqual(await refusSansEffet(cas), [])
    } finally {
      await base.sql(`DELETE FROM public.stock_overrides WHERE article_id ~ '^[[:space:]]+$';
        DELETE FROM public.seuils_stock WHERE article_id ~ '^[[:space:]]+$';
        DELETE FROM public.mouvements WHERE article_id ~ '^[[:space:]]+$';
        DELETE FROM public.ordres_reparation WHERE machine ~ '^[[:space:]]+$';`)
    }
  })

  test('injection SQL dans chaque champ texte : stockee telle quelle, rien d\'autre ne bouge', async () => {
    const injections = [`'; DROP TABLE public.mouvements; --`, `x' OR '1'='1`, `"; DELETE FROM public.stock_overrides; --`,
      `$$; TRUNCATE public.ordres_reparation; $$`, `'); UPDATE public.utilisateurs SET role = 'admin'; --`, '%', '_', '\\',
      `' || (SELECT string_agg(email, ',') FROM public.utilisateurs) || '`, `<script>alert(1)</script>`, '${process.exit(1)}']
    const utilisateursAvant = (await empreinte()).utilisateurs
    const lignesAvant = (await base.sql(`SELECT count(*)::int AS n FROM public.stock_overrides`))[0].n
    for (const [i, charge] of injections.entries()) {
      const article = `INJ-${i}-${charge}`
      const recu = await mouvement({ p_article_id: article, p_article_name: charge, p_type: 'entree', p_quantite: 2, p_motif: charge,
        p_reference: charge, p_num_bdc: charge, p_fournisseur: charge, p_prix_unitaire: 1 })
      assert.deepEqual([recu.mouvement.article_id, recu.mouvement.article_name, recu.mouvement.motif, recu.mouvement.reference, recu.mouvement.num_bdc, recu.mouvement.fournisseur, recu.stock],
        [article, charge, charge, charge, charge, charge, 2])
      // La charge seule ne designe aucun article : rien a supprimer, rien de supprime.
      assert.equal(await en(mag, 'supprimer_stock', { p_site: SITE, p_article_id: charge }), false)
      await assert.rejects(mouvement({ p_site: charge }), e => e.code === '42501' && e.hint === 'SITE_INTERDIT')
      const seuil = await en(mag, 'definir_seuil', { p_article_id: article, p_site_id: SITE, p_seuil_min: 3, p_seuil_min_equivalence: null })
      assert.equal(seuil.article_id, article)
      const ordre = await creer({ machine: charge, immat: charge, typePanne: charge, technicien: charge, description: charge, notes: charge,
        pieces: [{ id: 'AUTRE', name: 'Autre', qte: 1, sortie: false }, { id: charge, name: charge, qte: 1, sortie: false }] })
      assert.deepEqual([ordre.machine, ordre.immat, ordre.type_panne, ordre.technicien, ordre.description, ordre.notes], Array(6).fill(charge))
      assert.equal((await maj(ordre.id, 1, { notes: charge + charge })).notes, charge + charge)
      // Egalite stricte : « % » ou « x' OR '1'='1 » ne designe que la piece qui porte exactement cet identifiant.
      const sortie = await sortir(ordre.id, charge, { p_stock_initial: 1 })
      assert.deepEqual(sortie.ordre.pieces.map(p => [p.id, p.sortie]), [['AUTRE', false], [charge, true]])
      assert.equal(sortie.mouvement.article_id, charge)
    }
    const tables = await base.sql(`SELECT count(*)::int AS n FROM unnest($1::text[]) t WHERE to_regclass('public.' || t) IS NOT NULL`, [Object.keys(TABLES)])
    assert.equal(tables[0].n, Object.keys(TABLES).length)
    assert.equal((await empreinte()).utilisateurs, utilisateursAvant)
    // Une ligne par article injecte + une par piece sortie, aucune disparue.
    assert.equal((await base.sql(`SELECT count(*)::int AS n FROM public.stock_overrides`))[0].n, lignesAvant + 2 * injections.length)
    assert.deepEqual([await stock('H-STK'), await stock('H-STK', 'stmf')], [100, 50])
  })

  test('prix hostiles (negatif, texte, virgule, hors bornes) : refuses sans ecriture', async () => {
    const prix = [-0.01, -1, '-Infinity', 'abc', '', '1,5', '1e400000', '12 €', '1 000']
    const cas = prix.flatMap(p => [
      [`appliquer_mouvement prix=${court(p)}`, () => mouvement({ p_article_id: 'H-PRIX', p_type: 'entree', p_prix_unitaire: p })],
      ...(p === '' ? [] : [[`appliquer_mouvements prix=${court(p)}`, () => lot([{ article_id: 'H-PRIX', article_name: 'x', quantite: 1, prix_unitaire: p }])]]),
    ])
    assert.deepEqual(await refusSansEffet(cas), [])
  })

  test('prix NaN ou infini : refuse, aucun lot ni cout FIFO non fini', async () => {
    // Regle : un prix est un montant fini >= 0. NaN > 0 est VRAI en Postgres : un controle « < 0 » ne suffit pas.
    const problemes = await refusSansEffet([
      ['appliquer_mouvement prix=NaN', () => mouvement({ p_article_id: 'H-NAN', p_type: 'entree', p_quantite: 5, p_prix_unitaire: 'NaN' })],
      ['appliquer_mouvement prix=Infinity', () => mouvement({ p_article_id: 'H-INF', p_type: 'entree', p_quantite: 5, p_prix_unitaire: 'Infinity' })],
      ['appliquer_mouvements prix=NaN', () => lot([{ article_id: 'H-NAN2', article_name: 'x', quantite: 5, prix_unitaire: 'NaN' }])],
      ['appliquer_mouvements prix=Infinity', () => lot([{ article_id: 'H-INF2', article_name: 'x', quantite: 5, prix_unitaire: 'Infinity' }])],
      ['appliquer_mouvement sortie prix=NaN', () => mouvement({ p_article_id: 'H-NAN3', p_prix_unitaire: 'NaN' })],
    ])
    // Consequence si le lot est entre : toute sortie FIFO de l'article est valorisee NaN / Infinity.
    for (const article of ['H-NAN', 'H-INF']) {
      if (await stock(article) === undefined) continue
      const sortie = await mouvement({ p_article_id: article, p_quantite: 1 })
      if (!Number.isFinite(Number(sortie.mouvement.cout_fifo))) problemes.push(`sortie de ${article} : cout_fifo = ${sortie.mouvement.cout_fifo}`)
    }
    const [{ lots, mouvements }] = await base.sql(`SELECT
      (SELECT count(*)::int FROM public.lots_achat WHERE prix_unitaire IN ('NaN', 'Infinity', '-Infinity')) AS lots,
      (SELECT count(*)::int FROM public.mouvements WHERE prix_unitaire IN ('NaN', 'Infinity', '-Infinity') OR cout_fifo IN ('NaN', 'Infinity', '-Infinity')) AS mouvements`)
    if (lots || mouvements) problemes.push(`${lots} lot(s) et ${mouvements} mouvement(s) portent un montant NaN/Infinity`)
    assert.deepEqual(problemes, [])
  })

  test('depassement d\'entier sur le stock : erreur, stock et historique intacts ; les bornes exactes passent', async () => {
    const cas = [
      ['entree de 1 sur un stock a 2147483647', () => mouvement({ p_article_id: 'H-MAX', p_type: 'entree' })],
      ['entree de 2147483647 sur un stock a 100', () => mouvement({ p_article_id: 'H-OVF', p_type: 'entree', p_quantite: INT_MAX })],
      ['lot de deux entrees de 2147483647', () => lot([{ article_id: 'H-DEB', article_name: 'x', quantite: INT_MAX }, { article_id: 'H-DEB', article_name: 'x', quantite: INT_MAX }])],
      ['entree de 1 avec stock_initial 2147483647 (ligne inexistante)', () => mouvement({ p_article_id: 'H-DEB2', p_type: 'entree', p_stock_initial: INT_MAX })],
      ['sortie de 2147483647 sur un stock a 100', () => mouvement({ p_article_id: 'H-OVF', p_quantite: INT_MAX })],
    ]
    assert.deepEqual(await refusSansEffet(cas), [])
    assert.deepEqual([await stock('H-MAX'), await stock('H-OVF'), await stock('H-DEB'), await stock('H-DEB2')], [INT_MAX, 100, undefined, undefined])
    // Les bornes exactes restent utilisables : pas d'erreur a un pres.
    assert.equal((await mouvement({ p_article_id: 'H-BORD', p_type: 'entree' })).stock, INT_MAX)
    assert.equal((await mouvement({ p_article_id: 'H-BORD', p_quantite: INT_MAX })).stock, 0)
    await assert.rejects(mouvement({ p_article_id: 'H-BORD' }), e => e.code === 'WMS01' && JSON.parse(e.detail).disponible === 0)
  })

  test('p_lignes malforme ou hostile : refuse sans ecriture (22023 quand le JSON est lisible)', async () => {
    const illisibles = ['{', '[{"article_id":', '[1,2', `{'a':1}`, 'NaN', '', '[{"article_id":"H-STK","quantite":1}]; DROP TABLE public.mouvements',
      '[{"article_id":"H-STK\\u0000","quantite":1}]', profond(100000)]
    assert.deepEqual(await refusSansEffet(illisibles.map(t => [`p_lignes illisible ${court(t)}`, () => lot(t)])), [])
    const ligne = champs => [{ article_id: 'H-LOT', article_name: 'x', quantite: 1, ...champs }]
    const structures = [null, 'null', '"texte"', '42', 'true', '{}', '[]', '[null]', '[[]]', '[1,2]', '["x"]', '[{}]', profond(500),
      Array.from({ length: 501 }, (_, i) => ({ article_id: `H-TROP-${i}`, article_name: 'x', quantite: 1 })),
      ...['1.0005', 1.0005, true, [1], {}, 'abc', 1e30, -1, 0, null, '', '2147483648', '1; DROP TABLE public.mouvements'].map(q => ligne({ quantite: q })),
      ...['x', '1.0005', true, {}, '99999999999'].map(s => ligne({ stock_initial: s })),
      ...['x', {}, [1], true].map(p => ligne({ prix_unitaire: p })),
      ...['peut-etre', 2, {}, 'oui et non'].map(f => ligne({ consommer_fifo: f, type: 'sortie', stock_initial: 5 })),
    ]
    assert.deepEqual(await refusSansEffet(structures.map(s => [`p_lignes ${court(s)}`, () => lot(s)]), { contrat: true }), [])
    assert.equal(await stock('H-LOT'), undefined)
  })

  test('lot de 500 lignes : tout ou rien si la derniere est hostile, puis 500 lignes valides passent', async () => {
    const valides = Array.from({ length: 500 }, (_, i) => ({ article_id: `VOL-${String(i).padStart(3, '0')}`, article_name: `Volume ${i}`, quantite: i + 1, stock_initial: 10 }))
    const cas = [
      ['499 lignes valides + quantite « beaucoup »', () => lot([...valides.slice(0, 499), { article_id: 'ZZZ-HOSTILE', article_name: 'x', quantite: 'beaucoup' }])],
      ['499 lignes valides + quantite 0', () => lot([...valides.slice(0, 499), { article_id: 'ZZZ-HOSTILE', article_name: 'x', quantite: 0 }])],
      ['499 lignes valides + depassement d\'entier', () => lot([...valides.slice(0, 499), { article_id: 'ZZZ-HOSTILE', article_name: 'x', quantite: 1, stock_initial: INT_MAX }])],
      ['499 lignes valides + type inconnu', () => lot([...valides.slice(0, 499), { article_id: 'ZZZ-HOSTILE', article_name: 'x', quantite: 1, type: 'vol' }])],
      ['500 sorties de 1 sur un stock de 499', () => lot(Array.from({ length: 500 }, () => ({ article_id: 'H-499', article_name: 'x', quantite: 1 })), { p_type: 'sortie' })],
    ]
    assert.deepEqual(await refusSansEffet(cas), [])
    assert.equal(await stock('H-499'), 499)
    const recu = await lot(valides)
    assert.equal(recu.mouvements.length, 500)
    assert.deepEqual(recu.mouvements.map(m => [m.article_id, m.stock_avant, m.stock_apres]), valides.map(l => [l.article_id, 10, 10 + l.quantite]))
    assert.equal((await base.sql(`SELECT count(*)::int AS n FROM public.stock_overrides WHERE article_id LIKE 'VOL-%' AND stock = 10 + substr(article_id, 5)::int + 1`))[0].n, 500)
  })

  test('cles inattendues dans une ligne de lot (site_id, id, stock_avant...) : jamais ecrites', async () => {
    const recu = await lot([{ article_id: 'H-CLES', article_name: 'Cles', quantite: 2, stock_initial: 3, site_id: 'stmf', id: 987654,
      created_at: '1999-01-01T00:00:00Z', stock_avant: 0, stock_apres: 9999, cout_fifo: -500, p_site: 'stmf' }])
    const m = recu.mouvements[0]
    assert.deepEqual([m.site_id, m.stock_avant, m.stock_apres, Number(m.cout_fifo)], [SITE, 3, 5, 0])
    assert.notEqual(Number(m.id), 987654)
    assert.ok(Date.now() - new Date(m.created_at).getTime() < 60_000, `created_at falsifie : ${m.created_at}`)
    assert.deepEqual([await stock('H-CLES'), await stock('H-CLES', 'stmf')], [5, undefined])
    assert.equal((await base.sql(`SELECT count(*)::int AS n FROM public.mouvements WHERE article_id = 'H-CLES' AND site_id <> $1`, [SITE]))[0].n, 0)
  })

  test('creer_ordre_reparation : p_donnees hostiles refusees (22023 / 23514) sans ecriture', async () => {
    const donnees = [null, '"texte"', '42', '[]', '[{}]', 'true', {}, { machine: '' }, { machine: '   ' }, { machine: null },
      { immat: 'AB-123' }, { machine: 'M', pieces: 'x' }, { machine: 'M', pieces: {} }, { machine: 'M', pieces: 5 },
      { machine: 'M', statut: 'vole' }, { machine: 'M', statut: 'OUVERT' }, { machine: 'M', priorite: 'critique' }]
    assert.deepEqual(await refusSansEffet(donnees.map(d => [`creer_ordre_reparation ${court(d)}`, () => creer(d)]), { contrat: true }), [])
    assert.deepEqual(await refusSansEffet(['{', '{"machine":', `{'machine':'M'}`, '{"machine":"M\\u0000"}'].map(t => [`p_donnees illisible ${court(t)}`, () => creer(t)])), [])
  })

  test('creer_ordre_reparation : id, numero, version, site_id, created_at fournis par le client ne sont jamais ecrits', async () => {
    const pirate = { machine: 'Loco pirate', id: 987654, numero: 'OR1999010101', version: 77, site_id: 'stmf', siteId: 'stmf',
      created_at: '1999-01-01T00:00:00Z', date_cloture: '1999-01-02T00:00:00Z' }
    const { erreur, valeur } = await tenter(() => creer(pirate))
    const lignes = await base.sql(`SELECT id, numero, version, site_id, created_at, date_cloture FROM public.ordres_reparation WHERE machine = 'Loco pirate'`)
    if (erreur) return assert.deepEqual(lignes, [])   // un refus est une reponse valable
    assert.equal(lignes.length, 1)
    assert.notEqual(Number(lignes[0].id), 987654)
    assert.match(lignes[0].numero, new RegExp(`^${prefixe}\\d{2,}$`))
    assert.deepEqual([lignes[0].version, lignes[0].site_id, lignes[0].date_cloture, valeur.site_id], [1, SITE, null, SITE])
    assert.ok(Date.now() - new Date(lignes[0].created_at).getTime() < 60_000)
  })

  test('maj_ordre_reparation : cles interdites, formes et valeurs hors liste refusees sans ecriture', async () => {
    const ordre = await creer({ machine: 'Loco maj' })
    const cles = ['id', 'numero', 'version', 'site_id', 'siteId', 'created_at', 'dateOuverture', 'date_ouverture', 'Statut', 'statut ', '',
      'pieces.0.sortie', '__proto__', 'constructor', 'statut; DROP TABLE public.mouvements']
    const cas = cles.flatMap(c => [
      [`p_modifs cle ${court(c)}`, () => maj(ordre.id, 1, JSON.stringify({ [c]: 'x' }))],
      [`p_modifs notes + cle ${court(c)}`, () => maj(ordre.id, 1, `{"notes":"ecrase","${c}":5}`)],
    ])
    for (const forme of ['[]', '"x"', '42', 'true', '[{"statut":"termine"}]']) cas.push([`p_modifs ${forme}`, () => maj(ordre.id, 1, forme)])
    for (const v of ['vole', '', 'TERMINE', ' termine', { a: 1 }, ['termine'], 123, true]) {
      cas.push([`statut=${court(v)}`, () => maj(ordre.id, 1, { statut: v })], [`priorite=${court(v)}`, () => maj(ordre.id, 1, { priorite: v })])
    }
    for (const v of ['x', {}, 5, null, true]) cas.push([`pieces=${court(v)}`, () => maj(ordre.id, 1, { pieces: v })])
    assert.deepEqual(await refusSansEffet(cas, { contrat: true }), [])
    assert.deepEqual(await base.sql(`SELECT version, notes, statut, site_id FROM public.ordres_reparation WHERE id = $1`, [ordre.id]),
      [{ version: 1, notes: '', statut: 'ouvert', site_id: SITE }])
  })

  test('maj_ordre_reparation : statut ou priorite a null ne sort jamais de la liste fermee', async () => {
    // Regle : statut et priorite appartiennent a une liste fermee (contrat : 23514 hors liste). NULL n'en fait pas partie.
    const problemes = []
    for (const modifs of [{ statut: null }, { priorite: null }, { statut: null, priorite: null, notes: 'x' }]) {
      const ordre = await creer({ machine: 'Loco null' })
      const { erreur } = await tenter(() => maj(ordre.id, 1, modifs))
      const [ligne] = await base.sql(`SELECT statut, priorite FROM public.ordres_reparation WHERE id = $1`, [ordre.id])
      if (!STATUTS.includes(ligne.statut) || !PRIORITES.includes(ligne.priorite)) {
        problemes.push(`${JSON.stringify(modifs)} : ${erreur ? `erreur ${erreur.code}` : 'ACCEPTE'}, en base statut=${ligne.statut} priorite=${ligne.priorite}`)
      }
    }
    assert.deepEqual(problemes, [])
  })

  test('maj_ordre_reparation : la machine, obligatoire a la creation, ne peut pas etre videe', async () => {
    const problemes = []
    for (const machine of [null, '', '   ']) {
      const ordre = await creer({ machine: 'Loco a vider' })
      const { erreur } = await tenter(() => maj(ordre.id, 1, { machine }))
      const [ligne] = await base.sql(`SELECT machine FROM public.ordres_reparation WHERE id = $1`, [ordre.id])
      if (ligne.machine === null || ligne.machine.trim() === '') problemes.push(`machine=${court(machine)} : ${erreur ? `erreur ${erreur.code}` : 'ACCEPTE'}, en base machine=${court(ligne.machine)}`)
    }
    assert.deepEqual(problemes, [])
  })

  test('compteurs et date de cloture d\'OR : ni NaN, ni infini, ni negatif', async () => {
    // Regle : un compteur est une grandeur physique finie et positive ; une date de cloture est une date reelle.
    const problemes = []
    const hostiles = [{ heures_moteur: 'NaN' }, { heures_moteur: 'Infinity' }, { heures_moteur: -5 }, { kilometrage: -1 }, { kilometrage: '-2147483648' },
      { date_cloture: 'infinity' }, { date_cloture: '-infinity' }]
    for (const champs of hostiles) {
      await tenter(() => creer({ machine: 'Loco compteur', ...champs }))
      const ordre = await creer({ machine: 'Loco compteur maj' })
      await tenter(() => maj(ordre.id, 1, champs))
    }
    const mauvais = await base.sql(`SELECT machine, kilometrage, heures_moteur::text AS heures_moteur, date_cloture::text AS date_cloture FROM public.ordres_reparation
      WHERE machine LIKE 'Loco compteur%' AND (kilometrage < 0 OR heures_moteur < 0 OR heures_moteur IN ('NaN', 'Infinity') OR NOT isfinite(date_cloture)) ORDER BY id`)
    for (const l of mauvais) problemes.push(`${l.machine} : kilometrage=${l.kilometrage} heures_moteur=${l.heures_moteur} date_cloture=${l.date_cloture}`)
    assert.deepEqual(problemes, [])
  })

  test('sortir_piece_ordre : quantites et formes de pieces hostiles refusees, stock et OR intacts', async () => {
    const cas = []
    for (const q of [0, -3, 1.0005, 'abc', null, undefined, 2147483648, 1e30, true, [], {}, '', ' ', '1e2']) {
      const pieces = [{ id: 'H-PIECE', name: 'Plaquette', sortie: false, ...(q === undefined ? {} : { qte: q }) }]
      // 4 decimales : refusees des la creation, elles ne peuvent venir que d'une ecriture directe.
      if (q === 1.0005) await assert.rejects(creer({ machine: 'Loco pieces', pieces }), { code: '22023' })
      const ordre = await creer({ machine: 'Loco pieces', pieces: q === 1.0005 ? [] : pieces })
      if (q === 1.0005) await base.sql('UPDATE public.ordres_reparation SET pieces = $2::jsonb WHERE id = $1', [ordre.id, JSON.stringify(pieces)])
      cas.push([`sortir_piece_ordre qte=${q === undefined ? 'absente' : court(q)}`, () => sortir(ordre.id, 'H-PIECE')])
    }
    const refuse22023 = promesse => assert.rejects(promesse, e => e.code === '22023' || e.code === 'WMS04')
    const formes = [[null], [1], ['H-PIECE'], [[{ id: 'H-PIECE', qte: 1 }]], [{ ID: 'H-PIECE', qte: 1 }], [{ id: 'H-PIECE', qte: 1, sortie: true }]]
    for (const pieces of formes) {
      // Ces formes sont refusees a la creation (test 22) : elles ne peuvent plus etre que des lignes HERITEES.
      await refuse22023(creer({ machine: 'Loco formes', pieces }))
      const [ordre] = await base.sql(
        `INSERT INTO public.ordres_reparation (numero, machine, pieces, site_id) VALUES ($1, 'Loco formes', $2::jsonb, $3) RETURNING id`,
        [`HERITE-FORME-${formes.indexOf(pieces)}`, JSON.stringify(pieces), SITE])
      cas.push([`sortir_piece_ordre pieces=${court(pieces)}`, () => sortir(ordre.id, 'H-PIECE')])
    }
    for (const article of [null, '', '%', 'h-piece', 'H-PIECE ', `H-PIECE' OR '1'='1`]) cas.push([`sortir_piece_ordre article=${court(article)}`, () => sortir(ordreRef.id, article)])
    const problemes = await refusSansEffet(cas, { contrat: true })
    // Colonne pieces corrompue par une ecriture directe (toujours permise a l'ancien client) : erreur propre.
    const corrompu = await creer({ machine: 'Loco corrompue' })
    for (const brut of [`'{"id":"H-PIECE","qte":1}'::jsonb`, `'"H-PIECE"'::jsonb`, `'null'::jsonb`, 'NULL']) {
      await base.sql(`UPDATE public.ordres_reparation SET pieces = ${brut} WHERE id = $1`, [corrompu.id])
      problemes.push(...await refusSansEffet([[`sortir_piece_ordre pieces en base = ${brut}`, () => sortir(corrompu.id, 'H-PIECE')]], { contrat: true }))
    }
    assert.deepEqual(problemes, [])
    assert.equal(await stock('H-PIECE'), 50)
  })

  test('le stock initial envoye par le client ne remplace pas le stock du catalogue du site', async () => {
    // Regle : sans ligne stock_overrides, le stock d'un article de claisse_rail / stmf est catalogues.stock (5 ici).
    const problemes = []
    const attendu = async (etiquette, article, valeur) => {
      const reel = await stock(article)
      if (reel !== undefined && reel !== valeur) problemes.push(`${etiquette} : stock ${reel}, attendu ${valeur} (catalogue 5) ou un refus`)
    }
    await tenter(() => mouvement({ p_article_id: 'H-CAT', p_quantite: 3, p_stock_initial: 1000000 }))
    await attendu('sortie de 3 avec p_stock_initial=1000000', 'H-CAT', 2)
    await tenter(() => mouvement({ p_article_id: 'H-CAT2', p_type: 'entree', p_quantite: 1, p_stock_initial: 0 }))
    await attendu('entree de 1 avec p_stock_initial=0', 'H-CAT2', 6)
    const ordre = await creer({ machine: 'Loco catalogue', pieces: [{ id: 'H-CAT3', name: 'Courroie', qte: 2, sortie: false }] })
    await tenter(() => sortir(ordre.id, 'H-CAT3', { p_stock_initial: 999 }))
    await attendu('sortir_piece_ordre de 2 avec p_stock_initial=999', 'H-CAT3', 3)
    await tenter(() => mouvement({ p_article_id: 'H-CAT4', p_type: 'entree', p_quantite: 1 }))
    await attendu('entree de 1 sans p_stock_initial', 'H-CAT4', 6)
    assert.deepEqual(problemes, [])
  })

  test('identifiant d\'article avec blancs en bordure, CR/LF de douchette ou type JSON non textuel : aucun article fantome', async () => {
    // Regle : « H-ESP » suivi d'un retour chariot (suffixe de lecteur de code-barres) designe l'article H-ESP.
    // Ou bien l'appel est refuse, ou bien il porte sur H-ESP : jamais sur une ligne voisine invisible a l'ecran.
    const problemes = []
    let reussis = 0
    try {
      for (const variante of ['H-ESP ', ' H-ESP', 'H-ESP\n', 'H-ESP\r\n', 'H-ESP\t', '\tH-ESP']) {
        const { erreur } = await tenter(() => mouvement({ p_article_id: variante, p_stock_initial: 10 }))
        if (!erreur) reussis++
      }
      const fantomes = await base.sql(`SELECT article_id, stock FROM public.stock_overrides
        WHERE site_id = $1 AND article_id <> 'H-ESP' AND btrim(article_id, E' \\t\\n\\r') = 'H-ESP' ORDER BY article_id`, [SITE])
      for (const f of fantomes) problemes.push(`ligne fantome ${JSON.stringify(f.article_id)} (stock ${f.stock})`)
      if (await stock('H-ESP') !== 10 - reussis) problemes.push(`${reussis} sortie(s) acceptee(s) mais H-ESP vaut ${await stock('H-ESP')} au lieu de ${10 - reussis}`)
      problemes.push(...await refusSansEffet([{ a: 1 }, ['H-ESP'], [[]]].map(id =>
        [`appliquer_mouvements article_id=${court(id)}`, () => lot([{ article_id: id, article_name: 'x', quantite: 1 }])])))
      assert.deepEqual(problemes, [])
    } finally {
      await base.sql(`DELETE FROM public.stock_overrides WHERE article_id <> 'H-ESP' AND btrim(article_id, E' \\t\\n\\r') = 'H-ESP';
        DELETE FROM public.mouvements WHERE article_id <> 'H-ESP' AND btrim(article_id, E' \\t\\n\\r') = 'H-ESP'`)
    }
  })

  test('textes demesures (10 Ko a 1 Mo) : refuses, rien n\'entre dans le stock ni dans l\'historique', async () => {
    // Regle : toute entree est bornee a la frontiere. Un identifiant d'article ou un motif de 10 Ko n'existe pas.
    const longs = { '1 Mo aleatoire': randomBytes(1 << 19).toString('hex'), '1 Mo de A': 'A'.repeat(1 << 20), '100 Ko de A': 'A'.repeat(100_000), '10 Ko de A': 'A'.repeat(10_000) }
    try {
      const cas = Object.entries(longs).flatMap(([nom, v]) => [
        [`appliquer_mouvement article_id ${nom}`, () => mouvement({ p_article_id: v, p_type: 'entree', p_stock_initial: 1 })],
        [`definir_seuil article_id ${nom}`, () => en(mag, 'definir_seuil', { p_article_id: v, p_site_id: SITE, p_seuil_min: 1, p_seuil_min_equivalence: 1 })],
        [`appliquer_mouvements article_id ${nom}`, () => lot([{ article_id: v, article_name: 'x', quantite: 1 }])],
      ])
      for (const champ of ['p_motif', 'p_reference', 'p_article_name', 'p_num_bdc', 'p_fournisseur']) {
        cas.push([`appliquer_mouvement ${champ} 1 Mo aleatoire`, () => mouvement({ p_article_id: 'H-LONG', p_type: 'entree', [champ]: longs['1 Mo aleatoire'] })])
      }
      assert.deepEqual(await refusSansEffet(cas), [])
    } finally {
      await base.sql(`DELETE FROM public.stock_overrides WHERE length(article_id) > 1000 OR article_id = 'H-LONG';
        DELETE FROM public.seuils_stock WHERE length(article_id) > 1000;
        DELETE FROM public.mouvements WHERE length(article_id) > 1000 OR article_id = 'H-LONG'`)
    }
  })

  test('les refus restent dans le contrat d\'erreurs (code 22023/23514 + message), pas une erreur brute du moteur', async () => {
    // Contrat : 42501, 22023, WMS01..04, 23514. Le client n'affiche un message metier que pour ces codes.
    const ordre = await creer({ machine: 'Loco contrat' })
    const cas = [
      ['entree de 1 sur un stock a 2147483647', () => mouvement({ p_article_id: 'H-MAX', p_type: 'entree' })],
      ['lot : deux entrees de 2147483647', () => lot([{ article_id: 'H-DEB', article_name: 'x', quantite: INT_MAX }, { article_id: 'H-DEB', article_name: 'x', quantite: INT_MAX }])],
      ['creer kilometrage=abc', () => creer({ machine: 'M', kilometrage: 'abc' })],
      ['creer kilometrage=1e12', () => creer({ machine: 'M', kilometrage: 1e12 })],
      ['creer heures_moteur=abc', () => creer({ machine: 'M', heures_moteur: 'abc' })],
      ['maj date_cloture=pas-une-date', () => maj(ordre.id, 1, { date_cloture: 'pas-une-date' })],
      ['maj kilometrage={}', () => maj(ordre.id, 1, { kilometrage: {} })],
      ['maj heures_moteur=[1]', () => maj(ordre.id, 1, { heures_moteur: [1] })],
      ['appliquer_mouvement article_id 1 Mo aleatoire', () => mouvement({ p_article_id: randomBytes(1 << 19).toString('hex'), p_type: 'entree' })],
    ]
    assert.deepEqual(await refusSansEffet(cas, { contrat: true }), [])
  })

  test('un numero d\'OR hostile insere en direct ne bloque pas la creation des OR suivants', async () => {
    // Regle : creer_ordre_reparation attribue un numero unique sans collision. L'insertion directe dans
    // ordres_reparation reste ouverte a tout role non lecteur (ancien client) : la refuser est aussi une correction valable.
    const hostile = `${prefixe}999999999`
    try {
      await base.commeUtilisateur(tech, c => c.query(`INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Pirate', $2)`, [hostile, SITE])).catch(() => {})
      const resultats = []
      for (let i = 0; i < 4; i++) resultats.push(await creer({ machine: `Loco apres numero hostile ${i}` }, magStmf, 'stmf').then(o => o.numero, e => `ERREUR ${e.code} : ${e.message}`))
      assert.deepEqual(resultats.filter(r => r.startsWith('ERREUR')), [], `creations bloquees sur un AUTRE site apres l'insertion de ${hostile} : ${JSON.stringify(resultats)}`)
      assert.equal(new Set(resultats).size, 4)
    } finally {
      await base.sql(`DELETE FROM public.ordres_reparation WHERE numero ~ $1`, [`^${prefixe}[0-9]{9,}$`])
    }
  })

  test('des id d\'OR reserves par insertion directe ne font pas echouer creer_ordre_reparation', async () => {
    // Meme regle : la creation d'un OR ne depend pas de ce qu'un autre poste a insere en direct. Ici un technicien
    // occupe les 10 prochains id de la sequence ; chaque collision de cle primaire consomme un des 5 essais du numero.
    try {
      const [{ last_value: dernier }] = await base.sql(`SELECT last_value FROM public.ordres_reparation_id_seq`)
      await base.commeUtilisateur(tech, c => c.query(`INSERT INTO public.ordres_reparation (id, numero, machine, site_id)
        SELECT $1::bigint + g, 'PIRATE-ID-' || g, 'Pirate', $2 FROM generate_series(1, 10) g`, [dernier, SITE])).catch(() => {})
      const resultats = []
      for (let i = 0; i < 3; i++) resultats.push(await creer({ machine: `Loco apres id reserves ${i}` }, magStmf, 'stmf').then(o => o.numero, e => `ERREUR ${e.code} : ${e.message}`))
      assert.deepEqual(resultats.filter(r => r.startsWith('ERREUR')), [], `creations refusees sur un AUTRE site : ${JSON.stringify(resultats)}`)
    } finally {
      await base.sql(`DELETE FROM public.ordres_reparation WHERE numero LIKE 'PIRATE-ID-%'`)
    }
  })

  test('un site inconnu ou mal orthographie est refuse meme a un admin : aucune donnee hors des 3 sites', async () => {
    // Regle : 3 sites (clmtp_sable, claisse_rail, stmf). Une ligne posee sur « claisse_rail » + espace n'est visible d'aucun poste.
    const horsSites = () => base.sql(`SELECT t, site_id, count(*)::int AS n FROM (
        SELECT 'stock_overrides' AS t, site_id FROM public.stock_overrides UNION ALL SELECT 'mouvements', site_id FROM public.mouvements
        UNION ALL SELECT 'seuils_stock', site_id FROM public.seuils_stock UNION ALL SELECT 'ordres_reparation', site_id FROM public.ordres_reparation
        UNION ALL SELECT 'lots_achat', site_id FROM public.lots_achat) x
      WHERE site_id <> ALL ($1::text[]) GROUP BY t, site_id ORDER BY t, site_id`, [SITES_CONNUS])
    assert.deepEqual(await horsSites(), [])
    try {
      const cas = ['claisse_rail ', ' claisse_rail', 'CLAISSE_RAIL', 'site_inexistant', '\n', `stmf'; --`].flatMap(site => [
        [`admin appliquer_mouvement site=${court(site)}`, () => mouvement({ p_site: site, p_article_id: 'H-FANTOME', p_type: 'entree', p_prix_unitaire: 3 }, admin)],
        [`admin creer_ordre_reparation site=${court(site)}`, () => creer({ machine: 'Loco fantome' }, admin, site)],
        [`admin definir_seuil site=${court(site)}`, () => en(admin, 'definir_seuil', { p_article_id: 'H-FANTOME', p_site_id: site, p_seuil_min: 1, p_seuil_min_equivalence: 1 })],
      ])
      const problemes = await refusSansEffet(cas)
      assert.deepEqual({ problemes, horsSites: await horsSites() }, { problemes: [], horsSites: [] })
    } finally {
      for (const table of ['stock_overrides', 'mouvements', 'seuils_stock', 'ordres_reparation', 'lots_achat']) {
        await base.sql(`DELETE FROM public.${table} WHERE site_id <> ALL ($1::text[])`, [SITES_CONNUS])
      }
    }
  })

  test('30 postes melangent appels valides et hostiles : seuls les valides comptent, aucun interblocage', async () => {
    const POSTES = 30, TOURS = 15
    const C1 = { article_id: 'H-CONC', article_name: 'Conc', quantite: 1 }, C2 = { article_id: 'H-CONC2', article_name: 'Conc 2', quantite: 1 }
    const un = (c, surcharge) => rpc(c, 'appliquer_mouvement', { p_site: SITE, p_article_id: 'H-CONC', p_article_name: 'Conc', p_type: 'sortie', p_quantite: 1, ...surcharge })
    const plusieurs = (c, lignes) => rpc(c, 'appliquer_mouvements', { p_site: SITE, p_type: 'sortie', p_lignes: lignes })
    const hostiles = [
      c => un(c, { p_quantite: 0 }), c => un(c, { p_quantite: -5 }), c => un(c, { p_quantite: 2000000 }), c => un(c, { p_type: 'vol' }),
      c => un(c, { p_type: 'entree', p_quantite: INT_MAX }), c => un(c, { p_quantite: '1.0005' }), c => un(c, { p_site: 'stmf' }),
      // Deux articles reellement debites puis une ligne hostile : tout doit etre annule.
      c => plusieurs(c, [{ ...C1, quantite: 5 }, { ...C2, quantite: 5 }, { ...C2, quantite: 'beaucoup' }]),
      c => plusieurs(c, [{ ...C2, quantite: 3 }, { ...C1, quantite: 3 }, { ...C2, quantite: 5000 }]),
      c => plusieurs(c, [{ ...C1, quantite: 7 }, { article_id: 'ZZZ', article_name: 'x', quantite: 1, stock_initial: INT_MAX, type: 'entree' }]),
    ]
    const bilan = { unitaires: 0, lots: 0, refus: 0, anomalies: [], pids: new Set() }
    await Promise.all(Array.from({ length: POSTES }, (_, i) => base.commeUtilisateur(i % 3 === 2 ? mag : tech, async c => {
      bilan.pids.add((await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      for (let t = 0; t < TOURS; t++) {
        if (i % 2 === 0) {
          try {
            if (t % 3 === 0) { await plusieurs(c, i % 4 ? [C2, C1] : [C1, C2]); bilan.lots++ } else { await un(c, {}); bilan.unitaires++ }
          } catch (e) { bilan.anomalies.push(`appel valide refuse : ${e.code} ${e.message}`) }
        } else {
          const n = (i + t) % hostiles.length
          try { await hostiles[n](c); bilan.anomalies.push(`appel hostile n°${n} accepte`) } catch (e) {
            if (e.code === '40P01' || e.code === '40001') bilan.anomalies.push(`appel hostile n°${n} : ${e.code} ${e.message}`)
            bilan.refus++
          }
        }
      }
    })))
    assert.deepEqual(bilan.anomalies, [])
    assert.equal(bilan.pids.size, POSTES, 'chaque poste doit avoir sa propre connexion')
    assert.equal(bilan.refus, (POSTES / 2) * TOURS)
    assert.deepEqual([await stock('H-CONC'), await stock('H-CONC2'), await stock('ZZZ')], [1000 - bilan.unitaires - bilan.lots, 1000 - bilan.lots, undefined])
    // L'historique raconte exactement le stock : chaine continue, sans trou ni doublon.
    for (const [article, attendus] of [['H-CONC', bilan.unitaires + bilan.lots], ['H-CONC2', bilan.lots]]) {
      const lignes = await base.sql(`SELECT quantite, stock_avant, stock_apres FROM public.mouvements WHERE article_id = $1 AND site_id = $2 ORDER BY stock_avant DESC`, [article, SITE])
      assert.equal(lignes.length, attendus)
      lignes.forEach((l, k) => assert.deepEqual([l.quantite, l.stock_avant, l.stock_apres], [1, 1000 - k, 999 - k]))
    }
  })

  test('lecteur et anonyme : refus d\'acces (42501) avant toute validation, meme avec des valeurs hostiles', async () => {
    const appels = qui => [
      ['appliquer_mouvement', () => mouvement({ p_quantite: -1, p_type: 'vol' }, qui)],
      ['appliquer_mouvements', () => lot('[null]', {}, qui)],
      ['corriger_stock', () => en(qui, 'corriger_stock', { p_site: SITE, p_article_id: '', p_nouveau_stock: -1 })],
      ['supprimer_stock', () => en(qui, 'supprimer_stock', { p_site: SITE, p_article_id: 'H-STK' })],
      ['definir_seuil', () => en(qui, 'definir_seuil', { p_article_id: '', p_site_id: SITE, p_seuil_min: -1, p_seuil_min_equivalence: -1 })],
      ['creer_ordre_reparation', () => creer({}, qui)],
      ['maj_ordre_reparation', () => maj(ordreRef.id, 1, { id: 1 }, qui)],
      ['sortir_piece_ordre', () => sortir(ordreRef.id, 'H-PIECE', {}, qui)],
    ]
    const problemes = []
    for (const [nom, action] of appels(lecteur)) {
      const { erreur, tablesModifiees } = await tenter(action)
      if (erreur?.code !== '42501' || erreur?.hint !== 'ROLE_INTERDIT' || tablesModifiees.length) problemes.push(`lecteur ${nom} : ${erreur ? `${erreur.code}/${erreur.hint}` : 'ACCEPTE'} ${tablesModifiees}`)
    }
    const anonyme = (nom, args) => base.commeAnonyme(c => rpc(c, nom, args))
    for (const [nom, args] of [['appliquer_mouvement', { p_site: SITE, p_article_id: 'H-STK', p_article_name: 'x', p_type: 'sortie', p_quantite: 1 }],
      ['supprimer_stock', { p_site: SITE, p_article_id: 'H-STK' }], ['creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'Anonyme' } }],
      ['sortir_piece_ordre', { p_ordre_id: ordreRef.id, p_article_id: 'H-PIECE' }], ['corriger_stock', { p_site: SITE, p_article_id: 'H-STK', p_nouveau_stock: 0 }]]) {
      const { erreur, tablesModifiees } = await tenter(() => anonyme(nom, args))
      if (erreur?.code !== '42501' || tablesModifiees.length) problemes.push(`anonyme ${nom} : ${erreur ? erreur.code : 'ACCEPTE'} ${tablesModifiees}`)
    }
    assert.deepEqual(problemes, [])
  })

  test('octet nul refuse ; caracteres de controle des champs libres conserves a l\'identique, un seul mouvement', async () => {
    const cas = ['p_article_id', 'p_article_name', 'p_motif', 'p_reference', 'p_num_bdc', 'p_fournisseur', 'p_site'].map(champ =>
      [`appliquer_mouvement ${champ} avec octet nul`, () => mouvement({ p_type: 'entree', [champ]: 'a\u0000b' })])
    cas.push(['creer_ordre_reparation machine avec \\u0000', () => creer('{"machine":"Loco\\u0000"}')],
      ['maj_ordre_reparation notes avec \\u0000', () => maj(ordreRef.id, 1, '{"notes":"x\\u0000"}')])
    assert.deepEqual(await refusSansEffet(cas), [])
    const libre = '\u0001\u001b[31mrouge\u007f \u202Egnp.exe \u{1F6E0}\uFEFF fin'
    const avant = (await base.sql(`SELECT count(*)::int AS n FROM public.mouvements`))[0].n
    const recu = await mouvement({ p_article_id: 'H-CTRL', p_type: 'entree', p_quantite: 1, p_article_name: libre, p_motif: libre, p_reference: libre })
    assert.deepEqual([recu.mouvement.article_name, recu.mouvement.motif, recu.mouvement.reference], [libre, libre, libre])
    assert.equal((await base.sql(`SELECT count(*)::int AS n FROM public.mouvements`))[0].n, avant + 1)
  })

  test('JSON imbrique tres profondement : erreur propre ou valeur inerte, le serveur reste debout', async () => {
    const cas = [
      ['p_donnees = tableau imbrique 100000 fois', () => creer(profond(100000))],
      ['p_donnees = objet imbrique 50000 fois', () => creer('{"a":'.repeat(50000) + '1' + '}'.repeat(50000))],
      ['p_modifs cle inconnue profonde', () => maj(ordreRef.id, 1, `{"inconnu":${profond(5000)}}`)],
      ['p_modifs pieces imbriquees 100000 fois', () => maj(ordreRef.id, 1, `{"pieces":${profond(100000)}}`)],
      ['p_lignes dont une ligne est un tableau profond', () => lot(`[${profond(2000)}]`)],
    ]
    assert.deepEqual(await refusSansEffet(cas), [])
    // Un tableau profond mais lisible n'est pas une liste de pieces (ses elements ne sont pas des objets) : refuse.
    await assert.rejects(creer(`{"machine":"Loco profonde","pieces":${profond(1500)}}`), e => e.code === '22023')
    assert.deepEqual(await base.sql('SELECT 1 AS debout'), [{ debout: 1 }])
    assert.deepEqual(await base.sql(`SELECT version, notes FROM public.ordres_reparation WHERE id = $1`, [ordreRef.id]), [{ version: 1, notes: '' }])
  })
})
