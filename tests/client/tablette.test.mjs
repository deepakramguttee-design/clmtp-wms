import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  INACTIVITE_MS, SESSION_MAX_MS, taperTouche, messageOuverture, dureeAttente, secondesRestantes, delaiProlongation, creerSaisies, envoyerSaisie,
  versSession, piecesASortir, texteEquipeModifiee, chercherArticle, apresPanne, ecranPorte } from '../../src/tablette.js'
import { etatPersonne, verifierNouveauCode } from '../../src/codesAtelier.js'

const erreur = plus => Object.assign(new Error('refus'), { code: '', hint: '', ...plus })
const RESEAU = erreur({ resultatInconnu: true })
const cles = () => { let n = 0; return () => `cle-${++n}` }
const DEMANDE = { fonction: 'tablette_sortir', parametres: { p_lignes: [{ article_id: 'A1', quantite: 2 }] }, libelle: 'Sortie de 2 × Filtre' }

test('pavé : quatre chiffres au plus, effacer, vider, touche inconnue ignorée', () => {
  assert.equal(['1', '2', '3', '4', '5'].reduce(taperTouche, ''), '1234')
  assert.equal(taperTouche('12', 'effacer'), '1'); assert.equal(taperTouche('', 'effacer'), '')
  assert.equal(taperTouche('123', 'vider'), ''); assert.equal(taperTouche('1', 'x'), '1'); assert.equal(taperTouche('1', '23'), '1')
})

test('ouverture refusée : chaque motif dit quoi faire', () => {
  assert.match(messageOuverture({ motif: 'CODE_REFUSE', attendre_s: 0 }), /Code refusé.*pas encore de code.*administrateur/)
  assert.match(messageOuverture({ motif: 'PERSONNE_BLOQUEE', attendre_s: 899 }), /15 minutes.*administrateur/)
  assert.match(messageOuverture({ motif: 'TABLETTE_BLOQUEE', attendre_s: 5000 }), /tablette est bloquée.*administrateur/i)
  assert.match(messageOuverture({ motif: 'AUTRE' }), /refusé/i); assert.match(messageOuverture(null), /refusé/i)
  assert.equal(dureeAttente(1), '1 minute'); assert.equal(dureeAttente(61), '2 minutes')
  assert.equal(dureeAttente(3600), '1 h'); assert.equal(dureeAttente(5400), '1 h 30')
})

test('fin de session : 2 minutes sans action, une heure au plus même active', () => {
  const s = { ouverteLe: 0 }
  assert.equal(secondesRestantes(s, 0, 0), INACTIVITE_MS / 1000)
  assert.equal(secondesRestantes(s, 60000, 90000), 90)
  assert.equal(secondesRestantes(s, 0, INACTIVITE_MS), 0)
  assert.equal(secondesRestantes(s, SESSION_MAX_MS - 1000, SESSION_MAX_MS - 1000), 1)
  assert.equal(secondesRestantes(s, SESSION_MAX_MS, SESSION_MAX_MS + 5000), 0)
})

test('prolongation : espacée, jamais plus tard que la dernière action ne l\'exige', () => {
  assert.equal(delaiProlongation(0, 30000), 0); assert.equal(delaiProlongation(10000, 12000), 28000)
})

test('saisie : succès ou refus clair la libère, réponse perdue la garde', async () => {
  const saisies = creerSaisies(cles()), envois = []
  const appeler = suite => async (f, p) => { envois.push({ f, p }); if (suite instanceof Error) throw suite; return suite }
  assert.equal(await envoyerSaisie(saisies, saisies.commencer(1, DEMANDE), 'J1', appeler('ok')), 'ok')
  assert.equal(saisies.aVerifier(1), null)
  assert.deepEqual(envois[0], { f: 'tablette_sortir', p: { ...DEMANDE.parametres, p_cle: 'cle-1', p_jeton: 'J1' } })
  for (const e of [erreur({ code: 'WMS01', hint: 'STOCK_INSUFFISANT', refusCertain: true }), erreur({ code: 'WMS07', hint: 'SESSION_INVALIDE', refusCertain: true })]) {
    await assert.rejects(envoyerSaisie(saisies, saisies.commencer(1, DEMANDE), 'J1', appeler(e)))
    assert.equal(saisies.aVerifier(1), null, e.hint)
  }
  await assert.rejects(envoyerSaisie(saisies, saisies.commencer(1, DEMANDE), 'J1', appeler(RESEAU)))
  assert.equal(saisies.aVerifier(1).libelle, DEMANDE.libelle)
})

test('réponse perdue : même personne, même clé, nouveau jeton ; une autre personne ne voit rien', async () => {
  const saisies = creerSaisies(cles()), envois = []
  const parametres = { p_lignes: [{ article_id: 'A1', quantite: 2 }] }
  await assert.rejects(envoyerSaisie(saisies, saisies.commencer(1, { ...DEMANDE, parametres }), 'J1', async () => { throw RESEAU }))
  parametres.p_lignes[0].quantite = 9 // l'écran continue de vivre : la saisie gardée ne bouge pas
  assert.equal(saisies.aVerifier(2), null)
  assert.equal(saisies.commencer(1, DEMANDE), null, 'rien de nouveau tant que le doute dure')
  assert.ok(saisies.commencer(2, DEMANDE))
  await envoyerSaisie(saisies, saisies.reprendre(1), 'J2', async (f, p) => { envois.push(p) })
  assert.deepEqual(envois, [{ p_lignes: [{ article_id: 'A1', quantite: 2 }], p_cle: 'cle-1', p_jeton: 'J2' }])
  assert.equal(saisies.aVerifier(1), null)
  assert.equal(saisies.reprendre(1), null)
})

test('reprise : un refus prononcé avant la lecture de la clé ne dit rien du premier envoi', async () => {
  for (const e of [{ code: '42501', hint: 'COMPTE_INACTIF' }, { code: 'WMS07', hint: 'SESSION_INVALIDE' }, { code: 'PGRST202' }, { code: '57014' }]) {
    const saisies = creerSaisies(cles())
    await assert.rejects(envoyerSaisie(saisies, saisies.commencer(1, DEMANDE), 'J', async () => { throw RESEAU }))
    await assert.rejects(envoyerSaisie(saisies, saisies.reprendre(1), 'J', async () => { throw erreur({ ...e, refusCertain: true }) }))
    assert.equal(saisies.aVerifier(1)?.cle, 'cle-1', e.code)
  }
  const saisies = creerSaisies(cles())
  await assert.rejects(envoyerSaisie(saisies, saisies.commencer(1, DEMANDE), 'J', async () => { throw RESEAU }))
  await assert.rejects(envoyerSaisie(saisies, saisies.reprendre(1), 'J', async () => { throw erreur({ code: 'WMS01', refusCertain: true }) }))
  assert.equal(saisies.aVerifier(1), null)
})

test('session finie pendant l\'envoi : la saisie reste à vérifier, puis la réponse tardive la conclut', async () => {
  const saisies = creerSaisies(cles()); let repondre
  const envoi = envoyerSaisie(saisies, saisies.commencer(1, DEMANDE), 'J', () => new Promise(r => { repondre = r }))
  assert.ok(saisies.aVerifier(1)); repondre('ok'); await envoi
  assert.equal(saisies.aVerifier(1), null)
})

test('premier envoi refusé pendant une reprise en doute : la reprise garde la saisie', async () => {
  const saisies = creerSaisies(cles()); let refuser
  const premier = envoyerSaisie(saisies, saisies.commencer(1, DEMANDE), 'J', () => new Promise((_, non) => { refuser = non }))
  await assert.rejects(envoyerSaisie(saisies, saisies.reprendre(1), 'J2', async () => { throw RESEAU }))
  refuser(erreur({ code: 'WMS07', hint: 'SESSION_INVALIDE', refusCertain: true })); await assert.rejects(premier)
  assert.ok(saisies.aVerifier(1))
})

test('abandon : seule la personne concernée libère sa saisie', async () => {
  const saisies = creerSaisies(cles())
  await assert.rejects(envoyerSaisie(saisies, saisies.commencer(1, DEMANDE), 'J', async () => { throw RESEAU }))
  saisies.abandonner(2); assert.ok(saisies.aVerifier(1))
  saisies.abandonner(1); assert.equal(saisies.aVerifier(1), null)
})

test('heures de la tablette : forme attendue par heures.js', () => {
  assert.deepEqual(versSession({ id: 4, nom: 'A B', demarre_le: null, arrete_le: null, date: '2026-12-20', duree_heures: 1.5, note: 'x', statut: 'termine' }),
    { id: 4, technicien: 'A B', started_at: null, ended_at: null, date: '2026-12-20', duree_heures: 1.5, description: 'x', statut: 'termine' })
})

test('pièces d\'un OR : à sortir seulement si non sorties et connues du stock', () => {
  const r = piecesASortir([{ id: 'A1', sortie: false }, { id: 'A2', sortie: true }, { id: 'virt-1' }, null], [{ id: 'A1', name: 'Filtre' }])
  assert.deepEqual(r.map(p => [p.id, p.etat]), [['A1', 'a_sortir'], ['A2', 'sortie'], ['virt-1', 'hors_stock']])
})

test('technicien retiré : le chronomètre qui tourne encore est signalé', () => {
  assert.equal(texteEquipeModifiee([]), ''); assert.equal(texteEquipeModifiee(undefined), '')
  assert.match(texteEquipeModifiee([{ nom: 'A B', chrono_en_cours: true, heures: 2 }]), /A B.*chronomètre.*tourne encore/)
  assert.match(texteEquipeModifiee([{ nom: 'A B', chrono_en_cours: false, heures: 2 }]), /heures.*conservées/)
})

test('nouveau code : quatre chiffres, tapé deux fois, pas trop simple', () => {
  assert.equal(verifierNouveauCode('4817', '4817'), '')
  assert.match(verifierNouveauCode('481', '481'), /4 chiffres/); assert.match(verifierNouveauCode('48a7', '48a7'), /4 chiffres/)
  assert.match(verifierNouveauCode('4817', '4871'), /différents/)
  for (const c of ['1111', '1212', '1234', '7890', '4321', '2109', '2580', '0852']) assert.match(verifierNouveauCode(c, c), /trop simple/, c)
  assert.doesNotMatch(verifierNouveauCode('4817', '4871'), /4817|4871/)
})

test('état d\'un code : défini, absent, bloqué seulement si la date est à venir', () => {
  const t = Date.parse('2026-12-27T10:00:00Z')
  assert.deepEqual(etatPersonne({ code_defini: false }, t), { texte: 'Pas encore de code', bloque: false })
  assert.equal(etatPersonne({ code_defini: true, bloque_jusqua: '2026-12-27T09:00:00Z' }, t).bloque, false)
  assert.equal(etatPersonne({ code_defini: true, bloque_jusqua: '2026-12-27T10:20:00Z' }, t).bloque, true)
})

test('recherche : le code d\'abord, puis le nom sans accents, jamais choisi d\'office', () => {
  const articles = [{ id: 'A100', sku: 'A100', name: 'Filtre à huile' }, { id: 'B200', sku: 'B200', name: 'Filtre à air' }]
  assert.equal(chercherArticle('a100', articles).article.id, 'A100')
  const r = chercherArticle('filtre HUILE', articles); assert.equal(r.statut, 'propositions'); assert.equal(r.article, null); assert.deepEqual(r.articles.map(a => a.id), ['A100'])
  assert.equal(chercherArticle('fi', articles).statut, 'inconnu'); assert.equal(chercherArticle('courroie', articles).statut, 'inconnu'); assert.equal(chercherArticle(' ', articles).statut, 'vide')
})

// ── Porte : quel écran pour quel compte ─────────────────────────────────────
const porte = (plus = {}) => ecranPorte({ compte: 'u1', role: 'lecteur', reponse: null, dejaTablette: false, delaiPasse: false, ...plus })
const TAB = { site: 'stmf', nom: 'Atelier' }

test('porte : sans compte, ou avec un autre rôle, l’application ne change pas', () => {
  assert.equal(porte({ compte: null, role: undefined }), 'application')
  assert.equal(porte({ role: 'admin', dejaTablette: true }), 'application')
})
test('porte : une tablette reconnue garde son écran, même sans profil et pendant une panne', () => {
  assert.equal(porte({ reponse: { compte: 'u1', tablette: TAB } }), 'tablette')
  assert.equal(porte({ role: undefined, reponse: { compte: 'u1', tablette: TAB, panne: 'réseau' } }), 'tablette')
})
test('porte : la réponse d’un autre compte ne compte pas', () => {
  assert.equal(porte({ reponse: { compte: 'u2', tablette: TAB } }), 'attente')
})
test('porte : base injoignable, un lecteur ordinaire passe, une tablette connue attend', () => {
  assert.equal(porte({ reponse: { compte: 'u1', panne: 'réseau' } }), 'application')
  assert.equal(porte({ delaiPasse: true }), 'application')
  assert.equal(porte({ reponse: { compte: 'u1', panne: 'réseau' }, dejaTablette: true }), 'panne')
  assert.equal(porte({ role: undefined, reponse: { compte: 'u1', panne: 'réseau' }, dejaTablette: true }), 'panne')
  assert.equal(porte({ delaiPasse: true, dejaTablette: true }), 'attente')
})
test('porte : un compte retiré des tablettes retrouve l’application', () => {
  assert.equal(porte({ reponse: { compte: 'u1', tablette: null }, dejaTablette: true }), 'application')
})
test('porte : une panne ne remplace jamais une réponse connue du même compte', () => {
  const connue = { compte: 'u1', tablette: TAB }
  assert.equal(apresPanne(connue, 'u1', 'réseau').tablette, TAB)
  assert.deepEqual(apresPanne(connue, 'u2', 'réseau'), { compte: 'u2', panne: 'réseau' })
  assert.equal(apresPanne({ compte: 'u1', tablette: null }, 'u1', 'réseau').tablette, null)
})
