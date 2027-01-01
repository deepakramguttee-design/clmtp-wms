// Mouvements comptés comme de vraies entrées ou sorties. Même règle que les statistiques de la base :
// les corrections écrites par le serveur restent dans l'historique mais ne sont pas de l'activité, et une pièce rendue n'est pas une entrée.
import { estRetour } from "./retours.js";

export const REFERENCES_CORRECTION = ["INVENTAIRE", "REPRISE"];
const estCompte = (m, type) => m.type === type && !estRetour(m) && !REFERENCES_CORRECTION.includes(m.reference ?? "");

export const estEntreeComptee = m => estCompte(m, "entree");
export const estSortieComptee = m => estCompte(m, "sortie");
