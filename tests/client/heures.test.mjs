// Heures d'un OR : qui peut changer quoi, contrôle de la saisie, appels à la base (client simulé).
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { correctionInitiale, lireCorrection, lireSaisie, peutChangerHeures, saisieInitiale, texteEchec } from '../../src/heures.js'

let reponses = []; const appels = []
mock.module('../../src/supabase.js', { namedExports: { supabase: { rpc: async (f, p) => { appels.push([f, p]); const r = reponses.shift(); if (r instanceof Error) throw r; return r } } } })
const memoire = {}
globalThis.localStorage = { getItem: c => memoire[c] ?? null, setItem: (c, v) => { memoire[c] = v } }
globalThis.window = new EventTarget()
mock.method(console, 'error', () => {}); mock.method(console, 'warn', () => {})
const db = await import('../../src/db.js')

const PAUL = { id: 7, prenom: 'Paul', nom: 'Essai' }
const PERSONNES = [{ id: 7, nom: 'Paul Essai' }, { id: 8, nom: 'Ana Essai' }]
const LE_22 = new Date(2026, 11, 22, 0, 30)

test('chacun change les siennes ; magasinier et admin toutes ; lecteur aucune', () => {
  const sienne = { personne_id: 7, technicien: 'Ancien nom' }, autre = { personne_id: 8, technicien: 'Paul Essai' }
  const ancienne = { personne_id: null, technicien: ' PAUL  essai' }
  assert.deepEqual([sienne, autre, ancienne].map(s => peutChangerHeures('technicien', PAUL, s)), [true, false, true])
  for (const role of ['admin', 'magasinier']) assert.equal(peutChangerHeures(role, PAUL, autre), true)
  for (const role of ['lecteur', undefined]) assert.equal(peutChangerHeures(role, PAUL, sienne), false)
  assert.equal(peutChangerHeures('magasinier_preparateur', PAUL, autre), false)
  assert.equal(peutChangerHeures('technicien', null, ancienne), false)
  assert.equal(peutChangerHeures('technicien', PAUL, { personne_id: null, technicien: '' }), false)
})

test("saisie : date locale, et technicien de l'OR proposé au magasinier s'il est sans ambiguïté", () => {
  const ordre = { technicien: 'ana essai' }
  assert.equal(saisieInitiale('technicien', ordre, PERSONNES, LE_22).date, '2026-12-22')
  assert.equal(saisieInitiale('technicien', ordre, PERSONNES, LE_22).personne, 'moi')
  assert.equal(saisieInitiale('magasinier', ordre, PERSONNES, LE_22).personne, '8')
  assert.equal(saisieInitiale('magasinier', { technicien: 'Inconnu' }, PERSONNES, LE_22).personne, '')
})

test('saisie début et fin : durée ouvrée, heures envoyées', () => {
  const f = { ...saisieInitiale('technicien', {}, [], LE_22), debut: '11:00', fin: '14:00', note: ' Vidange ' }
  const { heures } = lireSaisie(f)
  assert.deepEqual([heures.date, heures.duree, heures.note, heures.type, heures.personneId], ['2026-12-22', 2, 'Vidange', 'Révision', null])
  assert.equal(heures.debut, new Date('2026-12-22T11:00:00').toISOString())
  assert.equal(heures.fin, new Date('2026-12-22T14:00:00').toISOString())
  assert.match(lireSaisie({ ...f, debut: '19:00', fin: '20:00' }).refus, /ouvrée/)
  assert.match(lireSaisie({ ...f, fin: '' }).refus, /début et de fin/)
})

test('saisie en durée directe, avec ou sans heure de début', () => {
  const f = { ...saisieInitiale('magasinier', {}, PERSONNES, LE_22), mode: 'duree', heures: '1', minutes: '30', personne: '8' }
  assert.deepEqual(lireSaisie(f).heures, { date: '2026-12-22', duree: 1.5, note: '', type: 'Révision', debut: null, fin: null, personneId: 8 })
  const avec = lireSaisie({ ...f, debut: '08:00' }).heures
  assert.equal(new Date(avec.fin) - new Date(avec.debut), 5400000)
  assert.match(lireSaisie({ ...f, personne: '' }).refus, /personne/)
  assert.match(lireSaisie({ ...f, date: '' }).refus, /date/)
  for (const mauvais of [{ heures: '0', minutes: '0' }, { heures: '24', minutes: '1' }, { minutes: '60' }, { heures: '1.5' }, { heures: '-1' }])
    assert.ok(lireSaisie({ ...f, ...mauvais }).refus, JSON.stringify(mauvais))
})

test('correction : seul ce qui change part ; une durée non touchée garde sa valeur exacte', () => {
  const session = { id: 4, date: '2026-12-18', started_at: null, duree_heures: '2.34', description: 'Freins' }
  const f = correctionInitiale(session)
  assert.deepEqual(f, { date: '2026-12-18', heures: '2', minutes: '20', note: 'Freins' })
  assert.match(lireCorrection(f, session).refus, /Rien n'a changé/)
  assert.deepEqual(lireCorrection({ ...f, note: '' }, session).correction, { duree: 2.34, date: null, note: '' })
  assert.deepEqual(lireCorrection({ ...f, heures: '3', minutes: '0', date: '2026-12-17' }, session).correction, { duree: 3, date: '2026-12-17', note: null })
  assert.ok(lireCorrection({ ...f, heures: '0', minutes: '0' }, session).refus)
})

test("correction d'un chronomètre : la date est celle du départ et ne part jamais", () => {
  const session = { id: 5, date: null, started_at: new Date(2026, 11, 18, 9).toISOString(), duree_heures: 1, description: null }
  const f = correctionInitiale(session)
  assert.equal(f.date, '2026-12-18')
  assert.equal(lireCorrection({ ...f, heures: '2', date: '2026-12-01' }, session).correction.date, null)
})

test('messages : 31 jours, 24 h, OR clos ; un résultat inconnu ne se dit pas « non enregistré »', () => {
  const e = (hint, message = 'détail') => ({ hint, message })
  assert.match(texteEchec(e('DATE_TROP_ANCIENNE')), /Rien n'a été enregistré.*31 jours.*magasinier/)
  assert.match(texteEchec(e('JOUR_DEPASSE', 'Plus de 24 heures le 12/12/2026 pour Paul (25 h au total)')), /Rien n'a été enregistré.*12\/12\/2026.*25 h/)
  assert.match(texteEchec(e('ORDRE_CLOS')), /clos.*rouvrez-le/)
  assert.match(texteEchec({ code: 'PGRST202', message: 'x' }), /mise à jour/)
  assert.doesNotMatch(texteEchec({ resultatInconnu: true, message: 'Base injoignable' }), /Rien n'a été/)
})

const HEURES = { date: '2026-12-22', duree: 1.5, note: '', type: 'Panne', debut: null, fin: null, personneId: null }
test('après une coupure, la même saisie repart avec la même clé ; une fois confirmée, une nouvelle clé', async () => {
  appels.length = 0
  reponses = [new Error('Failed to fetch'), { data: { heures: { id: 1 } } }, { data: { heures: { id: 2 } } }]
  await assert.rejects(db.saisirHeures(6, HEURES), e => e.resultatInconnu === true)
  assert.equal((await db.saisirHeures(6, HEURES)).reprise, true)
  assert.equal((await db.saisirHeures(6, HEURES)).reprise, false)
  const cles = appels.map(([, p]) => p.p_cle)
  assert.equal(cles[0], cles[1]); assert.notEqual(cles[1], cles[2])
  assert.deepEqual(Object.keys(appels[0][1]).sort(), ['p_cle', 'p_date', 'p_debut', 'p_duree_heures', 'p_fin', 'p_note', 'p_ordre_id', 'p_personne_id', 'p_type'])
})

test('correction et suppression : même protection, et jamais de succès sur une réponse vide', async () => {
  appels.length = 0
  reponses = [new Error('x'), { data: { heures: { id: 4 }, avant: {} } }, { data: null }, { data: { supprime: { id: 4 } } }, { data: null }]
  const c = { duree: 3, date: null, note: null }
  await assert.rejects(db.corrigerHeures(4, c)); await db.corrigerHeures(4, c)
  assert.equal(appels[0][1].p_cle, appels[1][1].p_cle)
  await assert.rejects(db.supprimerHeures(4)); await db.supprimerHeures(4)
  assert.equal(appels[2][1].p_cle, appels[3][1].p_cle)
  await assert.rejects(db.saisirHeures(6, HEURES))
})

test('refus certain : la clé est libérée, la base est citée', async () => {
  appels.length = 0
  const refus = { error: { message: 'Plus de 24 heures', code: '22023', hint: 'JOUR_DEPASSE' } }
  reponses = [refus, refus]
  for (let i = 0; i < 2; i++) await assert.rejects(db.saisirHeures(9, HEURES), { hint: 'JOUR_DEPASSE', resultatInconnu: false })
  assert.notEqual(appels[0][1].p_cle, appels[1][1].p_cle)
})

test("aucune écriture directe dans or_temps_passe dans src/", () => {
  const racine = new URL('../../src/', import.meta.url)
  for (const f of readdirSync(racine, { recursive: true }).filter(n => /\.jsx?$/.test(n))) {
    const texte = readFileSync(new URL(f.replaceAll('\\', '/'), racine), 'utf8')
    for (const m of texte.matchAll(/from\(\s*["'`]or_temps_passe["'`]\s*\)\s*\.(\w+)/g)) assert.equal(m[1], 'select', f)
  }
})
