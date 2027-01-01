// Le petit matériel est suivi dans l'inventaire outillage. Ses anciennes fiches du parc restent en base (les OR s'en servent),
// mais la page Parc ne les montre plus. Un engin n'est jamais masqué : PR 01 est une pelle, PR01 une perceuse à rail.
const cleCode = code => String(code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "")

/** { engins, outils } : outils = PM ou sans catégorie, de même code qu'une fiche outillage. codes : null si non lus. */
export function separerOutillage(parc, categories, codes) {
  if (!codes || !categories.length) return { engins: parc, outils: [] }
  const connus = new Set(codes.map(cleCode).filter(Boolean))
  const petitMateriel = new Set(categories.filter(c => /^PM\b/.test(c.nom)).map(c => c.id))
  const estOutil = v => (!v.categorie_id || petitMateriel.has(v.categorie_id)) && connus.has(cleCode(v.num))
  return { engins: parc.filter(v => !estOutil(v)), outils: parc.filter(estOutil) }
}
