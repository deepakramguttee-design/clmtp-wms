// Historique lu dans la base, lot par lot : ni trou, ni doublon, et une recherche qui ne casse pas les filtres.
import { test, mock, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

const appels = []
let reponses = []
mock.module('../../src/supabase.js', { namedExports: { supabase: { from: table => {
  const a = { table, order: [] }; appels.push(a)
  const q = { select: (c, o) => { a.count = o?.count; return q }, or: f => { a.filtre = f; return q }, order: (c, o) => { a.order.push([c, o]); return q }, limit: n => { a.limit = n; return q },
    then: (ok, ko) => { const r = reponses.shift(); return (r instanceof Error ? Promise.reject(r) : Promise.resolve(r)).then(ok, ko) } }
  return q
} } } })
mock.method(console, 'error', () => {})
const { LOT, assembler, correspondRecherche, filtreHistorique, lireHistorique, pagesDe, phrasePortee } = await import('../../src/historique.js')
beforeEach(() => { appels.length = 0; reponses = [] })
const m = (id, h, plus) => ({ id, type: 'sortie', article_id: 'A1', article_name: 'Filtre à huile', created_at: `2026-12-27T${h}:00.000001+00:00`, ...plus })

test('filtre : site, anciennes lignes sans site pour SABLÉ, sens', () => {
  assert.equal(filtreHistorique({ siteId: 'stmf', sens: 'tous', recherche: '' }), 'and(site_id.eq."stmf")')
  assert.equal(filtreHistorique({ siteId: 'clmtp_sable', sens: 'tous', recherche: '' }), 'and(or(site_id.eq."clmtp_sable",site_id.is.null))')
  assert.match(filtreHistorique({ siteId: 'stmf', sens: 'entree', recherche: '' }), /type\.eq\.entree,retour_de\.is\.null/)
  assert.match(filtreHistorique({ siteId: 'stmf', sens: 'sortie', recherche: '' }), /type\.eq\.sortie/)
  assert.match(filtreHistorique({ siteId: 'stmf', sens: 'retour', recherche: '' }), /retour_de\.not\.is\.null/)
})

test('filtre : la suite commence juste après la dernière ligne lue, à la microseconde', () => {
  assert.match(filtreHistorique({ siteId: 'stmf', sens: 'tous', recherche: '', curseur: { created_at: '2026-12-27T10:00:00.123456+00:00', id: 40 } }),
    /or\(created_at\.lt\."2026-12-27T10:00:00\.123456\+00:00",and\(created_at\.eq\."2026-12-27T10:00:00\.123456\+00:00",id\.lt\.40\)\)/)
  assert.match(filtreHistorique({ siteId: 'stmf', sens: 'tous', recherche: '', curseur: { created_at: null, id: 40 } }), /or\(created_at\.not\.is\.null,and\(created_at\.is\.null,id\.lt\.40\)\)/)
})

test('recherche : caractères spéciaux neutralisés, accents ignorés, un mot = une condition', () => {
  const f = r => filtreHistorique({ siteId: 'stmf', sens: 'tous', recherche: r })
  assert.ok(f('a.b(1),"x"\\*%').includes('\\\\.b\\\\(1\\\\),\\"x\\"\\\\\\\\\\\\*%"'), f('a.b(1),"x"\\*%'))
  assert.equal(f('Évry').match(/article_name\.imatch\."([^"]*)"/)[1], f('evry').match(/article_name\.imatch\."([^"]*)"/)[1])
  assert.equal(f('filtre huile').match(/article_name\.imatch/g).length, 2)
  assert.equal(f('   '), f(''))
  assert.match(f('OR n° 12'), /destination_type\.eq\.or/)
  assert.equal(f('OR n° 12').match(/article_name\.imatch/g).length, 2) // « n° » ne filtre rien
})

test("recherche : l'adresse de la requête reste courte, même avec un texte très long", () => {
  for (const long of ['é'.repeat(500), 'e '.repeat(300), 'écrou inox '.repeat(50)]) assert.ok(encodeURIComponent(filtreHistorique({ siteId: 'stmf', sens: 'tous', recherche: long })).length < 8000)
})

test("recherche locale : même règle, pour les mouvements qui viennent d'être saisis", () => {
  const l = m(1, '10:00', { num_bl: 'BL-7', destination_type: 'chantier', destination_libelle: 'Évry triage', motif: 'Consommation' })
  for (const ok of ['huile filtre', 'bl-7', 'BL 7', 'chantier evry', 'A1', '']) assert.ok(correspondRecherche(l, ok), ok)
  for (const non of ['evry metz', '.*', 'joint', 'a%1']) assert.ok(!correspondRecherche(l, non), non)
})

test('lecture : ordre stable, total demandé au premier lot seulement, fin reconnue', async () => {
  reponses = [{ data: Array.from({ length: LOT }, (_, i) => m(500 - i, '10:00', { quantite: '2.500' })), count: 230, error: null }, { data: [m(1, '09:00')], error: null }]
  const un = await lireHistorique({ siteId: 'stmf', sens: 'tous', recherche: '' })
  assert.deepEqual([un.total, un.fini, un.lignes[0].quantite], [230, false, 2.5])
  assert.deepEqual(appels[0].order.map(o => o[0]), ['created_at', 'id']); assert.equal(appels[0].count, 'exact'); assert.equal(appels[0].limit, LOT)
  const deux = await lireHistorique({ siteId: 'stmf', sens: 'tous', recherche: '', curseur: un.lignes.at(-1) })
  assert.equal(deux.fini, true); assert.equal(appels[1].count, undefined)
})

test('lecture en panne ou illisible : une erreur claire, jamais une liste vide', async () => {
  for (const [r, texte] of [[{ data: null, error: { code: '42703', message: 'x' } }, /pas encore à jour/], [{ data: null, error: { message: 'Failed to fetch' } }, /réseau/], [new TypeError('x'), /réseau/], [{ data: null, error: null }, /réseau/], [{ data: [], count: null, error: null }, /réseau/]]) {
    reponses = [r]
    await assert.rejects(lireHistorique({ siteId: 'stmf', sens: 'tous', recherche: '' }), texte)
  }
})

test('assembler : nouvelle saisie en tête, aucun doublon, aucun trou caché', () => {
  const lus = [m(9, '12:00'), m(8, '11:00'), m(8, '11:00')], connus = new Set(['7'])
  const locaux = [m(20, '13:00'), m(9, '12:00'), m(7, '11:30'), m(3, '08:00')]
  const vu = fini => assembler({ lus, locaux, connus, fini, sens: 'tous', recherche: '' }).map(x => x.id)
  assert.deepEqual(vu(false), [20, 9, 8])    // 7 : supprimé ailleurs. 3 : plus ancien que la partie lue, il viendra à son rang
  assert.deepEqual(vu(true), [20, 9, 8, 3])
  assert.deepEqual(assembler({ lus, locaux, connus, fini: true, sens: 'entree', recherche: '' }).map(x => x.id), [9, 8])
})

test('pages : le total de la base tant que tout n\'est pas lu, puis les lignes lues', () => {
  assert.equal(pagesDe({ total: 230, lignes: 100, fini: false }), 12)
  assert.equal(pagesDe({ total: 100, lignes: 100, fini: false }), 6)
  assert.equal(pagesDe({ total: 230, lignes: 41, fini: true }), 3)
  assert.equal(pagesDe({ total: 0, lignes: 0, fini: true }), 1)
})

test('phrase : dit toujours sur quoi porte la liste', () => {
  const p = plus => phrasePortee({ lus: true, lecture: false, panne: '', page: 1, montrees: 20, trouves: 100, total: 1230, charges: 500, filtre: false, ...plus })
  assert.match(p(), /^Lignes 1 à 20 sur 1.230 mouvements, du plus récent/)
  assert.match(p({ filtre: true, page: 2, total: 21, montrees: 1 }), /^Lignes 21 à 21 sur 21 mouvements trouvés dans tout l'historique/)
  assert.match(p({ lus: false, panne: 'x', trouves: 3 }), /^Liste incomplète : 3 lignes parmi les 500 derniers mouvements seulement/)
  assert.match(p({ lus: false, panne: 'x', trouves: 0, montrees: 0 }), /^Rien trouvé parmi les 500 derniers mouvements seulement/)
  assert.match(p({ lus: false, lecture: true, trouves: 0, montrees: 0 }), /^Lecture de tout l'historique/)
  assert.match(p({ total: 0, trouves: 0, montrees: 0, filtre: true }), /^Aucun mouvement ne correspond dans tout/)
  assert.match(p({ montrees: 0, page: 6, panne: 'x' }), /n'ont pas pu être lus/)
})

test('lignes déjà chargées : filtres, recherche et ordre, tant que la base n\'a pas répondu', () => {
  const l = (id, plus) => ({ id, type: 'sortie', article_name: 'Joint', article_id: 'B2', created_at: '2026-12-27T09:00:00Z', ...plus })
  const locaux = [l(1, { created_at: '2026-12-01T08:00:00Z', type: 'entree', article_name: 'Filtre', num_bl: 'BL-7' }), l(7, { motif: 'Perte / Casse' }), l(8), l(9, { created_at: '2026-12-27T14:00:00Z', type: 'entree', retour_de: 7 })]
  const avant = structuredClone(locaux)
  const vu = (sens, recherche = '') => assembler({ lus: null, locaux, connus: new Set(), fini: false, sens, recherche }).map(x => x.id)
  assert.deepEqual(vu('tous'), [9, 8, 7, 1]); assert.deepEqual(vu('entree'), [1]); assert.deepEqual(vu('retour'), [9])
  assert.deepEqual(vu('tous', 'bl-7'), [1]); assert.deepEqual(vu('tous', 'casse'), [7]); assert.deepEqual(vu('sortie', 'b2'), [8, 7])
  assert.deepEqual(locaux, avant)
})
