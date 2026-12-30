// Charge et pannes (test adverse) : rafales sur connexions distinctes, coupures en pleine
// transaction, delais courts, verrou tenu longtemps, puis recalcul global de coherence.
// Regles metier verifiees : aucun mouvement perdu ni partiel, stock jamais negatif,
// stock = stock initial + somme des mouvements, historique lisible dans l'ordre, valorisation
// FIFO egale a ce qui a ete preleve dans les lots, aucune attente sans fin, erreurs codees.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { demarrerBase } from './harness.mjs'

const SITE = 'clmtp_sable'
const AUTRE_SITE = 'claisse_rail'
const STOCK_INSUFFISANT = 'WMS01'
const DEBIT_MINIMAL = 100          // mouvements/s : 20 postes a 1 scan/s, marge x5
const PIRE_TEMPS_MAX_MS = 2000     // au-dela, un operateur rescanne (double saisie)
const CAS_EXTREME_MAX_MS = 5000    // 600 demandes en file sur un article, lot de 500 lignes : sous le delai habituel d'une requete
const pause = ms => new Promise(r => setTimeout(r, ms))
const issue = promesse => promesse.then(valeur => ({ ok: true, valeur }), erreur => ({ ok: false, erreur }))
const somme = (liste, f) => liste.reduce((s, x) => s + f(x), 0)

/** Generateur pseudo-aleatoire a graine : la rafale est rejouable a l'identique. */
function alea(graine) {
  let a = graine >>> 0
  return () => {
    a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Appel RPC en notation nommee, comme PostgREST. */
async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(
    `SELECT * FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')})`, valeurs)
  const ligne = rows[0]
  return Object.keys(ligne).length === 1 && nom in ligne ? ligne[nom] : ligne
}
const mouvement = (article, type, quantite, plus = {}) => ({
  p_site: SITE, p_article_id: article, p_article_name: `Piece ${article}`, p_type: type, p_quantite: quantite, ...plus })

describe('charge et pannes', () => {
  let base, u
  const ouvertes = new Set()

  /** Connexion dediee (un backend Postgres distinct), identifiee comme PostgREST le ferait. */
  async function ouvrir(utilisateur) {
    const client = new pg.Client(base.connexion)
    client.on('error', () => {})   // une connexion tuee par le test ne doit pas faire tomber le processus
    await client.connect()
    const claims = JSON.stringify({ sub: utilisateur.auth_id, role: 'authenticated' })
    const { rows } = await client.query(
      `SELECT pg_backend_pid() AS pid, set_config('role', 'authenticated', false), set_config('request.jwt.claim.sub', $1, false),
              set_config('request.jwt.claim.role', 'authenticated', false), set_config('request.jwt.claims', $2, false)`,
      [utilisateur.auth_id, claims])
    client.pid = rows[0].pid
    client.authId = utilisateur.auth_id
    ouvertes.add(client)
    return client
  }
  const ouvrirPlusieurs = (n, utilisateurs) => Promise.all(Array.from({ length: n }, (_, i) => ouvrir(utilisateurs[i % utilisateurs.length])))
  async function fermerTout() {
    const clients = [...ouvertes]
    ouvertes.clear()
    await Promise.all(clients.map(c => Promise.race([c.end().catch(() => {}), pause(1500)])))
  }
  /** Ferme toutes les connexions du test meme s'il echoue : aucun verrou ne survit au test. */
  const isole = corps => async t => { try { await corps(t) } finally { await fermerTout() } }

  async function attendreBloques(pids, delai = 8000) {
    const fin = Date.now() + delai
    for (;;) {
      const [{ n }] = await base.sql(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = ANY($1::int[]) AND wait_event_type = 'Lock'`, [pids])
      if (n === pids.length) return
      if (Date.now() > fin) throw new Error(`${n}/${pids.length} connexion(s) en attente de verrou apres ${delai} ms`)
      await pause(10)
    }
  }
  async function attendreDisparition(pid, delai = 8000) {
    const fin = Date.now() + delai
    while ((await base.sql(`SELECT 1 FROM pg_stat_activity WHERE pid = $1`, [pid])).length) {
      if (Date.now() > fin) throw new Error(`le backend ${pid} est toujours la apres ${delai} ms`)
      await pause(10)
    }
  }
  const compter = async (table, colonne, valeur) =>
    (await base.sql(`SELECT count(*)::int AS n FROM public.${table} WHERE ${colonne} = $1`, [valeur]))[0].n
  const stockDe = async (article, site = SITE) =>
    (await base.sql(`SELECT stock FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2`, [article, site]))[0]?.stock

  /** Recalcul global : pour chaque article, chaine continue et stock = initial + somme des mouvements. */
  async function verifierCoherence(site, prefixe, stockInitial, ordre = 'x.id') {
    const lignes = await base.sql(`
      WITH m AS (
        SELECT x.*, row_number() OVER w AS rang, lag(x.stock_apres) OVER w AS apres_precedent
          FROM public.mouvements x WHERE x.site_id = $1 AND x.article_id LIKE $2
        WINDOW w AS (PARTITION BY x.article_id ORDER BY ${ordre}))
      SELECT m.article_id, count(*)::int AS nb,
             min(m.stock_avant) FILTER (WHERE m.rang = 1) AS premier_avant,
             sum(CASE m.type WHEN 'entree' THEN m.quantite ELSE -m.quantite END)::int AS delta,
             count(*) FILTER (WHERE m.stock_apres <> m.stock_avant + CASE m.type WHEN 'entree' THEN m.quantite ELSE -m.quantite END)::int AS calculs_faux,
             count(*) FILTER (WHERE m.rang > 1 AND m.apres_precedent <> m.stock_avant)::int AS ruptures,
             min(LEAST(m.stock_avant, m.stock_apres)) AS plus_bas, count(*) FILTER (WHERE m.quantite <= 0)::int AS quantites_invalides
        FROM m GROUP BY m.article_id`, [site, `${prefixe}%`])
    const stocks = new Map((await base.sql(
      `SELECT article_id, stock FROM public.stock_overrides WHERE site_id = $1 AND article_id LIKE $2`, [site, `${prefixe}%`]))
      .map(l => [l.article_id, l.stock]))
    const anomalies = []
    for (const l of lignes) {
      const initial = stockInitial(l.article_id)
      if (l.premier_avant !== initial) anomalies.push(`${l.article_id} : part de ${l.premier_avant} au lieu de ${initial}`)
      if (stocks.get(l.article_id) !== initial + l.delta) anomalies.push(`${l.article_id} : stock ${stocks.get(l.article_id)}, attendu ${initial} + (${l.delta})`)
      if (l.calculs_faux) anomalies.push(`${l.article_id} : ${l.calculs_faux} ligne(s) ou stock_apres <> stock_avant +/- quantite`)
      if (l.ruptures) anomalies.push(`${l.article_id} : ${l.ruptures} rupture(s) de chaine (stock_avant <> stock_apres precedent)`)
      if (l.plus_bas < 0) anomalies.push(`${l.article_id} : stock negatif (${l.plus_bas})`)
      if (l.quantites_invalides) anomalies.push(`${l.article_id} : ${l.quantites_invalides} quantite(s) <= 0`)
    }
    const avecMouvement = new Set(lignes.map(l => l.article_id))
    for (const [article, stock] of stocks) if (!avecMouvement.has(article)) anomalies.push(`${article} : ligne de stock (${stock}) sans aucun mouvement`)
    assert.deepEqual(anomalies, [], `incoherences sur ${site} / ${prefixe}`)
    return { articles: lignes.length, mouvements: somme(lignes, l => l.nb) }
  }

  /** Lots : jamais negatifs, clos = vide, consommes du plus ancien au plus recent, valeur prelevee = somme des cout_fifo. */
  async function verifierLots(site, prefixe) {
    const lots = await base.sql(`
      SELECT article_id, id, qty_initiale, qty_restante, round(prix_unitaire * 100)::int AS centimes, clos
        FROM public.lots_achat WHERE site_id = $1 AND article_id LIKE $2 ORDER BY article_id, date_achat, id`, [site, `${prefixe}%`])
    const couts = new Map((await base.sql(`
      SELECT article_id, round(sum(cout_fifo) * 100)::int AS centimes FROM public.mouvements
       WHERE site_id = $1 AND article_id LIKE $2 AND type = 'sortie' GROUP BY article_id`, [site, `${prefixe}%`])).map(l => [l.article_id, l.centimes]))
    const preleve = new Map()
    const anomalies = []
    let courant = null, entame = false
    for (const lot of lots) {
      if (lot.article_id !== courant) { courant = lot.article_id; entame = false }
      const pris = lot.qty_initiale - lot.qty_restante
      if (lot.qty_restante < 0 || pris < 0) anomalies.push(`lot ${lot.id} : reste ${lot.qty_restante} sur ${lot.qty_initiale}`)
      if (Boolean(lot.clos) !== (lot.qty_restante === 0)) anomalies.push(`lot ${lot.id} : clos=${lot.clos} avec reste ${lot.qty_restante}`)
      if (entame && pris > 0) anomalies.push(`lot ${lot.id} (${lot.article_id}) entame alors qu'un lot plus ancien n'est pas vide`)
      if (lot.qty_restante > 0) entame = true
      preleve.set(lot.article_id, (preleve.get(lot.article_id) ?? 0) + pris * lot.centimes)
    }
    for (const article of new Set([...preleve.keys(), ...couts.keys()])) {
      if ((preleve.get(article) ?? 0) !== (couts.get(article) ?? 0)) {
        anomalies.push(`${article} : ${preleve.get(article) ?? 0} centimes preleves dans les lots, ${couts.get(article) ?? 0} valorises en cout_fifo`)
      }
    }
    assert.deepEqual(anomalies, [], `lots incoherents sur ${site} / ${prefixe}`)
    return lots.length
  }

  before(async () => {
    base = await demarrerBase()
    const creer = (role, site = SITE) => base.creerUtilisateur({ role, site })
    u = {
      mag: await creer('magasinier'), tech: await creer('technicien'), prep: await creer('preparateur'),
      magPrep: await creer('magasinier_preparateur'), admin: await creer('admin'), lecteur: await creer('lecteur'),
      magCr: await creer('magasinier', AUTRE_SITE), techCr: await creer('technicien', AUTRE_SITE),
    }
    u.ecrivains = [u.mag, u.tech, u.prep, u.magPrep, u.admin]
  })
  after(async () => { await fermerTout(); await base?.arreter() })

  test('rafale : 2000 mouvements sur 100 articles par 20 connexions, plus un second site sur les memes articles', { timeout: 60_000 }, isole(async t => {
    const NB_ARTICLES = 100, NB_CONNEXIONS = 20, OPS_PAR_CONNEXION = 80
    const article = i => `CH-${String(i).padStart(3, '0')}`
    const initial = { [SITE]: id => 15 + (Number(id.slice(3)) * 7) % 23, [AUTRE_SITE]: id => 1000 + Number(id.slice(3)) }
    const hasard = alea(20261226)
    const entier = (min, max) => min + Math.floor(hasard() * (max - min + 1))
    const ligne = site => {
      const id = article(entier(0, NB_ARTICLES - 1)), entree = hasard() < 0.45
      return { article_id: id, article_name: `Piece ${id}`, type: entree ? 'entree' : 'sortie', quantite: entree ? entier(1, 6) : entier(1, 4),
        stock_initial: initial[site](id), prix_unitaire: entree && hasard() < 0.35 ? entier(100, 999) / 100 : null }
    }
    // 75 mouvements unitaires + 5 lots de 5 lignes par connexion = 100 lignes ; x20 = 2000.
    const plan = (site, w, n) => Array.from({ length: n }, (_, k) => ({
      site, reference: `${site === SITE ? 'S' : 'C'}-${w}-${k}`, lignes: Array.from({ length: k % 16 === 7 ? 5 : 1 }, () => ligne(site)), lot: k % 16 === 7 }))
    const executer = async (session, op) => {
      const debut = performance.now()
      const l = op.lignes[0]
      const res = await issue(op.lot
        ? rpc(session, 'appliquer_mouvements', { p_site: op.site, p_lignes: op.lignes, p_reference: op.reference })
        : rpc(session, 'appliquer_mouvement', { p_site: op.site, p_article_id: l.article_id, p_article_name: l.article_name, p_type: l.type,
          p_quantite: l.quantite, p_stock_initial: l.stock_initial, p_reference: op.reference, p_prix_unitaire: l.prix_unitaire }))
      return { ...res, op, ms: performance.now() - debut, creeLots: !sansLot.has(session.authId) }
    }
    // Un technicien ou un preparateur receptionne, mais ne cree pas de lot d'achat (cf. 14-matrice-roles).
    const sansLot = new Set([u.tech, u.prep, u.techCr].map(x => x.auth_id))
    const postes = (await ouvrirPlusieurs(NB_CONNEXIONS, u.ecrivains)).map((session, w) => ({ session, ops: plan(SITE, w, OPS_PAR_CONNEXION) }))
    const postesCr = (await ouvrirPlusieurs(6, [u.magCr, u.techCr, u.admin])).map((session, w) => ({ session, ops: plan(AUTRE_SITE, w, 40) }))
    assert.equal(new Set(postes.map(p => p.session.pid)).size, NB_CONNEXIONS, 'backends distincts')
    assert.equal(somme(postes, p => somme(p.ops, o => o.lignes.length)), 2000)

    // Un lecteur relit pendant la rafale : dans une meme requete, le stock affiche est toujours
    // celui du dernier mouvement de l'article (jamais d'etat intermediaire visible).
    const lecteur = await ouvrir(u.lecteur)
    let rafaleFinie = false, lectures = 0, etatsIntermediaires = 0
    const relecture = (async () => {
      while (!rafaleFinie) {
        const { rows } = await lecteur.query(`
          SELECT s.article_id FROM public.stock_overrides s
            JOIN LATERAL (SELECT m.stock_apres FROM public.mouvements m WHERE m.article_id = s.article_id AND m.site_id = s.site_id
                           ORDER BY m.id DESC LIMIT 1) d ON true
           WHERE s.article_id LIKE 'CH-%' AND s.stock <> d.stock_apres`)
        etatsIntermediaires += rows.length; lectures++
        await pause(5)
      }
    })()

    const debut = performance.now()
    const parPoste = await Promise.all([...postes, ...postesCr].map(async p => { const r = []; for (const op of p.ops) r.push(await executer(p.session, op)); return r }))
    const duree = performance.now() - debut
    rafaleFinie = true; await relecture
    const resultats = parPoste.flat()

    const inattendues = resultats.filter(r => !r.ok && r.erreur.code !== STOCK_INSUFFISANT)
    assert.deepEqual(inattendues.map(r => `${r.op.reference} ${r.erreur.code} ${r.erreur.message}`), [], 'seul un stock insuffisant peut refuser un mouvement')
    for (const r of resultats.filter(x => !x.ok)) {
      const d = JSON.parse(r.erreur.detail)
      assert.equal(r.erreur.hint, 'STOCK_INSUFFISANT')
      assert.ok(d.demande > d.disponible && d.disponible >= 0 && d.site_id === r.op.site, `refus injustifie : ${r.erreur.detail}`)
    }
    for (const r of resultats.filter(x => x.ok)) {
      const recus = r.op.lot ? r.valeur.mouvements : [r.valeur.mouvement]
      assert.deepEqual(recus.map(m => [m.article_id, m.type, m.quantite, m.reference, m.site_id]),
        r.op.lignes.map(l => [l.article_id, l.type, l.quantite, r.op.reference, r.op.site]), `reponse de ${r.op.reference}`)
      if (!r.op.lot) assert.equal(r.valeur.stock, recus[0].stock_apres)
    }
    // Tout ou rien, operation par operation : aucun mouvement perdu, aucun lot de mouvements partiel.
    const enBase = new Map((await base.sql(`SELECT site_id || '/' || reference AS cle, count(*)::int AS n FROM public.mouvements WHERE article_id LIKE 'CH-%' GROUP BY 1`)).map(l => [l.cle, l.n]))
    const lotsEnBase = new Map((await base.sql(`SELECT site_id || '/' || reference_bon AS cle, count(*)::int AS n FROM public.lots_achat WHERE article_id LIKE 'CH-%' GROUP BY 1`)).map(l => [l.cle, l.n]))
    const ecarts = []
    for (const r of resultats) {
      const cle = `${r.op.site}/${r.op.reference}`
      const attendu = r.ok ? r.op.lignes.length : 0, lotsAttendus = r.ok && r.creeLots ? r.op.lignes.filter(l => l.prix_unitaire > 0).length : 0
      if ((enBase.get(cle) ?? 0) !== attendu) ecarts.push(`${cle} : ${enBase.get(cle) ?? 0} mouvement(s) en base, ${attendu} attendu(s)`)
      if ((lotsEnBase.get(cle) ?? 0) !== lotsAttendus) ecarts.push(`${cle} : ${lotsEnBase.get(cle) ?? 0} lot(s) d'achat, ${lotsAttendus} attendu(s)`)
    }
    assert.deepEqual(ecarts, [])
    assert.equal(somme([...enBase.values()], n => n), somme(resultats.filter(r => r.ok), r => r.op.lignes.length), 'aucun mouvement en trop')
    assert.equal(etatsIntermediaires, 0, 'un lecteur a vu un stock different du dernier mouvement')

    const bilan = await verifierCoherence(SITE, 'CH-', initial[SITE])
    const bilanCr = await verifierCoherence(AUTRE_SITE, 'CH-', initial[AUTRE_SITE])
    const nbLots = await verifierLots(SITE, 'CH-') + await verifierLots(AUTRE_SITE, 'CH-')

    const [{ dates_reculees }] = await base.sql(`SELECT count(*)::int AS dates_reculees FROM (
      SELECT created_at < lag(created_at) OVER (PARTITION BY site_id, article_id ORDER BY id) AS recule FROM public.mouvements WHERE article_id LIKE 'CH-%') x WHERE recule`)
    t.diagnostic(`${dates_reculees} mouvement(s) de la rafale portent une date (created_at) anterieure a celle du mouvement precedent du meme article`)
    const temps = resultats.map(r => r.ms).sort((a, b) => a - b)
    const appliques = bilan.mouvements + bilanCr.mouvements, debit = appliques / (duree / 1000)
    t.diagnostic(`${resultats.length} appels (${somme(resultats, r => r.op.lignes.length)} lignes) en ${duree.toFixed(0)} ms sur ${postes.length + postesCr.length} connexions : ` +
      `${appliques} mouvements appliques, ${resultats.filter(r => !r.ok).length} refus pour stock insuffisant, ${nbLots} lots, ${debit.toFixed(0)} mouvements/s`)
    t.diagnostic(`latence par appel : mediane ${temps[temps.length >> 1].toFixed(1)} ms, p99 ${temps[Math.floor(temps.length * 0.99)].toFixed(1)} ms, pire ${temps.at(-1).toFixed(1)} ms ; ${lectures} relectures coherentes`)
    assert.ok(bilan.articles >= 95, `${bilan.articles} articles touches`)
    assert.ok(debit >= DEBIT_MINIMAL, `debit ${debit.toFixed(0)} mouvements/s < ${DEBIT_MINIMAL}`)
    assert.ok(temps.at(-1) <= PIRE_TEMPS_MAX_MS, `pire temps ${temps.at(-1).toFixed(0)} ms > ${PIRE_TEMPS_MAX_MS} ms`)
  }))

  test('point chaud : 60 connexions vident le meme article (300 pieces, 600 demandes) sans survente ni lot faux', { timeout: 60_000 }, isole(async t => {
    const A = 'HOT-1', NB = 60, PAR_CONNEXION = 10
    const semeur = await ouvrir(u.mag)
    for (let i = 0; i < 30; i++) await rpc(semeur, 'appliquer_mouvement', mouvement(A, 'entree', 10, { p_stock_initial: 0, p_prix_unitaire: (150 + i * 7) / 100, p_reference: `BL-${i}` }))
    const sessions = await ouvrirPlusieurs(NB, u.ecrivains)
    assert.equal(new Set(sessions.map(s => s.pid)).size, NB)
    const debut = performance.now()
    const resultats = (await Promise.all(sessions.map(async (s, w) => {
      const r = []
      for (let k = 0; k < PAR_CONNEXION; k++) { const t0 = performance.now(); r.push({ ...(await issue(rpc(s, 'appliquer_mouvement', mouvement(A, 'sortie', 1, { p_reference: `HOT-${w}-${k}` })))), ms: performance.now() - t0 }) }
      return r
    }))).flat()
    const duree = performance.now() - debut
    const reussies = resultats.filter(r => r.ok), refusees = resultats.filter(r => !r.ok)
    assert.deepEqual(refusees.filter(r => r.erreur.code !== STOCK_INSUFFISANT).map(r => `${r.erreur.code} ${r.erreur.message}`), [])
    assert.equal(reussies.length, 300, 'exactement 300 pieces sorties')
    assert.equal(refusees.length, 300)
    assert.equal(new Set(reussies.map(r => r.valeur.stock)).size, 300, 'chaque sortie a vu un stock different')
    assert.equal(await stockDe(A), 0)
    await verifierCoherence(SITE, 'HOT-', () => 0)
    await verifierLots(SITE, 'HOT-')
    const [{ ouverts, valeur }] = await base.sql(`SELECT count(*) FILTER (WHERE NOT clos)::int AS ouverts,
      (SELECT round(sum(cout_fifo) * 100)::int FROM public.mouvements WHERE article_id = $1 AND type = 'sortie') AS valeur FROM public.lots_achat WHERE article_id = $1`, [A])
    assert.equal(ouverts, 0, 'tous les lots sont consommes')
    assert.equal(valeur, somme(Array.from({ length: 30 }, (_, i) => i), i => 10 * (150 + i * 7)), 'valeur sortie = valeur achetee')
    const pire = Math.max(...resultats.map(r => r.ms))
    t.diagnostic(`600 sorties concurrentes sur 1 article en ${duree.toFixed(0)} ms (${(600 / duree * 1000).toFixed(0)}/s), pire attente ${pire.toFixed(0)} ms`)
    assert.ok(pire <= CAS_EXTREME_MAX_MS, `pire attente ${pire.toFixed(0)} ms`)
  }))

  test('premiere ecriture concurrente d\'un article : createur annule, puis 40 connexions sur 25 articles neufs', { timeout: 60_000 }, isole(async () => {
    // (a) La requete qui cree la ligne echoue : ceux qui attendaient repartent du stock catalogue, sans erreur.
    const lent = await ouvrir(u.mag)
    await lent.query('BEGIN')
    await rpc(lent, 'appliquer_mouvement', mouvement('NEUF-A', 'entree', 5, { p_stock_initial: 50 }))
    const suivants = await ouvrirPlusieurs(10, u.ecrivains)
    const enAttente = suivants.map(s => issue(rpc(s, 'appliquer_mouvement', mouvement('NEUF-A', 'sortie', 1, { p_stock_initial: 50 }))))
    await attendreBloques(suivants.map(s => s.pid))
    await lent.query('ROLLBACK')
    const issues = await Promise.all(enAttente)
    assert.deepEqual(issues.filter(r => !r.ok).map(r => `${r.erreur.code} ${r.erreur.message}`), [])
    assert.equal(await stockDe('NEUF-A'), 40)
    // (b) 40 connexions touchent pour la premiere fois le meme article, 25 fois de suite : 39 pieces, 40 demandes.
    const sessions = [...suivants, ...(await ouvrirPlusieurs(30, u.ecrivains))]
    const erreurs = []
    for (let j = 0; j < 25; j++) {
      const id = `NEUF-B${String(j).padStart(2, '0')}`
      const r = await Promise.all(sessions.map(s => issue(rpc(s, 'appliquer_mouvement', mouvement(id, 'sortie', 1, { p_stock_initial: 39 })))))
      erreurs.push(...r.filter(x => !x.ok && x.erreur.code !== STOCK_INSUFFISANT).map(x => `${id} ${x.erreur.code} ${x.erreur.message}`))
      assert.equal(r.filter(x => x.ok).length, 39, `${id} : 39 sorties possibles`)
    }
    assert.deepEqual(erreurs, [], 'ni cle dupliquee ni interblocage a la creation de la ligne')
    await verifierCoherence(SITE, 'NEUF-A', () => 50)
    await verifierCoherence(SITE, 'NEUF-B', () => 39)
  }))

  test('l\'historique lu par date (l\'ordre du client) suit l\'ordre reel des mouvements', { timeout: 30_000 }, isole(async () => {
    // Une reception de plusieurs lignes attend un article occupe ; pendant ce temps un autre poste
    // sort une piece d'un article plus loin dans la reception. Lu dans l'ordre chronologique,
    // l'historique d'un article doit rester une chaine : le stock_avant d'une ligne est le stock_apres de la precedente.
    const [lent, reception, rapide] = [await ouvrir(u.mag), await ouvrir(u.magPrep), await ouvrir(u.tech)]
    for (const a of ['CHR-A', 'CHR-C']) await rpc(rapide, 'appliquer_mouvement', mouvement(a, 'entree', 10, { p_stock_initial: 0 }))
    await lent.query('BEGIN')
    await rpc(lent, 'appliquer_mouvement', mouvement('CHR-A', 'sortie', 1))
    const lot = issue(rpc(reception, 'appliquer_mouvements', { p_site: SITE, p_type: 'sortie', p_reference: 'CHR-LOT',
      p_lignes: [{ article_id: 'CHR-A', article_name: 'A', quantite: 1 }, { article_id: 'CHR-C', article_name: 'C', quantite: 1 }] }))
    await attendreBloques([reception.pid])
    await pause(40)
    await rpc(rapide, 'appliquer_mouvement', mouvement('CHR-C', 'sortie', 1, { p_reference: 'CHR-RAPIDE' }))
    await lent.query('COMMIT')
    assert.equal((await lot).ok, true, (await lot).erreur?.message)
    await verifierCoherence(SITE, 'CHR-', () => 0)                       // l'ordre reel (id) est sain
    const parDate = await base.sql(`SELECT reference, stock_avant, stock_apres FROM public.mouvements
      WHERE site_id = $1 AND article_id = 'CHR-C' ORDER BY created_at DESC, id DESC`, [SITE])
    assert.equal(parDate[0].stock_apres, await stockDe('CHR-C'),
      `la ligne la plus recente de l'historique (${parDate[0].reference}) doit afficher le stock courant : ${JSON.stringify(parDate)}`)
    await verifierCoherence(SITE, 'CHR-', () => 0, 'x.created_at, x.id')  // l'ordre affiche par le client (created_at)
  }))

  test('ligne de stock supprimee pendant une sortie puis recreee : l\'historique explique encore le stock', { timeout: 30_000 }, isole(async () => {
    // Regle : tout changement de stock laisse un mouvement ; le stock se recalcule depuis l'historique.
    const [mag, tech] = [await ouvrir(u.mag), await ouvrir(u.tech)]
    await rpc(mag, 'appliquer_mouvement', mouvement('SUP-1', 'entree', 10, { p_stock_initial: 5 }))     // catalogue 5 -> 15
    await tech.query('BEGIN')
    await rpc(tech, 'appliquer_mouvement', mouvement('SUP-1', 'sortie', 1))                             // 15 -> 14, en cours
    const suppression = issue(rpc(mag, 'supprimer_stock', { p_site: SITE, p_article_id: 'SUP-1' }))     // « retour au stock catalogue »
    await attendreBloques([mag.pid])
    await tech.query('COMMIT')
    assert.equal((await suppression).valeur, true, (await suppression).erreur?.message)
    await rpc(tech, 'appliquer_mouvement', mouvement('SUP-1', 'sortie', 1, { p_stock_initial: 5 }))     // le poste repart du catalogue
    const historique = await base.sql(`SELECT type, quantite, stock_avant, stock_apres, motif FROM public.mouvements
      WHERE site_id = $1 AND article_id = 'SUP-1' ORDER BY id`, [SITE])
    const ruptures = historique.filter((m, i) => i > 0 && m.stock_avant !== historique[i - 1].stock_apres)
    assert.deepEqual(ruptures, [], `le stock a change sans mouvement (stock actuel ${await stockDe('SUP-1')}) : ${JSON.stringify(historique)}`)
  }))

  test('backend tue en plein lot de 300 lignes, puis en pleine sortie d\'OR : rien n\'est ecrit, le rejeu passe', { timeout: 60_000 }, isole(async () => {
    const semeur = await ouvrir(u.mag)
    await rpc(semeur, 'appliquer_mouvements', { p_site: SITE, p_type: 'entree', p_reference: 'KIL-SEMIS',
      p_lignes: Array.from({ length: 100 }, (_, i) => ({ article_id: `KIL-E${String(i).padStart(3, '0')}`, article_name: 'E', quantite: 20, stock_initial: 0, prix_unitaire: 2.5 })) })
    for (const a of ['KIL-ZZZ', 'KIL-OR']) await rpc(semeur, 'appliquer_mouvement', mouvement(a, 'entree', 10, { p_stock_initial: 0, p_prix_unitaire: 4 }))
    const photo = () => base.sql(`SELECT
      (SELECT jsonb_agg(jsonb_build_array(article_id, stock) ORDER BY article_id) FROM public.stock_overrides WHERE article_id LIKE 'KIL-%') AS stocks,
      (SELECT jsonb_agg(jsonb_build_array(id, qty_restante, clos) ORDER BY id) FROM public.lots_achat WHERE article_id LIKE 'KIL-%') AS lots,
      (SELECT count(*)::int FROM public.mouvements WHERE article_id LIKE 'KIL-%') AS mouvements,
      (SELECT jsonb_agg(jsonb_build_array(id, version, pieces) ORDER BY id) FROM public.ordres_reparation WHERE machine = 'KIL') AS ordres`)
    // 100 sorties FIFO sur l'existant, 100 entrees avec lot d'achat, 99 articles neufs, puis l'article verrouille (dernier par ordre de cle).
    const lignes = [
      ...Array.from({ length: 100 }, (_, i) => ({ article_id: `KIL-E${String(i).padStart(3, '0')}`, article_name: 'E', type: 'sortie', quantite: 3 })),
      ...Array.from({ length: 100 }, (_, i) => ({ article_id: `KIL-E${String(i).padStart(3, '0')}`, article_name: 'E', type: 'entree', quantite: 2, prix_unitaire: 3.1 })),
      ...Array.from({ length: 99 }, (_, i) => ({ article_id: `KIL-N${String(i).padStart(3, '0')}`, article_name: 'N', type: 'entree', quantite: 1, stock_initial: 7, prix_unitaire: 1 })),
      { article_id: 'KIL-ZZZ', article_name: 'Z', type: 'sortie', quantite: 1 }]
    const ordre = await rpc(semeur, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'KIL', pieces: [{ id: 'KIL-OR', name: 'Filtre', qte: 2 }] } })
    const avant = await photo()

    const lent = await ouvrir(u.tech)
    await lent.query('BEGIN')
    await rpc(lent, 'appliquer_mouvement', mouvement('KIL-ZZZ', 'sortie', 1))
    await rpc(lent, 'appliquer_mouvement', mouvement('KIL-OR', 'sortie', 1))
    const [victime, victimeOr] = [await ouvrir(u.mag), await ouvrir(u.prep)]
    const lot = issue(rpc(victime, 'appliquer_mouvements', { p_site: SITE, p_lignes: lignes, p_reference: 'KIL-LOT' }))
    const sortieOr = issue(rpc(victimeOr, 'sortir_piece_ordre', { p_ordre_id: ordre.id, p_article_id: 'KIL-OR' }))
    await attendreBloques([victime.pid, victimeOr.pid])
    await base.sql(`SELECT pg_terminate_backend(pid) FROM unnest($1::int[]) AS pid`, [[victime.pid, victimeOr.pid]])
    assert.equal((await lot).ok, false, 'le client du lot doit recevoir une erreur')
    assert.equal((await sortieOr).ok, false, 'le client de la sortie d\'OR doit recevoir une erreur')
    await attendreDisparition(victime.pid); await attendreDisparition(victimeOr.pid)
    await lent.query('ROLLBACK')
    assert.deepEqual(await photo(), avant, 'une ecriture partielle a survecu a la coupure')
    assert.equal(await compter('lots_achat', 'reference_bon', 'KIL-LOT'), 0)

    // Rejeu sur une connexion neuve : tout passe, une seule fois.
    const rejeu = await ouvrir(u.mag)
    const r = await rpc(rejeu, 'appliquer_mouvements', { p_site: SITE, p_lignes: lignes, p_reference: 'KIL-LOT' })
    assert.equal(r.mouvements.length, 300)
    assert.equal(await compter('mouvements', 'reference', 'KIL-LOT'), 300)
    assert.equal(await compter('lots_achat', 'reference_bon', 'KIL-LOT'), 199)
    const s = await rpc(rejeu, 'sortir_piece_ordre', { p_ordre_id: ordre.id, p_article_id: 'KIL-OR' })
    assert.deepEqual([s.stock, s.ordre.pieces[0].sortie, s.ordre.version], [8, true, 2])
    await assert.rejects(rpc(rejeu, 'sortir_piece_ordre', { p_ordre_id: ordre.id, p_article_id: 'KIL-OR' }), e => e.code === 'WMS04')
    assert.equal(await compter('mouvements', 'reference', ordre.numero), 1)
    await verifierCoherence(SITE, 'KIL-E', () => 0); await verifierCoherence(SITE, 'KIL-N', () => 7)
    await verifierCoherence(SITE, 'KIL-ZZZ', () => 0); await verifierCoherence(SITE, 'KIL-OR', () => 0)
    await verifierLots(SITE, 'KIL-')
  }))

  test('client coupe (socket detruite) pendant qu\'il attend un verrou : tout ou rien, jamais la moitie', { timeout: 30_000 }, isole(async t => {
    const semeur = await ouvrir(u.mag)
    for (const a of ['CUT-A', 'CUT-B', 'CUT-Z']) await rpc(semeur, 'appliquer_mouvement', mouvement(a, 'entree', 10, { p_stock_initial: 0, p_prix_unitaire: 2 }))
    const lent = await ouvrir(u.tech)
    await lent.query('BEGIN')
    await rpc(lent, 'appliquer_mouvement', mouvement('CUT-Z', 'sortie', 1))
    const victime = await ouvrir(u.mag)
    const lot = issue(rpc(victime, 'appliquer_mouvements', { p_site: SITE, p_type: 'sortie', p_reference: 'CUT-LOT',
      p_lignes: ['CUT-A', 'CUT-B', 'CUT-Z'].map(a => ({ article_id: a, article_name: a, quantite: 2 })) }))
    await attendreBloques([victime.pid])
    victime.connection.stream.destroy()               // le poste perd le reseau : il ne recevra jamais de reponse
    assert.equal((await lot).ok, false)
    await lent.query('COMMIT')
    await attendreDisparition(victime.pid)
    const ecrits = await compter('mouvements', 'reference', 'CUT-LOT')
    const stocks = [await stockDe('CUT-A'), await stockDe('CUT-B'), await stockDe('CUT-Z')]
    t.diagnostic(`client coupe avant la reponse : ${ecrits} mouvement(s) enregistre(s), stocks ${JSON.stringify(stocks)} ` +
      `(${ecrits ? 'le serveur a VALIDE le lot alors que le client n\'a recu qu\'une erreur reseau' : 'le serveur a tout annule'})`)
    assert.ok(ecrits === 0 || ecrits === 3, `${ecrits} mouvement(s) sur 3 : lot partiel`)
    assert.deepEqual(stocks, ecrits ? [8, 8, 7] : [10, 10, 9])
    await verifierCoherence(SITE, 'CUT-', () => 0); await verifierLots(SITE, 'CUT-')
  }))

  test('delais courts : statement_timeout et lock_timeout annulent tout, la connexion reste utilisable', { timeout: 60_000 }, isole(async t => {
    const session = await ouvrir(u.mag)
    // (a) Annulation en cours de calcul : lots de 500 lignes (articles neufs, lots d'achat) avec des delais de plus en plus longs.
    const bilan = []
    for (const [n, delai] of [1, 2, 4, 8, 15, 30, 60, 120].entries()) {
      const lignes = Array.from({ length: 500 }, (_, i) => ({ article_id: `TMO-${n}-${String(i).padStart(3, '0')}`, article_name: 'T', quantite: 2, stock_initial: 1, prix_unitaire: 1.5 }))
      await session.query(`SET statement_timeout = ${delai}`)
      const r = await issue(rpc(session, 'appliquer_mouvements', { p_site: SITE, p_type: 'entree', p_lignes: lignes, p_reference: `TMO-${n}` }))
      await session.query('RESET statement_timeout')
      const [e] = await base.sql(`SELECT (SELECT count(*)::int FROM public.mouvements WHERE reference = $1) AS mouvements,
        (SELECT count(*)::int FROM public.lots_achat WHERE reference_bon = $1) AS lots,
        (SELECT count(*)::int FROM public.stock_overrides WHERE article_id LIKE $1 || '-%') AS stocks`, [`TMO-${n}`])
      if (!r.ok) assert.equal(r.erreur.code, '57014', `erreur inattendue : ${r.erreur.message}`)
      assert.deepEqual(e, r.ok ? { mouvements: 500, lots: 500, stocks: 500 } : { mouvements: 0, lots: 0, stocks: 0 }, `delai ${delai} ms : ecriture partielle`)
      bilan.push(`${delai} ms ${r.ok ? 'valide' : 'annule'}`)
    }
    t.diagnostic(`lot de 500 lignes sous statement_timeout : ${bilan.join(', ')}`)
    assert.ok(bilan.some(b => b.endsWith('annule')), 'aucun delai n\'a provoque d\'annulation : le test ne prouve rien')
    await verifierCoherence(SITE, 'TMO-', () => 1)

    // (b) Annulation pendant l'attente d'un verrou, apres 199 lignes deja traitees.
    await rpc(session, 'appliquer_mouvement', mouvement('TMP-ZZZ', 'entree', 10, { p_stock_initial: 0 }))
    const lent = await ouvrir(u.tech)
    await lent.query('BEGIN')
    await rpc(lent, 'appliquer_mouvement', mouvement('TMP-ZZZ', 'sortie', 1))
    const lignes = [...Array.from({ length: 199 }, (_, i) => ({ article_id: `TMP-${String(i).padStart(3, '0')}`, article_name: 'T', type: 'entree', quantite: 1, prix_unitaire: 2 })),
      { article_id: 'TMP-ZZZ', article_name: 'Z', type: 'sortie', quantite: 1 }]
    for (const [reglage, code] of [['statement_timeout', '57014'], ['lock_timeout', '55P03']]) {
      await session.query(`SET ${reglage} = 150`)
      const debut = performance.now()
      await assert.rejects(rpc(session, 'appliquer_mouvements', { p_site: SITE, p_lignes: lignes, p_reference: `TMP-${reglage}` }), e => e.code === code)
      assert.ok(performance.now() - debut < 1500, `${reglage} : refus en ${(performance.now() - debut).toFixed(0)} ms`)
      await session.query(`RESET ${reglage}`)
      assert.equal(await compter('mouvements', 'reference', `TMP-${reglage}`), 0)
      assert.equal(await compter('lots_achat', 'reference_bon', `TMP-${reglage}`), 0)
    }
    assert.equal((await base.sql(`SELECT count(*)::int AS n FROM public.stock_overrides WHERE article_id LIKE 'TMP-%'`))[0].n, 1)
    // (c) Numero d'OR : un createur lent tient le verrou de numerotation ; le suivant, presse, est refuse proprement puis numerote sans trou ni doublon.
    const premier = await rpc(lent, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'TMO-1' } })
    await session.query('SET statement_timeout = 150')
    await assert.rejects(rpc(session, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'TMO-2' } }), e => e.code === '57014')
    await session.query('RESET statement_timeout')
    await lent.query('COMMIT')
    const second = await rpc(session, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'TMO-2' } })
    assert.equal(await compter('ordres_reparation', 'machine', 'TMO-2'), 1)
    if (premier.numero.slice(0, 10) === second.numero.slice(0, 10)) assert.equal(Number(second.numero.slice(10)), Number(premier.numero.slice(10)) + 1)
    // La connexion qui a subi cinq annulations sert encore.
    assert.equal((await rpc(session, 'appliquer_mouvements', { p_site: SITE, p_lignes: lignes, p_reference: 'TMP-APRES' })).mouvements.length, 200)
    assert.equal(await stockDe('TMP-ZZZ'), 8)
  }))

  test('transaction longue : 15 postes attendent le meme article, les autres travaillent, personne n\'est oublie', { timeout: 60_000 }, isole(async t => {
    const lent = await ouvrir(u.mag)
    for (const a of ['LNG-Q', 'LNG-R']) await rpc(lent, 'appliquer_mouvement', mouvement(a, 'entree', 100, { p_stock_initial: 0 }))
    await lent.query('BEGIN')
    await rpc(lent, 'appliquer_mouvement', mouvement('LNG-Q', 'sortie', 1))
    const file = await ouvrirPlusieurs(15, u.ecrivains)
    let terminees = 0
    const attentes = file.map((s, i) => issue(rpc(s, 'appliquer_mouvement', mouvement('LNG-Q', 'sortie', 1, { p_reference: `LNG-${i}` }))).then(r => { terminees++; return r }))
    await attendreBloques(file.map(s => s.pid))

    // Le verrou d'un article ne gele ni les autres articles, ni les lectures, ni la creation d'OR.
    const [libre, lecteur] = [await ouvrir(u.tech), await ouvrir(u.lecteur)]
    let debut = performance.now()
    assert.equal((await rpc(libre, 'appliquer_mouvement', mouvement('LNG-R', 'sortie', 1))).stock, 99)
    assert.equal((await lecteur.query(`SELECT stock FROM public.stock_overrides WHERE article_id = 'LNG-Q'`)).rows[0].stock, 100, 'lecture du dernier etat valide')
    assert.ok((await rpc(libre, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'LNG' } })).numero)
    assert.ok(performance.now() - debut < 1000, `operations independantes ralenties : ${(performance.now() - debut).toFixed(0)} ms`)

    // Un poste qui borne son attente recoit une erreur codee et n'ecrit rien.
    for (const [reglage, code] of [['lock_timeout', '55P03'], ['statement_timeout', '57014']]) {
      await libre.query(`SET ${reglage} = 200`)
      debut = performance.now()
      await assert.rejects(rpc(libre, 'appliquer_mouvement', mouvement('LNG-Q', 'sortie', 1, { p_reference: 'LNG-PRESSE' })), e => e.code === code)
      assert.ok(performance.now() - debut < 1500)
      await libre.query(`RESET ${reglage}`)
    }
    await pause(1200)
    assert.equal(terminees, 0, 'personne ne passe tant que la transaction longue tient l\'article')
    const [{ fonctions_bornees, roles_bornes }] = await base.sql(`SELECT
      (SELECT count(*)::int FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proconfig::text ~ '(lock|statement)_timeout') AS fonctions_bornees,
      (SELECT count(*)::int FROM pg_roles WHERE rolname IN ('authenticated', 'authenticator') AND rolconfig::text ~ '(lock|statement)_timeout') AS roles_bornes`)
    t.diagnostic(`attente sans delai cote client : toujours bloquee apres ${(performance.now() - debut).toFixed(0)} ms ; ` +
      `${fonctions_bornees} fonction(s) et ${roles_bornes} role(s) local(aux) fixent un lock_timeout/statement_timeout`)

    await lent.query('COMMIT')
    debut = performance.now()
    const issues = await Promise.all(attentes)
    t.diagnostic(`verrou relache : les 15 postes en attente servis en ${(performance.now() - debut).toFixed(0)} ms`)
    assert.deepEqual(issues.filter(r => !r.ok).map(r => `${r.erreur.code} ${r.erreur.message}`), [])
    assert.deepEqual(issues.map(r => r.valeur.stock).sort((a, b) => a - b), Array.from({ length: 15 }, (_, i) => 84 + i), 'chacun sort sa piece, une seule fois')
    assert.ok(performance.now() - debut < PIRE_TEMPS_MAX_MS)
    assert.equal(await compter('mouvements', 'reference', 'LNG-PRESSE'), 0)
    assert.equal(await stockDe('LNG-Q'), 84)
    await verifierCoherence(SITE, 'LNG-', () => 0)
  }))

  test('charge mixte sur 8 articles et 6 OR : aucun interblocage, aucune sortie de piece perdue ou doublee', { timeout: 60_000 }, isole(async t => {
    const NB_ARTICLES = 8, NB_ORDRES = 6, NB_CONNEXIONS = 20, OPS = 60
    const articles = Array.from({ length: NB_ARTICLES }, (_, i) => `MIX-${i}`)
    const semeur = await ouvrir(u.mag)
    for (const a of articles) await rpc(semeur, 'appliquer_mouvement', mouvement(a, 'entree', 40, { p_stock_initial: 0, p_prix_unitaire: 3.2 }))
    const ordres = []
    for (let i = 0; i < NB_ORDRES; i++) {
      ordres.push(await rpc(semeur, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: `MIX-${i}`, pieces: articles.map(a => ({ id: a, name: a, qte: 1 })) } }))
    }
    const sessions = await ouvrirPlusieurs(NB_CONNEXIONS, [u.mag, u.magPrep, u.admin, u.tech, u.prep])
    const peutCorriger = w => w % 5 < 3
    const compteurs = { sorties: new Map(), majs: new Map(), creations: 0 }
    const erreurs = [], codes = {}
    const plus = (carte, cle) => carte.set(cle, (carte.get(cle) ?? 0) + 1)
    await Promise.all(sessions.map(async (s, w) => {
      const hasard = alea(1000 + w), entier = n => Math.floor(hasard() * n)
      for (let k = 0; k < OPS; k++) {
        const a = articles[entier(NB_ARTICLES)], o = ordres[entier(NB_ORDRES)], tirage = entier(100)
        let r
        if (tirage < 25) r = await issue(rpc(s, 'appliquer_mouvement', mouvement(a, hasard() < 0.5 ? 'entree' : 'sortie', 1 + entier(3))))
        else if (tirage < 45) {        // lot dont les lignes arrivent dans un ordre quelconque, avec doublons
          const lignes = Array.from({ length: 4 }, () => ({ article_id: articles[entier(NB_ARTICLES)], article_name: 'M', quantite: 1, type: hasard() < 0.6 ? 'entree' : 'sortie' }))
          r = await issue(rpc(s, 'appliquer_mouvements', { p_site: SITE, p_lignes: lignes }))
        } else if (tirage < 65) {
          r = await issue(rpc(s, 'sortir_piece_ordre', { p_ordre_id: o.id, p_article_id: a }))
          if (r.ok) plus(compteurs.sorties, `${o.id}/${a}`)
        } else if (tirage < 80) {
          const { rows: [{ version }] } = await s.query(`SELECT version FROM public.ordres_reparation WHERE id = $1`, [o.id])
          r = await issue(rpc(s, 'maj_ordre_reparation', { p_id: o.id, p_version_attendue: version, p_modifs: { notes: `poste ${w} op ${k}`, statut: 'en_cours' } }))
          if (r.ok) plus(compteurs.majs, o.id)
        } else if (tirage < 88 && peutCorriger(w)) r = await issue(rpc(s, 'corriger_stock', { p_site: SITE, p_article_id: a, p_nouveau_stock: 30 + entier(20), p_motif: 'comptage' }))
        else if (tirage < 94) r = await issue(rpc(s, 'definir_seuil', { p_article_id: a, p_site_id: SITE, p_seuil_min: entier(9), p_seuil_min_equivalence: entier(4) }))
        else { r = await issue(rpc(s, 'creer_ordre_reparation', { p_site: SITE, p_donnees: { machine: 'MIX-NOUVEAU' } })); if (r.ok) compteurs.creations++ }
        if (r.ok) continue
        codes[r.erreur.code] = (codes[r.erreur.code] ?? 0) + 1
        if (!['WMS01', 'WMS02', 'WMS04'].includes(r.erreur.code)) erreurs.push(`poste ${w} op ${k} : ${r.erreur.code} ${r.erreur.message}`)
      }
    }))
    t.diagnostic(`${NB_CONNEXIONS * OPS} operations melangees ; refus metier : ${JSON.stringify(codes)}`)
    assert.deepEqual(erreurs, [], 'seuls les refus metier (stock insuffisant, conflit de version, piece deja sortie) sont admis')
    await verifierCoherence(SITE, 'MIX-', () => 0)
    // Chaque piece d'OR est sortie au plus une fois, et chaque sortie reussie a son mouvement et son marquage.
    assert.ok(Math.max(...compteurs.sorties.values()) === 1, 'une piece est sortie deux fois')
    const enBase = await base.sql(`SELECT o.id, o.numero, o.version,
      (SELECT count(*)::int FROM jsonb_array_elements(o.pieces) p WHERE p -> 'sortie' = 'true'::jsonb) AS marquees, jsonb_array_length(o.pieces) AS pieces,
      (SELECT count(*)::int FROM public.mouvements m WHERE m.reference = o.numero) AS mouvements
      FROM public.ordres_reparation o WHERE o.id = ANY($1::bigint[]) ORDER BY o.id`, [ordres.map(o => o.id)])
    for (const o of enBase) {
      const sorties = [...compteurs.sorties.keys()].filter(c => c.startsWith(`${o.id}/`)).length
      assert.deepEqual({ marquees: o.marquees, mouvements: o.mouvements, pieces: o.pieces, version: o.version },
        { marquees: sorties, mouvements: sorties, pieces: NB_ARTICLES, version: 1 + sorties + (compteurs.majs.get(String(o.id)) ?? compteurs.majs.get(o.id) ?? 0) }, `OR ${o.numero}`)
    }
    // Numeros d'OR : uniques et sans trou pour la journee, y compris au-dela de 99.
    const numeros = (await base.sql(`SELECT numero FROM public.ordres_reparation WHERE machine LIKE 'MIX-%' ORDER BY id`)).map(l => l.numero)
    assert.equal(numeros.length, NB_ORDRES + compteurs.creations)
    assert.equal(new Set(numeros).size, numeros.length)
    for (const n of numeros) assert.match(n, /^OR\d{8}(\d{2}|[1-9]\d{2,})$/)
  }))

  test('bornes : 500 lignes passent en un appel, 501 sont refusees, un depassement d\'entier n\'ecrit rien', { timeout: 30_000 }, isole(async t => {
    const session = await ouvrir(u.mag)
    const lignes = n => Array.from({ length: n }, (_, i) => ({ article_id: i % 2 ? 'LIM-UNIQUE' : `LIM-${String(i).padStart(3, '0')}`, article_name: 'L', quantite: 1, stock_initial: 0, prix_unitaire: 1.25 }))
    const debut = performance.now()
    const r = await rpc(session, 'appliquer_mouvements', { p_site: SITE, p_type: 'entree', p_lignes: lignes(500), p_reference: 'LIM-500' })
    const duree = performance.now() - debut
    t.diagnostic(`lot de 500 lignes (250 sur le meme article, 500 lots d'achat) : ${duree.toFixed(0)} ms`)
    assert.equal(r.mouvements.length, 500)
    assert.equal(r.stocks['LIM-UNIQUE'], 250)
    assert.ok(duree <= CAS_EXTREME_MAX_MS, `lot de 500 lignes en ${duree.toFixed(0)} ms`)
    await assert.rejects(rpc(session, 'appliquer_mouvements', { p_site: SITE, p_type: 'entree', p_lignes: lignes(501), p_reference: 'LIM-501' }), e => e.code === '22023')
    assert.equal(await compter('mouvements', 'reference', 'LIM-501'), 0)
    // Quantite maximale d'un entier : refus code, rien d'ecrit, puis la meme quantite sur un stock a zero est exacte.
    const max = 2147483647
    const refus = await issue(rpc(session, 'appliquer_mouvement', mouvement('LIM-UNIQUE', 'entree', max, { p_reference: 'LIM-MAX' })))
    assert.equal(refus.ok, false, 'un stock superieur a la capacite d\'un entier doit etre refuse')
    t.diagnostic(`depassement d'entier : ${refus.erreur.code} « ${refus.erreur.message} »`)
    assert.ok(/^[0-9A-Z]{5}$/.test(refus.erreur.code ?? ''))
    assert.equal(await compter('mouvements', 'reference', 'LIM-MAX'), 0)
    assert.equal(await stockDe('LIM-UNIQUE'), 250)
    assert.equal((await rpc(session, 'appliquer_mouvement', mouvement('LIM-GROS', 'entree', max, { p_stock_initial: 0 }))).stock, max)
    assert.equal((await rpc(session, 'appliquer_mouvement', mouvement('LIM-GROS', 'sortie', max))).stock, 0)
    await verifierCoherence(SITE, 'LIM-', () => 0); await verifierLots(SITE, 'LIM-')
  }))
})
