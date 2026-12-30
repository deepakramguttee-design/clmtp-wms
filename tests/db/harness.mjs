// Harnais de test base de donnees : un VRAI Postgres 17 local (embedded-postgres),
// jetable, multi-connexions. Aucun acces reseau vers Supabase.
//
//   const base = await demarrerBase()            // baseline.sql + supabase/migrations/*.sql
//   const mag  = await base.creerUtilisateur({ role: 'magasinier', site: 'stmf' })
//   await base.commeUtilisateur(mag, c => c.query('select * from stock_overrides'))
//   await base.arreter()                         // a mettre dans after() : s'execute meme si un test echoue
//
// `pool` et `sql()` parlent en super-utilisateur (RLS contournee, comme service_role) :
// a reserver a la preparation des donnees et aux verifications.

import EmbeddedPostgres from 'embedded-postgres'
import pg from 'pg'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ICI = path.dirname(fileURLToPath(import.meta.url))
export const CHEMIN_BASELINE = path.join(ICI, 'baseline.sql')
export const DOSSIER_MIGRATIONS = path.resolve(ICI, '..', '..', 'supabase', 'migrations')

const PREFIXE_DOSSIER = 'clmtp-wms-pgtest-'
const HOTE = '127.0.0.1'
const SUPER_UTILISATEUR = 'postgres'
const MOT_DE_PASSE = 'test-local'
const BASE_DE_DONNEES = 'postgres'
const TAILLE_POOL = 40
// PostgREST rend un numeric en nombre JSON, le pilote pg en texte ('2.000') : les tests lisent la base comme le
// client la lit. Pour verifier une valeur exacte jusqu'au dernier chiffre, demander colonne::text.
const lireNumeric = (oid, format) => (oid === pg.types.builtins.NUMERIC && format !== 'binary' ? Number : pg.types.getTypeParser(oid, format))
const CONNEXIONS_MAX = 100
const TENTATIVES_DEMARRAGE = 3
const AGE_DOSSIER_ORPHELIN_MS = 15 * 60 * 1000
const OPTIONS_SUPPRESSION = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }

/** Bases actives de ce processus, pour le filet de securite a la sortie. */
const basesActives = new Set()
let filetInstalle = false

/** Dossiers de donnees encore sur disque pour CE processus (vide quand tout a ete arrete proprement). */
export function dossiersActifs() {
  return [...basesActives]
}

function portLibre() {
  return new Promise((resolve, reject) => {
    const serveur = net.createServer()
    serveur.unref()
    serveur.once('error', reject)
    serveur.listen(0, HOTE, () => {
      const { port } = serveur.address()
      serveur.close(() => resolve(port))
    })
  })
}

function pidPostmaster(dossier) {
  try {
    const pid = Number(fs.readFileSync(path.join(dossier, 'postmaster.pid'), 'utf8').split('\n')[0])
    return Number.isInteger(pid) && pid > 0 ? pid : null
  } catch {
    return null
  }
}

function processusVivant(pid) {
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

/**
 * Sous Windows, quand le postmaster s'arrete avec des sessions encore ouvertes, un postgres.exe enfant peut
 * lui survivre : il garde les tubes de sortie ouverts et empeche node de se terminer (blocage de plusieurs
 * minutes constate). On acheve donc les enfants du postmaster, et eux seuls (filtre par pid parent).
 */
function acheverOrphelins(pid) {
  if (process.platform !== 'win32' || !pid) return
  spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Filter "name='postgres.exe' and ParentProcessId=${pid}" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
  { stdio: 'ignore', timeout: 20000 })
}

/** Arret synchrone de dernier recours (sortie brutale du processus de test). */
function tuerEtSupprimerSync(dossier) {
  const pid = pidPostmaster(dossier)
  if (pid && processusVivant(pid)) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/f', '/t'], { stdio: 'ignore' })
    else { try { process.kill(pid, 'SIGKILL') } catch { /* deja mort */ } }
  }
  try { fs.rmSync(dossier, OPTIONS_SUPPRESSION) } catch { /* verrou Windows residuel : balaye au prochain lancement */ }
}

function installerFilet() {
  if (filetInstalle) return
  filetInstalle = true
  process.on('exit', () => { for (const dossier of basesActives) tuerEtSupprimerSync(dossier) })
}

/** Supprime les dossiers de donnees laisses par un lancement tue brutalement (aucun postmaster vivant). */
function balayerOrphelins() {
  let noms = []
  try { noms = fs.readdirSync(os.tmpdir()) } catch { return }
  for (const nom of noms) {
    if (!nom.startsWith(PREFIXE_DOSSIER)) continue
    const dossier = path.join(os.tmpdir(), nom)
    try {
      if (Date.now() - fs.statSync(dossier).mtimeMs < AGE_DOSSIER_ORPHELIN_MS) continue
      const pid = pidPostmaster(dossier)
      if (pid && processusVivant(pid)) continue
      fs.rmSync(dossier, OPTIONS_SUPPRESSION)
    } catch { /* un autre processus s'en occupe */ }
  }
}

function ligneDeLErreur(texte, erreur) {
  const position = Number(erreur.position)
  if (!Number.isInteger(position) || position < 1) return null
  return texte.slice(0, position - 1).split('\n').length
}

/**
 * Execute un fichier SQL entier (protocole simple : une transaction implicite, comme une migration Supabase).
 * L'erreur nomme le fichier, et la ligne quand Postgres fournit une position (pas le cas de toutes les erreurs DDL).
 */
async function executerFichier(pool, chemin) {
  const texte = fs.readFileSync(chemin, 'utf8').replace(/^\uFEFF/, '')
  try {
    await pool.query(texte)
  } catch (erreur) {
    const ligne = ligneDeLErreur(texte, erreur)
    const ou = path.basename(chemin) + (ligne ? `:${ligne}` : '')
    throw new Error(`${ou} : ${erreur.message}${erreur.code ? ` (SQLSTATE ${erreur.code})` : ''}`, { cause: erreur })
  }
}

/** Fichiers *.sql du dossier (defaut : supabase/migrations) tries par nom ; liste vide si le dossier n'existe pas. */
export function listerMigrations(dossier = DOSSIER_MIGRATIONS) {
  if (!fs.existsSync(dossier)) return []
  return fs.readdirSync(dossier)
    .filter(nom => nom.toLowerCase().endsWith('.sql'))
    .sort()
    .map(nom => path.join(dossier, nom))
}

async function lancerCluster() {
  let derniereErreur
  for (let tentative = 1; tentative <= TENTATIVES_DEMARRAGE; tentative++) {
    const dossier = fs.mkdtempSync(path.join(os.tmpdir(), PREFIXE_DOSSIER))
    const port = await portLibre()
    const journal = []
    const noter = message => { journal.push(String(message?.stack ?? message)); if (journal.length > 200) journal.shift() }
    const serveur = new EmbeddedPostgres({
      databaseDir: dossier,
      port,
      user: SUPER_UTILISATEUR,
      password: MOT_DE_PASSE,
      authMethod: 'scram-sha-256',
      persistent: false,
      initdbFlags: ['--encoding=UTF8', '--locale=C'],
      postgresFlags: [
        '-c', `listen_addresses=${HOTE}`,
        '-c', `max_connections=${CONNEXIONS_MAX}`,
        '-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'full_page_writes=off',
      ],
      onLog: noter,
      onError: noter,
    })
    basesActives.add(dossier)
    try {
      await serveur.initialise()
      await serveur.start()
      return { serveur, dossier, port, journal }
    } catch (erreur) {
      await serveur.stop().catch(() => {})
      tuerEtSupprimerSync(dossier)
      basesActives.delete(dossier)
      derniereErreur = new Error(
        `Postgres embarque n'a pas demarre (tentative ${tentative}/${TENTATIVES_DEMARRAGE}, port ${port}) : ` +
        `${erreur?.message ?? 'arret premature du serveur'}\n${journal.slice(-15).join('').trim()}`,
        { cause: erreur },
      )
    }
  }
  throw derniereErreur
}

/** Remet une connexion a neuf (role, reglages, transaction) avant de la rendre au pool. */
async function restaurer(client) {
  await client.query('ROLLBACK').catch(() => {})
  await client.query('DISCARD ALL')
}

/**
 * Demarre un cluster Postgres jetable et y applique baseline.sql, puis les migrations.
 * @param {{ migration?: boolean, dossierMigrations?: string }} [options]
 *   migration=false : schema de production tel quel. dossierMigrations : defaut supabase/migrations. sauf : fins de noms a ne pas appliquer.
 */
export async function demarrerBase({ migration = true, dossierMigrations = DOSSIER_MIGRATIONS, sauf = [] } = {}) {
  installerFilet()
  balayerOrphelins()
  const { serveur, dossier, port, journal } = await lancerCluster()
  const connexion = { host: HOTE, port, user: SUPER_UTILISATEUR, password: MOT_DE_PASSE, database: BASE_DE_DONNEES, types: { getTypeParser: lireNumeric } }
  const pool = new pg.Pool({ ...connexion, max: TAILLE_POOL })
  // Une connexion inactive coupee a l'arret ne doit pas faire tomber le processus de test.
  pool.on('error', () => {})
  let arretEnCours = null

  /** Arrete le serveur et supprime le dossier de donnees. Idempotent, ne leve jamais. */
  function arreter() {
    arretEnCours ??= (async () => {
      const pid = pidPostmaster(dossier)   // lu AVANT l'arret : le fichier disparait avec le postmaster
      await pool.end().catch(() => {})
      await serveur.stop().catch(() => {})
      acheverOrphelins(pid)
      await fs.promises.rm(dossier, OPTIONS_SUPPRESSION).catch(() => {})
      if (!fs.existsSync(dossier)) basesActives.delete(dossier)
    })()
    return arretEnCours
  }

  /** Requete en super-utilisateur (RLS contournee). Renvoie le tableau des lignes. */
  async function sql(texte, params = []) {
    return (await pool.query(texte, params)).rows
  }

  /** Applique les migrations par ordre de nom (chacune dans sa transaction). Renvoie les noms de fichiers appliques. */
  async function appliquerMigrations() {
    const fichiers = listerMigrations(dossierMigrations).filter(f => !sauf.some(nom => f.endsWith(nom)))
    for (const fichier of fichiers) await executerFichier(pool, fichier)
    return fichiers.map(fichier => path.basename(fichier))
  }

  async function avecIdentite(roleSql, authId, fn, { transaction = false } = {}) {
    const client = await pool.connect()
    let casse = null
    try {
      if (transaction) await client.query('BEGIN')
      // Ce que fait PostgREST a chaque requete : role de base + claims du JWT.
      const claims = authId ? JSON.stringify({ sub: authId, role: roleSql }) : JSON.stringify({ role: roleSql })
      await client.query(
        `SELECT set_config('role', $1, false), set_config('request.jwt.claim.sub', $2, false),
                set_config('request.jwt.claim.role', $1, false), set_config('request.jwt.claims', $3, false)`,
        [roleSql, authId ?? '', claims],
      )
      const resultat = await fn(client)
      if (transaction) await client.query('COMMIT')
      return resultat
    } finally {
      try { await restaurer(client) } catch (erreur) { casse = erreur }
      // Si la restauration echoue, la connexion est detruite plutot que rendue avec un role residuel.
      client.release(casse ?? undefined)
    }
  }

  /**
   * Execute fn(client) sur une connexion dediee, en tant qu'utilisateur connecte
   * (SET ROLE authenticated + request.jwt.claim.sub = auth_id), puis restaure la connexion.
   * Par defaut chaque client.query est sa propre transaction (une requete PostgREST) et fn peut
   * piloter BEGIN/COMMIT lui-meme ; { transaction: true } enveloppe fn dans une seule transaction.
   * @param {{ auth_id: string } | string} utilisateur ligne de creerUtilisateur, ou un auth_id.
   */
  function commeUtilisateur(utilisateur, fn, options) {
    const authId = typeof utilisateur === 'string' ? utilisateur : utilisateur?.auth_id
    if (!authId) throw new TypeError('commeUtilisateur : utilisateur sans auth_id')
    return avecIdentite('authenticated', authId, fn, options)
  }

  /** Comme commeUtilisateur mais avec le role anon et sans sub (visiteur non connecte). */
  function commeAnonyme(fn, options) {
    return avecIdentite('anon', null, fn, options)
  }

  /** Insere un utilisateur (auth_id uuid aleatoire) en super-utilisateur et renvoie sa ligne. */
  async function creerUtilisateur({ role = 'magasinier', site = 'clmtp_sable', actif = true, nom = 'Test', prenom, email } = {}) {
    const authId = randomUUID()
    const lignes = await sql(
      `INSERT INTO public.utilisateurs (nom, prenom, email, role, site_id, actif, auth_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [nom, prenom ?? role, email ?? `${role}.${authId}@test.invalid`, role, site, actif, authId],
    )
    return lignes[0]
  }

  try {
    await executerFichier(pool, CHEMIN_BASELINE)
    const migrations = migration ? await appliquerMigrations() : []
    return {
      pool, sql, commeUtilisateur, commeAnonyme, creerUtilisateur, appliquerMigrations, arreter,
      connexion, port, dossier, migrations, journal,
    }
  } catch (erreur) {
    await arreter()
    throw erreur
  }
}
