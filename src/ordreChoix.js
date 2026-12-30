// Choix d'un ordre de réparation, communs à l'application et à la tablette d'atelier.
export const OR_STATUTS = {
  ouvert:     { bg: "var(--bg-dbeafe)", text: "var(--bg-1e40af)", label: "Ouvert" },
  en_cours:   { bg: "var(--bg-fef3c7)", text: "var(--bg-92400e)", label: "En cours" },
  en_attente: { bg: "var(--bg-f3e8ff)", text: "var(--bg-6b21a8)", label: "En attente pièces" },
  termine:    { bg: "var(--bg-d1fae5)", text: "var(--bg-065f46)", label: "Terminé" },
  annule:     { bg: "var(--bg-f3f4f6)", text: "var(--bg-555555)", label: "Annulé" },
};

export const PANNE_OPTIONS = ['Fuite hydraulique','Panne moteur','Électrique','Freinage','Transmission','Révision / Entretien','Vidange','Vidange hydraulique','Vidange réducteur',
  'Pneumatique — Remplacement de pneu','Pneumatique — Réparation de pneu'];

export const OR_PRIORITES_CHOIX = [["normale", "Normale"], ["haute", "Haute"], ["urgente", "Urgente"]];
