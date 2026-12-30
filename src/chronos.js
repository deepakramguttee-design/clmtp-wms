// Chronomètres d'un OR : dates, durées, personne à pointer. Sans affichage ni réseau.
import { secondesOuvreesEntre } from "./tempsOuvre.js";
import { cleNom } from "./techniciensOrdre.js";

const JOUR = { day: "2-digit", month: "2-digit", year: "numeric" };
const HEURE = { hour: "2-digit", minute: "2-digit" };

/** Date d'une ligne de temps. Sans heure de départ (heures saisies à la main) : la date saisie, sinon la création. */
export function dateDuTemps({ started_at, date, created_at }, avecHeure = true) {
  if (started_at) {
    const d = new Date(started_at);
    return d.toLocaleDateString("fr-FR", JOUR) + (avecHeure ? ` ${d.toLocaleTimeString("fr-FR", HEURE)}` : "");
  }
  if (date) return String(date).slice(0, 10).split("-").reverse().join("/");
  return created_at ? new Date(created_at).toLocaleDateString("fr-FR", JOUR) : "—";
}

/** Secondes ouvrées d'un chronomètre en marche (ligne de chronos_ordre). */
export const secondesChrono = ({ demarre_le }, maintenant) =>
  demarre_le ? secondesOuvreesEntre(new Date(demarre_le), maintenant) : 0;

const deux = n => String(n).padStart(2, "0");
export const dureeAffichee = s => `${deux(Math.floor(s / 3600))}:${deux(Math.floor((s % 3600) / 60))}:${deux(s % 60)}`;

/** Heures arrêtées de l'historique, plus les secondes des chronomètres en marche. */
export const heuresTotales = (sessions, secondesEnCours) =>
  sessions.filter(s => s.statut !== "en_cours").reduce((n, s) => n + (Number(s.duree_heures) || 0), 0)
  + secondesEnCours.reduce((n, s) => n + s / 3600, 0);

/** Même règle que la base (demarrer_chrono). */
export const peutPointerAutrui = role => ["admin", "magasinier", "responsable_atelier", "responsable_materiel"].includes(role);

/** Fonction nom → vrai si plusieurs comptes portent ce nom. */
export function homonymes(personnes) {
  const cles = new Set(personnes.filter(p => p.homonyme).map(p => cleNom(p.nom)));
  return nom => cles.has(cleNom(nom));
}

/**
 * Qui pointer quand l'OR passe « En cours » : { id } (null : le compte connecté), { refus } à afficher, null si rien à lancer.
 * Un magasinier lance le chronomètre du technicien de l'OR, pas le sien.
 */
export function personneDuPremierDepart(role, ordre, personnes) {
  if (!role || role === "lecteur") return null;
  if (!peutPointerAutrui(role)) return { id: null };
  const memes = personnes.filter(p => cleNom(p.nom) && cleNom(p.nom) === cleNom(ordre.technicien));
  return memes.length === 1 ? { id: memes[0].id }
    : { refus: "Aucun chronomètre lancé : choisissez la personne dans l'onglet « Temps passé »." };
}
