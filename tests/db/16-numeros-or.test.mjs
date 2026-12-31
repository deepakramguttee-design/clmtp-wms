// Numerotation des ordres de reparation (creer_ordre_reparation) : test adverse.
// Regles verifiees (metier / securite, pas l'implementation) :
//   - un numero = OR + AAAAMMJJ (date de Paris) + rang du jour sur 2 chiffres, 3 et plus au-dela de 99 ;
//   - unique pour tous les sites, jamais attribue deux fois, y compris apres une suppression ;
//   - attribue par le serveur : ni choisi, ni reecrit par un poste ;
//   - la numerotation ne se bloque jamais (trous, anciens numeros, lignes anormales) ;
//   - un lecteur, un compte inactif, un anonyme ou un autre site ne creent rien.
// Chaque base est un Postgres 17 local jetable ; la concurrence passe par des connexions distinctes.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { demarrerBase } from './harness.mjs'

const SITES = ['clmtp_sable', 'claisse_rail', 'stmf']
const ROLES_AUTORISES = ['technicien', 'magasinier', 'preparateur', 'magasinier_preparateur', 'admin']
const INTERDIT = '42501'
const INVALIDE = '22023'
const DOUBLON = '23505'
// Delai d'instruction du role authenticated chez Supabase : une creation qui attend plus longtemps echoue en production.
const DELAI_REQUETE = '8s'
const VERROU_DEPART = 7426016
const FORMAT = /^OR(\d{8})(\d{2,})$/
const SQL_CREER = 'SELECT * FROM public.creer_ordre_reparation(p_site => $1, p_donnees => $2)'

/** Prefixe attendu : OR + date du jour a Paris, calculee hors de la base. */
function prefixeParis(date = new Date()) {
  const jour = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
  return 'OR' + jour.replaceAll('-', '')
}

/** Verifie le format d'un numero et renvoie { prefixe, rang }. */
function decomposer(numero) {
  const m = FORMAT.exec(numero)
  assert.ok(m, `numero hors format : ${JSON.stringify(numero)}`)
  const [, jour, suffixe] = m
  const date = new Date(Date.UTC(+jour.slice(0, 4), +jour.slice(4, 6) - 1, +jour.slice(6, 8)))
  assert.equal(date.toISOString().slice(0, 10).replaceAll('-', ''), jour, `date invalide dans ${numero}`)
  const rang = Number(suffixe)
  assert.ok(rang >= 1, `rang nul dans ${numero}`)
  assert.equal(suffixe, rang < 100 ? String(rang).padStart(2, '0') : String(rang),
    `rang mal ecrit dans ${numero} (2 chiffres jusqu'a 99, sans zero de tete au-dela)`)
  return { prefixe: 'OR' + jour, rang }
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

const refuse = (promesse, code, hint) =>
  assert.rejects(promesse, e => {
    assert.equal(e.code, code, e.message)
    if (hint) assert.equal(e.hint, hint, e.message)
    return true
  })

const creer = (base, qui, site, donnees = { machine: 'Engin' }) =>
  base.commeUtilisateur(qui, c => rpc(c, 'creer_ordre_reparation', { p_site: site, p_donnees: donnees }))

/** Plus grand rang present en base pour un prefixe (lecture super-utilisateur, regle de format du test). */
async function rangMax(base, prefixe) {
  const lignes = await base.sql('SELECT numero FROM public.ordres_reparation WHERE numero LIKE $1', [prefixe + '%'])
  return lignes.map(l => FORMAT.exec(l.numero)).filter(Boolean).reduce((max, m) => Math.max(max, Number(m[2])), 0)
}

/** Connexion dediee (un backend Postgres a elle) reglee comme une requete PostgREST de cet utilisateur. */
async function ouvrirSession(base, utilisateur) {
  const client = new pg.Client(base.connexion)
  client.on('error', () => {})
  await client.connect()
  const claims = JSON.stringify({ sub: utilisateur.auth_id, role: 'authenticated' })
  await client.query(
    `SELECT set_config('role', 'authenticated', false), set_config('request.jwt.claim.sub', $1, false),
            set_config('request.jwt.claim.role', 'authenticated', false), set_config('request.jwt.claims', $2, false)`,
    [utilisateur.auth_id, claims])
  const { rows: [{ pid }] } = await client.query('SELECT pg_backend_pid() AS pid')
  return { client, pid, utilisateur }
}

async function attendre(lire, estBon, { delaiMs = 20000, pasMs = 50 } = {}) {
  const limite = Date.now() + delaiMs
  let valeur = await lire()
  while (!estBon(valeur) && Date.now() < limite) { await pause(pasMs); valeur = await lire() }
  return valeur
}

/**
 * Rafale : une connexion dediee par appelant. Chaque connexion ouvre une transaction et attend un
 * verrou de depart tenu par le test (independant de la fonction testee) ; quand toutes attendent,
 * le verrou est lache et toutes appellent creer_ordre_reparation au meme instant. Les creations
 * suivantes d'une meme connexion s'enchainent aussitot.
 * @param appels [{ utilisateur, site, creations }]
 * @param pendant fonction optionnelle lancee au depart (charge parallele), sa valeur est renvoyee.
 */
async function rafale(base, appels, pendant = null) {
  const garde = new pg.Client(base.connexion)
  garde.on('error', () => {})
  await garde.connect()
  let sessions = []
  try {
    await garde.query('SELECT pg_advisory_lock($1)', [VERROU_DEPART])
    sessions = await Promise.all(appels.map(a => ouvrirSession(base, a.utilisateur)))
    const derouler = async (session, i) => {
      const { site, creations = 1 } = appels[i]
      const contexte = { site, role: session.utilisateur.role, pid: session.pid }
      const lancer = n => session.client
        .query(SQL_CREER, [site, JSON.stringify({ machine: `Engin ${site} ${i}-${n}`, typePanne: 'Frein' })])
        .then(r => ({ ...contexte, ok: true, ordre: r.rows[0] }), erreur => ({ ...contexte, ok: false, erreur }))
      const issues = []
      await session.client.query('BEGIN')
      // Attente du depart ; le delai d'instruction ne vaut qu'a partir de l'instruction suivante.
      await session.client.query(
        `SELECT pg_advisory_xact_lock_shared($1), set_config('statement_timeout', $2, true)`, [VERROU_DEPART, DELAI_REQUETE])
      issues.push(await lancer(1))
      await session.client.query('COMMIT')
      await session.client.query(`SET statement_timeout = '${DELAI_REQUETE}'`)
      for (let n = 2; n <= creations; n++) issues.push(await lancer(n))
      return issues
    }
    const deroulements = sessions.map(derouler)
    deroulements.forEach(d => d.catch(() => {}))
    const enAttente = await attendre(
      async () => (await base.sql(
        `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objid::bigint = $1`, [VERROU_DEPART]))[0].n,
      n => n === sessions.length)
    const debut = performance.now()
    await garde.query('SELECT pg_advisory_unlock($1)', [VERROU_DEPART])
    const [parConnexion, parallele] = await Promise.all([Promise.all(deroulements), pendant ? pendant() : null])
    return { resultats: parConnexion.flat(), parallele, enAttente, dureeMs: Math.round(performance.now() - debut), pids: sessions.map(s => s.pid) }
  } finally {
    await Promise.all([...sessions.map(s => s.client.end().catch(() => {})), garde.end().catch(() => {})])
  }
}

const messages = echecs => echecs.map(r => `${r.site}/${r.role} : ${r.erreur.code} ${r.erreur.message}`).join(' | ')

let baseNeuve, baseReprise

before(async () => {
  // Deux clusters demarres en parallele : l'un migre et vide, l'autre au schema de production (a semer puis migrer).
  ;[baseNeuve, baseReprise] = await Promise.all([demarrerBase(), demarrerBase({ migration: false })])
})
after(async () => {
  await Promise.all([baseNeuve?.arreter(), baseReprise?.arreter()])
})

describe('numeros d\'OR : base migree et vide', () => {
  let base
  const equipe = {}      // equipe[site][role]
  let admin, inactif
  const tech = site => equipe[site].technicien

  before(async () => {
    base = baseNeuve
    for (const site of SITES) {
      equipe[site] = {}
      for (const role of ['technicien', 'magasinier', 'preparateur', 'magasinier_preparateur', 'lecteur']) {
        equipe[site][role] = await base.creerUtilisateur({ role, site })
      }
    }
    admin = await base.creerUtilisateur({ role: 'admin', site: 'clmtp_sable' })
    inactif = await base.creerUtilisateur({ role: 'technicien', site: 'claisse_rail', actif: false })
  })

  test('150 creations simultanees sur 3 sites (75 connexions) et 9 lecteurs : rangs 01 a 150, aucun doublon, aucun trou', async t => {
    const avant = prefixeParis()
    const appels = []
    for (const site of SITES) {
      for (let i = 0; i < 25; i++) {
        const role = ROLES_AUTORISES[i % ROLES_AUTORISES.length]
        appels.push({ utilisateur: role === 'admin' ? admin : equipe[site][role], site, creations: 2 })
      }
      for (let i = 0; i < 3; i++) appels.push({ utilisateur: equipe[site].lecteur, site, creations: 1 })
    }
    const { resultats, enAttente, dureeMs, pids } = await rafale(base, appels)
    const apres = prefixeParis()
    t.diagnostic(`${enAttente} connexions en attente au depart, rafale terminee en ${dureeMs} ms`)

    assert.equal(enAttente, appels.length, 'toutes les connexions doivent partir en meme temps')
    assert.equal(new Set(pids).size, appels.length, 'une connexion Postgres distincte par appelant')

    const lecteurs = resultats.filter(r => r.role === 'lecteur')
    const autres = resultats.filter(r => r.role !== 'lecteur')
    assert.equal(lecteurs.length, 9)
    assert.ok(lecteurs.every(r => !r.ok && r.erreur.code === INTERDIT && r.erreur.hint === 'ROLE_INTERDIT'),
      'chaque lecteur est refuse en 42501 / ROLE_INTERDIT')

    const echecs = autres.filter(r => !r.ok)
    assert.equal(echecs.length, 0, `creations en echec : ${messages(echecs)}`)
    assert.equal(autres.length, 150)

    const numeros = autres.map(r => r.ordre.numero)
    assert.equal(new Set(numeros).size, 150, 'aucun doublon')
    const rangsParJour = new Map()
    for (const numero of numeros) {
      const { prefixe, rang } = decomposer(numero)
      assert.ok(prefixe === avant || prefixe === apres, `${numero} : la date n'est pas celle de Paris (${avant})`)
      rangsParJour.set(prefixe, [...(rangsParJour.get(prefixe) ?? []), rang])
    }
    for (const [prefixe, rangs] of rangsParJour) {
      assert.deepEqual(rangs.sort((a, b) => a - b), Array.from({ length: rangs.length }, (_, i) => i + 1),
        `${prefixe} : les rangs doivent se suivre sans trou a partir de 01`)
    }
    if (rangsParJour.size === 1) {
      assert.ok(numeros.includes(avant + '99') && numeros.includes(avant + '100') && numeros.includes(avant + '150'),
        'passage de 2 a 3 chiffres au-dela de 99')
    }
    for (const site of SITES) assert.equal(autres.filter(r => r.ordre.site_id === site).length, 50, `50 OR pour ${site}`)
    assert.ok(autres.every(r => r.ordre.site_id === r.site && r.ordre.version === 1 && r.ordre.statut === 'ouvert'))
    for (const role of ROLES_AUTORISES) assert.ok(autres.some(r => r.role === role), `le role ${role} doit pouvoir creer`)

    const enBase = await base.sql('SELECT numero, site_id FROM public.ordres_reparation ORDER BY numero')
    assert.equal(enBase.length, 150, 'ni plus ni moins de 150 lignes : les lecteurs n\'ont rien cree')
    assert.deepEqual(enBase.map(l => l.numero), [...numeros].sort())
  })

  test('lecteur, compte inactif, inconnu, anonyme et autre site : refuses, rien n\'est cree, aucun numero consomme', async () => {
    const prefixe = prefixeParis()
    const avant = (await base.sql('SELECT count(*)::int AS n FROM public.ordres_reparation'))[0].n
    const max = await rangMax(base, prefixe)

    for (const site of SITES) {
      await refuse(creer(base, equipe[site].lecteur, site), INTERDIT, 'ROLE_INTERDIT')
      await refuse(creer(base, equipe[site].lecteur, SITES[(SITES.indexOf(site) + 1) % 3]), INTERDIT)
      // ecriture directe (ancien client) par un lecteur : refusee par la RLS
      await refuse(base.commeUtilisateur(equipe[site].lecteur, c => c.query(
        `INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Lecteur', $2)`, [prefixe + '77', site])), INTERDIT)
    }
    await refuse(creer(base, inactif, 'claisse_rail'), INTERDIT, 'COMPTE_INACTIF')
    await refuse(creer(base, randomUUID(), 'claisse_rail'), INTERDIT, 'COMPTE_INACTIF')
    await refuse(base.commeAnonyme(c => rpc(c, 'creer_ordre_reparation', { p_site: 'claisse_rail', p_donnees: { machine: 'X' } })), INTERDIT)
    await refuse(creer(base, tech('claisse_rail'), 'stmf'), INTERDIT, 'SITE_INTERDIT')
    await refuse(creer(base, equipe.stmf.magasinier, 'clmtp_sable'), INTERDIT, 'SITE_INTERDIT')

    assert.equal((await base.sql('SELECT count(*)::int AS n FROM public.ordres_reparation'))[0].n, avant, 'aucune ligne creee par un refus')
    const suivant = await creer(base, tech('stmf'), 'stmf')
    const { prefixe: jour, rang } = decomposer(suivant.numero)
    if (jour === prefixe) assert.equal(rang, max + 1, 'les refus ne consomment aucun numero')
    // l'admin cree sur n'importe quel site
    assert.equal((await creer(base, admin, 'claisse_rail')).site_id, 'claisse_rail')
  })

  test('le poste ne choisit ni le numero, ni l\'identifiant, ni la version, ni le site via p_donnees', async () => {
    const ordre = await creer(base, tech('claisse_rail'), 'claisse_rail', {
      machine: 'Pelle', numero: 'OR1999010101', id: 1, version: 99, site_id: 'stmf', created_at: '1999-01-01T00:00:00Z',
    })
    const { prefixe } = decomposer(ordre.numero)
    assert.notEqual(ordre.numero, 'OR1999010101')
    assert.ok([prefixeParis(), prefixeParis(new Date(Date.now() - 60000))].includes(prefixe), `numero du jour attendu, recu ${ordre.numero}`)
    assert.notEqual(Number(ordre.id), 1)
    assert.equal(ordre.version, 1)
    assert.equal(ordre.site_id, 'claisse_rail')
    assert.ok(Math.abs(Date.now() - new Date(ordre.created_at).getTime()) < 60000, 'created_at = heure du serveur')
  })

  test('une creation invalide est refusee et ne bloque pas la numerotation', async t => {
    const t0 = tech('clmtp_sable')
    const appel = donnees => creer(base, t0, 'clmtp_sable', donnees)
    await refuse(appel({ immat: 'AB-123-CD' }), INVALIDE, 'PARAMETRE_INVALIDE')
    await refuse(appel({ machine: '   ' }), INVALIDE, 'PARAMETRE_INVALIDE')
    await refuse(appel({ machine: 'Pelle', pieces: { id: 'P1' } }), INVALIDE, 'PARAMETRE_INVALIDE')
    await refuse(base.commeUtilisateur(t0, c => c.query(SQL_CREER, ['clmtp_sable', null])), INVALIDE, 'PARAMETRE_INVALIDE')
    await refuse(base.commeUtilisateur(t0, c => c.query(SQL_CREER, ['clmtp_sable', '["machine"]'])), INVALIDE, 'PARAMETRE_INVALIDE')
    await refuse(base.commeUtilisateur(t0, c => c.query(SQL_CREER, [null, '{"machine":"Pelle"}'])), INVALIDE, 'PARAMETRE_INVALIDE')
    await refuse(appel({ machine: 'Pelle', statut: 'bidon' }), '23514')
    await refuse(appel({ machine: 'Pelle', priorite: 'hier' }), '23514')
    for (const donnees of [{ machine: 'Pelle', kilometrage: 'beaucoup' }, { machine: 'Pelle', kilometrage: 99999999999 }, { machine: 'Pelle', heures_moteur: 'x' }]) {
      const erreur = await appel(donnees).then(() => null, e => e)
      assert.ok(erreur, `donnee non numerique acceptee : ${JSON.stringify(donnees)}`)
      t.diagnostic(`${JSON.stringify(donnees)} -> ${erreur.code} hint=${erreur.hint ?? 'aucun'} : ${erreur.message}`)
    }

    const prefixe = prefixeParis()
    const max = await rangMax(base, prefixe)
    const suivant = await base.commeUtilisateur(t0, async c => {
      await c.query(`SET statement_timeout = '2s'`)   // un verrou reste pris ferait echouer ici
      return rpc(c, 'creer_ordre_reparation', { p_site: 'clmtp_sable', p_donnees: { machine: 'Pelle' } })
    })
    const { prefixe: jour, rang } = decomposer(suivant.numero)
    if (jour === prefixe) assert.ok(rang > max, `${suivant.numero} doit suivre le rang ${max}`)
  })

  test('la date du numero est celle de Paris, quel que soit le fuseau de la session', async t => {
    const jourLocal = fuseau => new Intl.DateTimeFormat('en-CA', { timeZone: fuseau }).format(new Date())
    const fuseaux = ['Pacific/Kiritimati', 'Etc/GMT+12', 'UTC']
    t.diagnostic(`dates locales : Paris ${jourLocal('Europe/Paris')}, ${fuseaux.map(f => `${f} ${jourLocal(f)}`).join(', ')}`)
    assert.ok(fuseaux.some(f => jourLocal(f) !== jourLocal('Europe/Paris')), 'au moins un fuseau teste est sur un autre jour que Paris')
    for (const fuseau of fuseaux) {
      const avant = prefixeParis()
      const ordre = await base.commeUtilisateur(tech('stmf'), async c => {
        await c.query(`SELECT set_config('TimeZone', $1, false)`, [fuseau])
        return rpc(c, 'creer_ordre_reparation', { p_site: 'stmf', p_donnees: { machine: 'Loco' } })
      })
      const { prefixe } = decomposer(ordre.numero)
      assert.ok([avant, prefixeParis()].includes(prefixe), `session en ${fuseau} : ${ordre.numero} ne porte pas la date de Paris (${avant})`)
    }
  })

  test('un numero attribue ne peut pas etre reecrit par une ecriture directe', async () => {
    const technicien = tech('claisse_rail')
    const ordre = await creer(base, technicien, 'claisse_rail', { machine: 'Draisine' })
    // Le contrat dit le numero non modifiable (maj_ordre_reparation leve 22023) : l'UPDATE direct ne doit pas le contourner.
    await refuse(base.commeUtilisateur(technicien, c => rpc(c, 'maj_ordre_reparation',
      { p_id: ordre.id, p_version_attendue: 1, p_modifs: { numero: 'OR1999010101' } })), INVALIDE, 'PARAMETRE_INVALIDE')
    let erreur = null
    await base.commeUtilisateur(technicien, c => c.query(
      `UPDATE public.ordres_reparation SET numero = 'OR1999010101' WHERE id = $1`, [ordre.id])).catch(e => { erreur = e })
    const [{ numero }] = await base.sql('SELECT numero FROM public.ordres_reparation WHERE id = $1', [ordre.id])
    try {
      assert.equal(numero, ordre.numero,
        `un technicien a reecrit le numero ${ordre.numero} en ${numero} par UPDATE direct (erreur recue : ${erreur?.code ?? 'aucune'})`)
    } finally {
      await base.sql('UPDATE public.ordres_reparation SET numero = $1 WHERE id = $2', [ordre.numero, ordre.id])
    }
  })

  test('un poste ne peut pas attribuer lui-meme un numero hors format par INSERT direct', async () => {
    const technicien = tech('claisse_rail')
    const faux = ['N-IMPORTE-QUOI', 'OR-2026-001', prefixeParis() + 'AB']
    const erreurs = []
    for (const numero of faux) {
      await base.commeUtilisateur(technicien, c => c.query(
        `INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Fantome', 'claisse_rail')`, [numero]))
        .catch(e => erreurs.push(e.code))
    }
    const restes = await base.sql('SELECT numero FROM public.ordres_reparation WHERE numero = ANY ($1)', [faux])
    try {
      assert.deepEqual(restes.map(l => l.numero), [],
        `numeros hors format acceptes par INSERT direct d'un technicien (refus recus : ${erreurs.join(', ') || 'aucun'})`)
    } finally {
      await base.sql('DELETE FROM public.ordres_reparation WHERE numero = ANY ($1)', [faux])
    }
  })

  test('un numero deja attribue et cite dans l\'historique des mouvements n\'est jamais reattribue apres suppression de l\'OR', async () => {
    const technicien = tech('claisse_rail')
    await base.sql(`INSERT INTO public.stock_overrides (article_id, site_id, stock) VALUES ('P-REPRISE', 'claisse_rail', 5)`)
    const premier = await creer(base, technicien, 'claisse_rail',
      { machine: 'Bourreuse 1', pieces: [{ id: 'P-REPRISE', name: 'Plaquette', qte: 2, sortie: false }] })
    await base.commeUtilisateur(technicien, c => rpc(c, 'sortir_piece_ordre', { p_ordre_id: premier.id, p_article_id: 'P-REPRISE' }))
    const [mouvement] = await base.sql('SELECT reference, motif FROM public.mouvements WHERE reference = $1', [premier.numero])
    assert.equal(mouvement.motif, `OR ${premier.numero} — Bourreuse 1`)

    // Suppression comme le fait l'interface (deleteOrdre : DELETE direct). Si une correction l'interdit, le numero reste pris.
    await base.commeUtilisateur(technicien, c => c.query('DELETE FROM public.ordres_reparation WHERE id = $1', [premier.id])).catch(() => {})

    const second = await creer(base, technicien, 'claisse_rail', { machine: 'Locotracteur 9' })
    decomposer(second.numero)
    const herites = await base.sql('SELECT id, motif FROM public.mouvements WHERE reference = $1', [second.numero])
    assert.notEqual(second.numero, premier.numero,
      `le numero ${premier.numero} (Bourreuse 1, supprime) est reattribue a « Locotracteur 9 » ; ` +
      `${herites.length} mouvement(s) de l'ancien OR lui sont maintenant rattaches : ${herites.map(h => h.motif).join(' ; ')}`)
    assert.equal(herites.length, 0, 'un OR neuf ne doit heriter d\'aucun mouvement')
  })

  test('passage de minuit, de l\'annee et de l\'heure d\'ete (horloge injectee dans une copie de la fonction)', async t => {
    const HORLOGE = /\b(?:clock_timestamp|now|statement_timestamp|transaction_timestamp)\s*\(\s*\)|\bcurrent_timestamp\b|\blocaltimestamp\b|\bcurrent_date\b/gi
    const [{ def }] = await base.sql(`SELECT pg_get_functiondef('public.creer_ordre_reparation(text, jsonb, uuid)'::regprocedure) AS def`)
    if (!new RegExp(HORLOGE.source, 'i').test(def)) {
      t.skip('creer_ordre_reparation ne lit plus l\'horloge directement : injection impossible')
      return
    }
    const double = def
      .replace('public.creer_ordre_reparation(', 'public.creer_or_horloge_test(')
      .replace(HORLOGE, lu => (/current_date/i.test(lu) ? 'public.horloge_test()::date'
        : /localtimestamp/i.test(lu) ? 'public.horloge_test()::timestamp' : 'public.horloge_test()'))
    // Dates lointaines, jamais atteintes : les OR du jour reel fausseraient le rang. 2055 a le calendrier de 2027.
    await base.sql('CREATE TABLE public.horloge_test_valeur (t timestamptz NOT NULL)')
    await base.sql(`INSERT INTO public.horloge_test_valeur VALUES ('2055-01-01T12:00:00Z')`)
    await base.sql('CREATE FUNCTION public.horloge_test() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$ SELECT t FROM public.horloge_test_valeur $$')
    await base.sql(double)
    await base.sql('GRANT EXECUTE ON FUNCTION public.creer_or_horloge_test(text, jsonb, uuid) TO authenticated')
    const a = async (instantUtc, site = 'claisse_rail') => {
      await base.sql('UPDATE public.horloge_test_valeur SET t = $1', [instantUtc])
      const ordre = await base.commeUtilisateur(tech(site), c => rpc(c, 'creer_or_horloge_test', { p_site: site, p_donnees: { machine: 'Minuit' } }))
      decomposer(ordre.numero)
      return ordre.numero
    }
    try {
      // Sonde a midi UTC (meme jour dans tous les fuseaux) : si la date ne suit pas, la numerotation lit
      // l'horloge ailleurs que dans cette fonction et le passage de minuit n'est pas simulable ainsi.
      if (!(await a('2055-01-15T12:00:00Z')).startsWith('OR20550115')) {
        t.skip('la numerotation ne lit pas l\'horloge dans creer_ordre_reparation : injection impossible')
        return
      }
      // Hiver : 23:59:59,9 a Paris le 27 mars 2055, puis 00:00:00,1 le 28 (jour du passage a l'heure d'ete).
      assert.equal(await a('2055-03-27T22:59:59.900Z'), 'OR2055032701')
      assert.equal(await a('2055-03-27T22:59:59.950Z', 'stmf'), 'OR2055032702')
      assert.equal(await a('2055-03-27T22:59:59.990Z', 'clmtp_sable'), 'OR2055032703')
      assert.equal(await a('2055-03-27T23:00:00.100Z'), 'OR2055032801', 'le rang repart a 01 a minuit, heure de Paris')
      assert.equal(await a('2055-03-28T21:59:59.900Z'), 'OR2055032802', '23:59:59 en heure d\'ete : encore le 28')
      assert.equal(await a('2055-03-28T22:00:00.100Z'), 'OR2055032901', '00:00 en heure d\'ete : le 29')
      // Horloge qui recule (resynchronisation) : pas de doublon, la suite du jour precedent reprend.
      assert.equal(await a('2055-03-27T22:59:59.995Z'), 'OR2055032704')
      // Nouvel an : 23:00 UTC le 31 decembre, c'est deja le 1er janvier a Paris.
      assert.equal(await a('2054-12-31T22:59:59.900Z'), 'OR2054123101')
      assert.equal(await a('2054-12-31T23:00:00.100Z'), 'OR2055010101', 'la date est celle de Paris, pas celle d\'UTC')
      // Ete : 22:00 UTC le 30 juin, c'est deja le 1er juillet a Paris.
      assert.equal(await a('2055-06-30T21:59:59.900Z'), 'OR2055063001')
      assert.equal(await a('2055-06-30T22:00:00.100Z'), 'OR2055070101')
      // Retour a l'heure d'hiver (journee de 25 h le 31 octobre 2055).
      assert.equal(await a('2055-10-31T00:30:00Z'), 'OR2055103101')
      assert.equal(await a('2055-10-31T01:30:00Z'), 'OR2055103102')
      assert.equal(await a('2055-10-31T22:59:59.900Z'), 'OR2055103103')
      assert.equal(await a('2055-10-31T23:00:00.100Z'), 'OR2055110101')
      // 29 fevrier d'une annee bissextile.
      assert.equal(await a('2056-02-28T23:00:00.100Z'), 'OR2056022901')
    } finally {
      await base.sql('DROP FUNCTION IF EXISTS public.creer_or_horloge_test(text, jsonb)')
      await base.sql('DROP FUNCTION IF EXISTS public.horloge_test()')
      await base.sql('DROP TABLE IF EXISTS public.horloge_test_valeur')
    }
  })

  test('un rang a 3 chiffres deja present (999) ne bloque rien : les creations suivantes restent uniques et conformes', async () => {
    const prefixe = prefixeParis()
    await base.sql(`INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Reprise', 'stmf') ON CONFLICT DO NOTHING`, [prefixe + '999'])
    const ordres = await Promise.all(SITES.flatMap(site => [creer(base, tech(site), site), creer(base, equipe[site].magasinier, site)]))
    const numeros = ordres.map(o => o.numero)
    numeros.forEach(decomposer)
    assert.equal(new Set(numeros).size, 6)
    assert.ok(!numeros.includes(prefixe + '999'))
  })

  // DERNIER test de cette base : s'il echoue, la numerotation du jour y reste bloquee.
  test('une seule ligne inseree en direct par un poste ne peut pas bloquer la numerotation de tous les sites', async () => {
    const prefixe = prefixeParis()
    const poison = prefixe + '999999999'
    let refusDirect = null
    await base.commeUtilisateur(tech('claisse_rail'), c => c.query(
      `INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES ($1, 'Poison', 'claisse_rail')`, [poison]))
      .catch(e => { refusDirect = e.code })
    const issues = []
    for (const site of ['stmf', 'clmtp_sable', 'claisse_rail', 'stmf']) {
      issues.push(await creer(base, tech(site), site).then(o => ({ ok: true, numero: o.numero }), e => ({ ok: false, site, code: e.code, message: e.message })))
    }
    const bloquees = issues.filter(i => !i.ok)
    assert.equal(bloquees.length, 0,
      `apres l'INSERT direct de ${poison} par un technicien (${refusDirect ? 'refuse ' + refusDirect : 'ACCEPTE'}), ` +
      `${bloquees.length} creation(s) sur 4 echouent : ${bloquees.map(b => `${b.site} ${b.code} ${b.message}`).join(' | ')} ; ` +
      `numeros obtenus avant blocage : ${issues.filter(i => i.ok).map(i => i.numero).join(', ') || 'aucun'}`)
    const numeros = issues.map(i => i.numero)
    numeros.forEach(decomposer)
    assert.equal(new Set(numeros).size, 4)
  })
})

describe('numeros d\'OR : reprise de 30 000 OR existants au format de l\'ancien client', () => {
  let base, prefixe, empreinteAvant
  const techs = {}
  const magasiniers = {}
  const HISTORIQUE = 30000
  const empreinte = async () => (await base.sql(
    `SELECT count(*)::int AS n, md5(string_agg(numero || '|' || site_id || '|' || machine, ',' ORDER BY id)) AS md5
       FROM public.ordres_reparation WHERE machine IN ('Historique', 'Ancien client', 'Anomalie')`))[0]

  before(async () => {
    base = baseReprise
    const [{ jour, demain }] = await base.sql(
      `SELECT to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD') AS jour,
              to_char((now() AT TIME ZONE 'Europe/Paris') + interval '1 day', 'YYYYMMDD') AS demain`)
    prefixe = 'OR' + jour
    // 600 jours d'historique, 50 OR par jour, repartis sur les 3 sites (schema de production, avant migration).
    await base.sql(
      `INSERT INTO public.ordres_reparation (numero, machine, site_id, created_at, statut)
       SELECT 'OR' || to_char(j, 'YYYYMMDD') || lpad(n::text, 2, '0'), 'Historique',
              (ARRAY['clmtp_sable', 'claisse_rail', 'stmf'])[1 + (n % 3)], j + interval '8 hours', 'termine'
         FROM generate_series($1::date - 600, $1::date - 1, interval '1 day') j, generate_series(1, 50) n`, [jour])
    // Aujourd'hui : 01, 02, 05 crees par l'ancien client sur trois sites differents (trou 03-04), un OR date de demain
    // (poste a l'horloge fausse) et des lignes au numero anormal.
    await base.sql(
      `INSERT INTO public.ordres_reparation (numero, machine, site_id) VALUES
         ($1 || '01', 'Ancien client', 'clmtp_sable'), ($1 || '02', 'Ancien client', 'claisse_rail'), ($1 || '05', 'Ancien client', 'stmf'),
         ('OR' || $2 || '09', 'Ancien client', 'stmf'),
         ($1, 'Anomalie', 'stmf'), ($1 || 'AB', 'Anomalie', 'stmf'), ($1 || '-7', 'Anomalie', 'stmf'),
         ('BROUILLON-1', 'Anomalie', 'stmf'), ($1 || '12345678901234', 'Anomalie', 'stmf')`, [prefixe, demain])
    empreinteAvant = await empreinte()
    await base.appliquerMigrations()
    for (const site of SITES) {
      techs[site] = await base.creerUtilisateur({ role: 'technicien', site })
      magasiniers[site] = await base.creerUtilisateur({ role: 'magasinier', site })
    }
  })

  test('la migration ne touche a aucun numero existant et la numerotation reprend apres le plus grand rang du jour, tous sites confondus', async () => {
    assert.equal(empreinteAvant.n, HISTORIQUE + 9)
    assert.deepEqual(await empreinte(), empreinteAvant)
    // Le technicien de Sable ne voit que le 01 de son site : l'ancien client aurait pris 02 (deja pris par Claisse Rail).
    const a = await creer(base, techs.clmtp_sable, 'clmtp_sable')
    const b = await creer(base, techs.claisse_rail, 'claisse_rail')
    if (decomposer(a.numero).prefixe === prefixe) {
      assert.deepEqual([a.numero, b.numero], [prefixe + '06', prefixe + '07'],
        'le rang suit le plus grand rang deja attribue (05), sans reprendre les trous 03-04 ni subir hier (50), demain (09) ou les lignes anormales')
    }
    assert.deepEqual([a.version, b.version, a.site_id, b.site_id], [1, 1, 'clmtp_sable', 'claisse_rail'])
  })

  test('45 creations simultanees pendant que 12 anciens clients inserent en direct : aucune creation serveur n\'echoue, aucun doublon', async t => {
    const appels = SITES.flatMap(site => Array.from({ length: 15 }, (_, i) => (
      { utilisateur: i % 2 ? techs[site] : magasiniers[site], site, creations: 1 })))
    const avant = (await base.sql('SELECT count(*)::int AS n FROM public.ordres_reparation'))[0].n

    // Algorithme de l'ancien client (git HEAD, src/db.js : getNextORNumero puis createOrdre), sous RLS.
    const ancienClient = async (utilisateur, site, essais) => {
      const session = await ouvrirSession(base, utilisateur)
      const bilan = { reussis: [], collisions: 0, fermes: 0, autres: [] }
      try {
        for (let i = 0; i < essais; i++) {
          const { rows } = await session.client.query(
            'SELECT numero FROM public.ordres_reparation WHERE numero LIKE $1 ORDER BY numero DESC LIMIT 1', [prefixe + '%'])
          const dernier = rows[0]?.numero
          const sequence = dernier ? (parseInt(dernier.slice(prefixe.length)) || 0) : 0
          const numero = prefixe + String(sequence + 1).padStart(2, '0')
          try {
            await session.client.query(
              `INSERT INTO public.ordres_reparation (numero, statut, machine, site_id, pieces) VALUES ($1, 'ouvert', 'Ancien poste', $2, '[]')`, [numero, site])
            bilan.reussis.push(numero)
          } catch (e) {
            if (e.code === DOUBLON) bilan.collisions++
            else if (e.code === INTERDIT) bilan.fermes++   // ecriture directe fermee : l'ancien client ne cree plus rien
            else bilan.autres.push(`${e.code} ${e.message}`)
          }
          await pause(5 + Math.floor(Math.random() * 40))
        }
      } finally {
        await session.client.end().catch(() => {})
      }
      return bilan
    }
    const anciens = () => Promise.all(SITES.flatMap(site => [
      ancienClient(techs[site], site, 4), ancienClient(magasiniers[site], site, 4),
      ancienClient(techs[site], site, 4), ancienClient(magasiniers[site], site, 4)]))

    const { resultats, parallele, enAttente, dureeMs } = await rafale(base, appels, anciens)
    const reussisAnciens = parallele.flatMap(b => b.reussis)
    const collisionsAnciens = parallele.reduce((n, b) => n + b.collisions, 0)
    const fermesAnciens = parallele.reduce((n, b) => n + b.fermes, 0)
    t.diagnostic(`${enAttente} connexions au depart, ${dureeMs} ms sur ${HISTORIQUE} OR d'historique ; ` +
      `anciens clients : ${reussisAnciens.length} insertions reussies, ${collisionsAnciens} collisions 23505, ${fermesAnciens} refus 42501`)
    assert.deepEqual(parallele.flatMap(b => b.autres), [], 'l\'ancien client n\'echoue que par collision de numero ou par fermeture de l\'ecriture directe')

    const echecs = resultats.filter(r => !r.ok)
    assert.equal(echecs.length, 0, `creations serveur en echec (delai ${DELAI_REQUETE}) : ${messages(echecs)}`)
    const numeros = resultats.map(r => r.ordre.numero)
    numeros.forEach(decomposer)
    const tous = [...numeros, ...reussisAnciens]
    assert.equal(new Set(tous).size, tous.length, 'aucun numero commun entre le serveur et les anciens clients')
    assert.equal((await base.sql('SELECT count(*)::int AS n FROM public.ordres_reparation'))[0].n, avant + tous.length)
    assert.equal((await base.sql('SELECT count(*)::int AS n FROM (SELECT numero FROM public.ordres_reparation GROUP BY numero HAVING count(*) > 1) d'))[0].n, 0)
    assert.deepEqual(await empreinte(), empreinteAvant, 'l\'historique n\'a pas bouge')
  })

  test('990 creations par 90 connexions sur 30 000 OR d\'historique : passage de 99 a 100 puis de 999 a 1000 sans echec ni doublon', async t => {
    const appels = SITES.flatMap(site => Array.from({ length: 30 }, (_, i) => (
      { utilisateur: i % 2 ? techs[site] : magasiniers[site], site, creations: 11 })))
    const avant = (await base.sql('SELECT count(*)::int AS n FROM public.ordres_reparation'))[0].n
    const { resultats, enAttente, dureeMs, pids } = await rafale(base, appels)
    t.diagnostic(`${enAttente} connexions au depart, 990 creations en ${dureeMs} ms (${(dureeMs / 990).toFixed(1)} ms par creation)`)
    assert.equal(new Set(pids).size, 90)
    const echecs = resultats.filter(r => !r.ok)
    assert.equal(echecs.length, 0, `${echecs.length} creation(s) en echec (delai ${DELAI_REQUETE}) : ${messages(echecs.slice(0, 5))}`)
    const numeros = resultats.map(r => r.ordre.numero)
    assert.equal(numeros.length, 990)
    assert.equal(new Set(numeros).size, 990, 'aucun doublon')
    const jours = new Set(numeros.map(n => decomposer(n).prefixe))
    if (jours.size === 1 && jours.has(prefixe)) {
      for (const rang of ['99', '100', '101', '999', '1000', '1001']) {
        const [{ n }] = await base.sql('SELECT count(*)::int AS n FROM public.ordres_reparation WHERE numero = $1', [prefixe + rang])
        assert.equal(n, 1, `${prefixe + rang} doit exister une fois et une seule`)
      }
      assert.ok(numeros.includes(prefixe + '1000'), 'le rang 1000 est attribue sur 4 chiffres')
    }
    for (const site of SITES) assert.equal(resultats.filter(r => r.ordre.site_id === site).length, 330)
    assert.equal((await base.sql('SELECT count(*)::int AS n FROM public.ordres_reparation'))[0].n, avant + 990)
    assert.deepEqual(await empreinte(), empreinteAvant, 'l\'historique n\'a pas bouge')
  })

  test('une creation isolee reste rapide avec 30 000 OR en base', async t => {
    const debut = performance.now()
    const ordre = await creer(base, techs.stmf, 'stmf')
    const dureeMs = Math.round(performance.now() - debut)
    t.diagnostic(`creation isolee : ${dureeMs} ms (${ordre.numero})`)
    decomposer(ordre.numero)
    assert.ok(dureeMs < 2000, `creation en ${dureeMs} ms`)
  })
})
