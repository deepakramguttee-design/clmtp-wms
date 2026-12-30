// Tests ADVERSES des ordres de reparation apres la migration 20261226120000_fiabilite_stock :
// verrou optimiste (maj_ordre_reparation), sortie de piece atomique (sortir_piece_ordre),
// OR clos, champs proteges. Chaque attente vient d'une regle metier ou de securite :
//   R1  deux postes partis de la meme version : un seul gagne, l'autre recoit WMS02 identifiable.
//   R2  une sortie de piece ecrit stock + mouvement + marquage, ou rien du tout.
//   R3  une piece d'OR ne sort qu'une fois ; une piece sortie n'est plus modifiable (l'ecran la fige).
//   R4  numero, site, identifiant et version d'un OR ne se changent par aucun chemin client.
//   R5  un OR garde un statut, une priorite et une machine valides.
//   R6  on ne sort pas de stock pour un OR termine ou annule.
//   R7  on ne sort jamais plus que le stock reel du site.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { demarrerBase } from './harness.mjs'

const SITE = 'claisse_rail'
const STATUTS = ['ouvert', 'en_cours', 'en_attente', 'termine', 'annule']
const PRIORITES = ['urgente', 'haute', 'normale']
const DELAI_TEST = { timeout: 40000 }

/** Appel RPC en notation nommee, comme PostgREST. Renvoie la valeur (jsonb, booleen) ou la ligne. */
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
const estConflit = (e, id, attendue, actuelle) => {
  assert.deepEqual([e.code, e.hint], ['WMS02', 'CONFLIT_VERSION'], e.message)
  assert.deepEqual(JSON.parse(e.detail), { id: Number(id), version_attendue: attendue, version_actuelle: actuelle })
  return true
}
async function attendre(condition, delaiMs = 15000) {
  const fin = Date.now() + delaiMs
  while (!(await condition())) {
    if (Date.now() > fin) throw new Error('condition jamais remplie')
    await new Promise(r => setTimeout(r, 15))
  }
}

describe('OR : verrou optimiste et sortie de piece atomique (tests adverses)', () => {
  let base, techCr, magCr, prepCr, magPrepCr, lecteurCr, inactifCr, techStmf, admin, prefixe
  let compteur = 0
  const art = nom => `T17-${nom}-${++compteur}`
  const piece = (id, qte, extra = {}) => ({ id, name: `Piece ${id}`, fournisseur: 'ACME', location: 'A1', prix: 3, qte, sortie: false, ...extra })
  const semerStock = (article, stock, site = SITE) =>
    base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ($1, $2, $3)`, [article, site, stock])
  const semerLot = (article, quantite, prix, site = SITE) =>
    base.sql(`INSERT INTO public.lots_achat (article_id, article_name, date_achat, qty_initiale, qty_restante, prix_unitaire, site_id)
              VALUES ($1, 'Lot', '2026-01-01', $2, $2, $3, $4)`, [article, quantite, prix, site])
  const creer = (pieces = [], qui = techCr, site = SITE, extra = {}) => base.commeUtilisateur(qui, c =>
    rpc(c, 'creer_ordre_reparation', { p_site: site, p_donnees: { machine: 'Bourreuse 08', pieces, ...extra } }))
  const maj = (id, version, modifs, qui = techCr) => base.commeUtilisateur(qui, c =>
    rpc(c, 'maj_ordre_reparation', { p_id: id, p_version_attendue: version, p_modifs: modifs }))
  const sortir = (id, article, qui = techCr, extra = {}) => base.commeUtilisateur(qui, c =>
    rpc(c, 'sortir_piece_ordre', { p_ordre_id: id, p_article_id: article, ...extra }))
  const ordreEnBase = async id => (await base.sql(`SELECT to_jsonb(o) AS l FROM public.ordres_reparation o WHERE o.id = $1`, [id]))[0]?.l
  const stock = async (article, site = SITE) =>
    (await base.sql(`SELECT stock FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2`, [article, site]))[0]?.stock
  const sorties = (numero, article) =>
    base.sql(`SELECT * FROM public.mouvements WHERE reference = $1 AND article_id = $2 AND type = 'sortie' ORDER BY id`, [numero, article])
  /** Etat complet d'un OR et de tout ce qu'une sortie peut toucher pour ces articles. */
  const photo = async (ordreId, articles = []) => (await base.sql(`SELECT jsonb_build_object(
      'ordre', (SELECT to_jsonb(o) FROM public.ordres_reparation o WHERE o.id = $1),
      'stocks', (SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.article_id, s.site_id), '[]') FROM public.stock_overrides s WHERE s.article_id = ANY($2::text[])),
      'mouvements', (SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.id), '[]') FROM public.mouvements m WHERE m.article_id = ANY($2::text[])),
      'lots', (SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.id), '[]') FROM public.lots_achat l WHERE l.article_id = ANY($2::text[]))) AS p`,
    [ordreId, articles]))[0].p

  /**
   * Vraie concurrence : une connexion a part verrouille une ligne (OR ou stock), `lancer()` demarre n appels
   * sur n connexions, on attend que les n backends soient bloques sur le verrou, puis on relache.
   * Tous les appels partent donc reellement du meme etat. Renvoie le resultat de allSettled.
   */
  async function sousVerrou(requeteVerrou, parametres, n, lancer) {
    // Deux connexions hors pool (le pool de 40 est entierement pris par les postes). L'observateur
    // reste hors transaction : dans une transaction, pg_stat_activity est un instantane fige.
    const verrou = new pg.Client(base.connexion)
    const observateur = new pg.Client(base.connexion)
    await Promise.all([verrou.connect(), observateur.connect()])
    try {
      await verrou.query('BEGIN')
      await verrou.query(requeteVerrou, parametres)
      const fin = Promise.allSettled(lancer())
      await attendre(async () => (await observateur.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND state = 'active'`)).rows[0].n >= n)
      await verrou.query('COMMIT')
      return await fin
    } finally {
      await verrou.query('ROLLBACK').catch(() => {})
      await Promise.all([verrou.end().catch(() => {}), observateur.end().catch(() => {})])
    }
  }

  const sousVerrouOrdre = (ordreId, n, lancer) =>
    sousVerrou(`SELECT 1 FROM public.ordres_reparation WHERE id = $1 FOR UPDATE`, [ordreId], n, lancer)

  before(async () => {
    base = await demarrerBase()
    techCr = await base.creerUtilisateur({ role: 'technicien', site: SITE })
    magCr = await base.creerUtilisateur({ role: 'magasinier', site: SITE })
    prepCr = await base.creerUtilisateur({ role: 'preparateur', site: SITE })
    magPrepCr = await base.creerUtilisateur({ role: 'magasinier_preparateur', site: SITE })
    lecteurCr = await base.creerUtilisateur({ role: 'lecteur', site: SITE })
    inactifCr = await base.creerUtilisateur({ role: 'technicien', site: SITE, actif: false })
    techStmf = await base.creerUtilisateur({ role: 'technicien', site: 'stmf' })
    admin = await base.creerUtilisateur({ role: 'admin', site: 'clmtp_sable' })
    prefixe = (await base.sql(`SELECT 'OR' || to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD') AS p`))[0].p
  })
  after(() => base?.arreter())

  // ── R1 : verrou optimiste ──────────────────────────────────────────────────
  test('R1 - 40 connexions modifient le meme OR depuis la version 1 : une seule gagne, 39 recoivent WMS02', DELAI_TEST, async () => {
    const ordre = await creer()
    const postes = [techCr, magCr, prepCr, magPrepCr, admin]
    const pids = new Set()
    const resultats = await sousVerrouOrdre(ordre.id, 40, () => Array.from({ length: 40 }, (_, i) =>
      base.commeUtilisateur(postes[i % postes.length], async c => {
        pids.add((await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
        return rpc(c, 'maj_ordre_reparation', { p_id: ordre.id, p_version_attendue: 1, p_modifs: { notes: `poste ${i}`, statut: 'en_cours' } })
      })))
    assert.equal(pids.size, 40, 'il faut 40 backends distincts')
    const gagnants = resultats.filter(r => r.status === 'fulfilled').map(r => r.value)
    const perdants = resultats.filter(r => r.status === 'rejected').map(r => r.reason)
    assert.equal(gagnants.length, 1, `un seul gagnant attendu, ${gagnants.length} obtenus`)
    assert.equal(perdants.length, 39)
    for (const e of perdants) estConflit(e, ordre.id, 1, 2)
    const final = await ordreEnBase(ordre.id)
    assert.deepEqual([final.version, final.notes, final.statut], [2, gagnants[0].notes, 'en_cours'])
    assert.equal(gagnants[0].version, 2)
  })

  test('R1 - compteur sous charge : 16 postes x 5 increments avec relecture et nouvel essai, aucune mise a jour perdue', DELAI_TEST, async () => {
    const ordre = await creer([], techCr, SITE, { notes: '0' })
    const postes = [techCr, magCr, prepCr, magPrepCr]
    let conflits = 0
    await Promise.all(Array.from({ length: 16 }, async (_, i) => {
      for (let reussis = 0; reussis < 5;) {
        const gagne = await base.commeUtilisateur(postes[i % postes.length], async c => {
          const { rows: [lu] } = await c.query(`SELECT version, notes FROM public.ordres_reparation WHERE id = $1`, [ordre.id])
          try {
            await rpc(c, 'maj_ordre_reparation', { p_id: ordre.id, p_version_attendue: lu.version, p_modifs: { notes: String(Number(lu.notes) + 1) } })
            return true
          } catch (e) {
            if (e.code !== 'WMS02') throw e
            return false
          }
        })
        if (gagne) reussis++
        else conflits++
      }
    }))
    const final = await ordreEnBase(ordre.id)
    assert.deepEqual([final.notes, final.version], ['80', 81], `${conflits} conflits detectes`)
  })

  test('R1 - transaction reelle : le second poste attend le verrou ; validation du premier => WMS02, abandon du premier => il passe', DELAI_TEST, async () => {
    const ordre = await creer()
    const unPosteAttend = () => attendre(async () => (await base.sql(
      `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%maj_ordre_reparation%'`))[0].n === 1)
    const duel = async (versionDepart, issue) => {
      let second
      await base.commeUtilisateur(techCr, async a => {
        await a.query('BEGIN')
        await rpc(a, 'maj_ordre_reparation', { p_id: ordre.id, p_version_attendue: versionDepart, p_modifs: { notes: 'premier' } })
        second = maj(ordre.id, versionDepart, { notes: 'second' }, magCr)
        second.catch(() => {})
        await unPosteAttend()
        await a.query(issue)
      })
      return second
    }
    await assert.rejects(duel(1, 'COMMIT'), e => estConflit(e, ordre.id, 1, 2))
    assert.equal((await ordreEnBase(ordre.id)).notes, 'premier')
    const passe = await duel(2, 'ROLLBACK')
    assert.deepEqual([passe.version, passe.notes], [3, 'second'])
    assert.deepEqual([(await ordreEnBase(ordre.id)).version, (await ordreEnBase(ordre.id)).notes], [3, 'second'])
  })

  test('R1 - la version ne bouge que sur une ecriture reussie ; versions fantaisistes refusees ; impossible de la faire reculer', DELAI_TEST, async () => {
    const ordre = await creer()
    assert.equal((await maj(ordre.id, 1, {})).version, 1) // rien a changer : pas d'increment
    assert.equal((await maj(ordre.id, 1, null)).version, 1)
    const v2 = await maj(ordre.id, 1, { notes: 'a' })
    assert.equal(v2.version, 2)
    await assert.rejects(maj(ordre.id, 1, {}), e => estConflit(e, ordre.id, 1, 2)) // meme sans modification, l'etat lu est perime
    for (const version of [0, -1, 3, 2147483647]) await assert.rejects(maj(ordre.id, version, { notes: 'x' }), e => estConflit(e, ordre.id, version, 2))
    await refuse(maj(ordre.id, null, { notes: 'x' }), '22023', 'PARAMETRE_INVALIDE')
    await refuse(maj(null, 1, { notes: 'x' }), '22023', 'PARAMETRE_INVALIDE')
    await refuse(maj(ordre.id, 2, { statut: 'cloture' }), '23514') // statut hors liste
    await refuse(maj(ordre.id, 2, { priorite: 'critique' }), '23514')
    assert.equal((await ordreEnBase(ordre.id)).version, 2) // aucun refus n'a consomme de version
    // Un poste qui ecrit en direct ne peut pas rembobiner la version pour rejouer un etat perime.
    await base.commeUtilisateur(techCr, c => c.query(`UPDATE public.ordres_reparation SET version = 1 WHERE id = $1`, [ordre.id])).catch(() => {})
    assert.ok((await ordreEnBase(ordre.id)).version >= 2)
    await refuse(maj(ordre.id, 1, { notes: 'rejoue' }), 'WMS02', 'CONFLIT_VERSION')
  })

  // ── R4 : champs proteges ───────────────────────────────────────────────────
  test('R4 - maj_ordre_reparation refuse id, numero, site_id, version, dates de creation, meme pour un admin, sans rien appliquer', DELAI_TEST, async () => {
    const ordre = await creer([piece(art('P'), 1)])
    const avant = await ordreEnBase(ordre.id)
    const interdits = { id: 1, numero: 'OR1999010101', site_id: 'stmf', siteId: 'stmf', version: 99, created_at: '2020-01-01',
      dateOuverture: '2020-01-01', NUMERO: 'X', Numero: 'X', ' numero': 'X', 'numero ': 'X', Site_Id: 'stmf' }
    for (const [cle, valeur] of Object.entries(interdits)) {
      for (const qui of [techCr, admin]) {
        // Le champ licite qui accompagne le champ interdit ne doit pas passer non plus (tout ou rien).
        await refuse(maj(ordre.id, 1, { notes: 'passager clandestin', [cle]: valeur }, qui), '22023', 'PARAMETRE_INVALIDE')
      }
    }
    for (const modifs of [[], [{ numero: 'X' }], '"numero"', '42', 'true']) await refuse(maj(ordre.id, 1, modifs), '22023', 'PARAMETRE_INVALIDE')
    for (const pieces of [{}, 'texte', 3, null, true]) await refuse(maj(ordre.id, 1, { pieces }), '22023', 'PARAMETRE_INVALIDE')
    assert.deepEqual(await ordreEnBase(ordre.id), avant)
  })

  test('R4 - ecriture directe sur la table : un technicien ne peut pas renumeroter un OR en contournant la fonction', DELAI_TEST, async () => {
    const ordre = await creer()
    try {
      await base.commeUtilisateur(techCr, c => c.query(`UPDATE public.ordres_reparation SET numero = 'OR1999010101' WHERE id = $1`, [ordre.id])).catch(() => {})
      assert.equal((await ordreEnBase(ordre.id)).numero, ordre.numero, 'le numero attribue par le serveur a ete reecrit par un UPDATE direct')
    } finally {
      await base.sql(`UPDATE public.ordres_reparation SET numero = $2 WHERE id = $1`, [ordre.id, ordre.numero])
    }
  })

  test('R4 - un poste d\'un site ne peut pas bloquer la numerotation des OR des autres sites', DELAI_TEST, async () => {
    try {
      // Tentative hostile : insertion directe d'un numero du jour au rang maximal (refusee ou non, peu importe).
      await base.commeUtilisateur(techStmf, c => c.query(
        `INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Sabotage', 'stmf')`, [prefixe + '999999999'])).catch(() => {})
      const numeros = []
      for (let i = 0; i < 3; i++) numeros.push((await creer()).numero) // les creations de claisse_rail doivent continuer
      assert.equal(new Set(numeros).size, 3)
    } finally {
      await base.sql(`DELETE FROM public.ordres_reparation WHERE numero ~ ('^' || $1 || '[0-9]{9,}$')`, [prefixe])
    }
  })

  // ── R5 : valeurs d'un OR ───────────────────────────────────────────────────
  test('R5 - maj_ordre_reparation ne laisse pas un OR sans statut, sans priorite, sans machine ou sans type de panne', DELAI_TEST, async () => {
    const ordre = await creer([], techCr, SITE, { typePanne: 'Frein' })
    const anomalies = []
    for (const [champ, valeur] of [['statut', null], ['priorite', null], ['machine', null], ['machine', '   '], ['type_panne', null]]) {
      const { version } = await ordreEnBase(ordre.id)
      await maj(ordre.id, version, { [champ]: valeur }).catch(() => {})
      const l = await ordreEnBase(ordre.id)
      if (!STATUTS.includes(l.statut) || !PRIORITES.includes(l.priorite) || !l.machine?.trim() || l.type_panne === null) {
        anomalies.push(`${champ}=${JSON.stringify(valeur)} accepte -> statut=${l.statut} priorite=${l.priorite} machine=${JSON.stringify(l.machine)} type_panne=${JSON.stringify(l.type_panne)}`)
      }
      await base.sql(`UPDATE public.ordres_reparation SET statut = 'ouvert', priorite = 'normale', machine = 'Bourreuse 08', type_panne = 'Frein' WHERE id = $1`, [ordre.id])
    }
    assert.deepEqual(anomalies, [])
  })

  test('R5 - une valeur mal typee est refusee avec l\'erreur identifiable 22023 PARAMETRE_INVALIDE, sans rien ecrire', DELAI_TEST, async () => {
    const ordre = await creer()
    const avant = await ordreEnBase(ordre.id)
    const nonIdentifiables = []
    const cas = [{ kilometrage: 'abc' }, { kilometrage: 99999999999 }, { kilometrage: { a: 1 } }, { heures_moteur: 'douze' },
      { dateCloture: 'demain matin' }, { date_cloture: '2026-13-45' }]
    for (const modifs of cas) {
      const erreur = await maj(ordre.id, 1, modifs).then(() => null, e => e)
      if (!erreur) nonIdentifiables.push(`${JSON.stringify(modifs)} : accepte`)
      else if (erreur.code !== '22023' || erreur.hint !== 'PARAMETRE_INVALIDE') nonIdentifiables.push(`${JSON.stringify(modifs)} : ${erreur.code} ${erreur.message}`)
    }
    assert.deepEqual(await ordreEnBase(ordre.id), avant)
    assert.deepEqual(nonIdentifiables, [])
  })

  // ── Securite : qui peut modifier / sortir ──────────────────────────────────
  test('securite - lecteur, compte inactif, anonyme et autre site sont refuses ; un compte desactive en cours de route aussi', DELAI_TEST, async () => {
    const [p, q] = [art('ACC'), art('ACC')]
    await semerStock(p, 5)
    await semerStock(q, 5)
    const ordre = await creer([piece(p, 1), piece(q, 1)])
    const avant = await photo(ordre.id, [p, q])
    for (const appel of [qui => maj(ordre.id, 1, { notes: 'pirate' }, qui), qui => sortir(ordre.id, p, qui)]) {
      await refuse(appel(lecteurCr), '42501', 'ROLE_INTERDIT')
      await refuse(appel(inactifCr), '42501', 'COMPTE_INACTIF')
      await refuse(appel(techStmf), 'WMS03', 'ORDRE_INTROUVABLE')
    }
    await refuse(base.commeAnonyme(c => rpc(c, 'maj_ordre_reparation', { p_id: ordre.id, p_version_attendue: 1, p_modifs: { notes: 'x' } })), '42501')
    await refuse(base.commeAnonyme(c => rpc(c, 'sortir_piece_ordre', { p_ordre_id: ordre.id, p_article_id: p })), '42501')
    await refuse(base.commeUtilisateur(techCr, c => c.query(
      `SELECT public.wms_mouvement($1, $2, 'x', 'sortie', 1, 100, '', '', '', '', NULL, true)`, [SITE, p])), '42501')
    await refuse(sortir(null, p), 'WMS03', 'ORDRE_INTROUVABLE')
    await refuse(sortir(987654321, p), 'WMS03', 'ORDRE_INTROUVABLE')
    await refuse(sortir(ordre.id, null), 'WMS03', 'PIECE_INTROUVABLE')
    await refuse(sortir(ordre.id, 'INCONNUE'), 'WMS03', 'PIECE_INTROUVABLE')
    assert.deepEqual(await photo(ordre.id, [p, q]), avant)

    const ephemere = await base.creerUtilisateur({ role: 'technicien', site: SITE })
    assert.equal((await maj(ordre.id, 1, { notes: 'avant' }, ephemere)).version, 2)
    await base.sql(`UPDATE public.utilisateurs SET actif = false WHERE id = $1`, [ephemere.id])
    await refuse(maj(ordre.id, 2, { notes: 'apres' }, ephemere), '42501', 'COMPTE_INACTIF')
    await refuse(sortir(ordre.id, p, ephemere), '42501', 'COMPTE_INACTIF')
    await base.sql(`UPDATE public.utilisateurs SET actif = true, role = 'lecteur' WHERE id = $1`, [ephemere.id])
    await refuse(sortir(ordre.id, q, ephemere), '42501', 'ROLE_INTERDIT')
    assert.deepEqual([await stock(p), await stock(q), (await ordreEnBase(ordre.id)).notes], [5, 5, 'avant'])
  })

  test('securite - la sortie prend le stock et les lots du site de l\'OR, jamais ceux du site de l\'appelant', DELAI_TEST, async () => {
    const p = art('SITE')
    for (const site of ['stmf', 'clmtp_sable', SITE]) {
      await semerStock(p, 10, site)
      await semerLot(p, 10, site === 'stmf' ? 4 : 100, site)
    }
    const ordre = await creer([piece(p, 3)], techStmf, 'stmf')
    const r = await sortir(ordre.id, p, admin) // admin rattache a clmtp_sable
    assert.deepEqual([r.stock, r.mouvement.site_id, Number(r.mouvement.cout_fifo), r.ordre.site_id], [7, 'stmf', 12, 'stmf'])
    assert.deepEqual([await stock(p, 'stmf'), await stock(p, 'clmtp_sable'), await stock(p, SITE)], [7, 10, 10])
    assert.deepEqual(await base.sql(`SELECT site_id, qty_restante FROM public.lots_achat WHERE article_id = $1 ORDER BY site_id`, [p]),
      [{ site_id: SITE, qty_restante: 10 }, { site_id: 'clmtp_sable', qty_restante: 10 }, { site_id: 'stmf', qty_restante: 7 }])
  })

  // ── R2 : atomicite de la sortie ────────────────────────────────────────────
  test('R2 - stock insuffisant : WMS01 detaille et strictement rien d\'ecrit (stock, mouvement, lots, pieces, version)', DELAI_TEST, async () => {
    const [ok, ko, neuf] = [art('OK'), art('KO'), art('NEUF')]
    await semerStock(ok, 2)
    await semerStock(ko, 3)
    await semerLot(ko, 3, 7)
    const ordre = await creer([piece(ok, 2), piece(ko, 9), piece(neuf, 5)])
    const avant = await photo(ordre.id, [ok, ko, neuf])
    const insuffisant = (article, disponible, demande) => e => {
      assert.deepEqual([e.code, e.hint], ['WMS01', 'STOCK_INSUFFISANT'], e.message)
      assert.deepEqual(JSON.parse(e.detail), { article_id: article, site_id: SITE, disponible, demande })
      return true
    }
    await assert.rejects(sortir(ordre.id, ko), insuffisant(ko, 3, 9))
    // Pas encore de ligne de stock : le stock initial annonce ne suffit pas, la ligne ne doit pas apparaitre.
    await assert.rejects(sortir(ordre.id, neuf, techCr, { p_stock_initial: 4 }), insuffisant(neuf, 4, 5))
    await assert.rejects(sortir(ordre.id, neuf), insuffisant(neuf, 0, 5))
    assert.deepEqual(await photo(ordre.id, [ok, ko, neuf]), avant)
    // Dans une transaction pilotee par le client, l'echec ne laisse rien non plus apres ROLLBACK.
    await base.commeUtilisateur(techCr, async c => {
      await c.query('BEGIN')
      await refuse(rpc(c, 'sortir_piece_ordre', { p_ordre_id: ordre.id, p_article_id: ko }), 'WMS01')
      await c.query('ROLLBACK')
    })
    assert.deepEqual(await photo(ordre.id, [ok, ko, neuf]), avant)
    // La sortie exacte (quantite = stock) passe et vide le stock ; l'echec precedent n'a rien bloque.
    const r = await sortir(ordre.id, ok)
    assert.deepEqual([r.stock, r.mouvement.stock_avant, r.mouvement.stock_apres, r.ordre.version], [0, 2, 0, 2])
    assert.deepEqual(r.ordre.pieces.map(x => x.sortie), [true, false, false])
  })

  test('R2/R3 - 30 connexions sortent la meme piece en meme temps : une seule sortie, stock et lot debites une fois', DELAI_TEST, async () => {
    const p = art('UNE')
    await semerStock(p, 100)
    await semerLot(p, 10, 2.5)
    const ordre = await creer([piece(p, 3)])
    const postes = [techCr, magCr, prepCr, magPrepCr, admin]
    const resultats = await sousVerrouOrdre(ordre.id, 30, () => Array.from({ length: 30 }, (_, i) => sortir(ordre.id, p, postes[i % postes.length])))
    const reussis = resultats.filter(r => r.status === 'fulfilled').map(r => r.value)
    const refusés = resultats.filter(r => r.status === 'rejected').map(r => r.reason)
    assert.equal(reussis.length, 1)
    assert.ok(refusés.every(e => e.code === 'WMS04' && e.hint === 'PIECE_DEJA_SORTIE'), refusés.map(e => `${e.code} ${e.message}`).join(' | '))
    assert.deepEqual([reussis[0].stock, Number(reussis[0].mouvement.cout_fifo), reussis[0].ordre.version], [97, 7.5, 2])
    const final = await photo(ordre.id, [p])
    assert.deepEqual([final.stocks[0].stock, final.mouvements.length, final.lots[0].qty_restante, final.ordre.version, final.ordre.pieces[0].sortie],
      [97, 1, 7, 2, true])
  })

  test('R2 - 36 pieces differentes du meme OR sorties par 36 connexions : toutes marquees, aucune ecrasee', DELAI_TEST, async () => {
    const articles = Array.from({ length: 36 }, () => art('MULTI'))
    for (const a of articles) await semerStock(a, 10)
    const ordre = await creer(articles.map((a, i) => piece(a, (i % 3) + 1)))
    const resultats = await sousVerrouOrdre(ordre.id, 36, () => articles.map((a, i) => sortir(ordre.id, a, i % 2 ? techCr : magCr)))
    assert.deepEqual(resultats.filter(r => r.status === 'rejected').map(r => r.reason.message), [])
    assert.deepEqual(resultats.map(r => r.value.ordre.version).sort((a, b) => a - b), Array.from({ length: 36 }, (_, i) => i + 2))
    const final = await photo(ordre.id, articles)
    assert.equal(final.ordre.version, 37)
    assert.deepEqual(final.ordre.pieces.map(x => [x.id, x.qte, x.sortie]), articles.map((a, i) => [a, (i % 3) + 1, true]))
    assert.ok(final.ordre.pieces.every(x => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(x.dateSortie)))
    assert.deepEqual(final.stocks.map(s => [s.article_id, s.stock]).sort(), articles.map((a, i) => [a, 10 - ((i % 3) + 1)]).sort())
    assert.deepEqual(final.mouvements.map(m => [m.article_id, m.quantite, m.reference, m.stock_avant - m.stock_apres]).sort(),
      articles.map((a, i) => [a, (i % 3) + 1, ordre.numero, (i % 3) + 1]).sort())
  })

  test('R2 - sortie et modification concurrentes du meme OR : jamais de mouvement sans piece marquee, jamais de marquage efface', DELAI_TEST, async () => {
    const issues = { 'maj puis sortie': 0, 'sortie puis conflit': 0 }
    await Promise.all(Array.from({ length: 16 }, async (_, tour) => {
      const p = art('MIX')
      await semerStock(p, 5)
      const ordre = await creer([piece(p, 1)])
      // Le poste A renvoie tout le tableau des pieces tel qu'il le connait (piece non sortie) + un ajout.
      const [a, b] = await Promise.allSettled([
        maj(ordre.id, 1, { pieces: [piece(p, 1), piece(`virt-${tour}`, 1)] }, magCr),
        sortir(ordre.id, p, techCr)])
      assert.equal(b.status, 'fulfilled', b.reason?.message)
      const final = await ordreEnBase(ordre.id)
      assert.equal(final.pieces.find(x => x.id === p)?.sortie, true, `tour ${tour} : marquage de sortie perdu`)
      assert.equal((await sorties(ordre.numero, p)).length, 1)
      assert.equal(await stock(p), 4)
      if (a.status === 'fulfilled') {
        assert.deepEqual([final.version, final.pieces.length], [3, 2])
        issues['maj puis sortie']++
      } else {
        estConflit(a.reason, ordre.id, 1, 2)
        assert.deepEqual([final.version, final.pieces.length], [2, 1])
        issues['sortie puis conflit']++
      }
    }))
    assert.equal(issues['maj puis sortie'] + issues['sortie puis conflit'], 16)
  })

  test('R2 - quantites invalides dans l\'OR (0, negative, texte, 4 decimales, absente, hors limites) : 22023 et rien d\'ecrit', DELAI_TEST, async () => {
    const quantites = [0, -1, 'abc', 2.0005, null, undefined, 2147483648, true, '', { n: 1 }]
    const articles = quantites.map(() => art('QTE'))
    for (const a of articles) await semerStock(a, 50)
    // 4 decimales : refusees des la creation, elles ne peuvent venir que d'une ecriture directe.
    await refuse(creer([piece(articles[3], quantites[3])]), '22023', 'PARAMETRE_INVALIDE')
    const ordre = await creer(articles.map((a, i) => piece(a, i === 3 ? 1 : quantites[i])))
    await base.sql(`UPDATE public.ordres_reparation SET pieces = jsonb_set(pieces, '{3,qte}', '2.0005') WHERE id = $1`, [ordre.id])
    const avant = await photo(ordre.id, articles)
    for (const a of articles) await refuse(sortir(ordre.id, a), '22023', 'PARAMETRE_INVALIDE')
    assert.deepEqual(await photo(ordre.id, articles), avant)
  })

  test('R3 - doublons et OR volumineux : chaque occurrence sort une fois, la bonne ligne est marquee parmi 500', DELAI_TEST, async () => {
    const d = art('DOUBLE')
    await semerStock(d, 10)
    const doublon = await creer([piece(d, 1), piece('virt-a', 1), piece(d, 2)])
    assert.equal((await sortir(doublon.id, d)).stock, 9)
    const second = await sortir(doublon.id, d)
    assert.deepEqual([second.stock, second.ordre.pieces.map(x => x.sortie)], [7, [true, false, true]])
    await refuse(sortir(doublon.id, d), 'WMS04', 'PIECE_DEJA_SORTIE')
    assert.deepEqual([await stock(d), (await sorties(doublon.numero, d)).map(m => m.quantite)], [7, [1, 2]])

    const articles = Array.from({ length: 500 }, (_, i) => `T17-VOL-${String(i).padStart(3, '0')}`)
    await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) SELECT a, $2, 4 FROM unnest($1::text[]) a`, [articles, SITE])
    const gros = await creer(articles.map(a => piece(a, 2)))
    const cibles = [499, 250, 0]
    const resultats = await Promise.all(cibles.map(i => sortir(gros.id, articles[i])))
    assert.ok(resultats.every(r => r.stock === 2))
    const final = await ordreEnBase(gros.id)
    assert.equal(final.version, 4)
    assert.deepEqual(final.pieces.map((x, i) => (x.sortie ? i : null)).filter(i => i !== null), [0, 250, 499])
    assert.deepEqual(final.pieces.map(x => x.id), articles) // ordre et contenu des 500 lignes intacts
    // Donnees anciennes : pieces qui n'est pas un tableau => erreur identifiable, pas de plantage.
    for (const valeur of ['{}', 'null', '"texte"', null]) {
      await base.sql(`UPDATE public.ordres_reparation SET pieces = $2::jsonb WHERE id = $1`, [doublon.id, valeur])
      await refuse(sortir(doublon.id, d), 'WMS03', 'PIECE_INTROUVABLE')
    }
    assert.equal(await stock(d), 7)
  })

  test('R2/R7 - 30 OR differents se disputent 12 pieces : 12 sorties, 18 refus WMS01, stock jamais negatif', DELAI_TEST, async () => {
    const p = art('DISPUTE')
    await semerStock(p, 12)
    await semerLot(p, 12, 2)
    const ordres = await Promise.all(Array.from({ length: 30 }, () => creer([piece(p, 1)])))
    const resultats = await sousVerrou(`SELECT 1 FROM public.stock_overrides WHERE article_id = $1 AND site_id = $2 FOR UPDATE`, [p, SITE], 30,
      () => ordres.map((o, i) => sortir(o.id, p, i % 2 ? techCr : magCr)))
    const refus = resultats.filter(r => r.status === 'rejected').map(r => r.reason)
    assert.equal(resultats.filter(r => r.status === 'fulfilled').length, 12)
    assert.ok(refus.every(e => e.code === 'WMS01' && JSON.parse(e.detail).disponible === 0), refus.map(e => `${e.code} ${e.message}`).join(' | '))
    const final = await photo(ordres[0].id, [p])
    assert.deepEqual([final.stocks[0].stock, final.lots[0].qty_restante, final.lots[0].clos], [0, 0, true])
    assert.deepEqual(final.mouvements.map(m => m.stock_apres).sort((a, b) => a - b), Array.from({ length: 12 }, (_, i) => i))
    assert.equal(final.mouvements.reduce((s, m) => s + Number(m.cout_fifo), 0), 24)
    // Chaque OR est coherent avec son resultat : piece marquee et version 2 si sortie, intact sinon.
    for (const [i, r] of resultats.entries()) {
      const l = await ordreEnBase(ordres[i].id)
      assert.deepEqual([l.pieces[0].sortie, l.version], r.status === 'fulfilled' ? [true, 2] : [false, 1])
    }
  })

  test('R2 - charge croisee (48 sorties d\'OR + 10 lots de mouvements en ordre inverse + modifications) : aucun interblocage, stock exact', DELAI_TEST, async () => {
    const articles = Array.from({ length: 8 }, () => art('CROISE'))
    for (const a of articles) await semerStock(a, 100)
    const ordres = await Promise.all(Array.from({ length: 6 }, (_, i) =>
      creer([...articles.slice(i), ...articles.slice(0, i)].map(a => piece(a, 1)))))
    const lignes = [...articles].reverse().map(a => ({ article_id: a, article_name: a, quantite: 1 }))
    const [sortiesOr, lots, majs] = await Promise.all([
      Promise.allSettled(ordres.flatMap(o => articles.map(a => sortir(o.id, a)))),
      Promise.allSettled(Array.from({ length: 10 }, () => base.commeUtilisateur(magCr, c =>
        rpc(c, 'appliquer_mouvements', { p_site: SITE, p_lignes: lignes, p_type: 'sortie' })))),
      Promise.allSettled(ordres.map(o => maj(o.id, 1, { notes: 'en parallele' }, magCr)))])
    assert.deepEqual([...sortiesOr, ...lots].filter(r => r.status === 'rejected').map(r => `${r.reason.code} ${r.reason.message}`), [])
    assert.ok(majs.every(r => r.status === 'fulfilled' || r.reason.code === 'WMS02'), 'seul un conflit de version est admis')
    for (const a of articles) assert.equal(await stock(a), 84)
    for (const [i, o] of ordres.entries()) {
      const l = await ordreEnBase(o.id)
      assert.deepEqual([l.pieces.every(x => x.sortie === true), l.version], [true, 9 + (majs[i].status === 'fulfilled' ? 1 : 0)])
    }
  })

  test('R2 - OR supprime pendant qu\'une sortie et une modification attendent : WMS03 et rien d\'ecrit', DELAI_TEST, async () => {
    const p = art('SUPPR')
    await semerStock(p, 5)
    const ordre = await creer([piece(p, 2)])
    let enAttente
    await base.commeUtilisateur(magCr, async c => {
      await c.query('BEGIN')
      assert.equal((await c.query(`DELETE FROM public.ordres_reparation WHERE id = $1`, [ordre.id])).rowCount, 1)
      enAttente = Promise.allSettled([sortir(ordre.id, p), maj(ordre.id, 1, { notes: 'trop tard' })])
      await attendre(async () => (await base.sql(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND state = 'active'`))[0].n === 2)
      await c.query('COMMIT')
    })
    for (const r of await enAttente) assert.deepEqual([r.status, r.reason?.code, r.reason?.hint], ['rejected', 'WMS03', 'ORDRE_INTROUVABLE'])
    assert.deepEqual([await stock(p), (await sorties(ordre.numero, p)).length], [5, 0])
  })

  test('securite - OR ancien sans site : traite comme clmtp_sable, ferme aux autres sites', DELAI_TEST, async () => {
    const p = art('SANSSITE')
    await semerStock(p, 5, 'clmtp_sable')
    await semerStock(p, 5, SITE)
    const [{ id }] = await base.sql(`INSERT INTO public.ordres_reparation (numero, machine, site_id, pieces) VALUES ($1, 'Pelle', NULL, $2::jsonb) RETURNING id`,
      [`OR19900101${String(++compteur).padStart(2, '0')}`, JSON.stringify([piece(p, 1)])])
    await refuse(sortir(id, p), 'WMS03', 'ORDRE_INTROUVABLE')
    await refuse(maj(id, 1, { notes: 'x' }), 'WMS03', 'ORDRE_INTROUVABLE')
    const techSable = await base.creerUtilisateur({ role: 'technicien', site: 'clmtp_sable' })
    const r = await sortir(id, p, techSable)
    assert.deepEqual([r.mouvement.site_id, await stock(p, 'clmtp_sable'), await stock(p, SITE)], ['clmtp_sable', 4, 5])
  })

  // ── R3 : une piece sortie est figee ────────────────────────────────────────
  test('R3 - maj_ordre_reparation ne peut ni demarquer, ni retirer, ni requantifier une piece deja sortie', DELAI_TEST, async () => {
    const [p, q] = [art('FIGE'), art('FIGE')]
    await semerStock(p, 10)
    const ordre = await creer([piece(p, 2), piece(q, 1)])
    const sortie = await sortir(ordre.id, p)
    const [pieceSortie, autre] = sortie.ordre.pieces
    const tentatives = {
      'demarquee (sortie:false)': [{ ...pieceSortie, sortie: false }, autre],
      'retiree de la liste': [autre],
      'requantifiee (2 -> 50)': [{ ...pieceSortie, qte: 50 }, autre],
    }
    const incoherences = []
    for (const [nom, pieces] of Object.entries(tentatives)) {
      const { version } = await ordreEnBase(ordre.id)
      await maj(ordre.id, version, { pieces }).catch(() => {})
      const apres = (await ordreEnBase(ordre.id)).pieces.find(x => x.id === p)
      if (!apres || apres.sortie !== true || apres.qte !== 2) incoherences.push(`${nom} acceptee -> ${JSON.stringify(apres ?? null)}`)
      await base.sql(`UPDATE public.ordres_reparation SET pieces = $2::jsonb WHERE id = $1`, [ordre.id, JSON.stringify(sortie.ordre.pieces)])
    }
    // Le mouvement enregistre (2 pieces sorties) doit toujours correspondre a la piece de l'OR.
    assert.deepEqual(incoherences, [])
  })

  test('R3 - une piece ne sort qu\'une fois, meme si un poste renvoie ensuite la liste avec sortie:false (par la fonction)', DELAI_TEST, async () => {
    const p = art('REJEU')
    await semerStock(p, 10)
    const ordre = await creer([piece(p, 2)])
    const sortie = await sortir(ordre.id, p)
    await maj(ordre.id, sortie.ordre.version, { pieces: [piece(p, 2)] }).catch(() => {})
    await sortir(ordre.id, p).catch(() => {})
    assert.deepEqual([(await sorties(ordre.numero, p)).length, await stock(p)], [1, 8], 'la piece est sortie deux fois du stock')
  })

  test('R3 - une piece ne sort qu\'une fois, meme si l\'ancien ecran reecrit la ligne en direct sans controle de version', DELAI_TEST, async () => {
    const p = art('DIRECT')
    await semerStock(p, 10)
    const ordre = await creer([piece(p, 2)])
    await sortir(ordre.id, p)
    // Ce que faisait updateOrdre : reecriture complete de la ligne a partir d'un etat lu AVANT la sortie.
    await base.commeUtilisateur(techCr, c => c.query(
      `UPDATE public.ordres_reparation SET pieces = $2::jsonb, notes = 'etat perime' WHERE id = $1`, [ordre.id, JSON.stringify([piece(p, 2)])])).catch(() => {})
    await sortir(ordre.id, p).catch(() => {})
    assert.deepEqual([(await sorties(ordre.numero, p)).length, await stock(p)], [1, 8], 'la piece est sortie deux fois du stock')
  })

  // ── R6 : OR clos ───────────────────────────────────────────────────────────
  for (const statut of ['annule', 'termine']) {
    test(`R6 - aucune sortie de stock sur un OR ${statut} ; l'OR rouvert redevient utilisable`, DELAI_TEST, async () => {
      const p = art('CLOS')
      await semerStock(p, 10)
      const ordre = await creer([piece(p, 2)])
      const clos = await maj(ordre.id, 1, { statut, dateCloture: statut === 'termine' ? new Date().toISOString() : null })
      assert.deepEqual([clos.statut, clos.version], [statut, 2])
      const avant = await photo(ordre.id, [p])
      const erreur = await sortir(ordre.id, p).then(() => null, e => e)
      assert.ok(erreur, `la piece est sortie du stock alors que l'OR est ${statut}`)
      assert.deepEqual(await photo(ordre.id, [p]), avant)
      await maj(ordre.id, 2, { statut: 'en_cours' })
      assert.equal((await sortir(ordre.id, p)).stock, 8)
    })
  }

  test('R6 - cloture concurrente d\'une sortie : la cloture partie d\'un etat perime est refusee, le marquage reste', DELAI_TEST, async () => {
    const p = art('CLOT')
    await semerStock(p, 10)
    const ordre = await creer([piece(p, 2)])
    await sortir(ordre.id, p)
    await assert.rejects(maj(ordre.id, 1, { statut: 'termine', pieces: [piece(p, 2)] }), e => estConflit(e, ordre.id, 1, 2))
    const final = await ordreEnBase(ordre.id)
    assert.deepEqual([final.statut, final.pieces[0].sortie, final.version], ['ouvert', true, 2])
  })

  // ── R7 : stock reel ────────────────────────────────────────────────────────
  test('R7 - le stock initial annonce par le poste ne permet pas de sortir plus que le stock du catalogue du site', DELAI_TEST, async () => {
    const p = art('CATALOGUE')
    await base.sql(`INSERT INTO public.catalogues (site_id, article_id, nom, stock) VALUES ($1, $2, 'Joint torique', 1)`, [SITE, p])
    const ordre = await creer([piece(p, 5)])
    // Aucune ligne stock_overrides : le stock reel est celui du catalogue du site (1), connu du serveur.
    const erreur = await sortir(ordre.id, p, techCr, { p_stock_initial: 999 }).then(() => null, e => e)
    const etat = `stock_overrides=${await stock(p)} mouvements=${(await sorties(ordre.numero, p)).length}`
    assert.ok(erreur, `5 pieces sorties alors que le catalogue du site en compte 1 (${etat})`)
    assert.deepEqual([erreur.code, erreur.hint], ['WMS01', 'STOCK_INSUFFISANT'])
    assert.equal((await sorties(ordre.numero, p)).length, 0)
  })
})
