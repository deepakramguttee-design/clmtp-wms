// Barre du haut : quatre groupes, mêmes pages et mêmes droits que le menu latéral.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ACCUEIL, NAV_ALL, NAV_SECTIONS, choisitSonSite, droitsParc, groupesDePages, pageOuvrable, pageVisible, voitLesCouts } from '../../src/navigation.js'

const SITES = ['clmtp_sable', 'claisse_rail', 'stmf']
const ROLES = ['admin', 'responsable_atelier', 'responsable_materiel', 'technicien', 'magasinier', 'preparateur', 'magasinier_preparateur', 'lecteur']
const ids = groupes => groupes.flatMap(g => g.pages.map(p => p.id))
const menuLateral = droits => NAV_SECTIONS.flatMap(s => s.items).filter(i => pageVisible(i, droits)).map(i => i.id)

test('chaque role, site et choix de modules : exactement les pages du menu lateral, une seule fois', () => {
  for (const role of ROLES) for (const siteId of SITES) for (const modules of [null, [], ['stock', 'mouvements', 'prix']]) {
    const droits = { role, siteId, modules }
    assert.deepEqual(ids(groupesDePages(droits)).filter(p => p !== ACCUEIL).sort(), menuLateral(droits).sort(), JSON.stringify(droits))
  }
})

test('administrateur : quatre groupes dans l ordre, accueil en premier', () => {
  const groupes = groupesDePages({ role: 'admin', siteId: 'clmtp_sable', modules: null })
  assert.deepEqual(groupes.map(g => g.label), ['Magasin', 'Atelier', 'Matériel', 'Gestion', 'Administration'])
  assert.deepEqual(groupes.at(-1), { id: 'administration', label: 'Administration', direct: true, pages: [{ id: 'admin', label: 'Administration' }] })
  assert.equal(groupes[0].pages[0].id, ACCUEIL)
})

test('technicien et lecteur : pas de groupe Gestion, ni entrees et sorties', () => {
  for (const role of ['technicien', 'lecteur']) {
    const groupes = groupesDePages({ role, siteId: 'stmf', modules: null })
    assert.deepEqual(groupes.map(g => g.id), ['magasin', 'atelier', 'materiel'])
    assert.ok(!ids(groupes).includes('mouvements'))
  }
})

test('lots FIFO : dans aucun menu, et refuse a tous', () => {
  assert.ok(!NAV_SECTIONS.flatMap(s => s.items).some(i => i.id === 'fifo'))
  assert.deepEqual(NAV_ALL.find(n => n.id === 'fifo').roles, [])
  for (const role of ROLES) assert.equal(pageOuvrable('fifo', { role, siteId: 'stmf', modules: ['fifo'] }), false)
})

test('location et pret : absents a Claisse Rail', () => {
  const pages = ids(groupesDePages({ role: 'admin', siteId: 'claisse_rail', modules: null }))
  assert.ok(!pages.includes('location') && !pages.includes('pret'))
})

test('pageOuvrable : le menu ne suffit pas, le controle a l affichage compte aussi', () => {
  assert.equal(pageOuvrable('mouvements', { role: 'magasinier', siteId: 'stmf', modules: null }), true)
  assert.equal(pageOuvrable('mouvements', { role: 'technicien', siteId: 'stmf', modules: ['mouvements'] }), false)
  assert.equal(pageOuvrable('inconnue', { role: 'admin', siteId: 'stmf', modules: null }), false)
})

test('responsables : memes pages, 3 sites, sans prix, statistiques, chantiers ni administration', () => {
  const pages = role => ids(groupesDePages({ role, siteId: 'stmf', modules: null }))
  assert.deepEqual(pages('responsable_atelier'), pages('responsable_materiel'))
  for (const role of ['responsable_atelier', 'responsable_materiel']) {
    const ouvre = (id, modules = null) => pageOuvrable(id, { role, siteId: 'stmf', modules })
    for (const id of ['stock', 'ordres', 'mouvements', 'stock_critique', 'a_commander', 'bons_commande', 'location', 'pret', 'parc', 'outillage', 'equivalences', 'taux']) assert.ok(ouvre(id), id)
    // Meme coches dans les modules du compte, ces ecrans restent fermes.
    for (const id of ['prix', 'statistiques', 'chantiers', 'admin', 'utilisateurs', 'catalogue', 'fournisseurs', 'seuils']) assert.ok(!ouvre(id) && !ouvre(id, [id]), id)
    assert.ok(choisitSonSite(role) && !voitLesCouts(role) && droitsParc(role).modifier && !droitsParc(role).categories)
  }
  for (const role of ['technicien', 'magasinier', 'lecteur', undefined]) assert.ok(!choisitSonSite(role) && voitLesCouts(role))
})

test('une case cochee ne montre pas une page que le role ne peut pas ouvrir', () => {
  const menu = (role, modules) => NAV_SECTIONS.flatMap(s => s.items).filter(i => pageVisible(i, { role, siteId: 'stmf', modules })).map(i => i.id)
  for (const role of ['technicien', 'magasinier', 'responsable_materiel']) {
    const vus = menu(role, ['stock', 'prix', 'catalogue'])
    assert.ok(vus.includes('stock') && !vus.includes('prix') && !vus.includes('catalogue'), role)
  }
})
