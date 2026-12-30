// Accueil du téléphone : OR en cours, pièces sorties, barre du bas, parc.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { derniersOrdres, ordresEnCours, piecesSorties } from '../../src/accueilAtelier.js'
import { NAV_SECTIONS, ACCUEIL, droitsParc, libelleCourt, pageOuvrable, pageVisible, pagesBarreBas } from '../../src/navigation.js'

const OR = (id, statut, site_id = 'stmf') => ({ id, statut, site_id })

test('OR en cours : ni termines, ni annules, ni ceux d un autre site, ordre garde', () => {
  const ordres = [OR(5, 'en_attente'), OR(4, 'termine'), OR(3, 'ouvert'), OR(2, 'annule'), OR(1, 'en_cours'), OR(6, 'ouvert', 'claisse_rail'), OR(7, 'ouvert', null)]
  assert.deepEqual(ordresEnCours(ordres, 'stmf').map(o => o.id), [5, 3, 1, 7])
  assert.deepEqual(ordresEnCours([], 'stmf'), [])
  assert.deepEqual(ordresEnCours(ordres).map(o => o.id), [5, 3, 1, 6, 7]) // sans site : tous les sites
})

test('derniers OR : tous les sites, en cours d abord, puis les plus recents', () => {
  const ordres = [OR(4, 'termine'), OR(3, 'ouvert', 'clmtp_sable'), OR(2, 'annule'), OR(1, 'termine', 'claisse_rail')]
  assert.deepEqual(derniersOrdres(ordres, 3).map(o => o.id), [3, 4, 2])
  assert.deepEqual(derniersOrdres([], 3), [])
})

test('pieces sorties : comptees, jamais inventees', () => {
  assert.deepEqual(piecesSorties({ pieces: [{ sortie: true }, { sortie: true }, { sortie: true }, { sortie: false }] }), { sorties: 3, total: 4, part: 75 })
  assert.deepEqual(piecesSorties({ pieces: [{ qte: 2 }, null] }), { sorties: 0, total: 1, part: 0 })
  for (const pieces of [[], null, undefined, 'x']) assert.equal(piecesSorties({ pieces }), null)
})

const ROLES = ['admin', 'technicien', 'magasinier', 'preparateur', 'magasinier_preparateur', 'lecteur']
const menu = droits => NAV_SECTIONS.flatMap(s => s.items).filter(i => pageVisible(i, droits))

test('barre du bas : Accueil en premier, pas de tableau de bord, libelles courts et tous differents', () => {
  for (const role of ROLES) for (const siteId of ['clmtp_sable', 'claisse_rail', 'stmf']) for (const modules of [null, ['stock', 'ordres']]) {
    const pages = pagesBarreBas(menu({ role, siteId, modules })), libelles = pages.map(libelleCourt)
    assert.equal(pages[0].id, ACCUEIL)
    assert.ok(!pages.some(p => p.id === 'dashboard'))
    assert.equal(new Set(libelles).size, 5, `${role} ${libelles}`)
    assert.ok(libelles.every(l => l.split('\n').every(ligne => ligne.length <= 8)), `${role} ${libelles}`)
  }
})

test('barre du bas selon le role', () => {
  const barre = role => pagesBarreBas(menu({ role, siteId: 'stmf', modules: null })).map(p => p.id).join(' ')
  assert.equal(barre('technicien'), 'accueil stock scanner ordres equivalences')
  assert.equal(barre('magasinier'), 'accueil stock stock_critique mouvements barcodes')
  assert.equal(barre('admin'), 'accueil mouvements admin stock stock_critique')
  assert.equal(barre('lecteur'), 'accueil stock scanner vue_eclatee ref_filtres')
})

test('parc : le menu et la page disent la meme chose, avec ou sans liste de modules', () => {
  const ouvert = (role, modules) => pageOuvrable('parc', { role, siteId: 'stmf', modules })
  for (const modules of [null, ['stock', 'ordres']]) {
    assert.equal(ouvert('technicien', modules), true)
    for (const role of ['preparateur', 'lecteur']) {
      assert.equal(ouvert(role, modules), false)
      assert.ok(!menu({ role, siteId: 'stmf', modules }).some(i => i.id === 'parc'))
    }
  }
  assert.equal(ouvert('magasinier', null), true)
})

test('parc : le technicien ne modifie rien, seul l administrateur gere les categories', () => {
  const lecture = { modifier: false, categories: false }
  for (const role of ['technicien', 'preparateur', 'lecteur', undefined]) assert.deepEqual(droitsParc(role), lecture)
  for (const role of ['magasinier', 'magasinier_preparateur']) assert.deepEqual(droitsParc(role), { modifier: true, categories: false })
  assert.deepEqual(droitsParc('admin'), { modifier: true, categories: true })
})
