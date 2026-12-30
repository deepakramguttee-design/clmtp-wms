// ── DÉBUT DE RÉCEPTION DEPUIS L'ACCUEIL ──────────────────────────────────────
// Dépose le n° de BL dans le brouillon habituel (brouillonReception.js) : la page Entrées / Sorties rouvre alors
// la réception comme n'importe quelle réception laissée en cours. Jamais par-dessus une réception commencée.
import { chargerBrouillon, sauverBrouillon } from "./brouillonReception.js"
import { NUM_BL_MAX, normaliserNumBl } from "./numeroBl.js"
import { estCommencee, modifierEntete, nouvelleListe } from "./receptionScan.js"

/** Réception laissée en cours dans ce navigateur → { enCours, numBl, nbLignes, erreur }. */
export function receptionLaissee(utilisateur, siteId) {
  const { liste, erreur } = chargerBrouillon(utilisateur, siteId)
  if (!liste || !estCommencee(liste)) return { enCours: false, numBl: "", nbLignes: 0, erreur }
  return { enCours: true, numBl: liste.numBl.trim(), nbLignes: liste.lignes.length, erreur }
}

/** → null si la réception est prête à s'ouvrir, sinon le texte à afficher. */
export function commencerReception(utilisateur, siteId, saisie) {
  const numBl = normaliserNumBl(saisie)
  if (!numBl) return "Saisissez d'abord le n° de BL."
  if (numBl.length > NUM_BL_MAX) return `N° de BL trop long (${NUM_BL_MAX} caractères au maximum).`
  if (receptionLaissee(utilisateur, siteId).enCours) return "Une réception est déjà en cours : reprenez-la avant d'en commencer une autre."
  const { liste } = modifierEntete(nouvelleListe(), { numBl })
  return sauverBrouillon(utilisateur, siteId, liste).conserve ? null
    : "Le navigateur n'a pas gardé ce n° de BL. Ouvrez Entrées / Sorties, puis Réception par scan."
}
