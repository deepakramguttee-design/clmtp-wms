// ── OR PAR MOIS ET PAR ENGIN ─────────────────────────────────────────────────

const MOIS_MONTRES = 12

/** Code de l'engin, sans espace : « PR 04 — PELLE » et « PR04 - PELLE » donnent « PR04 ». Vide si l'engin manque. */
export const codeEngin = machine => String(machine ?? "").split(/\s[-—–]\s/)[0].replace(/\s+/g, "").toUpperCase()

/** Mois d'une date, heure locale : « 2026-12 ». Vide si la date est illisible. */
export function cleMois(date) {
  const d = new Date(date ?? NaN)
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`
}

/** Les 12 derniers mois, du plus ancien au mois en cours : [{ cle, court, long, nombre }]. */
export function ordresParMois(ordres, maintenant = new Date()) {
  const nombres = new Map()
  for (const o of ordres) { const cle = cleMois(o.dateOuverture); nombres.set(cle, (nombres.get(cle) ?? 0) + 1) }
  return Array.from({ length: MOIS_MONTRES }, (_, i) => {
    const d = new Date(maintenant.getFullYear(), maintenant.getMonth() - (MOIS_MONTRES - 1 - i), 1), cle = cleMois(d)
    return { cle, court: d.toLocaleDateString("fr-FR", { month: "short" }), long: d.toLocaleDateString("fr-FR", { month: "long", year: "numeric" }), nombre: nombres.get(cle) ?? 0 }
  })
}

/** Engins les plus réparés : [{ code, nom, nombre }], du plus fréquent au moins fréquent. */
export function enginsRepares(ordres, combien) {
  const engins = new Map()
  for (const o of ordres) {
    const code = codeEngin(o.machine)
    if (!code) continue
    const vu = engins.get(code)
    engins.set(code, { code, nom: vu?.nom ?? o.machine, nombre: (vu?.nombre ?? 0) + 1 })
  }
  return [...engins.values()].sort((a, b) => b.nombre - a.nombre || a.code.localeCompare(b.code)).slice(0, combien)
}

/** OR du mois et de l'engin choisis. mois, engin : "" pour ne pas filtrer. */
export const affinerOrdres = (ordres, { mois = "", engin = "" }) =>
  ordres.filter(o => (!mois || cleMois(o.dateOuverture) === mois) && (!engin || codeEngin(o.machine) === engin))
