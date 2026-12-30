// ── LISTE DES OR : FILTRES ET COMPTES ────────────────────────────────────────

export const TOUS = "tous"

/** OR correspondant au statut et à la recherche (numéro, machine, immatriculation, panne, techniciens). */
export function filtrerOrdres(ordres, statut, recherche) {
  const cherche = recherche.trim().toLowerCase()
  return ordres.filter(o => (statut === TOUS || o.statut === statut)
    && (!cherche || [o.numero, o.machine, o.immat, o.typePanne, o.technicien, o.technicien2, o.technicien3]
      .some(champ => String(champ ?? "").toLowerCase().includes(cherche))))
}

/** Filtres et leur nombre d'OR : « Tous » d'abord, puis chaque statut. statuts : { idStatut: { label } }. */
export const filtresOrdres = (ordres, statuts) => [
  { id: TOUS, label: "Tous", nombre: ordres.length },
  ...Object.entries(statuts).map(([id, { label }]) => ({ id, label, nombre: ordres.filter(o => o.statut === id).length })),
]
