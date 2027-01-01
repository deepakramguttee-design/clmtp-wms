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

const ONGLETS = [["claisse_rail", "Claisse Rail"], ["clmtp_sable", "CLMTP"], ["stmf", "STMF"]]

/** OR d'un onglet : un site, ou TOUS. Les anciens OR sans site sont à Sablé. */
export const ordresDeLOnglet = (ordres, onglet) => (onglet === TOUS ? ordres : ordres.filter(o => (o.site_id || "clmtp_sable") === onglet))

/** Onglets de la page des OR et leur nombre : « Tous » d'abord, puis chaque site, même vide. */
export const ongletsSites = ordres => [
  { id: TOUS, label: "Tous", nombre: ordres.length },
  ...ONGLETS.map(([id, label]) => ({ id, label, nombre: ordresDeLOnglet(ordres, id).length })),
]

const NOMS_SITES = { clmtp_sable: "CLMTP SABLÉ", claisse_rail: "CLAISSE RAIL", stmf: "STMF" }

/** Nom du site de l'OR s'il n'est pas du site affiché, sinon "" (un OR ne se modifie que depuis son site). */
export const nomAutreSite = (ordre, siteId) =>
  ordre.site_id && ordre.site_id !== siteId ? NOMS_SITES[ordre.site_id] ?? ordre.site_id : ""
