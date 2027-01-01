// Le petit matériel est suivi dans l'inventaire outillage. Ses anciennes fiches du parc restent en base (les OR s'en servent),
// mais la page Parc ne les montre plus. Un engin n'est jamais masqué : PR 01 est une pelle, PR01 une perceuse à rail.
const cleCode = code => String(code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "")

/** Numéro de série comparable, "" si c'est un texte (« pas de plaque ») ou s'il est trop court pour être sûr. « numéro moteur : 123456 » donne 123456. */
const cleSerie = serie => { const s = cleCode(String(serie ?? "").split(":").pop()); return s.length >= 5 && /\d{3}/.test(s) ? s : "" }

/** { engins, outils } : outils = PM ou sans catégorie, de même code ou de même série qu'une fiche outillage ({ code, numero_serie }). outillage : null si non lu. */
export function separerOutillage(parc, categories, outillage) {
  if (!outillage || !categories.length) return { engins: parc, outils: [] }
  const codes = new Set(outillage.map(o => cleCode(o.code)).filter(Boolean)), series = new Set(outillage.map(o => cleSerie(o.numero_serie)).filter(Boolean))
  const petitMateriel = new Set(categories.filter(c => /^PM\b/.test(c.nom)).map(c => c.id))
  const estOutil = v => (!v.categorie_id || petitMateriel.has(v.categorie_id)) && (codes.has(cleCode(v.num)) || series.has(cleSerie(v.immat)))
  return { engins: parc.filter(v => !estOutil(v)), outils: parc.filter(estOutil) }
}
