// Techniciens d'un OR : noms proposés, doublon refusé, emplacement libre. Sans affichage ni réseau.

/** Deux écritures du même nom (casse, espaces) donnent la même clé. */
export const cleNom = nom => String(nom ?? "").normalize("NFC").replace(/\s+/g, "").toLocaleLowerCase("fr");
const propre = nom => String(nom ?? "").trim().replace(/\s+/g, " ");

/** Comme la base (wms_verifier_acces) : tout compte sauf le lecteur modifie un OR. */
export const peutModifierOrdre = role => Boolean(role) && role !== "lecteur";

const ROLES_VERROUILLES = ["technicien", "magasinier", "magasinier_preparateur", "lecteur"]; // lecteur : compte de la tablette
const DELAI_VERROU_MS = 24 * 3600 * 1000;

/** Comme la base (wms_refuser_or_verrouille) : 24 h après « Terminé », ces rôles consultent l'OR sans le modifier. */
export const ordreVerrouille = (ordre, role, maintenant = Date.now()) => ordre.statut === "termine" && ROLES_VERROUILLES.includes(role)
  && maintenant - new Date(ordre.dateCloture ?? ordre.dateOuverture).getTime() >= DELAI_VERROU_MS;

/**
 * Noms à proposer : les personnes du site (lister_personnes), puis les noms déjà portés par ses OR, même anciens.
 */
export function nomsTechniciens(personnes = [], ordres = []) {
  const noms = [
    ...personnes.map(p => p.nom),
    ...ordres.flatMap(equipeOrdre),
  ].map(propre).filter(Boolean);
  const uniques = new Map();
  for (const nom of noms) if (!uniques.has(cleNom(nom))) uniques.set(cleNom(nom), nom);
  return [...uniques.values()].sort((a, b) => a.localeCompare(b, "fr"));
}

export const PLACES_TECHNICIEN = [["technicien", "Technicien"], ["technicien2", "2e technicien"], ["technicien3", "3e technicien"]];

/** Noms portés par un OR, dans l'ordre des places, sans les places vides. */
export const equipeOrdre = ordre => PLACES_TECHNICIEN.map(([champ]) => ordre[champ]).filter(Boolean);
export const texteEquipe = ordre => equipeOrdre(ordre).join(", ");

/** Champ à remplir par « Ajouter un technicien », null si les trois places sont prises. */
export const placeLibre = ordre => PLACES_TECHNICIEN.map(([champ]) => champ).find(champ => !cleNom(ordre[champ])) ?? null;

/** Sans 2e technicien, le 3e prend sa place. */
export const avancerTechniciens = ordre =>
  !cleNom(ordre.technicien2) && cleNom(ordre.technicien3) ? { ...ordre, technicien2: ordre.technicien3, technicien3: "" } : ordre;

/** { nom } prêt à enregistrer, ou { refus } à afficher. */
export function choisirTechnicien(ordre, champ, saisie) {
  const nom = propre(saisie);
  if (!nom) return { refus: "Indiquez un nom." };
  const pris = PLACES_TECHNICIEN.some(([autre]) => autre !== champ && cleNom(ordre[autre]) === cleNom(nom));
  return pris ? { refus: `${nom} est déjà sur cet ordre.` } : { nom };
}

/** Une même personne occupe deux places ? */
export const equipeEnDouble = ordre => new Set(equipeOrdre(ordre).map(cleNom)).size < equipeOrdre(ordre).length;
