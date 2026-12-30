// Formulaire « Entrées / Sorties » : logique de src/saisieMouvement.js.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyserLignes, chercherArticles, demandeMouvement, INFOS_VIDES, nouvelleLigne } from '../../src/saisieMouvement.js'

const A = { id: 'A1', name: 'Filtre à huile', fournisseur: 'KRAMP', stock: 4 }, B = { id: 'B2', name: 'Joint', stock: 1 }
const ligne = (article, quantite, prix = '') => ({ ...nouvelleLigne(), article, quantite, prix })

test('chercherArticles : nom, code ou fournisseur, sans accents, deux lettres au moins', () => {
  assert.deepEqual(chercherArticles([A, B], 'filtre a').map(x => x.id), ['A1'])
  assert.deepEqual(chercherArticles([A, B], 'kramp').map(x => x.id), ['A1'])
  assert.deepEqual(chercherArticles([A, B], 'b2').map(x => x.id), ['B2'])
  assert.equal(chercherArticles([A, B], 'f').length, 0)
})

test("analyserLignes : une ligne incomplète ou illisible bloque tout l'envoi", () => {
  assert.equal(analyserLignes([ligne(A, '2')], 'sortie').avis, '')
  assert.equal(analyserLignes([ligne(A, '2'), nouvelleLigne()], 'sortie').avis, '') // ligne vide ajoutée par erreur
  assert.equal(analyserLignes([ligne(A, '2'), nouvelleLigne()], 'sortie').valides.length, 1)
  assert.match(analyserLignes([nouvelleLigne()], 'sortie').avis, /article/)
  assert.match(analyserLignes([ligne(A, '2'), ligne(B, 'x')], 'sortie').avis, /Joint/)
  assert.match(analyserLignes([ligne(A, '')], 'sortie').avis, /quantité/)
  assert.match(analyserLignes([ligne(A, '2'), { ...nouvelleLigne(), recherche: 'joi', quantite: '3' }], 'sortie').avis, /joi/)
  assert.match(analyserLignes([ligne(A, '2', '-4')], 'entree').avis, /prix/)
  assert.equal(analyserLignes([ligne(A, '2', '-4')], 'sortie').avis, '') // le prix ne concerne pas une sortie
})

test('demandeMouvement : une sortie part sans prix, sans motif et sans n° de bon', () => {
  const infos = { ...INFOS_VIDES, motif: 'Autre', reference: 'R1', numBdc: 'BDC', numBl: 'BL' }
  const d = demandeMouvement('sortie', [ligne(A, '2', '12,5')], infos, { type: 'autre', texte: 'x' })
  assert.deepEqual(d.communs, { type: 'sortie', motif: '', reference: '', numBdc: '', numBl: '', destination: { type: 'autre', texte: 'x' } })
  assert.deepEqual(d.lignes, [{ articleId: 'A1', articleName: 'Filtre à huile', fournisseur: 'KRAMP', quantite: 2, stockInitial: 4, prixUnitaire: null }])
})

test('demandeMouvement : une entrée garde tout', () => {
  const infos = { motif: 'Retour client', reference: 'R1', numBdc: 'BDC', numBl: 'BL' }
  const d = demandeMouvement('entree', [ligne(A, '1,5', '12,5')], infos, { type: 'or', id: 1 })
  assert.deepEqual(d.communs, { type: 'entree', ...infos, destination: null })
  assert.equal(d.lignes[0].prixUnitaire, 12.5); assert.equal(d.lignes[0].quantite, 1.5)
})

test("prix à l'unité : 4 décimales seulement si elles servent", async () => {
  const { formatPrixUnitaire } = await import('../../src/montants.js')
  assert.match(formatPrixUnitaire(1234.5), /^1\s234,50\s€$/)
  assert.match(formatPrixUnitaire(0.0125), /^0,0125\s€$/)
})

test('« RETOUR » est une référence réservée, pour une entrée seulement', async () => {
  const { avisInfos } = await import('../../src/saisieMouvement.js')
  for (const reference of ['RETOUR', ' retour ']) assert.match(avisInfos('entree', { ...INFOS_VIDES, reference }), /réservé.*Rendre une pièce/s)
  assert.equal(avisInfos('entree', { ...INFOS_VIDES, reference: 'RETOUR-12' }), '')
  assert.equal(avisInfos('sortie', { ...INFOS_VIDES, reference: 'RETOUR' }), '')
})
