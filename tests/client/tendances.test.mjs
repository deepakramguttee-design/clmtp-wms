// Tendances de la page Administration : périodes comparables, pas de pourcentage trompeur, retours déduits.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PERIODES, articlesQuiBougent, bornes, etiquettes, evolution, mesures, reculCommun } from '../../src/tendances.js'

const MAINTENANT = new Date(2026, 11, 30, 15, 0)
const SEMAINE = PERIODES[0]
const le = (jour, heure = 10, mois = 11) => new Date(2026, mois, jour, heure).toISOString()
let id = 0
const sortie = (date, plus) => ({ id: ++id, type: 'sortie', article_id: 'A', article_name: 'Filtre', quantite: 1, site_id: 'stmf', created_at: date, ...plus })
const ANCIEN = { mouvements: le(1, 10, 0), ordres: le(1, 10, 0) }
const lire = (mouvements, ordres = [], plus) => Object.fromEntries(mesures({ mouvements, ordres, premiers: ANCIEN, periode: SEMAINE, maintenant: MAINTENANT, ...plus }).map(m => [m.id, m]))

test('la période d avant a la même durée et s arrête à la même heure', () => {
  const b = bornes(7, MAINTENANT)
  assert.deepEqual([b.debut, b.debutAvant, b.finAvant], [new Date(2026, 11, 24), new Date(2026, 11, 17), new Date(2026, 11, 23, 15)])
  const m = lire([sortie(le(30)), sortie(le(23, 14)), sortie(le(23, 18)), sortie(le(16))])
  assert.deepEqual([m.sorties.total, m.sorties.avant], [1, 1])
})
test('chaque période compte des semaines entières, une étiquette par barre', () => {
  for (const p of PERIODES) {
    assert.equal(p.jours % 7, 0)
    assert.equal(etiquettes(p, MAINTENANT).length, lire([], [], { periode: p }).sorties.barres.length)
  }
})
test('les barres font le total, changement d heure compris', () => {
  const fin = new Date(2026, 9, 28, 15), liste = Array.from({ length: 28 }, (_, i) => sortie(new Date(2026, 9, 1 + i, i % 2 ? 0 : 14, 30).toISOString()))
  const s = lire(liste, [], { periode: PERIODES[1], maintenant: fin }).sorties
  assert.equal(s.total, 28)
  assert.deepEqual(s.barres, Array(28).fill(1))
})
test('évolution : pourcentage, écart si la base est petite, stable, sans recul', () => {
  assert.deepEqual(evolution(15, 10), { sens: 'hausse', texte: '+50 %' })
  assert.deepEqual(evolution(5, 10), { sens: 'baisse', texte: '−50 %' })
  assert.deepEqual(evolution(8, 2), { sens: 'hausse', texte: '+6' })
  assert.deepEqual(evolution(3, 0), { sens: 'hausse', texte: '+3' })
  assert.equal(evolution(4, 4).sens, 'stable')
  assert.equal(evolution(4, 0, { comparable: false }).sens, 'inconnu')
})
test('historique trop court : aucune tendance annoncée', () => {
  const m = lire([sortie(le(29))], [], { premiers: { mouvements: le(20), ordres: null } })
  assert.equal(m.sorties.evolution.sens, 'inconnu'); assert.equal(m.ouverts.evolution.sens, 'inconnu')
})
test('3 sites réunis : un site sans historique suffit à ne rien comparer', () => {
  assert.equal(reculCommun({ claisse_rail: le(29, 10, 4), stmf: le(30, 10, 4), clmtp_sable: null }), null)
  assert.equal(reculCommun({ claisse_rail: le(29, 10, 4), clmtp_sable: le(28) }), le(28))
  assert.equal(reculCommun(null), null)
  const m = lire([], [], { premiers: { mouvements: reculCommun({ stmf: le(29, 10, 4), clmtp_sable: null }), ordres: null } })
  assert.equal(m.sorties.evolution.texte, 'Pas assez de recul')
})
test('pièce rendue déduite, corrections ignorées, valeur sans prix signalée', () => {
  const rendue = sortie(le(29)), payee = sortie(le(29), { quantite: 2, cout_fifo: 30 })
  const m = lire([rendue, payee, sortie(le(28)), sortie(le(28), { reference: 'INVENTAIRE' }), { ...sortie(le(30)), type: 'entree', retour_de: rendue.id }])
  assert.deepEqual([m.sorties.total, m.entrees.total, m.cout.total, m.cout.sansPrix], [2, 0, 30, 1])
})
test('OR : ouverts à la création, terminés à la clôture, annulés exclus', () => {
  const m = lire([], [
    { statut: 'termine', created_at: le(1), date_cloture: le(29) }, { statut: 'termine', created_at: le(28), date_cloture: null },
    { statut: 'annule', created_at: le(28) }, { statut: 'en_cours', created_at: le(28) }])
  assert.deepEqual([m.ouverts.total, m.termines.total], [2, 1])
})
test('OR terminés sans date de clôture : ni zéro ni tendance, leur nombre est dit', () => {
  const sansDate = { statut: 'termine', created_at: le(28), date_cloture: null }
  const seuls = lire([], [sansDate, sansDate]).termines
  assert.deepEqual([seuls.total, seuls.sansDate, seuls.evolution], [null, 2, { sens: 'inconnu', texte: 'Date de clôture absente' }])
  const melange = lire([], [sansDate, { ...sansDate, date_cloture: le(29) }]).termines
  assert.deepEqual([melange.total, melange.sansDate, melange.evolution.sens], [1, 1, 'inconnu'])
  const ancien = lire([], [{ ...sansDate, created_at: le(1, 10, 1) }]).termines // ouvert avant les deux périodes : ne bloque pas
  assert.deepEqual([ancien.total, ancien.sansDate], [0, 0])
})
test('lecture en panne : pas de zéro à la place du chiffre', () => {
  const m = lire(null, null)
  assert.deepEqual([m.sorties.total, m.termines.total, m.cout.evolution.sens], [null, null, 'inconnu'])
  assert.equal(m.sorties.evolution.texte, 'Non lu')
})
test('articles en hausse et en baisse, sans mélanger les sites', () => {
  const r = articlesQuiBougent([sortie(le(29)), sortie(le(28)), sortie(le(20), { article_id: 'B', article_name: 'Huile' }), sortie(le(29), { site_id: null })], SEMAINE, MAINTENANT, 5)
  assert.deepEqual(r.hausses.map(a => [a.nom, a.site, a.ecart]), [['Filtre', 'stmf', 2], ['Filtre', 'clmtp_sable', 1]])
  assert.deepEqual(r.baisses.map(a => [a.nom, a.ecart]), [['Huile', -1]])
  assert.equal(r.plusSortis.length, 2)
})
