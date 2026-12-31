// ── CONNEXION PAR IDENTIFIANT ────────────────────────────────────────────────
// Supabase ne connaît que des emails : un identifiant « l.roussel » y est enregistré comme
// l.roussel@identifiant.invalid. Le domaine .invalid est réservé : personne ne peut y recevoir de message.

export const DOMAINE = "identifiant.invalid"
const FORME = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/
const LONGUEUR_MIN = 3
const LONGUEUR_MAX = 30
export const MOT_DE_PASSE_MIN = 8 // imposé aussi par create-auth-user

const sansAccent = texte => texte.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
const nettoyer = saisie => sansAccent(String(saisie ?? "").trim().toLowerCase())

/** Ce qui est tapé (identifiant ou email) → l'email connu de Supabase. */
export function emailDeConnexion(saisie) {
  const texte = String(saisie ?? "").trim().toLowerCase()
  return texte.includes("@") ? texte : `${nettoyer(texte)}@${DOMAINE}`
}

/** L'email connu de Supabase → ce que la personne tape pour se connecter. */
export const nomDeConnexion = email => estIdentifiant(email) ? email.slice(0, -DOMAINE.length - 1) : (email ?? "")

export const estIdentifiant = email => String(email ?? "").endsWith(`@${DOMAINE}`)

/** Raison du refus à la création d'un compte, ou "" si la saisie convient. */
export function refusConnexion(saisie) {
  const texte = String(saisie ?? "").trim()
  if (!texte) return "Saisissez un identifiant ou un email."
  if (texte.includes("@")) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(texte) ? "" : "Cet email n'est pas complet."
  const id = nettoyer(texte)
  if (id.length < LONGUEUR_MIN || id.length > LONGUEUR_MAX) return `L'identifiant doit avoir de ${LONGUEUR_MIN} à ${LONGUEUR_MAX} caractères.`
  return FORME.test(id) ? "" : "L'identifiant ne prend que des lettres, des chiffres, et un point ou un tiret entre deux."
}

/** « Ludovic », « Roussel » → « l.roussel ». */
export function proposerIdentifiant(prenom, nom) {
  const [p, n] = [prenom, nom].map(t => nettoyer(t).replace(/[^a-z0-9]/g, ""))
  return p && n ? `${p[0]}.${n}`.slice(0, LONGUEUR_MAX) : ""
}

export const COMPTE_DESACTIVE = "Votre compte est désactivé. Adressez-vous à un administrateur."

/** Erreur de connexion de Supabase → phrase affichée. */
export function messageConnexion(erreur) {
  if (erreur.code === "user_banned" || /banned/i.test(erreur.message)) return COMPTE_DESACTIVE
  return erreur.status === 400 ? "Identifiant ou mot de passe incorrect." : "La connexion a échoué. Vérifiez le réseau, puis réessayez."
}
