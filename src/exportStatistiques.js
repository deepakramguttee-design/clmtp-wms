// Classeur des statistiques. La base rend 0 quand aucune sortie n'avait de prix : on écrit « Sans prix », pas 0 €.
import { largeursColonnes } from './exportPdf.js'
import { SANS_PRIX, arrondiCentimes, prixArticle } from './valeurStock.js'

const nombre = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
export const coutStat = (cout, quantite) => (prixArticle(cout) !== null ? arrondiCentimes(prixArticle(cout)) : nombre(quantite) ? SANS_PRIX : 0)
const COUT = 'Coût FIFO €'

export function feuillesStatistiques(d, { dimension, nomSite }) {
  const qte = r => nombre(r.total_qte), cout = r => coutStat(r.total_cout, r.total_qte), or = r => nombre(r.nb_or)
  return [
    ['Top produits', ['Article', 'Réf', 'Quantité', COUT, 'Nb sorties'], d.topProduits.map(r => [r.article_name, r.article_id, qte(r), cout(r), nombre(r.nb_sorties)])],
    ['Top consommateurs', [dimension === 'technicien' ? 'Technicien' : 'Machine', 'Quantité', COUT, 'Nb OR'], d.conso.map(r => [r.label, qte(r), cout(r), or(r)])],
    ['OR par technicien', ['Technicien', 'Nb OR'], d.orTech.map(r => [r.technicien, or(r)])],
    ['Volume mensuel', ['Mois', 'Quantité', COUT], d.sortiesMensuel.map(r => [r.mois, qte(r), cout(r)])],
    ['OR mensuel', ['Mois', 'Nb OR'], d.orMensuel.map(r => [r.mois, or(r)])],
    ['Répartition site', ['Site', 'Quantité', COUT, 'Nb OR'], d.parSite.map(r => [nomSite(r.site), qte(r), cout(r), or(r)])],
    ['KPI', ['Sorties du mois', 'Valeur consommée €', 'OR du mois', 'Réf la plus demandée', 'Qté réf top'], d.kpi ? [[nombre(d.kpi.sorties_mois), coutStat(d.kpi.cout_mois, d.kpi.sorties_mois), nombre(d.kpi.nb_or_mois), d.kpi.ref_top_name, nombre(d.kpi.ref_top_qte)]] : []],
  ].filter(([, , lignes]) => lignes.length)
}

export function classeurStatistiques(XLSX, donnees, options) {
  const wb = XLSX.utils.book_new(), feuilles = feuillesStatistiques(donnees, options)
  // Un classeur sans feuille ne s'écrit pas : sans donnée, le fichier le dit.
  for (const [nom, entetes, lignes] of feuilles.length ? feuilles : [['Statistiques', ['Aucune donnée sur la période'], []]]) {
    const ws = XLSX.utils.aoa_to_sheet([entetes, ...lignes])
    ws['!cols'] = largeursColonnes([entetes, ...lignes])
    XLSX.utils.book_append_sheet(wb, ws, nom)
  }
  return wb
}
