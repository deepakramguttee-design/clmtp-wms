// Tests du client (src/db.js) avec un client Supabase SIMULE : aucun acces reseau.
// Lancement : npm run test:client
import { test, mock, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

// File de reponses du faux client : chaque appel rpc()/from() consomme la suivante.
const appels = []
let reponses = []
const repondre = (...liste) => { reponses = liste }
const suivante = () => {
  const r = reponses.shift()
  if (r instanceof Error) throw r
  return r ?? { data: null, error: null }
}

function requete(table) {
  const q = { table, filtres: [] }
  const chaine = new Proxy({}, {
    get(_, nom) {
      if (nom === 'then') return (ok, ko) => { appels.push({ type: 'from', ...q }); return Promise.resolve().then(suivante).then(ok, ko) }
      return (...args) => { q.filtres.push([nom, ...args]); return chaine }
    },
  })
  return chaine
}

const fauxSupabase = {
  rpc: async (fonction, parametres) => { appels.push({ type: 'rpc', fonction, parametres }); return suivante() },
  from: table => requete(table),
}

mock.module('../../src/supabase.js', { namedExports: { supabase: fauxSupabase } })

// Bandeau : db.js previent l'interface par un evenement sur window.
const bandeau = []
globalThis.window = new EventTarget()
const db = await import('../../src/db.js')
globalThis.window.addEventListener(db.EVENEMENT_ERREUR_BASE, e => bandeau.push(e.detail.message))

const erreurConsole = mock.method(console, 'error', () => {})
mock.method(console, 'warn', () => {})

// Cle anti double envoi : un uuid tire a chaque validation (comportement : anti-double-envoi.test.mjs).
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const sansCle = ({ p_cle, ...reste }) => { assert.match(p_cle, UUID); return reste }

beforeEach(() => { appels.length = 0; bandeau.length = 0; reponses = []; erreurConsole.mock.resetCalls() })

const MOUVEMENT = { id: 41, type: 'sortie', article_id: 'AI407', quantite: 2, stock_avant: 9, stock_apres: 7, site_id: 'stmf' }
const LIGNE_OR = {
  id: 7, numero: 'OR2026122601', created_at: '2026-12-26T08:00:00Z', date_cloture: null, statut: 'ouvert',
  machine: 'PELLE 12', immat: '', type_panne: 'Hydraulique', technicien: 'A', technicien2: null, priorite: 'normale',
  description: '', pieces: [{ id: 'AI407', qte: 2, sortie: true }], notes: null, kilometrage: null, heures_moteur: null,
  type_compteur: null, site_id: 'stmf', version: 4,
}

test('appliquerMouvement : renvoie le mouvement et le stock du serveur, parametres nommes du contrat', async () => {
  repondre({ data: { mouvement: MOUVEMENT, stock: 7 }, error: null })
  const r = await db.appliquerMouvement('stmf', {
    type: 'sortie', destination: { type: 'autre', texte: 'Essai' }, articleId: 'AI407', articleName: 'Filtre', quantite: 2, stockInitial: 12, numBdc: 'CH-1',
  })
  assert.deepEqual(r, { mouvement: MOUVEMENT, stock: 7 })
  assert.equal(appels.length, 1)
  assert.equal(appels[0].fonction, 'appliquer_mouvement')
  assert.deepEqual(sansCle(appels[0].parametres), {
    p_site: 'stmf', p_article_id: 'AI407', p_article_name: 'Filtre', p_type: 'sortie', p_quantite: 2,
    p_stock_initial: 12, p_motif: '', p_reference: '', p_num_bdc: 'CH-1', p_fournisseur: '',
    p_prix_unitaire: null, p_consommer_fifo: true, p_num_bl: null, p_destination: { type: 'autre', texte: 'Essai' },
  })
  assert.deepEqual(bandeau, [])
})

test('appliquerMouvement : stock insuffisant -> throw lisible avec les chiffres du serveur, bandeau eteint', async () => {
  repondre({ data: null, error: {
    code: 'WMS01', hint: 'STOCK_INSUFFISANT', message: 'Stock insuffisant pour AI407 : disponible 1, demandé 2',
    details: '{"article_id":"AI407","site_id":"stmf","disponible":1,"demande":2}',
  } })
  await assert.rejects(
    db.appliquerMouvement('stmf', { type: 'sortie', destination: { type: 'autre', texte: 'Essai' }, articleId: 'AI407', quantite: 2 }),
    e => {
      assert.ok(e instanceof db.ErreurBase)
      assert.equal(e.code, 'WMS01')
      assert.equal(e.hint, 'STOCK_INSUFFISANT')
      assert.deepEqual(e.details, { article_id: 'AI407', site_id: 'stmf', disponible: 1, demande: 2 })
      assert.equal(e.message, 'Stock insuffisant pour AI407 : 1 disponible(s), 2 demandé(s).')
      return true
    })
  assert.deepEqual(bandeau, [], 'un refus metier explique a l\'ecran ne doit pas allumer le bandeau')
})

test('erreur inconnue de la base -> throw ET bandeau', async () => {
  repondre({ data: null, error: { code: '23514', message: 'violates check constraint', hint: '', details: null } })
  await assert.rejects(
    db.creerOrdreReparation('stmf', { machine: 'PELLE', statut: 'n_importe_quoi' }),
    e => e instanceof db.ErreurBase && e.code === '23514' && /La base a refusé l'opération/.test(e.message))
  assert.equal(bandeau.length, 1)
})

test('panne reseau (rpc rejete) -> throw « base injoignable » ET bandeau', async () => {
  repondre(new TypeError('Failed to fetch'))
  await assert.rejects(
    db.corrigerStock('stmf', 'AI407', 5),
    e => e instanceof db.ErreurBase && /Base injoignable/.test(e.message) && /peut-être pas été enregistrée/.test(e.message))
  assert.equal(bandeau.length, 1)
})

test('reponse illisible (pas de stock) -> throw ET bandeau, jamais de stock invente', async () => {
  repondre({ data: { mouvement: MOUVEMENT }, error: null })
  await assert.rejects(db.appliquerMouvement('stmf', { type: 'sortie', destination: { type: 'autre', texte: 'Essai' }, articleId: 'AI407', quantite: 2 }),
    e => e instanceof db.ErreurBase && /Réponse inattendue/.test(e.message))
  assert.equal(bandeau.length, 1)
})

test('appliquerMouvements : lignes en snake_case, valeurs communes, stocks du serveur', async () => {
  repondre({ data: { mouvements: [MOUVEMENT, { ...MOUVEMENT, id: 42, article_id: 'B2' }], stocks: { AI407: 7, B2: 0 } }, error: null })
  const r = await db.appliquerMouvements('stmf', [
    { articleId: 'AI407', articleName: 'Filtre', quantite: 2, stockInitial: 9, prixUnitaire: 4.5 },
    { articleId: 'B2', articleName: 'Joint', quantite: 1 },
  ], { type: 'entree', motif: 'Retour client', reference: 'BL-1', numBdc: 'BDC-9' })
  assert.deepEqual(r.stocks, { AI407: 7, B2: 0 })
  assert.equal(r.mouvements.length, 2)
  const p = appels[0].parametres
  assert.equal(appels[0].fonction, 'appliquer_mouvements')
  assert.deepEqual(p.p_lignes, [
    { article_id: 'AI407', article_name: 'Filtre', quantite: 2, stock_initial: 9, fournisseur: '', prix_unitaire: 4.5 },
    { article_id: 'B2', article_name: 'Joint', quantite: 1, stock_initial: null, fournisseur: '', prix_unitaire: null },
  ])
  assert.deepEqual([p.p_site, p.p_type, p.p_motif, p.p_reference, p.p_num_bdc, p.p_consommer_fifo],
    ['stmf', 'entree', 'Retour client', 'BL-1', 'BDC-9', true])
})

test('corrigerStock : ecart nul -> mouvement null et stock du serveur', async () => {
  repondre({ data: { mouvement: null, stock: 5 }, error: null })
  assert.deepEqual(await db.corrigerStock('stmf', 'AI407', 5, { articleName: 'Filtre', stockInitial: 5 }), { mouvement: null, stock: 5 })
  assert.deepEqual(appels[0].parametres, {
    p_site: 'stmf', p_article_id: 'AI407', p_nouveau_stock: 5, p_motif: '', p_article_name: 'Filtre', p_stock_initial: 5,
  })
})

test('corrigerStock : role interdit -> throw avec le message du serveur, sans bandeau', async () => {
  repondre({ data: null, error: { code: '42501', hint: 'ROLE_INTERDIT', message: "Le rôle technicien n'est pas autorisé à effectuer cette opération" } })
  await assert.rejects(db.corrigerStock('stmf', 'AI407', 3),
    e => e.hint === 'ROLE_INTERDIT' && e.message === "Le rôle technicien n'est pas autorisé à effectuer cette opération")
  assert.deepEqual(bandeau, [])
})

test('supprimerStock : renvoie le booleen du serveur', async () => {
  repondre({ data: true, error: null }, { data: false, error: null })
  assert.equal(await db.supprimerStock('stmf', 'AI407'), true)
  assert.equal(await db.supprimerStock('stmf', 'AI407'), false)
  assert.deepEqual(appels[0].parametres, { p_site: 'stmf', p_article_id: 'AI407' })
})

test('definirSeuil : null transmis tel quel, ligne du serveur renvoyee (objet ou tableau)', async () => {
  const ligne = { article_id: 'AI407', site_id: 'stmf', seuil_min: 6, seuil_min_equivalence: 1, updated_at: 'x' }
  repondre({ data: ligne, error: null }, { data: [ligne], error: null })
  assert.deepEqual(await db.definirSeuil('AI407', 'stmf', 6, null), ligne)
  assert.deepEqual(await db.definirSeuil('AI407', 'stmf', 6, undefined), ligne)
  assert.deepEqual(appels[0].parametres, { p_article_id: 'AI407', p_site_id: 'stmf', p_seuil_min: 6, p_seuil_min_equivalence: null,
    p_defaut_seuil_min: null, p_defaut_seuil_min_equivalence: null })
  // Valeurs de creation (seuils affiches) : transmises a part, jamais a la place de la valeur a ecrire.
  repondre({ data: ligne, error: null })
  await db.definirSeuil('AI407', 'stmf', null, 2, { seuilMin: 3, seuilMinEquivalence: 0 })
  assert.deepEqual(appels.at(-1).parametres, { p_article_id: 'AI407', p_site_id: 'stmf', p_seuil_min: null, p_seuil_min_equivalence: 2,
    p_defaut_seuil_min: 3, p_defaut_seuil_min_equivalence: 0 })
  assert.equal(db.consommerFIFO, undefined, 'la consommation manuelle de lots (ecriture directe refusee par le serveur) est retiree')
  assert.equal(db.getStockOverrides, undefined, 'lecture du stock sans filtre de site retiree')
})

test('getSeuilsOverridesSite : lit seuils_stock, plus stock_overrides', async () => {
  repondre({ data: [{ article_id: 'AI407', seuil_min: 6, seuil_min_equivalence: 0 }], error: null })
  assert.deepEqual(await db.getSeuilsOverridesSite('stmf'), { AI407: { seuil_min: 6, seuil_min_equivalence: 0 } })
  assert.equal(appels[0].table, 'seuils_stock')
  assert.deepEqual(appels[0].filtres.find(f => f[0] === 'eq'), ['eq', 'site_id', 'stmf'])
})

test('creerOrdreReparation : aucun numero envoye, OR du serveur converti (numero + version)', async () => {
  repondre({ data: { ...LIGNE_OR, version: 1, pieces: [] }, error: null })
  const ordre = await db.creerOrdreReparation('stmf', { machine: 'PELLE 12', typePanne: 'Hydraulique', priorite: 'normale', pieces: [], numero: 'OR-LOCAL' })
  assert.equal(ordre.numero, 'OR2026122601')
  assert.equal(ordre.version, 1)
  assert.equal(ordre.typePanne, 'Hydraulique')
  assert.equal(ordre.dateOuverture, '2026-12-26T08:00:00Z')
  assert.equal(appels[0].parametres.p_site, 'stmf')
  assert.deepEqual(appels[0].parametres.p_donnees, { machine: 'PELLE 12', type_panne: 'Hydraulique', priorite: 'normale', pieces: [] })
})

test('majOrdreReparation : version attendue transmise, ligne a jour renvoyee', async () => {
  repondre({ data: { ...LIGNE_OR, statut: 'en_cours', version: 5 }, error: null })
  const ordre = await db.majOrdreReparation(7, 4, { statut: 'en_cours' })
  assert.equal(ordre.version, 5)
  assert.equal(ordre.statut, 'en_cours')
  assert.deepEqual(appels[0].parametres, { p_id: 7, p_version_attendue: 4, p_modifs: { statut: 'en_cours' } })
})

test('majOrdreReparation : conflit de version -> throw hint CONFLIT_VERSION avec les versions', async () => {
  repondre({ data: null, error: {
    code: 'WMS02', hint: 'CONFLIT_VERSION', message: "L'ordre OR2026122601 a été modifié par un autre poste (version 4 attendue, version 6 en base)",
    details: '{"id":7,"version_attendue":4,"version_actuelle":6}',
  } })
  await assert.rejects(db.majOrdreReparation(7, 4, { notes: 'x' }), e => {
    assert.equal(e.hint, 'CONFLIT_VERSION')
    assert.equal(e.details.version_actuelle, 6)
    assert.match(e.message, /modifié par un autre poste/)
    return true
  })
  assert.deepEqual(bandeau, [])
})

test('sortirPieceOrdre : renvoie ordre, mouvement et stock du serveur', async () => {
  repondre({ data: { ordre: LIGNE_OR, mouvement: MOUVEMENT, stock: 7 }, error: null })
  const r = await db.sortirPieceOrdre(7, 'AI407', { stockInitial: 9, articleName: 'Filtre', fournisseur: 'MANN' })
  assert.equal(r.stock, 7)
  assert.deepEqual(r.mouvement, MOUVEMENT)
  assert.equal(r.ordre.version, 4)
  assert.equal(r.ordre.pieces[0].sortie, true)
  assert.deepEqual(sansCle(appels[0].parametres), {
    p_ordre_id: 7, p_article_id: 'AI407', p_stock_initial: 9, p_article_name: 'Filtre', p_fournisseur: 'MANN', p_consommer_fifo: true,
  })
})

test('sortirPieceOrdre : piece deja sortie -> throw hint PIECE_DEJA_SORTIE', async () => {
  repondre({ data: null, error: { code: 'WMS04', hint: 'PIECE_DEJA_SORTIE', message: "La pièce AI407 est déjà sortie pour l'ordre OR2026122601" } })
  await assert.rejects(db.sortirPieceOrdre(7, 'AI407'), e => e.code === 'WMS04' && e.hint === 'PIECE_DEJA_SORTIE')
})

test('rechargerOrdre : OR converti, null s\'il a ete supprime, throw si la lecture echoue', async () => {
  repondre({ data: [LIGNE_OR], error: null }, { data: [], error: null }, { data: null, error: { code: '500', message: 'boum' } })
  assert.equal((await db.rechargerOrdre(7)).version, 4)
  assert.equal(await db.rechargerOrdre(7), null)
  await assert.rejects(db.rechargerOrdre(7), e => e instanceof db.ErreurBase)
})

test('modifsOrdre : seuls les champs modifies, sous leur nom de colonne', () => {
  const avant = { id: 7, numero: 'OR1', version: 4, statut: 'ouvert', typePanne: 'A', dateCloture: null, notes: '', pieces: [{ id: 'X', qte: 1 }], technicien2: '' }
  assert.deepEqual(db.modifsOrdre(avant, { ...avant }), {})
  assert.deepEqual(
    db.modifsOrdre(avant, { ...avant, statut: 'termine', dateCloture: '2026-12-26T10:00:00Z', typePanne: 'B', numero: 'AUTRE', version: 99 }),
    { statut: 'termine', date_cloture: '2026-12-26T10:00:00Z', type_panne: 'B' })
  assert.deepEqual(db.modifsOrdre(avant, { ...avant, pieces: [{ id: 'X', qte: 3 }] }), { pieces: [{ id: 'X', qte: 3 }] })
})

test('lots FIFO : lecture et creation cloisonnees par site', async () => {
  repondre({ data: [], error: null }, { data: [{ id: 1 }], error: null })
  await db.getLotsArticle('AI407', 'stmf')
  assert.ok(appels[0].filtres.some(f => f[0] === 'eq' && f[1] === 'site_id' && f[2] === 'stmf'))
  await db.addLotAchat({ siteId: 'stmf', articleId: 'AI407', articleName: 'Filtre', dateAchat: '2026-12-26', qty: 3, prixUnitaire: 2 })
  const insertion = appels[1].filtres.find(f => f[0] === 'insert')[1][0]
  assert.equal(insertion.site_id, 'stmf')
})

test('db.js n\'exporte plus aucune ecriture directe du stock, des mouvements ou des OR', () => {
  for (const nom of ['addMouvement', 'addMouvementSite', 'setStockOverride', 'setStockOverrideSite', 'setSeuilOverrideSite',
    'deleteStockOverride', 'getNextORNumero', 'createOrdre', 'createOrdreSite', 'updateOrdre']) {
    assert.equal(db[nom], undefined, `${nom} devrait avoir disparu`)
  }
})

test('deleteLotAchat : dit si la base a refuse', async () => {
  repondre({ data: null, error: null }, { data: null, error: { code: '42501', message: 'refus' } })
  assert.equal(await db.deleteLotAchat(1), true)
  assert.equal(await db.deleteLotAchat(2), false)
  assert.equal(bandeau.length, 1)
})

test('parc : modification ou suppression qui touche zero ligne -> false et bandeau, sinon true', async () => {
  for (const ecrire of [() => db.updateParcVehicule('p1', { name: 'X' }), () => db.deleteParcVehicule('p1')]) {
    bandeau.length = 0
    repondre({ data: [], error: null })
    assert.equal(await ecrire(), false)
    assert.match(bandeau[0], /aucune ligne/)
    repondre({ data: null, error: { message: 'refus', code: '42501' } })
    assert.equal(await ecrire(), false)
    repondre({ data: [{ id: 'p1' }], error: null })
    assert.equal(await ecrire(), true)
    assert.deepEqual(appels.at(-1).filtres.slice(-2), [['eq', 'id', 'p1'], ['select', 'id']])
  }
})

test('technicien3 : lu, envoye, et base sans la colonne -> refus clair', async () => {
  repondre({ data: { ...LIGNE_OR, technicien3: 'C' }, error: null })
  assert.equal((await db.majOrdreReparation(7, 4, { technicien3: 'C' })).technicien3, 'C')
  assert.deepEqual(db.modifsOrdre({ technicien3: '' }, { technicien3: 'C' }), { technicien3: 'C' })
  repondre({ data: null, error: { code: '22023', hint: 'PARAMETRE_INVALIDE', message: 'Champs non modifiables ou invalides : technicien3' } })
  await assert.rejects(db.majOrdreReparation(7, 4, { technicien3: 'C' }), e => /3e technicien/.test(e.message) && /rien n'a été enregistré/.test(e.message))
  repondre({ data: LIGNE_OR, error: null })
  assert.equal((await db.creerOrdreReparation('stmf', { machine: 'X', technicien3: 'C' })).technicien3, '')
  assert.equal(appels.at(-1).parametres.p_donnees.technicien3, 'C')
  repondre({ data: LIGNE_OR, error: null })
  await db.creerOrdreReparation('stmf', { machine: 'X', technicien3: '' })
  assert.equal('technicien3' in appels.at(-1).parametres.p_donnees, false)
})

test('getAllLots : lit toutes les pages, ordre stable ; une page en échec ne rend pas une liste tronquée', async () => {
  const lots = n => ({ data: Array.from({ length: n }, (_, i) => ({ id: String(i), qty_initiale: 1, qty_restante: 1 })), error: null })
  appels.length = 0
  repondre(lots(1000), lots(1000), lots(1000), lots(752))
  assert.equal((await db.getAllLots('stmf')).length, 3752)
  assert.deepEqual(appels.map(a => a.filtres.find(f => f[0] === 'range').slice(1)), [[0, 999], [1000, 1999], [2000, 2999], [3000, 3999]])
  assert.deepEqual(appels[0].filtres.filter(f => f[0] === 'order').map(f => f[1]), ['created_at', 'id'])
  repondre(lots(1000), { data: null, error: { message: 'coupure' } })
  assert.deepEqual(await db.getAllLots('stmf'), [])
})

test('updateUtilisateur et deleteUtilisateur : true seulement si la base a ecrit la ligne', async () => {
  for (const agir of [() => db.updateUtilisateur(5, { actif: false }), () => db.deleteUtilisateur(5)]) {
    repondre({ data: [{ id: 5 }], error: null }, { data: [], error: null }, { data: null, error: { code: '42501', message: 'refus' } })
    assert.deepEqual([await agir(), await agir(), await agir()], [true, false, false])
  }
})

test('getUtilisateurs lit auth_id : sans lui, le bouton du mot de passe ne s affiche pas', async () => {
  for (const lire of [() => db.getUtilisateurs(), () => db.getUtilisateursSite('stmf')]) {
    appels.length = 0
    repondre({ data: [], error: null })
    await lire()
    assert.ok(appels[0].filtres.find(f => f[0] === 'select')[1].split(',').includes('auth_id'))
  }
})

test('detailErreurFonction : la raison du serveur avant le message general', async () => {
  const refus = { message: 'non-2xx', context: { json: async () => ({ error: 'Rôle invalide' }) } }
  assert.equal(await db.detailErreurFonction(null, refus), 'Rôle invalide')
  assert.equal(await db.detailErreurFonction(null, { message: 'Failed to fetch' }), 'Failed to fetch')
  assert.equal(await db.detailErreurFonction(null, { message: 'non-2xx', context: { json: async () => { throw new Error('vide') } } }), 'non-2xx')
})

test('ecritures d une fiche : true seulement si la base a ecrit la ligne', async () => {
  for (const agir of [() => db.deleteOrdre(5), () => db.updateLocation(5, {}), () => db.deleteLocation(5), () => db.updatePret(5, {}), () => db.deletePret(5),
    () => db.updatePrixFournisseur(5, {}), () => db.deletePrixFournisseur(5), () => db.updateBonCommande(5, {}), () => db.deleteBonCommande(5), () => db.updateStatutEquipement(5, 'Disponible')]) {
    repondre({ data: [{ id: 5 }], error: null }, { data: [], error: null }, { data: null, error: { code: '42501', message: 'refus' } })
    assert.deepEqual([await agir(), await agir(), await agir()], [true, false, false])
  }
})

test('savePermissions : une seule ecriture, sans effacer les droits d avant', async () => {
  appels.length = 0
  repondre({ data: null, error: { message: 'refus' } })
  assert.equal(await db.savePermissions('5', ['stock']), false)
  assert.equal(appels.length, 1)
  assert.ok(appels[0].filtres.some(f => f[0] === 'upsert') && !appels[0].filtres.some(f => f[0] === 'delete'))
})

test('saveBonCommandeLignes : les anciennes lignes ne partent qu apres l ajout des nouvelles', async () => {
  const lignes = [{ designation: 'Filtre', quantite: 2 }]
  appels.length = 0
  repondre({ data: [{ id: 'a' }], error: null }, { data: null, error: { message: 'refus' } })
  assert.equal(await db.saveBonCommandeLignes('d', lignes), false)
  assert.ok(!appels.some(a => a.filtres.some(f => f[0] === 'delete')))
  appels.length = 0
  repondre({ data: [{ id: 'a' }], error: null }, { data: null, error: null }, { data: null, error: null })
  assert.equal(await db.saveBonCommandeLignes('d', lignes), true)
  assert.deepEqual(appels.map(a => a.filtres[0][0]), ['select', 'insert', 'delete'])
  assert.deepEqual(appels[2].filtres.find(f => f[0] === 'in'), ['in', 'id', ['a']])
})

test('syncDDVFournisseurs : null si la base refuse', async () => {
  repondre({ data: [], error: null }, { data: null, error: { message: 'refus' } })
  assert.equal(await db.syncDDVFournisseurs('d', [{ fournisseur_id: 1 }]), null)
})
