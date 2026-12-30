// Lignes d'une demande de devis. Prix inconnu = case vide à remplir. La base, elle, exige un nombre et garde 0.
import { arrondiCentimes, prixArticle, valoriser } from './valeurStock.js'

export const nouvelleLigne = source => ({ _key: Date.now(), reference: '', designation: '', quantite: 1, prix_unitaire: '', montant_ligne: 0, source })

/** Ligne relue de la base : le 0 d'un prix jamais saisi redevient une case vide. */
export const ligneRelue = l => ({ ...l, prix_unitaire: prixArticle(l.prix_unitaire) ?? '' })

/** Prix à mettre dans la case quand on choisit un article ; null = ne pas toucher à la saisie. */
export function prixPropose(ligne, prix) {
  if (prixArticle(prix) !== null) return prixArticle(prix)
  return ligne._badge ? '' : null // le prix venait de l'article choisi juste avant
}

/** Montant de la ligne, ou null si le prix est inconnu. */
export function montantLigne(l) {
  const prix = prixArticle(l.prix_unitaire)
  return prix === null ? null : arrondiCentimes((parseFloat(l.quantite) || 0) * prix)
}

export function totauxCommande(lignes) {
  const { manquants, quantiteConnue } = valoriser(lignes.map(l => [parseFloat(l.quantite) || 0, prixArticle(l.prix_unitaire)]))
  const ht = arrondiCentimes(lignes.reduce((t, l) => t + (montantLigne(l) ?? 0), 0)), tva = arrondiCentimes(ht * 0.2)
  return { ht, tva, ttc: arrondiCentimes(ht + tva), manquants, connu: quantiteConnue > 0 }
}
