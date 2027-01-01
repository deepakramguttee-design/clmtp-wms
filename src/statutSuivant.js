export const TOUS = "tous";

// Statut à afficher au clic suivant. Ceux qui n'ont aucun outil sont sautés :
// un tableau vide n'affiche plus son en-tête, donc plus rien à cliquer.
export function statutSuivant(actuel, ordre, presents) {
  const suite = ordre.slice(ordre.indexOf(actuel) + 1);
  return suite.find(statut => presents.includes(statut)) || TOUS;
}
