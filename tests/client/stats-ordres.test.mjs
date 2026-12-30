// OR par mois et par engin : comptes et filtres de la page des OR.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { affinerOrdres, cleMois, codeEngin, enginsRepares, ordresParMois } from '../../src/statsOrdres.js'

const ORDRES = [
  { id: 1, machine: 'PR 04 — PELLE', dateOuverture: '2026-12-10T08:00:00' },
  { id: 2, machine: 'PR04 - PELLE RR', dateOuverture: '2026-11-02T08:00:00' },
  { id: 3, machine: 'VU 84 - RENAULT MASTER', dateOuverture: '2026-12-01T08:00:00' },
  { id: 4, machine: null, dateOuverture: 'illisible' },
  { id: 5, machine: 'VU 84 - RENAULT MASTER', dateOuverture: '2025-12-31T08:00:00' },
]

test('le code d un engin ne depend ni des espaces ni du tiret', () => {
  assert.deepEqual(['PR 04 — PELLE', 'PR04 - PELLE', 'brouette', null].map(codeEngin), ['PR04', 'PR04', 'BROUETTE', ''])
})

test('12 mois jusqu au mois en cours, sans date illisible ni mois hors periode', () => {
  const mois = ordresParMois(ORDRES, new Date(2026, 11, 30))
  assert.equal(mois.length, 12)
  assert.deepEqual([mois[0].cle, mois[11].cle, mois[10].nombre, mois[11].nombre], ['2026-01', '2026-12', 1, 2])
  assert.equal(mois.reduce((n, m) => n + m.nombre, 0), 3)
  assert.equal(cleMois(null), '')
})

test('engins les plus repares, puis OR du mois et de l engin choisis', () => {
  assert.deepEqual(enginsRepares(ORDRES, 5).map(e => [e.code, e.nombre]), [['PR04', 2], ['VU84', 2]])
  const ids = f => affinerOrdres(ORDRES, f).map(o => o.id)
  assert.deepEqual([ids({}), ids({ engin: 'PR04' }), ids({ mois: '2026-12' }), ids({ mois: '2026-12', engin: 'VU84' })], [[1, 2, 3, 4, 5], [1, 2], [1, 3], [3]])
})
