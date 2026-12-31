// Test adverse de la valorisation FIFO (lots_achat) apres la migration 20261226120000_fiabilite_stock.
// Regles metier verifiees (aucune ne decoule du code actuel) :
//   R1  un lot se consomme du plus ancien au plus recent (date d'achat, puis ordre de saisie) ;
//   R2  cout_fifo = somme exacte (quantite prise x prix du lot), arrondie UNE fois a 2 decimales ;
//   R3  une piece d'un lot n'est valorisee qu'une fois, quel que soit le nombre de postes ;
//   R4  une sortie du site A ne lit, ne verrouille et ne consomme jamais un lot du site B ;
//   R5  un lot clos ou vide n'est jamais consomme ; une quantite restante n'est jamais negative ;
//   R6  une operation refusee ne consomme rien (tout ou rien) ;
//   R7  la valorisation ne peut pas etre empoisonnee (prix non fini, quantites impossibles) ;
//   R8  les lots ouverts ne valorisent jamais plus de pieces qu'il n'y en a en stock ;
//   R9  la migration ne fait pas changer un lot de site.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { demarrerBase } from './harness.mjs'

const SITE_A = 'clmtp_sable'
const SITE_B = 'claisse_rail'
const INTERDIT = '42501'
const INVALIDE = '22023'
const STOCK_INSUFFISANT = 'WMS01'
const PIECE_DEJA_SORTIE = 'WMS04'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const centimes = valeur => Math.round(Number(valeur) * 100)

/** Appel RPC en notation nommee, comme PostgREST. */
async function rpc(client, nom, args = {}) {
  const cles = Object.keys(args)
  const valeurs = cles.map(c => (args[c] !== null && typeof args[c] === 'object' ? JSON.stringify(args[c]) : args[c]))
  const { rows } = await client.query(
    `SELECT * FROM public.${nom}(${cles.map((c, i) => `${c} => $${i + 1}`).join(', ')})`, valeurs)
  const ligne = rows[0]
  return Object.keys(ligne).length === 1 && nom in ligne ? ligne[nom] : ligne
}

const refuse = (promesse, code, hint) =>
  assert.rejects(promesse, e => {
    assert.equal(e.code, code, e.message)
    if (hint) assert.equal(e.hint, hint, e.message)
    return true
  })

/** Execute la promesse et renvoie l'erreur (ou null) sans la propager. */
async function erreurDe(promesse) {
  try { await promesse; return null } catch (erreur) { return erreur }
}

/** Generateur pseudo-aleatoire deterministe (les scenarios concurrents sont rejouables). */
function generateur(graine) {
  let etat = graine >>> 0
  return max => {
    etat = (Math.imul(etat, 1664525) + 1013904223) >>> 0
    return Math.floor((etat / 2 ** 32) * max)
  }
}

/** Modele de reference : consomme `quantite` dans les lots (deja tries date puis id), renvoie le cout en centimes. */
function consommerModele(lotsTries, quantite) {
  let reste = quantite
  let cout = 0
  for (const lot of lotsTries) {
    if (reste <= 0) break
    const prise = Math.min(reste, lot.reste)
    lot.reste -= prise
    cout += prise * lot.prix
    reste -= prise
  }
  return cout
}

describe('FIFO apres migration', () => {
  let base, magA, techA, prepA, lecteurA, inactifA, magB, admin

  /** Cree la ligne de stock (sauf stock === null) et les lots DANS L'ORDRE du tableau (ids croissants). */
  async function semer(article, site, stock, lots = []) {
    if (stock !== null) {
      await base.sql('INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ($1, $2, $3)', [article, site, stock])
    }
    const ids = []
    for (const lot of lots) {
      const [ligne] = await base.sql(
        `INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, clos, site_id)
         VALUES ($1, $1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [article, lot.date, lot.qte, lot.restante ?? lot.qte, lot.prix, lot.clos ?? false, site])
      ids.push(Number(ligne.id))
    }
    return ids
  }
  const lots = (article, site) => base.sql(
    `SELECT qty_restante AS reste, clos FROM public.lots_achat WHERE article_id = $1 AND site_id = $2 ORDER BY id`, [article, site])
  const restes = async (article, site) => (await lots(article, site)).map(l => l.reste)
  const stock = async (article, site) =>
    (await base.sql('SELECT stock FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2', [article, site]))[0]?.stock
  const ouvertEnLots = async (article, site) => (await base.sql(
    `SELECT COALESCE(sum(qty_restante), 0)::int AS n FROM public.lots_achat
      WHERE article_id = $1 AND site_id = $2 AND NOT COALESCE(clos, false) AND qty_restante > 0`, [article, site]))[0].n
  const argsSortie = (site, article, quantite, plus = {}) =>
    ({ p_site: site, p_article_id: article, p_article_name: article, p_type: 'sortie', p_quantite: quantite, ...plus })
  const sortir = (qui, site, article, quantite, plus) =>
    base.commeUtilisateur(qui, c => rpc(c, 'appliquer_mouvement', argsSortie(site, article, quantite, plus)))
  const creerOrdre = async (numero, site, pieces) => Number((await base.sql(
    `INSERT INTO public.ordres_reparation (numero, machine, site_id, pieces) VALUES ($1, 'Pelle test', $2, $3) RETURNING id`,
    [numero, site, JSON.stringify(pieces)]))[0].id)
  async function attendreVerrou(pid) {
    for (let essai = 0; essai < 200; essai++) {
      const [etat] = await base.sql('SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1', [pid])
      if (etat?.wait_event_type === 'Lock') return
      await pause(25)
    }
    throw new Error('la seconde sortie aurait du attendre la fin de la premiere (aucun verrou constate)')
  }

  before(async () => {
    base = await demarrerBase()
    magA = await base.creerUtilisateur({ role: 'magasinier', site: SITE_A })
    techA = await base.creerUtilisateur({ role: 'technicien', site: SITE_A })
    prepA = await base.creerUtilisateur({ role: 'magasinier_preparateur', site: SITE_A })
    lecteurA = await base.creerUtilisateur({ role: 'lecteur', site: SITE_A })
    inactifA = await base.creerUtilisateur({ role: 'magasinier', site: SITE_A, actif: false })
    magB = await base.creerUtilisateur({ role: 'magasinier', site: SITE_B })
    admin = await base.creerUtilisateur({ role: 'admin', site: SITE_A })
  })
  after(() => base?.arreter())

  // ── R1, R2 : ordre et valorisation ─────────────────────────────────────────
  test('R1 : le plus ancien d\'abord, puis l\'ordre de saisie a date egale, meme si les ids sont dans le desordre', async () => {
    // ids croissants, dates melangees ; deux lots le meme jour.
    await semer('ORDRE', SITE_A, 20, [
      { date: '2026-03-01', qte: 5, prix: 30 },    // 4e
      { date: '2026-01-01', qte: 5, prix: 10 },    // 1er
      { date: '2026-02-01', qte: 5, prix: 20 },    // 3e
      { date: '2026-01-01', qte: 5, prix: 11 }])   // 2e (meme date que le 1er, saisi apres)
    const sortie = await sortir(techA, SITE_A, 'ORDRE', 12)
    assert.equal(centimes(sortie.mouvement.cout_fifo), (5 * 10 + 5 * 11 + 2 * 20) * 100)
    assert.equal(typeof sortie.mouvement.cout_fifo, 'number', 'cout_fifo doit arriver au client comme un nombre')
    assert.deepEqual(await lots('ORDRE', SITE_A), [
      { reste: 5, clos: false }, { reste: 0, clos: true }, { reste: 3, clos: false }, { reste: 0, clos: true }])
    assert.equal(sortie.stock, 8)
  })

  test('R2 : le cout est la somme exacte arrondie une seule fois (pas un arrondi par lot)', async () => {
    await semer('ARRONDI', SITE_A, 30, [
      { date: '2026-01-01', qte: 1, prix: 0.125 }, { date: '2026-01-02', qte: 1, prix: 0.125 },
      { date: '2026-01-03', qte: 1, prix: 0.125 },
      { date: '2026-01-04', qte: 7, prix: 12.3456 }, { date: '2026-01-05', qte: 3, prix: 0.0049 }])
    // 3 x 0,125 = 0,375 -> 0,38 (un arrondi par lot donnerait 0,39).
    assert.equal(centimes((await sortir(magA, SITE_A, 'ARRONDI', 3)).mouvement.cout_fifo), 38)
    // 7 x 12,3456 + 3 x 0,0049 = 86,4339 -> 86,43.
    assert.equal(centimes((await sortir(magA, SITE_A, 'ARRONDI', 10)).mouvement.cout_fifo), 8643)
    assert.deepEqual(await restes('ARRONDI', SITE_A), [0, 0, 0, 0, 0])
  })

  test('R1/R3 : un lot entame est repris la ou il en etait par la sortie suivante', async () => {
    await semer('PARTIEL', SITE_A, 20, [{ date: '2026-01-01', qte: 10, prix: 4 }, { date: '2026-02-01', qte: 10, prix: 9 }])
    assert.equal(centimes((await sortir(magA, SITE_A, 'PARTIEL', 3)).mouvement.cout_fifo), 1200)
    assert.deepEqual(await lots('PARTIEL', SITE_A), [{ reste: 7, clos: false }, { reste: 10, clos: false }])
    // 7 restants a 4 + 2 a 9 : les 3 deja sortis ne sont pas valorises une seconde fois.
    assert.equal(centimes((await sortir(techA, SITE_A, 'PARTIEL', 9)).mouvement.cout_fifo), (7 * 4 + 2 * 9) * 100)
    assert.deepEqual(await lots('PARTIEL', SITE_A), [{ reste: 0, clos: true }, { reste: 8, clos: false }])
    // Somme valorisee = valeur reellement sortie des lots.
    const [total] = await base.sql(`SELECT sum(cout_fifo) AS t FROM public.mouvements WHERE article_id = 'PARTIEL'`)
    assert.equal(centimes(total.t), (10 * 4 + 2 * 9) * 100)
  })

  test('R5 : stock superieur aux lots restants : seule la part couverte est valorisee, aucun lot ne passe en negatif', async () => {
    await semer('DECOUVERT', SITE_A, 10, [{ date: '2026-01-01', qte: 1, prix: 5 }, { date: '2026-01-02', qte: 3, prix: 5 }])
    const premiere = await sortir(magA, SITE_A, 'DECOUVERT', 7)
    assert.equal(centimes(premiere.mouvement.cout_fifo), 2000)
    assert.deepEqual(await lots('DECOUVERT', SITE_A), [{ reste: 0, clos: true }, { reste: 0, clos: true }])
    const seconde = await sortir(magA, SITE_A, 'DECOUVERT', 3)
    assert.equal(centimes(seconde.mouvement.cout_fifo), 0)
    assert.equal(seconde.stock, 0)
    assert.deepEqual(await lots('DECOUVERT', SITE_A), [{ reste: 0, clos: true }, { reste: 0, clos: true }])
  })

  test('R1/R5 : sans ligne de stock (stock du catalogue), la premiere sortie consomme quand meme les lots', async () => {
    await semer('CATALOGUE', SITE_A, null, [{ date: '2026-01-01', qte: 3, prix: 8 }])
    const sortie = await sortir(techA, SITE_A, 'CATALOGUE', 4, { p_stock_initial: 6 })
    assert.equal(sortie.stock, 2)
    assert.equal(centimes(sortie.mouvement.cout_fifo), 2400)
    assert.deepEqual(await lots('CATALOGUE', SITE_A), [{ reste: 0, clos: true }])
  })

  test('R5 : un lot clos a la main (meme non vide) et un lot vide ne sont jamais consommes', async () => {
    await semer('CLOS', SITE_A, 20, [
      { date: '2026-01-01', qte: 10, restante: 4, prix: 100, clos: true },   // clos par le magasinier
      { date: '2026-02-01', qte: 5, restante: 0, prix: 200, clos: false },   // vide, jamais marque clos
      { date: '2026-03-01', qte: 5, prix: 7 },
      { date: '2026-04-01', qte: 5, prix: 9 }])
    assert.equal(centimes((await sortir(magA, SITE_A, 'CLOS', 7)).mouvement.cout_fifo), (5 * 7 + 2 * 9) * 100)
    assert.deepEqual(await restes('CLOS', SITE_A), [4, 0, 0, 3])
    assert.deepEqual((await lots('CLOS', SITE_A))[0], { reste: 4, clos: true }, 'le lot clos ne doit pas etre rouvert ni entame')
    // Les lots ouverts epuises, le reste sort a 0 sans toucher au lot clos.
    assert.equal(centimes((await sortir(magA, SITE_A, 'CLOS', 8)).mouvement.cout_fifo), 3 * 9 * 100)
    assert.deepEqual(await restes('CLOS', SITE_A), [4, 0, 0, 0])
  })

  // ── R6 : tout ou rien ──────────────────────────────────────────────────────
  test('R6 : une sortie refusee (stock, role, compte, parametre) ou un lot annule ne consomment aucun lot', async () => {
    await semer('REFUS', SITE_A, 5, [{ date: '2026-01-01', qte: 5, prix: 10 }])
    await semer('REFUS-2', SITE_A, 1, [{ date: '2026-01-01', qte: 1, prix: 10 }])
    await refuse(sortir(magA, SITE_A, 'REFUS', 6), STOCK_INSUFFISANT, 'STOCK_INSUFFISANT')
    await refuse(sortir(lecteurA, SITE_A, 'REFUS', 1), INTERDIT, 'ROLE_INTERDIT')
    await refuse(sortir(inactifA, SITE_A, 'REFUS', 1), INTERDIT, 'COMPTE_INACTIF')
    await refuse(sortir(magB, SITE_A, 'REFUS', 1), INTERDIT, 'SITE_INTERDIT')
    await refuse(sortir(magA, SITE_A, 'REFUS', 0), INVALIDE)
    await refuse(sortir(magA, SITE_A, 'REFUS', -2), INVALIDE)
    await refuse(base.commeAnonyme(c => rpc(c, 'appliquer_mouvement', argsSortie(SITE_A, 'REFUS', 1))), INTERDIT)
    // Lot de mouvements : la 1re ligne consomme le lot de REFUS, la 2e echoue -> tout est annule.
    await refuse(base.commeUtilisateur(magA, c => rpc(c, 'appliquer_mouvements', {
      p_site: SITE_A, p_type: 'sortie',
      p_lignes: [{ article_id: 'REFUS', article_name: 'r', quantite: 3 }, { article_id: 'REFUS-2', article_name: 'r', quantite: 2 }],
    })), STOCK_INSUFFISANT)
    assert.deepEqual(await lots('REFUS', SITE_A), [{ reste: 5, clos: false }])
    assert.deepEqual(await lots('REFUS-2', SITE_A), [{ reste: 1, clos: false }])
    assert.equal(await stock('REFUS', SITE_A), 5)
    assert.equal((await base.sql(`SELECT count(*)::int AS n FROM public.mouvements WHERE article_id LIKE 'REFUS%'`))[0].n, 0)
  })

  // ── R4 : cloisonnement par site ────────────────────────────────────────────
  test('R4 : une sortie du site A ne consomme jamais un lot du site B (sortie simple, lot, OR, admin, entree)', async () => {
    // Le site B a un lot plus ancien et moins cher : un FIFO non cloisonne le prendrait en premier.
    const [idA] = await semer('CLOIS', SITE_A, 10, [{ date: '2026-05-01', qte: 3, prix: 100 }])
    await semer('CLOIS', SITE_B, 20, [{ date: '2020-01-01', qte: 10, prix: 1 }])

    assert.equal(centimes((await sortir(magA, SITE_A, 'CLOIS', 2)).mouvement.cout_fifo), 20000)
    assert.deepEqual(await restes('CLOIS', SITE_B), [10])

    // Lot de mouvements dont la ligne tente de designer un autre site : ignore, on reste sur p_site.
    const parLot = await base.commeUtilisateur(magA, c => rpc(c, 'appliquer_mouvements', {
      p_site: SITE_A, p_type: 'sortie',
      p_lignes: [{ article_id: 'CLOIS', article_name: 'c', quantite: 2, site_id: SITE_B, site: SITE_B, p_site: SITE_B }] }))
    assert.equal(centimes(parLot.mouvements[0].cout_fifo), 10000)   // 1 piece couverte par le lot de A, 1 non couverte
    assert.equal(parLot.mouvements[0].site_id, SITE_A)
    assert.deepEqual(await restes('CLOIS', SITE_B), [10])

    // Lots de A epuises : la suite sort a 0, sans se servir chez B.
    assert.equal(centimes((await sortir(techA, SITE_A, 'CLOIS', 3)).mouvement.cout_fifo), 0)
    assert.deepEqual(await restes('CLOIS', SITE_B), [10])
    assert.deepEqual(await restes('CLOIS', SITE_A), [0])

    // OR du site B sorti par un admin rattache au site A : ce sont les lots de B qui valorisent.
    const ordreB = await creerOrdre('ORFIFO-B1', SITE_B, [{ id: 'CLOIS', name: 'c', qte: 4, sortie: false }])
    const sortieOr = await base.commeUtilisateur(admin, c => rpc(c, 'sortir_piece_ordre', { p_ordre_id: ordreB, p_article_id: 'CLOIS' }))
    assert.equal(centimes(sortieOr.mouvement.cout_fifo), 400)
    assert.equal(sortieOr.mouvement.site_id, SITE_B)
    assert.deepEqual(await restes('CLOIS', SITE_B), [6])

    // Entree valorisee de l'admin sur le site B : le lot nait sur B, date du jour (Paris), pas sur le site de l'admin.
    await base.commeUtilisateur(admin, c => rpc(c, 'appliquer_mouvement', {
      p_site: SITE_B, p_article_id: 'CLOIS', p_article_name: 'c', p_type: 'entree', p_quantite: 4, p_prix_unitaire: 12.5, p_reference: 'BL-1' }))
    assert.deepEqual(await base.sql(
      `SELECT site_id, qty_initiale, qty_restante, clos, (date_achat = (now() AT TIME ZONE 'Europe/Paris')::date) AS aujourdhui
         FROM public.lots_achat WHERE article_id = 'CLOIS' AND reference_bon = 'BL-1'`),
      [{ site_id: SITE_B, qty_initiale: 4, qty_restante: 4, clos: false, aujourdhui: true }])
    assert.deepEqual(await restes('CLOIS', SITE_A), [0], 'aucun lot ne doit apparaitre sur le site A')
    // B consomme l'ancien lot (6 x 1) avant le nouveau (2 x 12,5).
    assert.equal(centimes((await sortir(magB, SITE_B, 'CLOIS', 8)).mouvement.cout_fifo), 3100)
    assert.deepEqual(await restes('CLOIS', SITE_B), [0, 2])

    // Un magasinier de B ne peut ni sortir sur A, ni sortir une piece d'un OR de A.
    const ordreA = await creerOrdre('ORFIFO-A1', SITE_A, [{ id: 'CLOIS', name: 'c', qte: 1, sortie: false }])
    await refuse(sortir(magB, SITE_A, 'CLOIS', 1), INTERDIT, 'SITE_INTERDIT')
    await refuse(base.commeUtilisateur(magB, c => rpc(c, 'sortir_piece_ordre', { p_ordre_id: ordreA, p_article_id: 'CLOIS' })), 'WMS03', 'ORDRE_INTROUVABLE')
    // Ni deplacer un de ses lots vers B, ni lire ou modifier un lot de B.
    assert.equal(await base.commeUtilisateur(magA, async c => (await c.query('UPDATE public.lots_achat SET site_id = $1 WHERE id = $2', [SITE_B, idA])).rowCount), 0,
      'un magasinier ne doit pas pouvoir pousser un lot vers un autre site')
    await base.commeUtilisateur(magA, async c => {
      assert.equal((await c.query(`SELECT 1 FROM public.lots_achat WHERE site_id = $1`, [SITE_B])).rowCount, 0)
      assert.equal((await c.query(`UPDATE public.lots_achat SET qty_restante = 0 WHERE site_id = $1`, [SITE_B])).rowCount, 0)
      assert.equal((await c.query(`DELETE FROM public.lots_achat WHERE site_id = $1`, [SITE_B])).rowCount, 0)
    })
    // Un magasinier de B qui insere un lot sans preciser le site ne doit pas l'envoyer chez A (defaut de colonne).
    await erreurDe(base.commeUtilisateur(magB, c => c.query(
      `INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire)
       VALUES ('CLOIS', 'c', '2018-01-01', 99, 99, 0.01)`)))
    assert.deepEqual(await restes('CLOIS', SITE_A), [0], 'un lot saisi par le site B ne doit pas atterrir sur le site A')
    assert.deepEqual(await base.sql(`SELECT site_id FROM public.lots_achat WHERE id = $1`, [idA]), [{ site_id: SITE_A }])
    assert.deepEqual(await restes('CLOIS', SITE_B), [0, 2])
  })

  test('R4 : une sortie en cours sur le site A ne bloque pas la sortie du meme article sur le site B', async () => {
    await semer('VERROU', SITE_A, 10, [{ date: '2026-01-01', qte: 10, prix: 2 }])
    await semer('VERROU', SITE_B, 10, [{ date: '2026-01-01', qte: 10, prix: 3 }])
    await base.commeUtilisateur(magA, async posteA => {
      await posteA.query('BEGIN')
      await rpc(posteA, 'appliquer_mouvement', argsSortie(SITE_A, 'VERROU', 4))   // transaction laissee ouverte
      const surB = await base.commeUtilisateur(magB, async posteB => {
        await posteB.query(`SET statement_timeout = '5s'`)
        return rpc(posteB, 'appliquer_mouvement', argsSortie(SITE_B, 'VERROU', 4))
      })
      assert.equal(centimes(surB.mouvement.cout_fifo), 1200)
      await posteA.query('ROLLBACK')
    })
    assert.deepEqual(await restes('VERROU', SITE_A), [10], 'la sortie annulee de A ne doit rien avoir consomme')
    assert.deepEqual(await restes('VERROU', SITE_B), [6])
  })

  // ── R3 : concurrence ───────────────────────────────────────────────────────
  for (const issue of ['COMMIT', 'ROLLBACK']) {
    test(`R3 : deux postes sortent en meme temps sur le meme lot, le premier fait ${issue} : le lot n'est consomme qu'une fois`, async () => {
      const article = `DUEL-${issue}`
      await semer(article, SITE_A, 10, [{ date: '2026-01-01', qte: 5, prix: 10 }])
      let premiere, seconde
      await base.commeUtilisateur(magA, async poste1 => {
        await poste1.query('BEGIN')
        premiere = await rpc(poste1, 'appliquer_mouvement', argsSortie(SITE_A, article, 5))
        await base.commeUtilisateur(techA, async poste2 => {
          const { pid } = (await poste2.query('SELECT pg_backend_pid() AS pid')).rows[0]
          const enCours = rpc(poste2, 'appliquer_mouvement', argsSortie(SITE_A, article, 5))
          enCours.catch(() => {})
          await attendreVerrou(pid)          // le poste 2 attend reellement le poste 1
          await poste1.query(issue)
          seconde = await enCours
        })
      })
      assert.equal(centimes(premiere.mouvement.cout_fifo), 5000)
      // COMMIT : le lot est vide pour le second (0). ROLLBACK : le second le consomme (50). Jamais 50 + 50 valides.
      assert.equal(centimes(seconde.mouvement.cout_fifo), issue === 'COMMIT' ? 0 : 5000)
      assert.deepEqual(await lots(article, SITE_A), [{ reste: 0, clos: true }])
      assert.equal(await stock(article, SITE_A), issue === 'COMMIT' ? 0 : 5)
      const [total] = await base.sql('SELECT sum(cout_fifo) AS t, count(*)::int AS n FROM public.mouvements WHERE article_id = $1', [article])
      assert.equal(centimes(total.t), 5000, 'la valeur du lot (50) ne doit etre comptee qu\'une fois')
      assert.equal(total.n, issue === 'COMMIT' ? 2 : 1)
    })
  }

  test('R3 : la piece d\'un OR ne consomme son lot qu\'une fois, meme rejouee', async () => {
    await semer('ORP', SITE_A, 5, [{ date: '2026-01-01', qte: 5, prix: 20 }])
    const ordre = await creerOrdre('ORFIFO-A2', SITE_A, [{ id: 'ORP', name: 'Piece OR', qte: 3, sortie: false }])
    const appel = () => base.commeUtilisateur(techA, c => rpc(c, 'sortir_piece_ordre', { p_ordre_id: ordre, p_article_id: 'ORP' }))
    const sortie = await appel()
    assert.equal(centimes(sortie.mouvement.cout_fifo), 6000)
    await refuse(appel(), PIECE_DEJA_SORTIE, 'PIECE_DEJA_SORTIE')
    assert.deepEqual(await lots('ORP', SITE_A), [{ reste: 2, clos: false }])
    assert.equal(await stock('ORP', SITE_A), 2)
  })

  test('R1/R3/R6 : 38 connexions, entrees valorisees + sorties simples + lots + OR en double clic : chaque mouvement vaut exactement le FIFO de reference', async () => {
    const POSTES = 38
    const ORDRES = 19
    const OPERATIONS = 8
    const STOCK_M = 300
    const STOCK_N = 80
    // CONC-M : 25 lots de 10 (250 < stock 300), dates melangees et en double. CONC-N : 5 lots de 20 (100 > stock 80).
    await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('CONC-M', $1, $2), ('CONC-N', $1, $3)`, [SITE_A, STOCK_M, STOCK_N])
    await base.sql(
      `INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, clos, site_id)
       SELECT 'CONC-M', 'M', date '2026-01-01' + (((g * 7) % 25) / 2), 10, 10, g * 1.25, false, $1 FROM generate_series(1, 25) g`, [SITE_A])
    await base.sql(
      `INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, clos, site_id)
       SELECT 'CONC-N', 'N', date '2026-06-10' - g, 20, 20, 3.10 + g * 0.5, false, $1 FROM generate_series(1, 5) g`, [SITE_A])
    // Un leurre sur l'autre site, plus ancien et presque gratuit : il ne doit jamais bouger.
    await semer('CONC-M', SITE_B, 50, [{ date: '2019-01-01', qte: 50, prix: 0.01 }])
    const ordres = []
    for (let i = 0; i < ORDRES; i++) {
      ordres.push(await creerOrdre(`ORFIFO-C${String(i).padStart(2, '0')}`, SITE_A, [{ id: 'CONC-M', name: 'M', qte: 2, sortie: false }]))
    }
    const lotsTries = article => base.sql(
      `SELECT qty_restante AS reste, (prix_unitaire * 100)::int AS prix, qty_initiale AS initiale, clos FROM public.lots_achat
        WHERE article_id = $1 AND site_id = $2 ORDER BY date_achat, id`, [article, SITE_A])
    const modeles = { 'CONC-M': await lotsTries('CONC-M'), 'CONC-N': await lotsTries('CONC-N') }

    const acteurs = [magA, techA, prepA, admin]
    const pids = new Set()
    const inattendues = []
    const lignesReussies = { 'CONC-M': 0, 'CONC-N': 0 }
    const parOrdre = ordres.map(() => ({ succes: 0, codes: [] }))
    let refusStock = 0
    let entrees = 0
    let prets = 0
    let ouvrir
    const depart = new Promise(resolve => { ouvrir = resolve })
    // Les operations melangees attendent que chaque OR ait eu sa piece : sinon elles peuvent vider le stock avant
    // le dernier OR, dont le refus STOCK_INSUFFISANT serait alors legitime (echec selon la charge de la machine).
    const ordresServis = new Set()
    let libererMelange
    const melange = new Promise(resolve => { libererMelange = resolve })

    const poste = i => base.commeUtilisateur(acteurs[i % acteurs.length], async c => {
      const alea = generateur(4242 + i)
      pids.add((await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      if (++prets === POSTES) ouvrir()
      await depart                                  // toutes les connexions partent ensemble
      // 1. Double clic : deux postes sortent la meme piece du meme OR.
      const rang = i % ORDRES
      try {
        await rpc(c, 'sortir_piece_ordre', { p_ordre_id: ordres[rang], p_article_id: 'CONC-M' })
        parOrdre[rang].succes++
        lignesReussies['CONC-M']++
      } catch (e) {
        parOrdre[rang].codes.push(e.code)
        if (e.code !== PIECE_DEJA_SORTIE) inattendues.push(`OR ${rang} : ${e.code} ${e.message}`)
      }
      ordresServis.add(rang)
      if (ordresServis.size === ORDRES) libererMelange()
      await melange
      // 2. Operations melangees : sortie simple, entree valorisee (nouveau lot), lot de 3 lignes sur deux articles.
      for (let op = 0; op < OPERATIONS; op++) {
        const tirage = alea(20)
        try {
          if (tirage < 10) {
            await rpc(c, 'appliquer_mouvement', argsSortie(SITE_A, 'CONC-M', 1 + alea(4)))
            lignesReussies['CONC-M']++
          } else if (tirage < 13) {
            // Seuls admin / magasinier / magasinier_preparateur creent un lot (cf. 14-matrice-roles) : le
            // technicien receptionne sans prix, comme depuis son ecran (scanner), donc sans lot.
            const valorisee = acteurs[i % acteurs.length] !== techA
            await rpc(c, 'appliquer_mouvement', {
              p_site: SITE_A, p_article_id: 'CONC-M', p_article_name: 'M', p_type: 'entree',
              p_quantite: 1 + alea(5), ...(valorisee ? { p_prix_unitaire: (50 + alea(400)) / 4 } : {}) })   // prix au quart d'euro : exact en centimes
            lignesReussies['CONC-M']++
            entrees++
          } else {
            const lignes = [
              { article_id: 'CONC-M', article_name: 'M', quantite: 1 + alea(3) },
              { article_id: 'CONC-N', article_name: 'N', quantite: 1 + alea(3) },
              { article_id: 'CONC-M', article_name: 'M', quantite: 1 + alea(2) }]
            const decalage = alea(3)
            const melangees = lignes.map((_, k) => lignes[(k + decalage) % 3])
            await rpc(c, 'appliquer_mouvements', { p_site: SITE_A, p_type: 'sortie', p_lignes: melangees })
            lignesReussies['CONC-M'] += 2
            lignesReussies['CONC-N'] += 1
          }
        } catch (e) {
          if (e.code === STOCK_INSUFFISANT) refusStock++
          else inattendues.push(`poste ${i} op ${op} : ${e.code} ${e.message}`)   // interblocage (40P01), etc.
        }
      }
    })
    await Promise.all(Array.from({ length: POSTES }, (_, i) => poste(i)))

    assert.equal(pids.size, POSTES, 'chaque poste doit avoir sa propre connexion')
    assert.deepEqual(inattendues, [], 'seuls STOCK_INSUFFISANT et PIECE_DEJA_SORTIE sont des refus legitimes')
    assert.ok(refusStock > 0, 'le scenario doit epuiser le stock pour eprouver les refus concurrents')
    assert.ok(entrees > 0, 'le scenario doit creer des lots pendant les sorties')
    // Double clic : un seul des deux postes sort la piece, l'autre est refuse.
    for (const [rang, bilan] of parOrdre.entries()) {
      assert.deepEqual([bilan.succes, bilan.codes], [1, [PIECE_DEJA_SORTIE]], `OR ${rang}`)
    }
    assert.equal((await base.sql(`SELECT count(*)::int AS n FROM public.mouvements WHERE reference LIKE 'ORFIFO-C%'`))[0].n, ORDRES)

    for (const [article, initial] of [['CONC-M', STOCK_M], ['CONC-N', STOCK_N]]) {
      const mouvements = await base.sql(
        `SELECT type, quantite, stock_avant, stock_apres, cout_fifo, (prix_unitaire * 100)::int AS prix FROM public.mouvements
          WHERE article_id = $1 AND site_id = $2 ORDER BY id`, [article, SITE_A])
      // Aucun mouvement fantome ni perdu : autant de lignes en base que de lignes acceptees.
      assert.equal(mouvements.length, lignesReussies[article], `${article} : mouvements en base`)
      const modele = modeles[article]
      let courant = initial
      for (const [n, m] of mouvements.entries()) {
        const sens = m.type === 'entree' ? 1 : -1
        // Les mouvements d'un article se suivent sans trou : aucun n'a travaille sur un stock perime.
        assert.deepEqual([m.stock_avant, m.stock_apres], [courant, courant + sens * m.quantite], `${article} mouvement ${n} : chaine de stock`)
        courant = m.stock_apres
        if (m.type === 'entree') {
          // Lot du jour : il passe apres tous les lots plus anciens, dans l'ordre de reception.
          // Une entree sans prix (technicien) n'ajoute aucun lot : ses pieces sortiront valorisees a 0.
          if (m.prix !== null) modele.push({ reste: m.quantite, prix: m.prix, initiale: m.quantite, clos: false })
          assert.equal(centimes(m.cout_fifo), 0, `${article} mouvement ${n} : une entree n'a pas de cout FIFO`)
        } else {
          // Chaque sortie est valorisee exactement comme le FIFO de reference, dans l'ordre reel de passage.
          assert.equal(centimes(m.cout_fifo), consommerModele(modele, m.quantite), `${article} mouvement ${n} : cout_fifo`)
        }
      }
      assert.ok(courant >= 0)
      assert.equal(await stock(article, SITE_A), courant, `${article} : stock final`)
      const reels = await lotsTries(article)
      assert.deepEqual(reels.map(l => [l.reste, l.prix, l.initiale]), modele.map(l => [l.reste, l.prix, l.initiale]), `${article} : lots restants`)
      assert.ok(reels.every(l => l.reste >= 0 && l.reste <= l.initiale && l.clos === (l.reste === 0)), `${article} : bornes et cloture des lots`)
      // Consommation en prefixe : au plus un lot entame, tout ce qui precede est vide, tout ce qui suit est intact.
      const entames = reels.filter(l => l.reste > 0 && l.reste < l.initiale).length
      const premierNonVide = reels.findIndex(l => l.reste > 0)
      assert.ok(entames <= 1, `${article} : ${entames} lots entames`)
      assert.ok(premierNonVide === -1 || reels.slice(premierNonVide + 1).every(l => l.reste === l.initiale), `${article} : un lot recent a ete entame avant un plus ancien`)
    }
    assert.deepEqual(await lots('CONC-M', SITE_B), [{ reste: 50, clos: false }], 'le lot de l\'autre site ne doit pas avoir bouge')
  })

  // ── Volumes ────────────────────────────────────────────────────────────────
  test('R1/R2 : une sortie qui traverse 1 500 lots sur 2 000 les prend dans l\'ordre et au centime', async () => {
    await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('VOLUME', $1, 2000)`, [SITE_A])
    await base.sql(
      `INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, clos, site_id)
       SELECT 'VOLUME', 'V', date '2020-01-01' + ((g * 31) % 400), 1, 1, ((g % 97) + 1) * 0.01, false, $1 FROM generate_series(1, 2000) g`, [SITE_A])
    const [attendu] = await base.sql(
      `SELECT sum(prix_unitaire) AS total FROM (SELECT prix_unitaire FROM public.lots_achat
        WHERE article_id = 'VOLUME' AND site_id = $1 ORDER BY date_achat, id LIMIT 1500) x`, [SITE_A])
    const debut = Date.now()
    const sortie = await sortir(magA, SITE_A, 'VOLUME', 1500)
    const duree = Date.now() - debut
    assert.equal(centimes(sortie.mouvement.cout_fifo), centimes(attendu.total))
    const [bilan] = await base.sql(
      `SELECT count(*) FILTER (WHERE clos)::int AS clos, bool_and(clos = (rang <= 1500)) AS prefixe,
              bool_and(qty_restante = CASE WHEN rang <= 1500 THEN 0 ELSE 1 END) AS quantites
         FROM (SELECT clos, qty_restante, row_number() OVER (ORDER BY date_achat, id) AS rang
                 FROM public.lots_achat WHERE article_id = 'VOLUME' AND site_id = $1) x`, [SITE_A])
    assert.deepEqual(bilan, { clos: 1500, prefixe: true, quantites: true })
    assert.ok(duree < 8000, `sortie sur 1 500 lots en ${duree} ms : trop lent pour une requete interactive`)
  })

  test('R1/R2 : un lot de 500 sorties d\'une piece consomme les lots dans l\'ordre des lignes recues', async () => {
    // 167 lots de 3, du plus recent (id 1) au plus ancien (id 167) : l'ordre FIFO est l'inverse des ids.
    await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('CINQCENTS', $1, 500)`, [SITE_A])
    await base.sql(
      `INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, clos, site_id)
       SELECT 'CINQCENTS', 'C', date '2027-01-01' - g, 3, 3, g * 0.07, false, $1 FROM generate_series(1, 167) g`, [SITE_A])
    const prix = (await base.sql(
      `SELECT (prix_unitaire * 100)::int AS p FROM public.lots_achat WHERE article_id = 'CINQCENTS' ORDER BY date_achat, id`)).map(l => l.p)
    const resultat = await base.commeUtilisateur(prepA, c => rpc(c, 'appliquer_mouvements', {
      p_site: SITE_A, p_type: 'sortie',
      p_lignes: Array.from({ length: 500 }, () => ({ article_id: 'CINQCENTS', article_name: 'C', quantite: 1 })) }))
    assert.equal(resultat.mouvements.length, 500)
    const ecarts = resultat.mouvements
      .map((m, i) => ({ ligne: i, recu: centimes(m.cout_fifo), attendu: prix[Math.floor(i / 3)], avant: m.stock_avant }))
      .filter(e => e.recu !== e.attendu || e.avant !== 500 - e.ligne)
    assert.deepEqual(ecarts.slice(0, 5), [])
    assert.equal(resultat.stocks.CINQCENTS, 0)
    const etat = await base.sql(`SELECT qty_restante AS reste, clos FROM public.lots_achat WHERE article_id = 'CINQCENTS' ORDER BY date_achat, id`)
    assert.equal(etat.filter(l => l.clos && l.reste === 0).length, 166)
    assert.deepEqual(etat[166], { reste: 1, clos: false })
  })

  // ── R7 : la valorisation ne peut pas etre empoisonnee ──────────────────────
  test('R7 : une entree a un prix non fini (NaN, Infinity) est refusee, elle fausserait toutes les sorties suivantes', async () => {
    const constats = []
    const essayer = async (libelle, article, appel) => {
      await semer(article, SITE_A, 0)
      const erreur = await erreurDe(base.commeUtilisateur(techA, appel))
      const empoisonnes = await base.sql(
        `SELECT prix_unitaire::text AS prix FROM public.lots_achat
          WHERE article_id = $1 AND prix_unitaire IN ('NaN'::numeric, 'Infinity'::numeric)`, [article])
      if (erreur?.code === INVALIDE && empoisonnes.length === 0) return
      // Consequence, pour la preuve : la sortie suivante herite d'un cout qui n'est plus un nombre.
      const suite = await erreurDe((async () => {
        const s = await sortir(magA, SITE_A, article, 1)
        constats.push(`${libelle} : entree ${erreur ? `refusee avec ${erreur.code}` : 'acceptee'}, lot cree au prix ${empoisonnes[0]?.prix}, sortie suivante cout_fifo = ${JSON.stringify(s.mouvement.cout_fifo)}`)
      })())
      if (suite) constats.push(`${libelle} : entree ${erreur ? `refusee avec ${erreur.code}` : 'acceptee'}, lots ${JSON.stringify(empoisonnes)}, sortie suivante en erreur ${suite.code}`)
    }
    const entree = (article, prix) => c => rpc(c, 'appliquer_mouvement', {
      p_site: SITE_A, p_article_id: article, p_article_name: article, p_type: 'entree', p_quantite: 5, p_prix_unitaire: prix })
    await essayer('appliquer_mouvement NaN', 'PRIX-NAN', entree('PRIX-NAN', 'NaN'))
    await essayer('appliquer_mouvement Infinity', 'PRIX-INF', entree('PRIX-INF', 'Infinity'))
    await essayer('appliquer_mouvements NaN', 'PRIX-LOT', c => rpc(c, 'appliquer_mouvements', {
      p_site: SITE_A, p_type: 'entree', p_lignes: [{ article_id: 'PRIX-LOT', article_name: 'p', quantite: 5, prix_unitaire: 'NaN' }] }))
    assert.deepEqual(constats, [])
  })

  test('R7 : lots_achat refuse les valeurs impossibles en ecriture directe (reste negatif ou superieur a l\'achat, prix negatif ou non fini)', async () => {
    const [idLot] = await semer('BORNES', SITE_A, 10, [{ date: '2026-01-01', qte: 10, prix: 5 }])
    const inserer = (restante, prix) => c => c.query(
      `INSERT INTO public.lots_achat (site_id, article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, clos)
       VALUES ($1, 'BORNES', 'b', '2026-02-01', 10, $2, $3, false)`, [SITE_A, restante, prix])
    const cas = [
      ['insertion reste -5', inserer(-5, 5)],
      ['insertion reste 50 pour 10 achetes', inserer(50, 5)],
      ['insertion prix -3', inserer(10, -3)],
      ['insertion prix NaN', inserer(10, 'NaN')],
      ['mise a jour reste -1', c => c.query('UPDATE public.lots_achat SET qty_restante = -1 WHERE id = $1', [idLot])],
      ['mise a jour reste 999 pour 10 achetes', c => c.query('UPDATE public.lots_achat SET qty_restante = 999 WHERE id = $1', [idLot])],
    ]
    const acceptes = []
    for (const [libelle, ecriture] of cas) {
      // L'administrateur est le seul role autorise a ecrire un lot en direct : c'est la donnee qui doit etre refusee, pas lui.
      if (!(await erreurDe(base.commeUtilisateur(admin, ecriture)))) acceptes.push(libelle)
    }
    assert.deepEqual(acceptes, [])
  })

  test('R3 : un poste qui ecrit un reste de lot calcule sur une lecture perimee n\'efface pas une sortie passee entre-temps', async () => {
    // Ecran « Lots FIFO » (consommation manuelle du client) : lecture du lot, puis ecriture du reste en valeur absolue.
    const [idLot] = await semer('PERIME', SITE_A, 10, [{ date: '2026-01-01', qte: 10, prix: 10 }])
    let ecriture = null
    await base.commeUtilisateur(magA, async poste => {
      const lu = (await poste.query('SELECT qty_restante FROM public.lots_achat WHERE id = $1', [idLot])).rows[0].qty_restante
      assert.equal(lu, 10)
      // Entre la lecture et l'ecriture du poste, un technicien sort 4 pieces depuis une autre connexion.
      const sortie = await sortir(techA, SITE_A, 'PERIME', 4)
      assert.equal(centimes(sortie.mouvement.cout_fifo), 4000)
      // Le poste consomme 3 pieces « a la main » : il ecrit 10 - 3 = 7.
      ecriture = await erreurDe(poste.query('UPDATE public.lots_achat SET qty_restante = $1, clos = false WHERE id = $2', [lu - 3, idLot]))
    })
    const [reste] = await restes('PERIME', SITE_A)
    // Deux issues correctes : l'ecriture perimee est refusee (reste 6), ou elle est appliquee en delta (reste 3).
    // Reste 7 = les 4 pieces sorties (40 EUR deja comptes) redeviennent disponibles et seront valorisees une 2e fois.
    assert.ok([6, 3].includes(reste),
      `lot de 10 : sortie serveur de 4 puis consommation manuelle de 3 -> reste ${reste} (ecriture ${ecriture ? `refusee ${ecriture.code}` : 'acceptee'}) ; attendu 6 ou 3`)
  })

  // ── R8 : les lots ne valorisent pas plus que le stock ──────────────────────
  test('R8 : apres une correction d\'inventaire a la baisse, les lots ouverts ne depassent pas le stock', async () => {
    await semer('INVENTAIRE', SITE_A, 10, [{ date: '2026-01-01', qte: 10, prix: 50 }])
    const correction = await base.commeUtilisateur(magA, c => rpc(c, 'corriger_stock', {
      p_site: SITE_A, p_article_id: 'INVENTAIRE', p_nouveau_stock: 2, p_motif: 'casse constatee' }))
    assert.equal(correction.stock, 2)
    const enLots = await ouvertEnLots('INVENTAIRE', SITE_A)
    assert.ok(enLots <= 2, `stock corrige a 2, mais les lots ouverts valorisent encore ${enLots} pieces (${enLots * 50} EUR affiches pour ${2 * 50} EUR reels)`)
  })

  test('R8 : un appelant ne peut pas sortir du stock en laissant les lots intacts (p_consommer_fifo = false)', async () => {
    await semer('SANSFIFO', SITE_A, 10, [{ date: '2026-01-01', qte: 10, prix: 50 }])
    const erreur = await erreurDe(sortir(techA, SITE_A, 'SANSFIFO', 10, { p_consommer_fifo: false }))
    const [enStock, enLots] = [await stock('SANSFIFO', SITE_A), await ouvertEnLots('SANSFIFO', SITE_A)]
    // Deux issues correctes : appel refuse (stock 10, lots 10) ou option ignoree (stock 0, lots 0).
    assert.ok(enLots <= enStock,
      `un technicien a sorti 10 pieces (${erreur ? erreur.code : 'accepte, cout_fifo = 0'}) : stock ${enStock}, lots ouverts ${enLots} pieces soit ${enLots * 50} EUR jamais imputes`)
  })
})

// ── R9 : reprise des lots existants ──────────────────────────────────────────
describe('FIFO : reprise des lots saisis avant la migration', () => {
  let base, magB, magA
  before(async () => {
    base = await demarrerBase({ migration: false })
    magA = await base.creerUtilisateur({ role: 'magasinier', site: SITE_A })
    magB = await base.creerUtilisateur({ role: 'magasinier', site: SITE_B })
  })
  after(() => base?.arreter())

  test('R9 : le lot achete par claisse_rail avant la migration reste a claisse_rail et valorise ses sorties', async () => {
    // Etat de production : l'article n'existe que sur claisse_rail (cle primaire = article_id seul),
    // son entree est tracee sur claisse_rail, et l'ancien client inserait le lot SANS site_id.
    await base.sql(`
      INSERT INTO public.stock_overrides (article_id, stock, site_id) VALUES ('RAIL-1', 5, 'claisse_rail'), ('SABLE-1', 5, 'clmtp_sable');
      INSERT INTO public.mouvements (type, article_id, article_name, quantite, stock_avant, stock_apres, site_id, prix_unitaire) VALUES
        ('entree', 'RAIL-1', 'Eclisse', 5, 0, 5, 'claisse_rail', 40), ('entree', 'SABLE-1', 'Godet', 5, 0, 5, 'clmtp_sable', 30);`)
    const ancienClient = article => c => c.query(
      `INSERT INTO public.lots_achat (article_id, article_name, fournisseur, date_achat, qty_initiale, qty_restante, prix_unitaire, devise, reference_bon, notes, clos)
       VALUES ($1, $1, '', '2026-06-01', 5, 5, $2, 'EUR', '', '', false)`, [article, article === 'RAIL-1' ? 40 : 30])
    await base.commeUtilisateur(magB, ancienClient('RAIL-1'))
    await base.commeUtilisateur(magA, ancienClient('SABLE-1'))
    const visibles = (qui, article) => base.commeUtilisateur(qui, async c =>
      (await c.query('SELECT 1 FROM public.lots_achat WHERE article_id = $1', [article])).rowCount)
    assert.equal(await visibles(magB, 'RAIL-1'), 1, 'avant migration le magasinier de claisse_rail voit son lot')

    await base.appliquerMigrations()

    const sortie = (qui, site, article) => base.commeUtilisateur(qui, c => rpc(c, 'appliquer_mouvement', {
      p_site: site, p_article_id: article, p_article_name: article, p_type: 'sortie', p_quantite: 2 }))
    // Temoin : le lot de clmtp_sable n'a pas change de site.
    assert.equal(await visibles(magA, 'SABLE-1'), 1)
    assert.equal(centimes((await sortie(magA, SITE_A, 'SABLE-1')).mouvement.cout_fifo), 6000)
    // Le lot de claisse_rail.
    const [lot] = await base.sql(`SELECT site_id FROM public.lots_achat WHERE article_id = 'RAIL-1'`)
    const vus = await visibles(magB, 'RAIL-1')
    const cout = centimes((await sortie(magB, SITE_B, 'RAIL-1')).mouvement.cout_fifo)
    assert.deepEqual({ site_du_lot: lot.site_id, lots_visibles_par_claisse_rail: vus, cout_fifo_sortie_de_2: cout / 100 },
      { site_du_lot: 'claisse_rail', lots_visibles_par_claisse_rail: 1, cout_fifo_sortie_de_2: 80 })
  })
})
