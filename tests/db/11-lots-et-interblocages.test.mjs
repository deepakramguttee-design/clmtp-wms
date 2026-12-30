// Test ADVERSE de appliquer_mouvements (lots de mouvements) : cas limites, tout-ou-rien,
// doublons, 500 lignes, et recherche d'interblocages par de vraies connexions concurrentes.
// Chaque attente decoule d'une regle metier ou du contrat, pas de l'implementation :
//   R1 le stock n'est jamais negatif et n'est jamais « perdu » (stock final = depart +/- mouvements valides) ;
//   R2 un lot est tout ou rien (stock, journal, lots FIFO, lignes creees) ;
//   R3 deux lots concurrents ne s'interbloquent jamais, quel que soit l'ordre de leurs lignes ;
//   R4 le journal est coherent : chaque mouvement part du stock laisse par le precedent ;
//   R5 les erreurs sont celles du contrat (42501 / 22023 / WMS01) ;
//   R6 cloisonnement par site et par role.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { demarrerBase } from './harness.mjs'

const SITE = 'clmtp_sable'
const INTERDIT = '42501', INVALIDE = '22023', INSUFFISANT = 'WMS01'
const HINT_INVALIDE = 'PARAMETRE_INVALIDE'
const DELAI_SUPABASE_MS = 8000   // statement_timeout par defaut du role authenticated chez Supabase

/** Valeur JSON envoyee telle quelle (null JSON, scalaire...). */
class Brut { constructor(texte) { this.texte = texte } }

async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => {
    const v = args[c]
    if (v instanceof Brut) return v.texte
    return v !== null && typeof v === 'object' ? JSON.stringify(v) : v
  })
  const { rows } = await client.query(
    `SELECT * FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')})`, valeurs)
  const ligne = rows[0]
  return Object.keys(ligne).length === 1 && nom in ligne ? ligne[nom] : ligne
}
const lot = (client, lignes, extra = {}, site = SITE) =>
  rpc(client, 'appliquer_mouvements', { p_site: site, p_lignes: lignes, ...extra })
const tenter = promesse => promesse.then(
  valeur => ({ ok: true, valeur }),
  e => ({ ok: false, code: e.code, hint: e.hint, detail: e.detail, message: e.message }))
const refuse = (promesse, code, hint) => assert.rejects(promesse, e => {
  assert.equal(e.code, code, `SQLSTATE ${e.code} : ${e.message}`)
  if (hint) assert.equal(e.hint, hint, e.message)
  return true
})
const pause = ms => new Promise(r => setTimeout(r, ms))
const suite = (prefixe, n, largeur = 2) => Array.from({ length: n }, (_, i) => `${prefixe}-${String(i + 1).padStart(largeur, '0')}`)

// Hasard reproductible (mulberry32).
function generateur(graine) {
  let a = graine >>> 0
  return () => {
    a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const entier = (alea, min, max) => min + Math.floor(alea() * (max - min + 1))
const choisir = (alea, tableau) => tableau[Math.floor(alea() * tableau.length)]
function melanger(alea, tableau) {
  const t = [...tableau]
  for (let i = t.length - 1; i > 0; i--) { const j = Math.floor(alea() * (i + 1)); [t[i], t[j]] = [t[j], t[i]] }
  return t
}

describe('appliquer_mouvements : lots, tout-ou-rien et interblocages', { timeout: 240_000 }, () => {
  let base, mag, tech, lecteur, inactif, magStmf, admin

  before(async () => {
    base = await demarrerBase()
    mag = await base.creerUtilisateur({ role: 'magasinier' })
    tech = await base.creerUtilisateur({ role: 'technicien' })
    lecteur = await base.creerUtilisateur({ role: 'lecteur' })
    inactif = await base.creerUtilisateur({ role: 'magasinier', actif: false })
    magStmf = await base.creerUtilisateur({ role: 'magasinier', site: 'stmf' })
    admin = await base.creerUtilisateur({ role: 'admin' })
  })
  after(() => base?.arreter())

  const semer = (articles, stock, site = SITE) => base.sql(
    `INSERT INTO public.stock_overrides (article_id, site_id, stock) SELECT a, $2, $3 FROM unnest($1::text[]) a`, [articles, site, stock])
  const semerLot = (article, quantite, prix, date, site = SITE) => base.sql(
    `INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id)
     VALUES ($1, $1, $2, $3, $3, $4, $5)`, [article, date, quantite, prix, site])
  const stockDe = async (article, site = SITE) => (await base.sql(
    `SELECT stock FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2`, [article, site]))[0]?.stock ?? null
  const empreinte = async () => (await base.sql(`SELECT
    (SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.article_id, s.site_id), '[]') FROM public.stock_overrides s) AS stock,
    (SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.id), '[]') FROM public.lots_achat l) AS lots,
    (SELECT count(*)::int FROM public.mouvements) AS mouvements,
    (SELECT count(*)::int FROM public.seuils_stock) AS seuils`))[0]

  /** R4 : rejoue le journal d'un article dans l'ordre des identifiants. Renvoie le stock final attendu. */
  async function verifierChaine(article, stockDepart, site = SITE) {
    const journal = await base.sql(
      `SELECT id, type, quantite, stock_avant, stock_apres FROM public.mouvements
        WHERE article_id = $1 AND site_id = $2 ORDER BY id`, [article, site])
    let courant = stockDepart
    for (const m of journal) {
      assert.equal(m.stock_avant, courant, `${article} : le mouvement ${m.id} part de ${m.stock_avant} alors que le stock etait ${courant}`)
      assert.equal(m.stock_apres, m.type === 'entree' ? courant + m.quantite : courant - m.quantite, `${article} : calcul du mouvement ${m.id}`)
      assert.ok(m.stock_apres >= 0, `${article} : stock negatif dans le journal (mouvement ${m.id})`)
      courant = m.stock_apres
    }
    return { final: courant, nombre: journal.length }
  }

  /**
   * n connexions DISTINCTES (n pid de backend), toutes ouvertes avant le depart, puis lachees ensemble.
   * Renvoie [{ok, valeur} | {ok:false, code, hint, detail, message}] dans l'ordre des indices.
   */
  async function enParallele(n, utilisateurDe, travail) {
    let prets = 0, ouvrir
    const porte = new Promise(r => { ouvrir = r })
    const pids = new Set()
    const resultats = await Promise.all(Array.from({ length: n }, (_, i) =>
      base.commeUtilisateur(utilisateurDe(i), async c => {
        // Filet : un blocage sans fin devient une erreur 57014, donc un echec visible du test.
        const { rows: [{ pid }] } = await c.query(`SELECT pg_backend_pid() AS pid, set_config('statement_timeout', '60s', false)`)
        pids.add(pid)
        if (++prets === n) ouvrir()
        await porte
        return tenter(travail(c, i))
      })))
    assert.equal(pids.size, n, 'chaque travail doit avoir sa propre connexion')
    return resultats
  }
  const codesInattendus = (resultats, admis = []) =>
    resultats.filter(r => !r.ok && !admis.includes(r.code)).map(r => `${r.code} ${r.message}`)

  async function attendreBloques(n) {
    const limite = Date.now() + 15_000
    for (;;) {
      const [{ nb }] = await base.sql(`SELECT count(*)::int AS nb FROM pg_stat_activity
        WHERE pid <> pg_backend_pid() AND state = 'active' AND wait_event_type = 'Lock' AND query LIKE '%appliquer_mouvements%'`)
      if (nb >= n) return
      if (Date.now() > limite) throw new Error(`${nb} lot(s) bloque(s) sur un verrou, ${n} attendu(s)`)
      await pause(20)
    }
  }
  /** Tient le verrou de ligne des articles (comme le ferait un autre lot en cours) pendant fn(liberer). */
  async function avecVerrou(articles, fn) {
    const verrou = await base.pool.connect()
    try {
      await verrou.query('BEGIN')
      await verrou.query(`SELECT 1 FROM public.stock_overrides WHERE article_id = ANY($1) AND site_id = $2 FOR UPDATE`, [articles, SITE])
      return await fn(() => verrou.query('COMMIT'))
    } finally {
      await verrou.query('ROLLBACK').catch(() => {})
      verrou.release()
    }
  }

  // ── Cas limites ────────────────────────────────────────────────────────────
  test('un lot vide ou qui n\'est pas un tableau est refuse (22023) sans rien ecrire', async () => {
    const avant = await empreinte()
    for (const lignes of [[], null, new Brut('null'), {}, new Brut('"texte"'), new Brut('42'), new Brut('true')]) {
      await refuse(base.commeUtilisateur(tech, c => lot(c, lignes, { p_type: 'sortie' })), INVALIDE, HINT_INVALIDE)
    }
    assert.deepEqual(await empreinte(), avant)
  })

  test('500 lignes distinctes avec lots FIFO passent en une fois, dans l\'ordre recu ; 501 lignes sont refusees', async () => {
    const articles = suite('L500', 500, 3)
    await semer(articles, 3)
    await base.sql(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id)
      SELECT a, a, '2026-01-01', 3, 3, 2.5, $2 FROM unnest($1::text[]) a`, [articles, SITE])
    const lignes = melanger(generateur(500), articles).map(id => ({ article_id: id, article_name: `Piece ${id}`, quantite: 1 }))
    const debut = performance.now()
    const r = await base.commeUtilisateur(tech, c => lot(c, lignes, { p_type: 'sortie', p_reference: 'REF-L500' }))
    const duree = performance.now() - debut
    assert.equal(r.mouvements.length, 500)
    r.mouvements.forEach((m, i) => {
      assert.equal(m.article_id, lignes[i].article_id, `ligne ${i + 1} : ordre de retour`)
      assert.deepEqual([m.stock_avant, m.stock_apres, Number(m.cout_fifo), m.site_id, m.reference], [3, 2, 2.5, SITE, 'REF-L500'])
    })
    assert.equal(Object.keys(r.stocks).length, 500)
    assert.ok(Object.values(r.stocks).every(s => s === 2))
    const [etat] = await base.sql(`SELECT
      (SELECT count(*)::int FROM public.mouvements WHERE reference = 'REF-L500') AS mouvements,
      (SELECT count(*)::int FROM public.stock_overrides WHERE article_id = ANY($1) AND stock = 2) AS stocks,
      (SELECT count(*)::int FROM public.lots_achat WHERE article_id = ANY($1) AND qty_restante = 2 AND NOT clos) AS lots`, [articles])
    assert.deepEqual(etat, { mouvements: 500, stocks: 500, lots: 500 })
    assert.ok(duree < DELAI_SUPABASE_MS, `500 lignes en ${Math.round(duree)} ms : au-dela du delai de requete Supabase`)

    const avant = await empreinte()
    const trop = [...lignes, { article_id: 'L500-501', article_name: 'En trop', quantite: 1, stock_initial: 3 }]
    await refuse(base.commeUtilisateur(tech, c => lot(c, trop, { p_type: 'sortie' })), INVALIDE, HINT_INVALIDE)
    assert.deepEqual(await empreinte(), avant)
  })

  test('500 lignes sur le MEME article : chaque ligne part du stock laisse par la precedente, la survente a la derniere ligne annule tout', async () => {
    await semer(['MEME-1'], 500)
    await semer(['MEME-2'], 499)
    const cinqCents = id => Array.from({ length: 500 }, () => ({ article_id: id, article_name: 'Vis', quantite: 1 }))
    const r = await base.commeUtilisateur(tech, c => lot(c, cinqCents('MEME-1'), { p_type: 'sortie' }))
    r.mouvements.forEach((m, i) => assert.deepEqual([m.stock_avant, m.stock_apres], [500 - i, 499 - i], `ligne ${i + 1}`))
    assert.deepEqual(r.stocks, { 'MEME-1': 0 })
    assert.equal(await stockDe('MEME-1'), 0)
    assert.deepEqual(await verifierChaine('MEME-1', 500), { final: 0, nombre: 500 })

    const avant = await empreinte()
    const echec = await tenter(base.commeUtilisateur(tech, c => lot(c, cinqCents('MEME-2'), { p_type: 'sortie' })))
    assert.equal(echec.code, INSUFFISANT, echec.message)
    assert.equal(echec.hint, 'STOCK_INSUFFISANT')
    assert.deepEqual(await empreinte(), avant, 'les 499 premieres lignes ne doivent laisser aucune trace')
    await refuse(base.commeUtilisateur(tech, c => lot(c, [{ article_id: 'MEME-1', quantite: 1 }], { p_type: 'sortie' })), INSUFFISANT, 'STOCK_INSUFFISANT')
  })

  test('doublons d\'article : les quantites se cumulent, le FIFO aussi, et l\'ordre recu fait foi', async () => {
    await semer(['DBL-1', 'DBL-2'], 5)
    const avant = await empreinte()
    const survente = await tenter(base.commeUtilisateur(tech, c => lot(c, [
      { article_id: 'DBL-1', quantite: 3 }, { article_id: 'DBL-2', quantite: 1 }, { article_id: 'DBL-1', quantite: 3 }], { p_type: 'sortie' })))
    assert.equal(survente.code, INSUFFISANT, survente.message)
    assert.deepEqual({ ...JSON.parse(survente.detail), disponible: undefined }, { article_id: 'DBL-1', site_id: SITE, demande: 3, disponible: undefined })
    assert.deepEqual(await empreinte(), avant, '3 + 3 > 5 : rien ne doit etre sorti, pas meme DBL-2')

    const juste = await base.commeUtilisateur(tech, c => lot(c, [
      { article_id: 'DBL-1', quantite: 3 }, { article_id: 'DBL-2', quantite: 1 }, { article_id: 'DBL-1', quantite: 2 }], { p_type: 'sortie' }))
    assert.deepEqual(juste.mouvements.map(m => [m.article_id, m.stock_avant, m.stock_apres]), [['DBL-1', 5, 2], ['DBL-2', 5, 4], ['DBL-1', 2, 0]])
    assert.deepEqual(juste.stocks, { 'DBL-1': 0, 'DBL-2': 4 })

    // FIFO cumule sur deux lignes du meme article : 10 @ 1 puis 10 @ 3.
    await semer(['DBL-F'], 20)
    await semerLot('DBL-F', 10, 1, '2026-01-01')
    await semerLot('DBL-F', 10, 3, '2026-02-01')
    const fifo = await base.commeUtilisateur(tech, c => lot(c, [{ article_id: 'DBL-F', quantite: 7 }, { article_id: 'DBL-F', quantite: 7 }], { p_type: 'sortie' }))
    assert.deepEqual(fifo.mouvements.map(m => Number(m.cout_fifo)), [7, 3 * 1 + 4 * 3])
    assert.deepEqual(await base.sql(`SELECT qty_restante, clos FROM public.lots_achat WHERE article_id = 'DBL-F' ORDER BY date_achat`),
      [{ qty_restante: 0, clos: true }, { qty_restante: 6, clos: false }])

    // Sortie puis entree du meme article : on ne sort pas ce qui n'est pas encore entre.
    const avantOrdre = await empreinte()
    await refuse(base.commeUtilisateur(tech, c => lot(c, [
      { article_id: 'DBL-O', quantite: 5, type: 'sortie' }, { article_id: 'DBL-O', quantite: 5, type: 'entree' }])), INSUFFISANT)
    assert.deepEqual(await empreinte(), avantOrdre)
    const inverse = await base.commeUtilisateur(tech, c => lot(c, [
      { article_id: 'DBL-O', quantite: 5, type: 'entree' }, { article_id: 'DBL-O', quantite: 5, type: 'sortie' }]))
    assert.deepEqual(inverse.mouvements.map(m => [m.type, m.stock_avant, m.stock_apres]), [['entree', 0, 5], ['sortie', 5, 0]])
  })

  test('tout ou rien : une seule ligne fautive annule sorties, entrees, lots crees, lots consommes et lignes de stock creees', async () => {
    await semer(['TR-A', 'TR-B'], 10)
    await semerLot('TR-A', 10, 5, '2026-01-01')
    const bonnes = [
      { article_id: 'TR-A', article_name: 'A', quantite: 2, type: 'sortie' },                       // consomme le lot
      { article_id: 'TR-B', article_name: 'B', quantite: 3, type: 'entree', prix_unitaire: 7.5 },   // cree un lot
      { article_id: 'TR-NEUF', article_name: 'Neuf', quantite: 1, type: 'entree', stock_initial: 4 }, // cree la ligne de stock
    ]
    // 'TR-ZZ' est traite en dernier quel que soit l'ordre d'envoi : les bonnes lignes ont deja ete appliquees.
    const fautives = [
      [{ article_id: 'TR-ZZ', quantite: 1, type: 'sortie' }, INSUFFISANT, 'STOCK_INSUFFISANT'],
      [{ article_id: 'TR-ZZ', quantite: 0, type: 'entree' }, INVALIDE, HINT_INVALIDE],
      [{ article_id: 'TR-ZZ', quantite: -2, type: 'entree' }, INVALIDE, HINT_INVALIDE],
      [{ article_id: 'TR-ZZ', quantite: 'abc', type: 'entree' }, INVALIDE, HINT_INVALIDE],
      [{ article_id: 'TR-ZZ', quantite: 1.0005, type: 'entree' }, INVALIDE, HINT_INVALIDE],
      [{ article_id: 'TR-ZZ', quantite: 99999999999, type: 'entree' }, INVALIDE, HINT_INVALIDE],
      [{ article_id: 'TR-ZZ', type: 'entree' }, INVALIDE, HINT_INVALIDE],
      [{ article_id: 'TR-ZZ', quantite: 1, type: 'transfert' }, INVALIDE, HINT_INVALIDE],
      [{ article_id: 'TR-ZZ', quantite: 1 }, INVALIDE, HINT_INVALIDE],                                // aucun type
      [{ article_id: 'TR-ZZ', quantite: 1, type: 'entree', prix_unitaire: -1 }, INVALIDE, HINT_INVALIDE],
      [{ article_id: 'TR-ZZ', quantite: 1, type: 'entree', prix_unitaire: 'cher' }, INVALIDE, HINT_INVALIDE],
      [{ article_id: 'TR-ZZ', quantite: 1, type: 'entree', stock_initial: 'x' }, INVALIDE, HINT_INVALIDE],
      [{ article_id: 'TR-ZZ', quantite: 1, type: 'entree', consommer_fifo: 'peut-etre' }, INVALIDE, HINT_INVALIDE],
      [{ article_id: '   ', quantite: 1, type: 'entree' }, INVALIDE, HINT_INVALIDE],
      [{ quantite: 1, type: 'entree' }, INVALIDE, HINT_INVALIDE],                                     // article absent
      [5, INVALIDE, HINT_INVALIDE], [null, INVALIDE, HINT_INVALIDE], [['TR-ZZ', 1], INVALIDE, HINT_INVALIDE],
    ]
    // Par un magasinier : la ligne TR-B cree un lot, ce que seuls admin / magasinier / magasinier_preparateur
    // peuvent faire (cf. 14-matrice-roles). Le tout-ou-rien doit donc aussi annuler ce lot.
    const avant = await empreinte()
    for (const [fautive, code, hint] of fautives) {
      for (const lignes of [[...bonnes, fautive], [fautive, ...bonnes]]) {
        await refuse(base.commeUtilisateur(mag, c => lot(c, lignes)), code, hint)
        assert.deepEqual(await empreinte(), avant, `trace laissee par un lot refuse (ligne fautive ${JSON.stringify(fautive)})`)
      }
    }
    // Temoin : sans la ligne fautive, le meme lot passe et produit bien tous ces effets.
    const r = await base.commeUtilisateur(mag, c => lot(c, bonnes))
    assert.deepEqual(r.stocks, { 'TR-A': 8, 'TR-B': 13, 'TR-NEUF': 5 })
    assert.deepEqual(await base.sql(`SELECT article_id, qty_restante, prix_unitaire::float8 AS prix, site_id FROM public.lots_achat
      WHERE article_id LIKE 'TR-%' ORDER BY article_id`),
      [{ article_id: 'TR-A', qty_restante: 8, prix: 5, site_id: SITE }, { article_id: 'TR-B', qty_restante: 3, prix: 7.5, site_id: SITE }])
  })

  test('valeurs communes et valeurs de ligne : la ligne l\'emporte, le retour suit l\'ordre recu', async () => {
    await semer(['VC-A', 'VC-M', 'VC-Z'], 10)
    const r = await base.commeUtilisateur(tech, c => lot(c, [
      { article_id: 'VC-Z', article_name: 'Z', quantite: 1 },
      { article_id: 'VC-A', article_name: 'A', quantite: 2, type: 'entree', motif: 'Retour chantier', reference: 'BL-7', num_bdc: 'BDC-9' },
      { article_id: 'VC-M', quantite: 3 },
      { article_id: 'VC-A', article_name: 'A', quantite: 1 },
    ], { p_type: 'sortie', p_reference: 'COMMUNE' }))
    assert.deepEqual(r.mouvements.map(m => [m.article_id, m.type, m.quantite, m.stock_avant, m.stock_apres, m.motif, m.reference, m.num_bdc, m.article_name]), [
      ['VC-Z', 'sortie', 1, 10, 9, 'Consommation', 'COMMUNE', '', 'Z'],
      ['VC-A', 'entree', 2, 10, 12, 'Retour chantier', 'BL-7', 'BDC-9', 'A'],
      ['VC-M', 'sortie', 3, 10, 7, 'Consommation', 'COMMUNE', '', 'VC-M'],
      ['VC-A', 'sortie', 1, 12, 11, 'Consommation', 'COMMUNE', '', 'A']])
    assert.deepEqual(r.stocks, { 'VC-A': 11, 'VC-M': 7, 'VC-Z': 9 })
  })

  test('un prix non fini (NaN, Infinity) est refuse : il ne doit creer aucun lot d\'achat', async () => {
    await semer(['PRIX-1'], 10)
    const essais = []
    for (const prix of ['NaN', 'Infinity']) {
      essais.push(await tenter(base.commeUtilisateur(tech, c => lot(c, [{ article_id: 'PRIX-1', article_name: 'P', quantite: 1, type: 'entree', prix_unitaire: prix }]))))
      essais.push(await tenter(base.commeUtilisateur(tech, c => rpc(c, 'appliquer_mouvement', {
        p_site: SITE, p_article_id: 'PRIX-1', p_article_name: 'P', p_type: 'entree', p_quantite: 1, p_prix_unitaire: prix }))))
    }
    const lots = await base.sql(`SELECT prix_unitaire::text AS prix, qty_restante FROM public.lots_achat WHERE article_id = 'PRIX-1'`)
    // Consequence metier si un tel lot existe : la valorisation FIFO des sorties suivantes n'est plus un nombre.
    const sortie = await tenter(base.commeUtilisateur(tech, c => lot(c, [{ article_id: 'PRIX-1', quantite: 1 }], { p_type: 'sortie' })))
    const cout = sortie.ok ? String(sortie.valeur.mouvements[0].cout_fifo) : sortie.message
    assert.deepEqual(lots, [], `lots a prix non fini crees : ${JSON.stringify(lots)} ; cout FIFO de la sortie suivante : ${cout}`)
    for (const e of essais) assert.deepEqual([e.ok, e.code, e.hint], [false, INVALIDE, HINT_INVALIDE])
  })

  test('une entree qui depasse la capacite d\'un entier est annulee en entier et refusee avec une erreur du contrat', async () => {
    await semer(['MAX-1'], 10)
    const avant = await empreinte()
    const r = await tenter(base.commeUtilisateur(tech, c => lot(c, [
      { article_id: 'MAX-0', quantite: 1, stock_initial: 0 }, { article_id: 'MAX-1', quantite: 2147483647 }], { p_type: 'entree' })))
    assert.equal(r.ok, false)
    assert.deepEqual(await empreinte(), avant)
    assert.deepEqual([r.code, r.hint], [INVALIDE, HINT_INVALIDE], `erreur hors contrat : ${r.code} ${r.message}`)
  })

  test('securite : lecteur, compte inactif, anonyme et autre site sont refuses ; une ligne ne peut pas viser un autre site', async () => {
    await semer(['SEC-1'], 10)
    await semer(['SEC-1'], 10, 'stmf')
    await semerLot('SEC-1', 10, 9, '2026-01-01', 'stmf')
    const lignes = [{ article_id: 'SEC-1', article_name: 'S', quantite: 1, site_id: 'stmf', p_site: 'stmf' }]
    const avant = await empreinte()
    await refuse(base.commeUtilisateur(lecteur, c => lot(c, lignes, { p_type: 'sortie' })), INTERDIT, 'ROLE_INTERDIT')
    await refuse(base.commeUtilisateur(inactif, c => lot(c, lignes, { p_type: 'sortie' })), INTERDIT, 'COMPTE_INACTIF')
    await refuse(base.commeAnonyme(c => lot(c, lignes, { p_type: 'sortie' })), INTERDIT)
    await refuse(base.commeUtilisateur(tech, c => lot(c, lignes, { p_type: 'sortie' }, 'stmf')), INTERDIT, 'SITE_INTERDIT')
    await refuse(base.commeUtilisateur(magStmf, c => lot(c, lignes, { p_type: 'sortie' }, SITE)), INTERDIT, 'SITE_INTERDIT')
    await refuse(base.commeUtilisateur(tech, c => lot(c, lignes, { p_type: 'sortie' }, 'clmtp_sable ')), INTERDIT, 'SITE_INTERDIT')
    await refuse(base.commeUtilisateur(tech, c => lot(c, lignes, { p_type: 'sortie' }, null)), INVALIDE, HINT_INVALIDE)
    assert.deepEqual(await empreinte(), avant)

    // Le site_id glisse dans la ligne est ignore : la sortie se fait sur le site de l'appel, sans toucher au lot FIFO de l'autre site.
    const r = await base.commeUtilisateur(tech, c => lot(c, lignes, { p_type: 'sortie' }))
    assert.deepEqual([r.mouvements[0].site_id, r.mouvements[0].stock_apres, Number(r.mouvements[0].cout_fifo)], [SITE, 9, 0])
    assert.equal(await stockDe('SEC-1', 'stmf'), 10)
    assert.deepEqual(await base.sql(`SELECT qty_restante FROM public.lots_achat WHERE article_id = 'SEC-1'`), [{ qty_restante: 10 }])
    // L'admin, lui, peut agir sur un autre site que le sien.
    const a = await base.commeUtilisateur(admin, c => lot(c, lignes, { p_type: 'sortie' }, 'stmf'))
    assert.deepEqual([a.mouvements[0].site_id, a.stocks['SEC-1'], Number(a.mouvements[0].cout_fifo)], ['stmf', 9, 9])
  })

  // ── Concurrence ────────────────────────────────────────────────────────────
  test('ordre des verrous : deux lots aux lignes inversees, bloques derriere un troisieme, finissent tous les deux', async () => {
    await semer(['VER-A', 'VER-M', 'VER-Z'], 10)
    const ligne = id => ({ article_id: id, quantite: 1 })
    const [r1, r2] = await avecVerrou(['VER-M'], async liberer => {
      const p1 = tenter(base.commeUtilisateur(tech, c => lot(c, ['VER-Z', 'VER-M', 'VER-A'].map(ligne), { p_type: 'sortie' })))
      const p2 = tenter(base.commeUtilisateur(mag, c => lot(c, ['VER-A', 'VER-M', 'VER-Z'].map(ligne), { p_type: 'sortie' })))
      await attendreBloques(2)   // avec des verrous pris dans l'ordre d'envoi, l'un tiendrait Z et l'autre A
      await liberer()
      return Promise.all([p1, p2])
    })
    assert.deepEqual([r1.ok, r2.ok], [true, true], `${r1.code ?? ''} ${r1.message ?? ''} | ${r2.code ?? ''} ${r2.message ?? ''}`)
    for (const id of ['VER-A', 'VER-M', 'VER-Z']) assert.equal(await stockDe(id), 8)
  })

  test('48 lots sur les 40 memes articles, ordres croissant, decroissant et melange : aucun interblocage, aucune piece perdue', async () => {
    const articles = suite('INV', 40)
    await semer(articles, 48)
    const alea = generateur(11)
    for (let manche = 0; manche < 2; manche++) {
      const lots = Array.from({ length: 24 }, (_, i) => {
        const ordre = i % 3 === 0 ? articles : i % 3 === 1 ? [...articles].reverse() : melanger(alea, articles)
        return ordre.map(id => ({ article_id: id, quantite: 1 }))
      })
      const resultats = await enParallele(24, i => (i % 2 ? mag : tech), (c, i) => lot(c, lots[i], { p_type: 'sortie' }))
      assert.deepEqual(codesInattendus(resultats), [])
    }
    for (const id of articles) assert.deepEqual(await verifierChaine(id, 48), { final: 0, nombre: 48 }, id)
    assert.deepEqual(await base.sql(`SELECT DISTINCT stock FROM public.stock_overrides WHERE article_id = ANY($1)`, [articles]), [{ stock: 0 }])
    await refuse(base.commeUtilisateur(tech, c => lot(c, [{ article_id: articles[39], quantite: 1 }], { p_type: 'sortie' })), INSUFFISANT)
  })

  test('6 lots de 500 lignes sur les memes articles, 3 a l\'endroit et 3 a l\'envers, en meme temps', async () => {
    const articles = suite('GROS', 500, 3)
    const endroit = articles.map(id => ({ article_id: id, article_name: id, quantite: 1, stock_initial: 0 }))
    const envers = [...endroit].reverse()
    const debut = performance.now()
    const resultats = await enParallele(6, () => tech, (c, i) => lot(c, i % 2 ? envers : endroit, { p_type: 'entree', p_reference: `GROS-${i}` }))
    const duree = performance.now() - debut
    assert.deepEqual(codesInattendus(resultats), [])
    const [etat] = await base.sql(`SELECT count(*)::int AS lignes, min(stock) AS mini, max(stock) AS maxi FROM public.stock_overrides WHERE article_id = ANY($1)`, [articles])
    assert.deepEqual(etat, { lignes: 500, mini: 6, maxi: 6 })
    const [{ nb }] = await base.sql(`SELECT count(*)::int AS nb FROM public.mouvements WHERE reference LIKE 'GROS-%'`)
    assert.equal(nb, 3000)
    assert.ok(duree < 6 * DELAI_SUPABASE_MS, `6 lots de 500 lignes en ${Math.round(duree)} ms`)
  })

  test('chasse a l\'interblocage : 108 lots de 150 lignes melangees (entrees et sorties, doublons) sur 300 articles, 36 connexions', async () => {
    const DEPART = 200
    const articles = suite('CHASSE', 300, 3)
    await semer(articles, DEPART)
    const alea = generateur(4242)
    const attendu = Object.fromEntries(articles.map(a => [a, DEPART]))
    let lignesAcceptees = 0
    for (let manche = 0; manche < 3; manche++) {
      const lots = Array.from({ length: 36 }, () => Array.from({ length: 150 }, () => ({
        article_id: choisir(alea, articles), article_name: 'Piece', quantite: entier(alea, 1, 3), type: alea() < 0.5 ? 'entree' : 'sortie' })))
      const resultats = await enParallele(36, i => (i % 2 ? mag : tech), (c, i) => lot(c, lots[i], { p_reference: `CHASSE-${manche}-${i}` }))
      assert.deepEqual(codesInattendus(resultats, [INSUFFISANT]), [], 'ni interblocage (40P01) ni erreur hors contrat')
      resultats.forEach((r, i) => {
        if (!r.ok) return
        lignesAcceptees += lots[i].length
        for (const l of lots[i]) attendu[l.article_id] += l.type === 'entree' ? l.quantite : -l.quantite
      })
    }
    const reel = Object.fromEntries((await base.sql(
      `SELECT article_id, stock FROM public.stock_overrides WHERE article_id = ANY($1) AND site_id = $2`, [articles, SITE])).map(s => [s.article_id, s.stock]))
    assert.deepEqual(reel, attendu, 'stock final = depart + entrees - sorties des lots acceptes')
    const [{ nb }] = await base.sql(`SELECT count(*)::int AS nb FROM public.mouvements WHERE reference LIKE 'CHASSE-%'`)
    assert.equal(nb, lignesAcceptees)
    for (const id of articles.slice(0, 25)) assert.equal((await verifierChaine(id, DEPART)).final, reel[id], id)
  })

  test('survente : 150 lots aleatoires qui se chevauchent sur 12 articles, 30 connexions a la fois', async () => {
    const DEPART = 20
    const articles = suite('SURV', 12)
    await semer(articles, DEPART)
    const alea = generateur(2026)
    const envoyes = new Map()
    const reussis = new Map()
    for (let manche = 0; manche < 5; manche++) {
      const lots = Array.from({ length: 30 }, () => Array.from({ length: entier(alea, 3, 8) }, () => ({
        article_id: choisir(alea, articles), article_name: 'Piece', quantite: entier(alea, 1, 4) })))
      const resultats = await enParallele(30, i => (i % 2 ? mag : tech), (c, i) => lot(c, lots[i], { p_type: 'sortie', p_reference: `SURV-${manche}-${i}` }))
      assert.deepEqual(codesInattendus(resultats, [INSUFFISANT]), [], 'seul le stock insuffisant peut faire echouer un lot')
      resultats.forEach((r, i) => {
        envoyes.set(`SURV-${manche}-${i}`, lots[i])
        if (r.ok) reussis.set(`SURV-${manche}-${i}`, lots[i])
      })
    }
    assert.ok(reussis.size > 0 && reussis.size < envoyes.size, `le test doit provoquer des succes ET des refus (${reussis.size}/${envoyes.size})`)

    // R1 : le stock final est exactement le depart moins ce que les lots acceptes ont sorti.
    const sorti = Object.fromEntries(articles.map(a => [a, 0]))
    for (const lignes of reussis.values()) for (const l of lignes) sorti[l.article_id] += l.quantite
    for (const id of articles) {
      const stock = await stockDe(id)
      assert.ok(stock >= 0, `${id} : stock negatif`)
      assert.equal(stock, DEPART - sorti[id], `${id} : stock final`)
      assert.equal((await verifierChaine(id, DEPART)).final, stock, `${id} : le journal ne retombe pas sur le stock`)
    }
    // R2 : le journal contient toutes les lignes des lots acceptes, et aucune ligne d'un lot refuse.
    const journal = await base.sql(`SELECT reference, count(*)::int AS lignes, sum(quantite)::int AS quantite
      FROM public.mouvements WHERE reference LIKE 'SURV-%' GROUP BY reference`)
    assert.deepEqual(journal.map(j => j.reference).sort(), [...reussis.keys()].sort())
    for (const j of journal) {
      const lignes = reussis.get(j.reference)
      assert.deepEqual([j.lignes, j.quantite], [lignes.length, lignes.reduce((s, l) => s + l.quantite, 0)], j.reference)
    }
  })

  test('articles sans ligne de stock : 36 connexions creent les lignes en meme temps, sur deux sites, sans doublon ni survente', async () => {
    const articles = suite('NEUF', 10)
    const alea = generateur(7)
    const lots = Array.from({ length: 36 }, () => melanger(alea, articles))
    // 30 lots sur clmtp_sable (stock de depart 25) et 6 sur stmf (stock de depart 5) : memes identifiants d'article.
    const surStmf = i => i % 6 === 5
    const resultats = await enParallele(36, i => (surStmf(i) ? magStmf : tech), (c, i) => lot(c,
      lots[i].map(id => ({ article_id: id, article_name: id, quantite: 1, stock_initial: surStmf(i) ? 5 : 25 })),
      { p_type: 'sortie', p_reference: `NEUF-${i}` }, surStmf(i) ? 'stmf' : SITE))
    assert.deepEqual(codesInattendus(resultats, [INSUFFISANT]), [])
    const succes = site => resultats.filter((r, i) => r.ok && (surStmf(i) ? 'stmf' : SITE) === site).length
    assert.deepEqual([succes(SITE), succes('stmf')], [25, 5], 'chaque lot prend 1 piece de chacun des 10 articles : 25 et 5 lots exactement')
    assert.deepEqual(await base.sql(`SELECT site_id, count(*)::int AS lignes, min(stock) AS mini, max(stock) AS maxi
      FROM public.stock_overrides WHERE article_id = ANY($1) GROUP BY site_id ORDER BY site_id`, [articles]),
      [{ site_id: SITE, lignes: 10, mini: 0, maxi: 0 }, { site_id: 'stmf', lignes: 10, mini: 0, maxi: 0 }])
    for (const id of articles) {
      assert.deepEqual(await verifierChaine(id, 25), { final: 0, nombre: 25 })
      assert.deepEqual(await verifierChaine(id, 5, 'stmf'), { final: 0, nombre: 5 })
    }
  })

  test('FIFO sous concurrence : 30 sorties simultanees epuisent trois lots dans l\'ordre, sans consommer deux fois', async () => {
    await semer(['FIFO-1'], 30)
    await semer(['FIFO-2'], 100)
    await semerLot('FIFO-1', 10, 1, '2026-01-01')
    await semerLot('FIFO-1', 10, 2, '2026-02-01')
    await semerLot('FIFO-1', 10, 4, '2026-03-01')
    const resultats = await enParallele(30, i => (i % 2 ? mag : tech), (c, i) => lot(c,
      i % 2 ? [{ article_id: 'FIFO-2', quantite: 1 }, { article_id: 'FIFO-1', quantite: 1 }]
        : [{ article_id: 'FIFO-1', quantite: 1 }, { article_id: 'FIFO-2', quantite: 1 }], { p_type: 'sortie' }))
    assert.deepEqual(codesInattendus(resultats), [])
    assert.deepEqual(await base.sql(`SELECT qty_restante, clos FROM public.lots_achat WHERE article_id = 'FIFO-1' ORDER BY date_achat`),
      [{ qty_restante: 0, clos: true }, { qty_restante: 0, clos: true }, { qty_restante: 0, clos: true }])
    const couts = (await base.sql(`SELECT cout_fifo::float8 AS cout FROM public.mouvements WHERE article_id = 'FIFO-1' ORDER BY id`)).map(m => m.cout)
    assert.deepEqual(couts, [...Array(10).fill(1), ...Array(10).fill(2), ...Array(10).fill(4)])
    const [{ total }] = await base.sql(`SELECT sum(cout_fifo)::float8 AS total FROM public.mouvements WHERE article_id = 'FIFO-2'`)
    assert.equal(total, 0, 'un article sans lot est valorise a 0')
    assert.deepEqual(await verifierChaine('FIFO-1', 30), { final: 0, nombre: 30 })
  })

  test('melange de toutes les fonctions sur 8 articles, 360 appels par vagues de 36 : aucun interblocage, stock = dernier mouvement', async () => {
    const articles = suite('MIX', 8)
    await semer(articles, 50)
    const ordres = []
    for (let k = 0; k < 6; k++) {
      ordres.push(await base.commeUtilisateur(mag, c => rpc(c, 'creer_ordre_reparation', { p_site: SITE, p_donnees: {
        machine: `Engin ${k}`, pieces: [{ id: articles[k], name: 'P', qte: 1 }, { id: articles[(k + 3) % 8], name: 'P', qte: 2 }] } })))
    }
    const alea = generateur(99)
    const lignesAuHasard = () => melanger(alea, articles).slice(0, entier(alea, 3, 6)).map(id => ({ article_id: id, article_name: 'P', quantite: entier(alea, 1, 3) }))
    const fabriques = [
      () => { const l = lignesAuHasard(); return c => lot(c, l, { p_type: 'sortie' }) },
      () => { const l = lignesAuHasard(); return c => lot(c, l, { p_type: 'entree' }) },
      () => { const a = choisir(alea, articles); return c => rpc(c, 'appliquer_mouvement', { p_site: SITE, p_article_id: a, p_article_name: 'P', p_type: 'sortie', p_quantite: 1 }) },
      () => { const a = choisir(alea, articles), n = entier(alea, 1, 60); return c => rpc(c, 'corriger_stock', { p_site: SITE, p_article_id: a, p_nouveau_stock: n }) },
      () => { const a = choisir(alea, articles), n = entier(alea, 0, 9); return c => rpc(c, 'definir_seuil', { p_article_id: a, p_site_id: SITE, p_seuil_min: n, p_seuil_min_equivalence: null }) },
      () => { const o = choisir(alea, ordres), p = choisir(alea, o.pieces); return c => rpc(c, 'sortir_piece_ordre', { p_ordre_id: o.id, p_article_id: p.id }) },
      () => { const a = choisir(alea, articles); return c => rpc(c, 'supprimer_stock', { p_site: SITE, p_article_id: a }) },
    ]
    const RESERVES_AU_MAGASINIER = [3, 6]
    for (let manche = 0; manche < 10; manche++) {
      const travaux = Array.from({ length: 36 }, (_, i) => fabriques[i % fabriques.length]())
      const resultats = await enParallele(36, i => (RESERVES_AU_MAGASINIER.includes(i % fabriques.length) ? mag : tech), (c, i) => travaux[i](c))
      assert.deepEqual(codesInattendus(resultats, [INSUFFISANT, 'WMS04']), [], 'ni interblocage (40P01) ni erreur hors contrat')
    }
    // R1/R4 : quand la ligne de stock existe, elle vaut le stock laisse par le dernier mouvement de l'article.
    const etat = await base.sql(`SELECT s.article_id, s.stock,
        (SELECT m.stock_apres FROM public.mouvements m WHERE m.article_id = s.article_id AND m.site_id = s.site_id ORDER BY m.id DESC LIMIT 1) AS dernier
      FROM public.stock_overrides s WHERE s.site_id = $2 AND s.article_id = ANY($1)`, [articles, SITE])
    for (const e of etat) {
      assert.ok(e.stock >= 0, `${e.article_id} : stock negatif`)
      if (e.dernier !== null) assert.equal(e.stock, e.dernier, `${e.article_id} : stock ${e.stock} mais le dernier mouvement laisse ${e.dernier}`)
    }
    // Une piece d'OR marquee sortie a exactement un mouvement ; une piece non sortie n'en a aucun.
    for (const o of await base.sql(`SELECT numero, pieces FROM public.ordres_reparation WHERE id = ANY($1::bigint[])`, [ordres.map(o => o.id)])) {
      for (const p of o.pieces) {
        const [{ nb }] = await base.sql(`SELECT count(*)::int AS nb FROM public.mouvements WHERE reference = $1 AND article_id = $2`, [o.numero, p.id])
        assert.equal(nb, p.sortie === true ? 1 : 0, `${o.numero} / ${p.id}`)
      }
    }
  })

  test('journal : trie par date comme le fait le client, le mouvement en tete est le dernier applique', async () => {
    await semer(['DATE-A', 'DATE-Z'], 10)
    const r = await avecVerrou(['DATE-A'], async liberer => {
      // Le lot demarre le premier, puis attend derriere un autre poste sur DATE-A (il n'a pas encore touche DATE-Z).
      const enAttente = tenter(base.commeUtilisateur(mag, c => lot(c,
        [{ article_id: 'DATE-A', quantite: 1 }, { article_id: 'DATE-Z', quantite: 2 }], { p_type: 'sortie', p_reference: 'DATE-LOT' })))
      await attendreBloques(1)
      await pause(50)
      // Pendant ce temps un autre poste sort 3 DATE-Z : 10 -> 7.
      const seul = await base.commeUtilisateur(tech, c => rpc(c, 'appliquer_mouvement', {
        p_site: SITE, p_article_id: 'DATE-Z', p_article_name: 'Z', p_type: 'sortie', p_quantite: 3, p_reference: 'DATE-SEUL' }))
      assert.equal(seul.stock, 7)
      await liberer()
      return enAttente
    })
    assert.equal(r.ok, true, r.message)
    assert.equal(r.valeur.stocks['DATE-Z'], 5)   // le lot passe en second : 7 -> 5
    const journal = await base.sql(`SELECT reference, stock_avant, stock_apres FROM public.mouvements
      WHERE article_id = 'DATE-Z' AND site_id = $1 ORDER BY created_at DESC`, [SITE])
    assert.deepEqual(journal, [
      { reference: 'DATE-LOT', stock_avant: 7, stock_apres: 5 },
      { reference: 'DATE-SEUL', stock_avant: 10, stock_apres: 7 }],
    'le journal trie par created_at affiche en tete un mouvement qui n\'est pas le dernier : le stock affiche (stock_apres) est faux')
  })
})

// L'ancien client laissait passer une sortie superieure au stock : des lignes negatives peuvent exister
// en production. La migration les tolere (contrainte NOT VALID) ; les lots doivent rester utilisables.
describe('appliquer_mouvements sur un stock negatif herite de l\'ancien client', { timeout: 120_000 }, () => {
  let base, tech
  before(async () => {
    base = await demarrerBase({ migration: false })
    await base.sql(`INSERT INTO public.stock_overrides (article_id, stock, site_id) VALUES ('NEG-1', -3, 'clmtp_sable')`)
    await base.appliquerMigrations()
    tech = await base.creerUtilisateur({ role: 'technicien' })
  })
  after(() => base?.arreter())

  test('une reception partielle (2 pieces sur un stock de -3) est acceptee, ou refusee par une erreur du contrat, jamais a moitie', async () => {
    const lignes = [{ article_id: 'NEG-0', article_name: 'Autre', quantite: 1, stock_initial: 0 }, { article_id: 'NEG-1', article_name: 'Herite', quantite: 2 }]
    // Etat releve APRES la migration : une correction qui remettrait elle-meme le stock a zero reste admise.
    const lireStocks = () => base.sql(`SELECT article_id, stock FROM public.stock_overrides ORDER BY article_id`)
    const avant = await lireStocks()
    const r = await tenter(base.commeUtilisateur(tech, c => lot(c, lignes, { p_type: 'entree', p_reference: 'BL-NEG' })))
    const stocks = await lireStocks()
    const [{ nb }] = await base.sql(`SELECT count(*)::int AS nb FROM public.mouvements WHERE reference = 'BL-NEG'`)
    if (r.ok) {
      assert.equal(nb, 2)
      assert.ok(stocks.every(s => s.stock >= 0), JSON.stringify(stocks))
    } else {
      assert.deepEqual([stocks, nb], [avant, 0], 'un lot refuse ne laisse aucune trace')
      assert.ok([INVALIDE, INSUFFISANT].includes(r.code), `reception refusee par une erreur hors contrat : ${r.code} ${r.message}`)
    }
  })
})
