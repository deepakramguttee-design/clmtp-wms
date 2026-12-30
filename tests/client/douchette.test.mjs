import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DOUCHETTE_VIDE, lireTouche } from '../../src/douchette.js'

/** suite : [[touche, ms depuis la precedente], ...] → resultats rendus. */
const jouer = suite => suite.reduce(({ etat, t, sortis }, [touche, ecart]) => {
  const r = lireTouche(Object.freeze(etat), touche, t + ecart)
  return { etat: r.etat, t: t + ecart, sortis: r.resultat ? [...sortis, r.resultat] : sortis }
}, { etat: DOUCHETTE_VIDE, t: 1000, sortis: [] }).sortis
const frappe = (texte, ms, premier = ms) => [...texte].map((c, i) => [c, i ? ms : premier])
const scan = code => ({ type: 'scan', code })
const saisie = code => ({ type: 'saisie', code })

test('rafale + Entree = scan ; majuscules (Shift) ignorees ; deux scans de suite', () => {
  assert.deepEqual(jouer([...frappe('28400-Z3V', 10), ['Enter', 10]]), [scan('28400-Z3V')])
  assert.deepEqual(jouer([['Shift', 5], ['D', 5], ['1', 5], ['Shift', 5], ['0', 5], ['Enter', 5], ...frappe('A123', 10, 200), ['Enter', 10]]), [scan('D10'), scan('A123')])
})
test('frappe lente, Entree tardive ou code trop court = saisie', () => {
  assert.deepEqual(jouer([...frappe('12345', 150), ['Enter', 150]]), [saisie('12345')])
  assert.deepEqual(jouer([...frappe('12345', 10), ['Enter', 300]]), [saisie('12345')])
  assert.deepEqual(jouer([...frappe('12', 10), ['Enter', 10]]), [saisie('12')])
  assert.deepEqual(jouer([['Enter', 10]]), [])
})
test('frappe abandonnee puis scan : seul le scan est lu', () => {
  assert.deepEqual(jouer([...frappe('12', 150), ...frappe('A1234', 10, 2000), ['Enter', 10]]), [scan('A1234')])
})
test('ralentissement ou touche speciale au milieu : jamais un scan tronque', () => {
  assert.deepEqual(jouer([...frappe('28400', 10), ...frappe('-Z3V', 10, 120), ['Enter', 10]]), [saisie('28400-Z3V')])
  assert.equal(jouer([...frappe('ABC', 10), ['Dead', 10], ...frappe('DEF', 10), ['Enter', 10]])[0].type, 'saisie')
})
test('seuils reglables', () => {
  const o = { ecartMax: 5 }
  let etat = DOUCHETTE_VIDE
  for (const [i, c] of [...'ABCD'].entries()) etat = lireTouche(etat, c, i * 10, o).etat
  assert.equal(lireTouche(etat, 'Enter', 40, o).resultat.type, 'saisie')
})
