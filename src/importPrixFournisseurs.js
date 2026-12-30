// Import des prix fournisseurs : analyse pure. Une seule ligne en erreur bloque tout l'import.
import { cellulesEnErreur, lireFeuille, texteCellule } from './feuilleExcel.js'
import { lirePrix } from './prix.js'
import { analyserQuantite } from './quantites.js'

const COLONNES = {
  article: ['sku', 'id', 'reference'], fournisseur: ['fournisseur'], prix: ['prixht', 'prix'],
  devise: ['devise'], delai: ['delaij', 'delai'], qteMin: ['qtemin'], notes: ['notes'],
}

export function analyserPrixFournisseurs(XLSX, feuille, produits) {
  const { lignes, colonnes, repetees } = lireFeuille(XLSX, feuille, COLONNES)
  const erreurs = [
    ...[['article', 'SKU'], ['fournisseur', 'Fournisseur'], ['prix', 'Prix HT']].filter(([k]) => !colonnes[k]).map(([, n]) => `colonne obligatoire manquante : ${n}`),
    ...repetees.map(n => `colonne « ${n} » présente plusieurs fois`),
  ]
  if (erreurs.length) return { prix: [], erreurs }
  if (!lignes.length) return { prix: [], erreurs: ['aucun prix dans le fichier'] }
  const prix = []
  for (const { numero, cellules } of lignes) {
    const texte = k => texteCellule(cellules[k])
    const code = texte('article')
    const produit = produits.find(p => p.id === code) || produits.find(p => (p.name || '').toLowerCase() === code.toLowerCase())
    const lu = lirePrix(cellules.prix?.v)
    const qte = texte('qteMin') ? analyserQuantite(cellules.qteMin.v, { positif: true }) : { valeur: 1 }
    const messages = cellulesEnErreur(cellules).length ? ['cellule en erreur dans Excel'] : [
      !code ? 'SKU manquant' : !produit && `article « ${code} » absent du catalogue`,
      !texte('fournisseur') && 'fournisseur manquant',
      lu.erreur ? `« ${texte('prix')} » : ${lu.erreur}` : !lu.valeur && 'prix manquant ou nul',
      qte.erreur && `Qté min « ${texte('qteMin')} » : ${qte.erreur}`,
    ].filter(Boolean)
    if (messages.length) { erreurs.push(`ligne ${numero} : ${messages.join(', ')}`); continue }
    prix.push({ ligne: numero, articleId: produit.id, articleName: produit.name, fournisseur: texte('fournisseur'), prixHT: lu.valeur,
      devise: texte('devise') || 'EUR', delaiLivraison: parseInt(texte('delai')) || 0, quantiteMin: qte.valeur, notes: texte('notes') })
  }
  return { prix, erreurs }
}
