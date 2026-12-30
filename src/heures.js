// Heures d'un OR : droits, contrôle des saisies, messages. Sans affichage ni réseau. La base revalide tout.
import { cleNom } from "./techniciensOrdre.js";
import { peutPointerAutrui, personneDuPremierDepart } from "./chronos.js";
import { heuresOuvreesEntre } from "./tempsOuvre.js";

export const TYPES_TRAVAIL = ["Révision", "Panne", "Remplacement pneu", "Autre"]; // liste fermée côté base (saisir_heures)
export const MOI = "moi";
const DUREE_MAX = 24;
const JOUR_MS = 86400000, HEURE_MS = 3600000;

const deux = n => String(n).padStart(2, "0");
const dateLocale = d => `${d.getFullYear()}-${deux(d.getMonth() + 1)}-${deux(d.getDate())}`;

/** Même règle que la base (wms_heures_modifiables) : la personne de la ligne, ou son nom sur une ancienne ligne. */
export function peutChangerHeures(role, compte, session) {
  if (peutPointerAutrui(role)) return true;
  if (!role || role === "lecteur" || !compte) return false;
  if (session.personne_id != null) return String(session.personne_id) === String(compte.id);
  const nom = cleNom(session.technicien);
  return nom !== "" && nom === cleNom(`${compte.prenom ?? ""} ${compte.nom ?? ""}`);
}

/** Formulaire vide. personne : MOI, un id de compte en texte, ou "" (à choisir). */
export function saisieInitiale(role, ordre, personnes, maintenant = new Date()) {
  const depart = peutPointerAutrui(role) ? personneDuPremierDepart(role, ordre, personnes)?.id : null;
  const personne = peutPointerAutrui(role) ? String(depart ?? "") : MOI;
  return { date: dateLocale(maintenant), type: TYPES_TRAVAIL[0], mode: "fin", debut: "", fin: "", heures: "0", minutes: "0", note: "", personne };
}

// → { duree } en heures, 2 décimales, ou { refus }.
function lireDuree(heures, minutes) {
  const h = String(heures ?? "").trim() || "0", m = String(minutes ?? "").trim() || "0";
  if (!/^\d+$/.test(h) || !/^\d+$/.test(m) || Number(m) > 59) return { refus: "Durée illisible : des heures entières, et des minutes de 0 à 59." };
  const duree = Math.round((Number(h) + Number(m) / 60) * 100) / 100;
  if (duree <= 0) return { refus: "La durée doit être supérieure à 0." };
  return duree > DUREE_MAX ? { refus: "La durée ne peut pas dépasser 24 heures." } : { duree };
}

function lireHoraires({ date, debut, fin }) {
  if (!debut || !fin) return { refus: "Indiquez l'heure de début et de fin." };
  const d = new Date(`${date}T${debut}:00`);
  const f = new Date(`${date}T${fin}:00`);
  const apres = f <= d ? new Date(f.getTime() + JOUR_MS) : f; // travail qui passe minuit
  const duree = heuresOuvreesEntre(d, apres);
  return duree > 0 ? { duree, debut: d.toISOString(), fin: apres.toISOString() }
    : { refus: "La durée ouvrée est nulle : vérifiez les heures saisies, ou choisissez « Durée directe »." };
}

function lireDureeDirecte({ date, debut, heures, minutes }) {
  const lue = lireDuree(heures, minutes);
  if (lue.refus || !debut) return { ...lue, debut: null, fin: null };
  const d = new Date(`${date}T${debut}:00`);
  return { ...lue, debut: d.toISOString(), fin: new Date(d.getTime() + lue.duree * HEURE_MS).toISOString() };
}

/** → { heures } à donner à saisirHeures, ou { refus } à afficher. */
export function lireSaisie(form) {
  if (!form.date) return { refus: "Indiquez la date." };
  if (!form.personne) return { refus: "Choisissez la personne qui a travaillé." };
  const { refus, duree, debut, fin } = form.mode === "fin" ? lireHoraires(form) : lireDureeDirecte(form);
  if (refus) return { refus };
  const personneId = form.personne === MOI ? null : Number(form.personne);
  return { heures: { date: form.date, duree, note: form.note.trim(), type: form.type, debut, fin, personneId } };
}

const jourDe = s => (s.date ? String(s.date).slice(0, 10) : dateLocale(new Date(s.started_at || s.created_at)));

export function correctionInitiale(session) {
  const minutes = Math.round((Number(session.duree_heures) || 0) * 60);
  return { date: jourDe(session), heures: String(Math.floor(minutes / 60)), minutes: String(minutes % 60), note: session.description || "" };
}

/** La date d'un chronomètre est celle de son départ : la base refuse de la changer. */
export const dateModifiable = session => !session.started_at;

/** → { correction: { duree, date, note } } (null : inchangé), ou { refus }. */
export function lireCorrection(form, session) {
  const avant = correctionInitiale(session);
  if (!form.date) return { refus: "Indiquez la date." };
  const memeDuree = form.heures === avant.heures && form.minutes === avant.minutes;
  const lue = lireDuree(form.heures, form.minutes);
  if (lue.refus) return lue;
  const date = dateModifiable(session) && form.date !== avant.date ? form.date : null;
  const note = form.note.trim() !== avant.note.trim() ? form.note.trim() : null;
  if (memeDuree && date === null && note === null) return { refus: "Rien n'a changé." };
  // 2,34 h s'affiche 2 h 20 : non touchée, la durée garde sa valeur exacte.
  return { correction: { duree: memeDuree ? Number(session.duree_heures) : lue.duree, date, note } };
}

const REFUS = {
  DATE_TROP_ANCIENNE: () => "Ce jour date de plus de 31 jours : demandez à un magasinier ou à un administrateur.",
  JOUR_DEPASSE: e => `${e.message}. Vérifiez la durée, ou les autres heures de ce jour.`,
  ORDRE_CLOS: () => "Cet ordre est clos : rouvrez-le pour ajouter, corriger ou supprimer des heures.",
};

/** Texte d'un échec. Un résultat inconnu n'est jamais annoncé comme « non enregistré ». */
export function texteEchec(erreur) {
  if (erreur.code === "PGRST202") return "Rien n'a été enregistré. La mise à jour de la base doit d'abord être appliquée.";
  if (erreur.resultatInconnu) return erreur.message;
  return `Rien n'a été enregistré. ${REFUS[erreur.hint]?.(erreur) ?? erreur.message ?? ""}`.trim();
}
