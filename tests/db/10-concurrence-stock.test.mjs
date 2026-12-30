// Test ADVERSE : concurrence sur le stock (migration 20261226120000_fiabilite_stock).
//
// Regles verifiees (metier / securite, pas « ce que fait le code ») :
//   R1. stock final = stock initial + somme des deltas ACCEPTES (aucune mise a jour perdue, aucun fantome).
//   R2. chaque mouvement : stock_apres = stock_avant +/- quantite, quantite > 0.
//   R3. la chaine stock_avant -> stock_apres d'un article sur un site est continue.
//   R4. le stock n'est jamais negatif ; un refus (WMS01) est toujours justifie par un etat reel du stock.
//   R5. deux sites sont etanches (stock, mouvements, lots FIFO).
//   R6. l'historique tel que le client le lit (created_at decroissant) raconte la meme chaine.
//   R7. sans ligne de stock, le stock est celui du catalogue : un poste ne peut pas le decreter.
//
// Vraie concurrence : NB_CONNEXIONS connexions Postgres distinctes (un backend chacune), tenues
// bloquees ensemble derriere un verrou (« barrage ») puis liberees d'un coup. Le harnais plafonne
// max_connections a 100 : 90 appels sont en vol en meme temps, 270 par rafale.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { demarrerBase } from './harness.mjs'

const NB_CONNEXIONS = 90
const SABLE = 'clmtp_sable'
const RAIL = 'claisse_rail'
const STMF = 'stmf'
const ROLES_ECRIVAINS = ['technicien', 'magasinier', 'preparateur', 'magasinier_preparateur']
const ROLES_INVENTAIRE = new Set(['admin', 'magasinier', 'magasinier_preparateur'])
const CODES_DU_CONTRAT = new Set(['42501', '22023', 'WMS01', 'WMS02', 'WMS03', 'WMS04'])
const DELAI_TEST = 60_000

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Generateur pseudo-aleatoire deterministe (mulberry32) : les rafales sont rejouables. */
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
const auHasard = (alea, liste) => liste[Math.floor(alea() * liste.length)]

/** Appel RPC en notation nommee, comme PostgREST. */
async function rpc(client, nom, args) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(
    `SELECT public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')}) AS r`, valeurs)
  return rows[0].r
}

/** Appel RPC qui ne leve jamais : { ok, valeur } ou { ok:false, code, hint, detail, message }. */
async function appeler(client, nom, args) {
  try {
    return { ok: true, valeur: await rpc(client, nom, args), nom, args, pid: client.pidBackend }
  } catch (e) {
    return { ok: false, code: e.code, hint: e.hint, detail: e.detail, message: e.message, nom, args, pid: client.pidBackend }
  }
}

/** Meme appel dans une transaction d'isolation donnee, avec nouvel essai sur echec de serialisation. */
async function appelerEnTransaction(client, niveau, nom, args, essaisMax = 6) {
  let dernier
  for (let essai = 1; essai <= essaisMax; essai++) {
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${niveau}`)
      const valeur = await rpc(client, nom, args)
      await client.query('COMMIT')
      return { ok: true, valeur, nom, args, essais: essai }
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      dernier = { ok: false, code: e.code, hint: e.hint, detail: e.detail, message: e.message, nom, args, essais: essai }
      if (e.code !== '40001' && e.code !== '40P01') return dernier
      await pause(2 + Math.floor(Math.random() * 10))
    }
  }
  return dernier
}

/** Toutes les connexions en parallele ; chaque connexion deroule son plan en serie. */
async function tirer(clients, planDeLaConnexion) {
  const parConnexion = await Promise.all(clients.map(async (client, i) => {
    const sorties = []
    for (const etape of planDeLaConnexion(client, i)) sorties.push(await appeler(client, etape.nom, etape.args))
    return sorties
  }))
  return parConnexion.flat()
}

const parCode = resultats => {
  const compte = {}
  for (const r of resultats) { const c = r.ok ? 'ok' : (r.code ?? '?'); compte[c] = (compte[c] ?? 0) + 1 }
  return JSON.stringify(compte)
}
const delta = r => (r.args.p_type === 'entree' ? r.args.p_quantite : -r.args.p_quantite)

/** R2 + R3 + R4 sur une liste de mouvements deja ordonnee. Renvoie le stock en bout de chaine. */
function verifierChaine(mouvements, initial, etiquette) {
  let courant = initial
  for (const m of mouvements) {
    assert.ok(Number.isInteger(m.quantite) && m.quantite > 0, `${etiquette} : mouvement ${m.id} de quantite ${m.quantite}`)
    assert.equal(m.stock_avant, courant,
      `${etiquette} : chaine rompue au mouvement ${m.id} (stock_avant ${m.stock_avant}, le precedent laissait ${courant})`)
    assert.equal(m.stock_apres, m.type === 'entree' ? m.stock_avant + m.quantite : m.stock_avant - m.quantite,
      `${etiquette} : mouvement ${m.id} ${m.type} ${m.quantite} : ${m.stock_avant} -> ${m.stock_apres}`)
    assert.ok(m.stock_apres >= 0 && m.stock_avant >= 0, `${etiquette} : stock negatif au mouvement ${m.id}`)
    courant = m.stock_apres
  }
  return courant
}

describe('concurrence sur le stock (base migree)', { timeout: 180_000 }, () => {
  let base
  const clients = []
  const utilisateurs = { [SABLE]: {}, [RAIL]: {}, [STMF]: {} }
  let admin

  const lireMouvements = (site, article) => base.sql(
    `SELECT id::int AS id, type, quantite, stock_avant, stock_apres, cout_fifo::float8 AS cout_fifo, created_at
       FROM public.mouvements WHERE site_id = $1 AND article_id = $2 ORDER BY id`, [site, article])
  const lireStock = (site, article) => base.sql(
    `SELECT stock FROM public.stock_overrides WHERE site_id = $1 AND article_id = $2`, [site, article])
  const semerStock = (site, article, stock) => base.sql(
    `INSERT INTO public.stock_overrides (article_id, site_id, stock, seuil_min, seuil_min_equivalence)
     VALUES ($1, $2, $3, NULL, NULL)`, [article, site, stock])

  async function identifier(client, utilisateur) {
    const claims = JSON.stringify({ sub: utilisateur.auth_id, role: 'authenticated' })
    await client.query(
      `SELECT set_config('role', 'authenticated', false), set_config('request.jwt.claim.sub', $1, false),
              set_config('request.jwt.claim.role', 'authenticated', false), set_config('request.jwt.claims', $2, false)`,
      [utilisateur.auth_id, claims])
    client.utilisateur = utilisateur
  }
  const identifierTous = choisir => Promise.all(clients.map((c, i) => identifier(c, choisir(i))))
  /** Melange de tous les roles autorises a mouvementer, sur un site. */
  const melangeDuSite = site => i => (i % 5 === 0 ? admin : utilisateurs[site][ROLES_ECRIVAINS[i % 4]])

  /** Nombre de backends reellement bloques sur un verrou pendant l'appel `motif(`. */
  async function attendreBloques(attendus, motif, delaiMs = 20_000) {
    const fin = Date.now() + delaiMs
    let n = 0
    while (Date.now() < fin) {
      const [ligne] = await base.sql(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE state = 'active' AND wait_event_type = 'Lock' AND pid <> pg_backend_pid() AND query LIKE $1`,
        [`%public.${motif}(%`])
      n = ligne.n
      if (n >= attendus) return n
      await pause(10)
    }
    throw new Error(`barrage : seulement ${n}/${attendus} appels ${motif} bloques sur un verrou`)
  }

  /**
   * Pose un verrou dans une transaction « gardien », lance la rafale, attend que `attendus` backends
   * soient reellement bloques dans la fonction, puis libere (COMMIT ou ROLLBACK) : tous partent ensemble.
   */
  async function sousBarrage({ poser, liberer = 'COMMIT', attendus, motif }, lancer) {
    const gardien = await base.pool.connect()
    let promesse
    try {
      await gardien.query('BEGIN')
      await poser(gardien)
      promesse = lancer()
      const bloques = await attendreBloques(attendus, motif)
      await gardien.query(liberer)
      return { resultats: await promesse, bloques }
    } catch (erreur) {
      await gardien.query('ROLLBACK').catch(() => {})
      if (promesse) await promesse.catch(() => {})
      throw erreur
    } finally {
      gardien.release()
    }
  }
  const verrouLigne = (site, article) => gardien => gardien.query(
    `SELECT 1 FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2 FOR UPDATE`, [article, site])

  /**
   * Bilan complet d'une rafale d'appels appliquer_mouvement sur UN article d'UN site.
   * R1 a R4 + coherence entre ce que chaque poste a recu et ce qui est en base.
   */
  async function controler({ site, article, initial, resultats, codesToleres = [] }) {
    const etiquette = `${article}@${site}`
    const acceptes = resultats.filter(r => r.ok)
    const refuses = resultats.filter(r => !r.ok)
    const mouvements = await lireMouvements(site, article)
    const lignes = await lireStock(site, article)
    assert.equal(lignes.length, 1, `${etiquette} : ${lignes.length} ligne(s) de stock (une seule attendue)`)

    const finChaine = verifierChaine(mouvements, initial, etiquette)
    assert.equal(lignes[0].stock, finChaine, `${etiquette} : stock en base different du bout de la chaine`)
    const attendu = initial + acceptes.reduce((s, r) => s + delta(r), 0)
    assert.equal(lignes[0].stock, attendu,
      `${etiquette} : stock final ${lignes[0].stock} <> initial ${initial} + deltas acceptes (${attendu}) — ${parCode(resultats)}`)

    // Ni mouvement fantome (ecrit mais annonce en erreur), ni mouvement perdu (annonce mais absent).
    const idsBase = mouvements.map(m => m.id)
    const idsRecus = acceptes.map(r => r.valeur.mouvement.id).sort((a, b) => a - b)
    assert.deepEqual(idsRecus, idsBase, `${etiquette} : mouvements annonces aux postes <> mouvements en base`)
    const parId = new Map(mouvements.map(m => [m.id, m]))
    for (const r of acceptes) {
      const m = parId.get(r.valeur.mouvement.id)
      assert.equal(m.type, r.args.p_type, `${etiquette} : type du mouvement ${m.id}`)
      assert.equal(m.quantite, r.args.p_quantite, `${etiquette} : quantite du mouvement ${m.id}`)
      assert.equal(r.valeur.stock, m.stock_apres, `${etiquette} : stock renvoye au poste <> stock_apres du mouvement ${m.id}`)
      assert.equal(r.valeur.mouvement.stock_avant, m.stock_avant)
    }

    // Un refus n'est legitime que pour stock insuffisant, et sur un etat du stock qui a reellement existe.
    const etats = new Set([initial, ...mouvements.map(m => m.stock_apres)])
    const inattendus = refuses.filter(r => r.code !== 'WMS01' && !codesToleres.includes(r.code))
    assert.deepEqual(inattendus.map(r => `${r.code} ${r.message}`), [], `${etiquette} : erreurs inattendues`)
    for (const r of refuses.filter(x => x.code === 'WMS01')) {
      assert.equal(r.hint, 'STOCK_INSUFFISANT')
      assert.equal(r.args.p_type, 'sortie', `${etiquette} : une entree refusee pour stock insuffisant`)
      const d = JSON.parse(r.detail)
      assert.equal(d.article_id, article)
      assert.equal(d.site_id, site)
      assert.equal(d.demande, r.args.p_quantite)
      assert.ok(d.disponible < d.demande, `${etiquette} : refus alors que ${d.disponible} >= ${d.demande}`)
      assert.ok(etats.has(d.disponible), `${etiquette} : refus sur un stock (${d.disponible}) qui n'a jamais existe`)
    }
    return { mouvements, stock: lignes[0].stock, acceptes, refuses }
  }

  before(async () => {
    base = await demarrerBase()
    admin = await base.creerUtilisateur({ role: 'admin', site: SABLE })
    for (const site of [SABLE, RAIL, STMF]) {
      for (const role of ROLES_ECRIVAINS) utilisateurs[site][role] = await base.creerUtilisateur({ role, site })
    }
    for (let i = 0; i < NB_CONNEXIONS; i += 15) {
      await Promise.all(Array.from({ length: Math.min(15, NB_CONNEXIONS - i) }, async () => {
        const client = new pg.Client(base.connexion)
        client.on('error', () => {})
        await client.connect()
        clients.push(client)
        await client.query(`SET statement_timeout = '60s'`)
        client.pidBackend = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      }))
    }
    await identifierTous(melangeDuSite(SABLE))
  })
  after(async () => {
    await Promise.all(clients.map(c => c.end().catch(() => {})))
    await base?.arreter()
  })

  test(`${NB_CONNEXIONS} connexions sont ${NB_CONNEXIONS} backends distincts, tous identifies comme des utilisateurs reels`, async () => {
    assert.equal(new Set(clients.map(c => c.pidBackend)).size, NB_CONNEXIONS)
    const vus = await Promise.all(clients.map(c => c.query(`SELECT current_user AS r, auth.uid() AS uid, public.get_my_role() AS role`)))
    assert.ok(vus.every(v => v.rows[0].r === 'authenticated' && v.rows[0].uid && v.rows[0].role))
    assert.deepEqual([...new Set(vus.map(v => v.rows[0].role))].sort(), ['admin', ...ROLES_ECRIVAINS].sort())
  })

  test('270 entrees et sorties melees sur le meme article, 90 appels bloques ensemble puis liberes : aucune mise a jour perdue', { timeout: DELAI_TEST }, async () => {
    const article = 'CONC-MELANGE', initial = 40
    await semerStock(SABLE, article, initial)
    await identifierTous(melangeDuSite(SABLE))
    const alea = generateur(20261226)
    const plans = clients.map(() => Array.from({ length: 3 }, () => ({
      nom: 'appliquer_mouvement',
      args: { p_site: SABLE, p_article_id: article, p_article_name: 'Filtre', p_type: alea() < 0.5 ? 'entree' : 'sortie', p_quantite: entier(alea, 1, 9) },
    })))
    const { resultats, bloques } = await sousBarrage(
      { poser: verrouLigne(SABLE, article), attendus: NB_CONNEXIONS, motif: 'appliquer_mouvement' },
      () => tirer(clients, (_c, i) => plans[i]))
    assert.equal(bloques, NB_CONNEXIONS, 'les 90 appels devaient etre dans la fonction en meme temps')
    assert.equal(resultats.length, 3 * NB_CONNEXIONS)
    const bilan = await controler({ site: SABLE, article, initial, resultats })
    assert.ok(bilan.acceptes.length >= 200, `trop peu d'appels acceptes pour que le test prouve quelque chose : ${parCode(resultats)}`)
    // Un backend peut voir ses 3 sorties refusees (stock insuffisant) selon l'ordre des verrous : refus legitimes, deja verifies par controler().
    assert.equal(new Set([...bilan.acceptes, ...bilan.refuses].map(r => r.pid)).size, NB_CONNEXIONS, 'chaque backend a recu une reponse, acceptee ou refusee pour stock insuffisant')
  })

  test('survente : stock 50, 90 sorties simultanees d\'une piece → exactement 50 acceptees, 40 refusees, stock 0', { timeout: DELAI_TEST }, async () => {
    const article = 'CONC-SURVENTE', initial = 50
    await semerStock(SABLE, article, initial)
    const { resultats } = await sousBarrage(
      { poser: verrouLigne(SABLE, article), attendus: NB_CONNEXIONS, motif: 'appliquer_mouvement' },
      () => tirer(clients, () => [{ nom: 'appliquer_mouvement', args: { p_site: SABLE, p_article_id: article, p_article_name: 'Courroie', p_type: 'sortie', p_quantite: 1 } }]))
    const bilan = await controler({ site: SABLE, article, initial, resultats })
    assert.equal(bilan.acceptes.length, 50, parCode(resultats))
    assert.equal(bilan.refuses.length, 40, parCode(resultats))
    assert.equal(bilan.stock, 0)
    for (const r of bilan.refuses) assert.equal(JSON.parse(r.detail).disponible, 0, 'un refus avant epuisement du stock est abusif')
  })

  test('survente a quantites variables (sorties seules) : jamais sous zero, aucun refus abusif', { timeout: DELAI_TEST }, async () => {
    const article = 'CONC-SURVENTE-VAR', initial = 300
    await semerStock(SABLE, article, initial)
    const alea = generateur(7)
    const plans = clients.map(() => Array.from({ length: 2 }, () => ({
      nom: 'appliquer_mouvement',
      args: { p_site: SABLE, p_article_id: article, p_article_name: 'Joint', p_type: 'sortie', p_quantite: entier(alea, 1, 12) },
    })))
    const { resultats } = await sousBarrage(
      { poser: verrouLigne(SABLE, article), attendus: NB_CONNEXIONS, motif: 'appliquer_mouvement' },
      () => tirer(clients, (_c, i) => plans[i]))
    const bilan = await controler({ site: SABLE, article, initial, resultats })
    assert.ok(bilan.refuses.length > 0, 'le scenario devait epuiser le stock')
    // Le stock ne fait que baisser : une demande refusee depassait forcement le stock final.
    for (const r of bilan.refuses) {
      assert.ok(r.args.p_quantite > bilan.stock, `sortie de ${r.args.p_quantite} refusee alors qu'il reste ${bilan.stock}`)
    }
  })

  test('course a la creation : 90 premiers mouvements simultanes sur 10 articles sans ligne de stock', { timeout: DELAI_TEST }, async () => {
    const initial = 10
    const alea = generateur(99)
    for (let k = 1; k <= 10; k++) {
      const article = `CREA-${String(k).padStart(2, '0')}`
      const resultats = await tirer(clients, () => [{
        nom: 'appliquer_mouvement',
        args: { p_site: SABLE, p_article_id: article, p_article_name: 'Neuf', p_type: alea() < 0.5 ? 'entree' : 'sortie', p_quantite: entier(alea, 1, 4), p_stock_initial: initial },
      }])
      await controler({ site: SABLE, article, initial, resultats })
    }
    const [{ n }] = await base.sql(`SELECT count(*)::int AS n FROM public.stock_overrides WHERE article_id LIKE 'CREA-%'`)
    assert.equal(n, 10)
  })

  test('course a la creation, cas le plus dur : 90 appels attendent une insertion concurrente qui est ANNULEE, puis creent tous la ligne en meme temps', { timeout: DELAI_TEST }, async () => {
    const article = 'CREA-ANNULEE', initial = 25
    const alea = generateur(3)
    const { resultats, bloques } = await sousBarrage(
      { poser: g => g.query(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ($1, $2, 999)`, [article, SABLE]),
        liberer: 'ROLLBACK', attendus: NB_CONNEXIONS, motif: 'appliquer_mouvement' },
      () => tirer(clients, () => [{
        nom: 'appliquer_mouvement',
        args: { p_site: SABLE, p_article_id: article, p_article_name: 'Neuf', p_type: alea() < 0.4 ? 'entree' : 'sortie', p_quantite: entier(alea, 1, 3), p_stock_initial: initial },
      }]))
    assert.equal(bloques, NB_CONNEXIONS)
    await controler({ site: SABLE, article, initial, resultats })
  })

  test('course a la creation : si un autre poste a cree la ligne entre-temps, son stock fait foi (p_stock_initial ignore)', { timeout: DELAI_TEST }, async () => {
    const article = 'CREA-DEVANCEE'
    const { resultats } = await sousBarrage(
      { poser: g => g.query(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ($1, $2, 37)`, [article, SABLE]),
        liberer: 'COMMIT', attendus: NB_CONNEXIONS, motif: 'appliquer_mouvement' },
      () => tirer(clients, (_c, i) => [{
        nom: 'appliquer_mouvement',
        args: { p_site: SABLE, p_article_id: article, p_article_name: 'Neuf', p_type: 'sortie', p_quantite: 1, p_stock_initial: 5 + i },
      }]))
    const bilan = await controler({ site: SABLE, article, initial: 37, resultats })
    assert.equal(bilan.acceptes.length, 37)
    assert.equal(bilan.stock, 0)
  })

  test('meme article sur trois sites en parallele : stocks, mouvements et lots FIFO etanches', { timeout: DELAI_TEST }, async () => {
    const article = 'MULTI-SITES'
    const sites = [SABLE, RAIL, STMF]
    const initial = { [SABLE]: 0, [RAIL]: 100, [STMF]: 60 }
    const siteDe = i => sites[Math.floor(i / 30)]
    // 30 connexions par site : 5 admins (qui agissent sur le site du groupe) + 25 utilisateurs du site.
    // Sur clmtp_sable (entrees valorisees) : magasinier et magasinier_preparateur seulement. Un technicien ou un
    // preparateur ne cree pas de lot (cf. 14-matrice-roles) ; ils restent presents sur les deux autres sites.
    const rolesDe = site => (site === SABLE ? ['magasinier', 'magasinier_preparateur'] : ROLES_ECRIVAINS)
    await identifierTous(i => (i % 30 < 5 ? admin : utilisateurs[siteDe(i)][rolesDe(siteDe(i))[i % rolesDe(siteDe(i)).length]]))
    const alea = generateur(424242)
    const plans = clients.map((client, i) => {
      const site = siteDe(i)
      const plan = Array.from({ length: 3 }, () => {
        const type = alea() < 0.5 ? 'entree' : 'sortie'
        const args = { p_site: site, p_article_id: article, p_article_name: 'Commun', p_type: type, p_quantite: entier(alea, 1, 6), p_stock_initial: initial[site] }
        // Sur clmtp_sable toute entree est valorisee : tout le stock y est couvert par des lots.
        if (site === SABLE && type === 'entree') args.p_prix_unitaire = (entier(alea, 100, 9999) / 100).toFixed(2)
        return { nom: 'appliquer_mouvement', args }
      })
      // Intrusion : un non-admin tente le meme article sur un AUTRE site, au milieu de la rafale.
      if (client.utilisateur.role !== 'admin') {
        const autre = sites[(sites.indexOf(site) + 1 + (i % 2)) % 3]
        plan.splice(1, 0, { intrusion: true, nom: 'appliquer_mouvement', args: { p_site: autre, p_article_id: article, p_article_name: 'Commun', p_type: 'entree', p_quantite: 1000, p_prix_unitaire: '0.01' } })
      }
      return plan
    })
    const resultats = await tirer(clients, (_c, i) => plans[i])
    await identifierTous(melangeDuSite(SABLE))

    const intrusions = resultats.filter(r => r.args.p_quantite === 1000)
    assert.equal(intrusions.length, 75)
    assert.deepEqual([...new Set(intrusions.map(r => `${r.ok ? 'ok' : r.code}/${r.hint}`))], ['42501/SITE_INTERDIT'])

    const bilans = {}
    for (const site of sites) {
      bilans[site] = await controler({
        site, article, initial: initial[site],
        resultats: resultats.filter(r => r.args.p_site === site && r.args.p_quantite !== 1000) })
      assert.ok(bilans[site].acceptes.length >= 60, `${site} : ${parCode(resultats.filter(r => r.args.p_site === site))}`)
    }
    assert.equal((await base.sql(`SELECT count(*)::int AS n FROM public.stock_overrides WHERE article_id = $1`, [article]))[0].n, 3)

    // Lots : uniquement sur clmtp_sable ; les sorties des autres sites ne les ont ni consommes ni valorises.
    const lots = await base.sql(
      `SELECT id::int AS id, site_id, qty_initiale, qty_restante, clos, prix_unitaire::float8 AS prix
         FROM public.lots_achat WHERE article_id = $1 ORDER BY date_achat, id`, [article])
    assert.deepEqual([...new Set(lots.map(l => l.site_id))], [SABLE])
    for (const site of [RAIL, STMF]) {
      assert.ok(bilans[site].mouvements.every(m => m.cout_fifo === 0), `${site} : une sortie a ete valorisee avec les lots d'un autre site`)
    }
    // FIFO sur clmtp_sable : conservation des quantites et de la valeur, ordre respecte.
    const entreesSable = bilans[SABLE].acceptes.filter(r => r.args.p_type === 'entree')
    assert.equal(lots.length, entreesSable.length, 'un lot par entree valorisee')
    for (const l of lots) {
      assert.ok(l.qty_restante >= 0 && l.qty_restante <= l.qty_initiale, `lot ${l.id} : restant ${l.qty_restante}/${l.qty_initiale}`)
      assert.equal(l.clos, l.qty_restante === 0, `lot ${l.id} : clos=${l.clos} avec ${l.qty_restante} restant`)
    }
    assert.equal(lots.reduce((s, l) => s + l.qty_restante, 0), bilans[SABLE].stock, 'somme des restes de lots <> stock')
    const entame = lots.findIndex(l => l.qty_restante > 0)
    if (entame >= 0) {
      assert.ok(lots.slice(entame + 1).every(l => l.qty_restante === l.qty_initiale), 'un lot plus recent a ete entame avant un lot plus ancien')
    }
    const [valeur] = await base.sql(
      `SELECT (SELECT COALESCE(sum(cout_fifo), 0) FROM public.mouvements WHERE article_id = $1 AND site_id = $2 AND type = 'sortie')
            = (SELECT COALESCE(sum((qty_initiale - qty_restante) * prix_unitaire), 0) FROM public.lots_achat WHERE article_id = $1 AND site_id = $2) AS egal,
              (SELECT COALESCE(sum(cout_fifo), 0)::text FROM public.mouvements WHERE article_id = $1 AND site_id = $2 AND type = 'sortie') AS sorti,
              (SELECT COALESCE(sum((qty_initiale - qty_restante) * prix_unitaire), 0)::text FROM public.lots_achat WHERE article_id = $1 AND site_id = $2) AS consomme`,
      [article, SABLE])
    assert.equal(valeur.egal, true, `valeur FIFO sortie ${valeur.sorti} <> valeur consommee dans les lots ${valeur.consomme}`)
  })

  test('mouvements unitaires, lots tout-ou-rien croises et corrections d\'inventaire en parallele : pas d\'interblocage, chaines continues', { timeout: DELAI_TEST }, async () => {
    const articles = ['MIX-A', 'MIX-B', 'MIX-C', 'MIX-D']
    const initial = 30
    for (const a of articles) await semerStock(SABLE, a, initial)
    await identifierTous(melangeDuSite(SABLE))
    const alea = generateur(1337)
    const plans = clients.map(client => Array.from({ length: 3 }, () => {
      const tirage = alea()
      if (tirage < 0.15 && ROLES_INVENTAIRE.has(client.utilisateur.role)) {
        return { nom: 'corriger_stock', args: { p_site: SABLE, p_article_id: auHasard(alea, articles), p_nouveau_stock: entier(alea, 0, 60), p_motif: 'comptage' } }
      }
      if (tirage < 0.55) {
        // Lot : 2 a 6 lignes, articles dans un ordre quelconque, doublons compris (ordre de verrouillage adverse).
        const lignes = Array.from({ length: entier(alea, 2, 6) }, () => ({
          article_id: auHasard(alea, articles), article_name: 'Mix', quantite: entier(alea, 1, 8), type: alea() < 0.5 ? 'entree' : 'sortie' }))
        return { nom: 'appliquer_mouvements', args: { p_site: SABLE, p_lignes: lignes, p_motif: 'lot', p_consommer_fifo: false } }
      }
      return { nom: 'appliquer_mouvement', args: { p_site: SABLE, p_article_id: auHasard(alea, articles), p_article_name: 'Mix', p_type: alea() < 0.5 ? 'entree' : 'sortie', p_quantite: entier(alea, 1, 8) } }
    }))
    const { resultats } = await sousBarrage(
      { poser: g => g.query(`SELECT 1 FROM public.stock_overrides WHERE article_id LIKE 'MIX-%' AND site_id = $1 FOR UPDATE`, [SABLE]),
        attendus: NB_CONNEXIONS, motif: '%' },   // '%' : n'importe laquelle des trois fonctions
      () => tirer(clients, (_c, i) => plans[i]))

    const inattendus = resultats.filter(r => !r.ok && r.code !== 'WMS01')
    assert.deepEqual(inattendus.map(r => `${r.nom} ${r.code} ${r.message}`), [], `erreurs inattendues — ${parCode(resultats)}`)
    for (const nom of ['appliquer_mouvement', 'appliquer_mouvements', 'corriger_stock']) {
      assert.ok(resultats.filter(r => r.nom === nom && r.ok).length >= 10, `${nom} : trop peu d'appels acceptes — ${parCode(resultats.filter(r => r.nom === nom))}`)
    }

    // Chaine par article, et stock en base = bout de chaine.
    const tous = new Map()
    for (const a of articles) {
      const mouvements = await lireMouvements(SABLE, a)
      const fin = verifierChaine(mouvements, initial, `${a}@${SABLE}`)
      assert.equal((await lireStock(SABLE, a))[0].stock, fin, `${a} : stock en base <> bout de chaine`)
      for (const m of mouvements) tous.set(m.id, { ...m, article_id: a })
    }
    // Ce que les postes ont recu = ce qui est en base (un lot refuse ne laisse RIEN).
    const idsRecus = []
    for (const r of resultats.filter(x => x.ok)) {
      if (r.nom === 'appliquer_mouvements') {
        assert.equal(r.valeur.mouvements.length, r.args.p_lignes.length)
        const dernierParArticle = {}
        r.valeur.mouvements.forEach((m, rang) => {
          const ligne = r.args.p_lignes[rang]
          assert.equal(m.article_id, ligne.article_id, 'mouvements renvoyes dans l\'ordre des lignes')
          assert.equal(m.quantite, ligne.quantite)
          assert.equal(m.type, ligne.type)
          idsRecus.push(m.id)
          if (!dernierParArticle[m.article_id] || dernierParArticle[m.article_id].id < m.id) dernierParArticle[m.article_id] = m
        })
        for (const [a, m] of Object.entries(dernierParArticle)) {
          assert.equal(r.valeur.stocks[a], m.stock_apres, `lot : stocks.${a} <> stock_apres du dernier mouvement du lot`)
        }
        // Les mouvements d'un meme lot sur un meme article se suivent sans intrus (lot atomique).
        for (const a of Object.keys(dernierParArticle)) {
          const ids = r.valeur.mouvements.filter(m => m.article_id === a).map(m => m.id).sort((x, y) => x - y)
          const chaine = [...tous.values()].filter(m => m.article_id === a).map(m => m.id)
          const debut = chaine.indexOf(ids[0])
          assert.deepEqual(chaine.slice(debut, debut + ids.length), ids, `lot : un autre poste s'est intercale dans l'article ${a}`)
        }
      } else if (r.nom === 'corriger_stock') {
        if (r.valeur.mouvement) {
          idsRecus.push(r.valeur.mouvement.id)
          assert.equal(tous.get(r.valeur.mouvement.id).stock_apres, r.args.p_nouveau_stock, 'correction : le stock compte doit etre celui pose')
        }
        assert.equal(r.valeur.stock, r.args.p_nouveau_stock)
      } else {
        idsRecus.push(r.valeur.mouvement.id)
        assert.equal(r.valeur.stock, tous.get(r.valeur.mouvement.id).stock_apres)
      }
    }
    assert.deepEqual(idsRecus.sort((a, b) => a - b), [...tous.keys()].sort((a, b) => a - b), 'mouvements annonces <> mouvements en base')
  })

  test('suppressions de la ligne de stock pendant une rafale de mouvements : ni erreur parasite, ni doublon, ni rupture inexpliquee', { timeout: DELAI_TEST }, async () => {
    const article = 'SUPPR-RAFALE', catalogue = 20
    // 60 postes mouvementent (tous annoncent le meme stock catalogue), 30 magasiniers suppriment la ligne.
    await identifierTous(i => (i < 60 ? melangeDuSite(SABLE)(i) : utilisateurs[SABLE].magasinier))
    const alea = generateur(5150)
    const plans = clients.map((_c, i) => (i < 60
      ? Array.from({ length: 4 }, () => ({ nom: 'appliquer_mouvement', args: { p_site: SABLE, p_article_id: article, p_article_name: 'Volatil', p_type: alea() < 0.5 ? 'entree' : 'sortie', p_quantite: entier(alea, 1, 5), p_stock_initial: catalogue } }))
      : Array.from({ length: 2 }, () => ({ nom: 'supprimer_stock', args: { p_site: SABLE, p_article_id: article } }))))
    const resultats = await tirer(clients, (_c, i) => plans[i])
    await identifierTous(melangeDuSite(SABLE))

    const inattendus = resultats.filter(r => !r.ok && r.code !== 'WMS01')
    assert.deepEqual(inattendus.map(r => `${r.nom} ${r.code} ${r.message}`), [], parCode(resultats))
    const suppressions = resultats.filter(r => r.nom === 'supprimer_stock' && r.valeur === true).length
    const mouvements = await lireMouvements(SABLE, article)
    // Les mouvements de reprise (reference 'REPRISE') sont ecrits par le serveur quand la ligne de stock est recreee
    // apres une suppression : ils ne correspondent a aucun appel, mais comptent dans la chaine verifiee ci-dessous.
    const reprises = new Set((await base.sql(`SELECT id::int AS id FROM public.mouvements WHERE article_id = $1 AND reference = 'REPRISE'`, [article])).map(m => m.id))
    assert.deepEqual(mouvements.filter(m => !reprises.has(m.id)).map(m => m.id),
      resultats.filter(r => r.nom === 'appliquer_mouvement' && r.ok).map(r => r.valeur.mouvement.id).sort((a, b) => a - b))
    let courant = catalogue, ruptures = 0
    for (const m of mouvements) {
      if (m.stock_avant !== courant) {
        ruptures++
        assert.equal(m.stock_avant, catalogue, `mouvement ${m.id} : repart de ${m.stock_avant}, ni la suite (${courant}) ni le catalogue (${catalogue})`)
      }
      assert.equal(m.stock_apres, m.type === 'entree' ? m.stock_avant + m.quantite : m.stock_avant - m.quantite)
      assert.ok(m.stock_apres >= 0)
      courant = m.stock_apres
    }
    assert.ok(ruptures <= suppressions, `${ruptures} retours au catalogue pour ${suppressions} suppressions`)
    const lignes = await lireStock(SABLE, article)
    assert.ok(lignes.length <= 1)
    if (lignes.length === 1) assert.equal(lignes[0].stock, courant, 'la ligne restante doit porter le stock du dernier mouvement')
  })

  for (const niveau of ['REPEATABLE READ', 'SERIALIZABLE']) {
    test(`appels faits dans une transaction ${niveau} : des echecs de serialisation sont permis, jamais une incoherence ni une boucle`, { timeout: DELAI_TEST }, async () => {
      const existant = `ISO-${niveau.slice(0, 3)}-EXISTANT`, neuf = `ISO-${niveau.slice(0, 3)}-NEUF`
      await semerStock(SABLE, existant, 100)
      const alea = generateur(niveau.length)
      const plans = clients.map((_c, i) => ({
        p_site: SABLE, p_article_id: i % 2 ? existant : neuf, p_article_name: 'Iso',
        p_type: alea() < 0.5 ? 'entree' : 'sortie', p_quantite: entier(alea, 1, 5), p_stock_initial: 15 }))
      const resultats = await Promise.all(clients.map((c, i) => appelerEnTransaction(c, niveau, 'appliquer_mouvement', plans[i])))
      await controler({ site: SABLE, article: existant, initial: 100, resultats: resultats.filter(r => r.args.p_article_id === existant), codesToleres: ['40001'] })
      const surNeuf = resultats.filter(r => r.args.p_article_id === neuf)
      if (surNeuf.some(r => r.ok)) await controler({ site: SABLE, article: neuf, initial: 15, resultats: surNeuf, codesToleres: ['40001'] })
      assert.ok(resultats.some(r => r.ok), `aucun appel n'a abouti malgre les nouveaux essais : ${parCode(resultats)}`)
    })
  }

  test('parametres invalides tires en rafale : refuses (22023) sans creer de ligne de stock ni de mouvement', { timeout: DELAI_TEST }, async () => {
    const article = 'INVALIDE-1'
    const variantes = [
      { p_type: 'sortie', p_quantite: 0 }, { p_type: 'entree', p_quantite: -3 }, { p_type: 'entree', p_quantite: null },
      { p_type: 'transfert', p_quantite: 1 }, { p_type: null, p_quantite: 1 }, { p_type: 'entree', p_quantite: 1, p_prix_unitaire: '-0.01' }]
    const resultats = await tirer(clients, (_c, i) => [{
      nom: 'appliquer_mouvement',
      args: { p_site: SABLE, p_article_id: article, p_article_name: 'X', p_stock_initial: 10, ...variantes[i % variantes.length] } }])
    assert.deepEqual([...new Set(resultats.map(r => `${r.ok ? 'ok' : r.code}/${r.hint}`))], ['22023/PARAMETRE_INVALIDE'])
    assert.equal((await lireStock(SABLE, article)).length, 0)
    assert.equal((await lireMouvements(SABLE, article)).length, 0)
  })

  // ── Attentes metier que la migration ne tient pas forcement ─────────────────

  test('R6 — l\'historique lu comme le client (created_at decroissant) reste une chaine coherente quand un lot en attente se termine apres un mouvement plus recent', { timeout: DELAI_TEST }, async () => {
    const [autre, article] = ['CHRONO-A', 'CHRONO-Z']
    await semerStock(SABLE, autre, 10)
    await semerStock(SABLE, article, 10)
    const [posteLot, posteSeul] = clients
    // Un lot [CHRONO-A, CHRONO-Z] demarre mais attend CHRONO-A, tenu par une autre transaction en cours.
    const gardien = await base.pool.connect()
    let lot, seul
    try {
      await gardien.query('BEGIN')
      await verrouLigne(SABLE, autre)(gardien)
      const promesseLot = appeler(posteLot, 'appliquer_mouvements', {
        p_site: SABLE, p_type: 'sortie', p_motif: 'lot lent',
        p_lignes: [{ article_id: autre, article_name: 'A', quantite: 1 }, { article_id: article, article_name: 'Z', quantite: 1 }] })
      await attendreBloques(1, 'appliquer_mouvements')
      await pause(60)
      // Pendant ce temps un autre poste sort 3 pieces de CHRONO-Z : 10 -> 7, valide et rendu au poste.
      seul = await appeler(posteSeul, 'appliquer_mouvement', { p_site: SABLE, p_article_id: article, p_article_name: 'Z', p_type: 'sortie', p_quantite: 3 })
      await gardien.query('COMMIT')
      lot = await promesseLot
    } finally {
      await gardien.query('ROLLBACK').catch(() => {})
      gardien.release()
    }
    assert.equal(seul.ok, true, seul.message)
    assert.equal(lot.ok, true, lot.message)
    // Le stock lui-meme est juste : 10 - 3 - 1.
    assert.equal((await lireStock(SABLE, article))[0].stock, 6)
    assert.equal(verifierChaine(await lireMouvements(SABLE, article), 10, 'par id'), 6)

    // Lecture du client : src/db.js getMouvements() → .order('created_at', { ascending: false }).
    const historique = await base.sql(
      `SELECT id::int AS id, type, quantite, stock_avant, stock_apres, created_at
         FROM public.mouvements WHERE site_id = $1 AND article_id = $2 ORDER BY created_at DESC, id DESC`, [SABLE, article])
    const lisible = historique.map(m => `#${m.id} ${m.stock_avant}->${m.stock_apres} @${m.created_at.toISOString()}`).join(' | ')
    assert.equal(historique[0].stock_apres, 6,
      `le mouvement affiche comme le plus recent doit laisser le stock actuel (6) ; historique du plus recent au plus ancien : ${lisible}`)
    verifierChaine([...historique].reverse(), 10, 'par created_at')
  })

  test('R6 — rafale : aucun mouvement n\'est date AVANT un mouvement qui le precede dans la chaine du stock', { timeout: DELAI_TEST }, async () => {
    const article = 'CHRONO-RAFALE'
    await semerStock(SABLE, article, 1000)
    const { resultats } = await sousBarrage(
      { poser: verrouLigne(SABLE, article), attendus: NB_CONNEXIONS, motif: 'appliquer_mouvement' },
      () => tirer(clients, () => Array.from({ length: 2 }, () => ({ nom: 'appliquer_mouvement', args: { p_site: SABLE, p_article_id: article, p_article_name: 'Z', p_type: 'sortie', p_quantite: 1 } }))))
    assert.ok(resultats.every(r => r.ok), parCode(resultats))
    const mouvements = await lireMouvements(SABLE, article)   // ordre de la chaine (verifie plus haut : par id)
    verifierChaine(mouvements, 1000, article)
    const inversions = mouvements.filter((m, i) => i > 0 && m.created_at < mouvements[i - 1].created_at)
    assert.equal(inversions.length, 0,
      `${inversions.length}/${mouvements.length} mouvements dates avant leur predecesseur dans la chaine ` +
      `(ex. #${inversions[0]?.id} ${inversions[0]?.stock_avant}->${inversions[0]?.stock_apres} @${inversions[0]?.created_at.toISOString()})`)
  })

  test('R7 — un poste ne peut pas decreter le stock d\'un article sans ligne : le catalogue du site (table catalogues) fait foi', { timeout: DELAI_TEST }, async () => {
    const article = 'CATA-MENSONGE'
    await base.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, stock) VALUES ($1, $2, 'Filtre STMF', 12)`, [STMF, article])
    // Un technicien n'a pas le droit de corriger un stock (corriger_stock : 42501 ROLE_INTERDIT)...
    const technicien = utilisateurs[STMF].technicien
    const correction = await base.commeUtilisateur(technicien, c => appeler(c, 'corriger_stock', { p_site: STMF, p_article_id: article, p_nouveau_stock: 500 }))
    assert.equal(`${correction.code}/${correction.hint}`, '42501/ROLE_INTERDIT')
    // ... il ne doit donc pas pouvoir sortir 20 pieces d'un article dont le catalogue dit 12 en annoncant 500.
    const sortie = await base.commeUtilisateur(technicien, c => appeler(c, 'appliquer_mouvement', {
      p_site: STMF, p_article_id: article, p_article_name: 'Filtre STMF', p_type: 'sortie', p_quantite: 20, p_stock_initial: 500 }))
    const lignes = await lireStock(STMF, article)
    assert.equal(sortie.ok, false,
      `sortie de 20 acceptee sur un article au stock catalogue de 12 ; stock en base : ${lignes[0]?.stock}, mouvement : ${JSON.stringify(sortie.valeur?.mouvement)}`)
    assert.equal(`${sortie.code}/${sortie.hint}`, 'WMS01/STOCK_INSUFFISANT')
    assert.equal(lignes.length, 0)
  })

  test('R7 — course a la creation entre postes qui n\'annoncent pas le meme stock initial : pas plus de sorties que le stock du catalogue', { timeout: DELAI_TEST }, async () => {
    await identifierTous(i => utilisateurs[STMF][ROLES_ECRIVAINS[i % 4]])
    // Le gagnant de la course est aleatoire : six articles, pour que le resultat ne tienne pas a la chance.
    const constats = []
    for (let k = 1; k <= 6; k++) {
      const article = `CATA-COURSE-${k}`
      await base.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, stock) VALUES ($1, $2, 'Plaquette STMF', 12)`, [STMF, article])
      // Un poste sur deux a un catalogue a jour (12), l'autre un ecran perime ou falsifie (500).
      const resultats = await tirer(clients, (_c, i) => [{
        nom: 'appliquer_mouvement',
        args: { p_site: STMF, p_article_id: article, p_article_name: 'Plaquette STMF', p_type: 'sortie', p_quantite: 1, p_stock_initial: (i + k) % 2 ? 12 : 500 } }])
      const [ligne] = await lireStock(STMF, article)
      constats.push({ article, acceptees: resultats.filter(r => r.ok).length, stock: ligne?.stock })
    }
    await identifierTous(melangeDuSite(SABLE))
    assert.deepEqual(constats.filter(c => c.acceptees !== 12 || c.stock !== 0), [],
      'articles ou plus de 12 sorties ont ete acceptees pour un stock catalogue de 12')
  })

  test('volume : 8 lots de 500 lignes (maximum du contrat) et 82 postes en mouvements unitaires sur les memes articles', { timeout: DELAI_TEST }, async () => {
    const articles = ['VOL-A', 'VOL-B', 'VOL-C'], initial = 100_000
    for (const a of articles) await semerStock(SABLE, a, initial)
    const alea = generateur(500)
    const ligne = () => ({ article_id: auHasard(alea, articles), article_name: 'Vol', quantite: entier(alea, 1, 3), type: alea() < 0.5 ? 'entree' : 'sortie' })
    const plans = clients.map((_c, i) => (i < 8
      ? [{ nom: 'appliquer_mouvements', args: { p_site: SABLE, p_lignes: Array.from({ length: 500 }, ligne), p_consommer_fifo: false } }]
      : Array.from({ length: 5 }, () => { const l = ligne(); return { nom: 'appliquer_mouvement', args: { p_site: SABLE, p_article_id: l.article_id, p_article_name: 'Vol', p_type: l.type, p_quantite: l.quantite } } })))
    const debut = Date.now()
    const resultats = await tirer(clients, (_c, i) => plans[i])
    const duree = Date.now() - debut
    assert.deepEqual(resultats.filter(r => !r.ok).map(r => `${r.nom} ${r.code} ${r.message}`), [])
    const attendu = Object.fromEntries(articles.map(a => [a, initial]))
    for (const r of resultats) {
      for (const l of (r.nom === 'appliquer_mouvements' ? r.args.p_lignes : [{ article_id: r.args.p_article_id, type: r.args.p_type, quantite: r.args.p_quantite }])) {
        attendu[l.article_id] += l.type === 'entree' ? l.quantite : -l.quantite
      }
    }
    let total = 0
    for (const a of articles) {
      const mouvements = await lireMouvements(SABLE, a)
      total += mouvements.length
      assert.equal(verifierChaine(mouvements, initial, a), attendu[a], `${a} : bout de chaine <> initial + deltas`)
      assert.equal((await lireStock(SABLE, a))[0].stock, attendu[a])
    }
    assert.equal(total, 8 * 500 + 82 * 5, `mouvements en base (rafale de ${duree} ms)`)
    // Bornes du lot : 501 lignes et 0 ligne sont refusees sans rien ecrire.
    const magasinier = utilisateurs[SABLE].magasinier
    for (const n of [501, 0]) {
      const r = await base.commeUtilisateur(magasinier, c => appeler(c, 'appliquer_mouvements', { p_site: SABLE, p_type: 'entree', p_lignes: Array.from({ length: n }, () => ({ article_id: 'VOL-A', article_name: 'Vol', quantite: 1 })) }))
      assert.equal(`${r.code}/${r.hint}`, '22023/PARAMETRE_INVALIDE', `lot de ${n} lignes`)
    }
    assert.equal((await lireStock(SABLE, 'VOL-A'))[0].stock, attendu['VOL-A'])
  })

  for (const prix of ['NaN', 'Infinity']) {
    test(`un prix unitaire ${prix} est refuse (22023) et ne pollue pas la valorisation FIFO`, { timeout: DELAI_TEST }, async () => {
      const article = `PRIX-${prix.toUpperCase()}`
      const magasinier = utilisateurs[SABLE].magasinier
      const entree = await base.commeUtilisateur(magasinier, c => appeler(c, 'appliquer_mouvement', {
        p_site: SABLE, p_article_id: article, p_article_name: 'Prix fou', p_type: 'entree', p_quantite: 5, p_prix_unitaire: prix }))
      const sortie = await base.commeUtilisateur(magasinier, c => appeler(c, 'appliquer_mouvement', {
        p_site: SABLE, p_article_id: article, p_article_name: 'Prix fou', p_type: 'sortie', p_quantite: 1, p_stock_initial: 5 }))
      const lots = await base.sql(`SELECT prix_unitaire::text AS prix FROM public.lots_achat WHERE article_id = $1`, [article])
      assert.equal(entree.ok, false,
        `entree au prix ${prix} acceptee ; lots : ${JSON.stringify(lots)} ; cout_fifo de la sortie suivante : ${sortie.valeur?.mouvement?.cout_fifo}`)
      assert.equal(`${entree.code}/${entree.hint}`, '22023/PARAMETRE_INVALIDE')
      assert.deepEqual(lots, [])
      assert.equal(sortie.ok, true, sortie.message)
      assert.equal(Number(sortie.valeur.mouvement.cout_fifo), 0)
    })
  }

  test('depassement d\'entier (stock + quantite > 2 147 483 647) : refuse avec une erreur du contrat, stock intact', { timeout: DELAI_TEST }, async () => {
    const article = 'DEBORDEMENT'
    await semerStock(SABLE, article, 1)
    const magasinier = utilisateurs[SABLE].magasinier
    const sur = await base.commeUtilisateur(magasinier, c => appeler(c, 'appliquer_mouvement', {
      p_site: SABLE, p_article_id: article, p_article_name: 'Gros', p_type: 'entree', p_quantite: 2147483647 }))
    const neuf = await base.commeUtilisateur(magasinier, c => appeler(c, 'appliquer_mouvement', {
      p_site: SABLE, p_article_id: `${article}-NEUF`, p_article_name: 'Gros', p_type: 'entree', p_quantite: 1, p_stock_initial: 2147483647 }))
    assert.equal(sur.ok, false)
    assert.equal(neuf.ok, false)
    assert.equal((await lireStock(SABLE, article))[0].stock, 1)
    assert.equal((await lireStock(SABLE, `${article}-NEUF`)).length, 0)
    assert.equal((await lireMouvements(SABLE, article)).length, 0)
    for (const r of [sur, neuf]) {
      assert.ok(CODES_DU_CONTRAT.has(r.code), `erreur hors contrat renvoyee au client : ${r.code} « ${r.message} »`)
    }
  })
})

describe('stock negatif herite de l\'ancien client (migration appliquee par-dessus)', { timeout: 120_000 }, () => {
  let base, magasinier
  const article = 'HERITE-NEGATIF'
  before(async () => {
    base = await demarrerBase({ migration: false })
    // L'ancien client n'empechait pas une sortie superieure au stock : la ligne negative est plausible en production.
    await base.sql(`INSERT INTO public.stock_overrides (article_id, stock, site_id) VALUES ($1, -5, $2), ('HERITE-SAIN', 4, $2)`, [article, SABLE])
    await base.appliquerMigrations()
    magasinier = await base.creerUtilisateur({ role: 'magasinier', site: SABLE })
  })
  after(() => base?.arreter())

  test('la migration passe sans perdre la ligne au stock negatif', async () => {
    const lignes = await base.sql(`SELECT stock FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2`, [article, SABLE])
    assert.equal(lignes.length, 1)
    // Soit elle est laissee telle quelle, soit elle est remise a un stock valide : jamais « plus negative ».
    assert.ok(lignes[0].stock === -5 || lignes[0].stock >= 0, `stock apres migration : ${lignes[0].stock}`)
  })

  test('definir un seuil ne depend pas du stock : il reste possible sur l\'article au stock negatif', async () => {
    const r = await base.commeUtilisateur(magasinier, c => appeler(c, 'definir_seuil', {
      p_article_id: article, p_site_id: SABLE, p_seuil_min: 4, p_seuil_min_equivalence: 2 }))
    assert.equal(r.ok, true, `definir_seuil refuse : ${r.code} « ${r.message} »`)
    assert.deepEqual(await base.sql(`SELECT seuil_min, seuil_min_equivalence FROM public.seuils_stock WHERE article_id = $1`, [article]),
      [{ seuil_min: 4, seuil_min_equivalence: 2 }])
  })

  test('une reception partielle (entree de 3 sur -5) est enregistree, ou refusee avec une erreur du contrat — pas une violation de contrainte brute', async () => {
    const r = await base.commeUtilisateur(magasinier, c => appeler(c, 'appliquer_mouvement', {
      p_site: SABLE, p_article_id: article, p_article_name: 'Herite', p_type: 'entree', p_quantite: 3 }))
    assert.ok(r.ok || CODES_DU_CONTRAT.has(r.code), `erreur hors contrat renvoyee au client : ${r.code} « ${r.message} »`)
  })

  test('la correction d\'inventaire remet l\'article a flot et les mouvements reprennent', async () => {
    const correction = await base.commeUtilisateur(magasinier, c => appeler(c, 'corriger_stock', { p_site: SABLE, p_article_id: article, p_nouveau_stock: 2, p_motif: 'remise a zero' }))
    assert.equal(correction.ok, true, correction.message)
    assert.equal(correction.valeur.stock, 2)
    const sortie = await base.commeUtilisateur(magasinier, c => appeler(c, 'appliquer_mouvement', { p_site: SABLE, p_article_id: article, p_article_name: 'Herite', p_type: 'sortie', p_quantite: 2 }))
    assert.equal(sortie.ok, true, sortie.message)
    assert.equal(sortie.valeur.stock, 0)
  })
})
