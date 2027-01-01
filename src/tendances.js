// ── TENDANCES DE LA PAGE ADMINISTRATION ──────────────────────────────────────
// Une période est comparée à la précédente, de même durée et arrêtée à la même heure : sinon la journée en cours
// ferait toujours croire à une baisse. Les durées sont des semaines entières, pour comparer autant de week-ends.
import { estEntreeComptee, estSortieComptee } from "./mouvementsComptes.js"
import { mouvementsNets } from "./retours.js"
import { valeurMouvements } from "./valeurStock.js"

export const PERIODES = [
  { jours: 7, pas: 1, libelle: "7 jours" },
  { jours: 28, pas: 1, libelle: "4 semaines" },
  { jours: 84, pas: 7, libelle: "12 semaines" },
]
export const JOURS_A_LIRE = 2 * Math.max(...PERIODES.map(p => p.jours))
const BASE_MINI = 5 // sous ce nombre, un pourcentage ne veut rien dire : on montre l'écart
const SITE_PAR_DEFAUT = "clmtp_sable" // les anciennes lignes n'ont pas de site

export const siteDe = ligne => ligne.site_id || SITE_PAR_DEFAUT
const minuit = (d, decalage = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + decalage)
const reculer = (d, jours) => { const r = new Date(d); r.setDate(r.getDate() - jours); return r }
const ecartJours = (a, b) => Math.round((minuit(a) - minuit(b)) / 86400000) // arrondi : changement d'heure

/** { debut, fin, debutAvant, finAvant } : la période finit maintenant, la précédente à la même heure. */
export function bornes(jours, maintenant) {
  const debut = minuit(maintenant, 1 - jours)
  return { debut, fin: maintenant, debutAvant: reculer(debut, jours), finAvant: reculer(maintenant, jours) }
}
const entre = (date, debut, fin) => { const d = new Date(date ?? NaN); return d >= debut && d <= fin }

/** Évolution : { sens: "hausse" | "baisse" | "stable" | "inconnu", texte }. comparable : la période d'avant est couverte par les données. */
export function evolution(actuel, avant, { comparable = true, baseMini = BASE_MINI, unite = "" } = {}) {
  if (actuel == null || avant == null) return { sens: "inconnu", texte: "Non lu" }
  if (!comparable) return { sens: "inconnu", texte: "Pas assez de recul" }
  const ecart = Math.round(actuel) - Math.round(avant)
  if (ecart === 0) return { sens: "stable", texte: "Stable" }
  const signe = ecart > 0 ? "+" : "−"
  const taux = Math.round(Math.abs(ecart) / avant * 100)
  const texte = avant < baseMini || taux === 0 ? `${signe}${Math.abs(ecart).toLocaleString("fr-FR")}${unite}` : `${signe}${taux.toLocaleString("fr-FR")} %`
  return { sens: ecart > 0 ? "hausse" : "baisse", texte }
}

/** Date depuis laquelle tous les sites ont des sorties, null s'il en manque un : sinon un site sans historique compterait pour zéro. */
export function reculCommun(premieres) {
  const dates = Object.values(premieres ?? {})
  if (!dates.length || dates.some(d => !d)) return null
  return dates.reduce((a, b) => (new Date(b) > new Date(a) ? b : a))
}

const compter = lignes => lignes.length
const valeur = lignes => valeurMouvements(lignes).total

/** Découpe une liste : total et barres de la période, total et barres de la précédente. */
function mesurer(lignes, dateDe, { jours, pas }, maintenant, calcul = compter) {
  const b = bornes(jours, maintenant)
  const actuelles = lignes.filter(l => entre(dateDe(l), b.debut, b.fin))
  const avant = lignes.filter(l => entre(dateDe(l), b.debutAvant, b.finAvant))
  const ranger = (liste, debut) => {
    const cases = Array.from({ length: jours / pas }, () => [])
    for (const l of liste) cases[Math.floor(ecartJours(new Date(dateDe(l)), debut) / pas)].push(l)
    return cases.map(calcul)
  }
  return { total: calcul(actuelles), avant: calcul(avant), barres: ranger(actuelles, b.debut), barresAvant: ranger(avant, b.debutAvant), lignes: actuelles, lignesAvant: avant }
}

/** Début de chaque barre du graphe : [{ court, long }]. */
export function etiquettes({ jours, pas }, maintenant) {
  const { debut } = bornes(jours, maintenant)
  return Array.from({ length: jours / pas }, (_, i) => {
    const d = minuit(debut, i * pas), jour = d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" })
    return { court: jours === 7 ? d.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric" }) : jour, long: pas === 1 ? d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" }) : `semaine du ${jour}` }
  })
}

const MESURES = [
  { id: "sorties", libelle: "Sorties de pièces" },
  { id: "cout", libelle: "Valeur sortie", euros: true },
  { id: "entrees", libelle: "Entrées" },
  { id: "ouverts", libelle: "OR ouverts" },
  { id: "termines", libelle: "OR terminés" },
]

/**
 * Mesures d'un ou de tous les sites. mouvements, ordres : lignes de la base, ou null si elles n'ont pas été lues.
 * premiers : date de la première sortie et du premier OR ({ mouvements, ordres }) : avant elle, zéro ne veut pas dire « rien ».
 */
export function mesures({ mouvements, ordres, premiers, periode, maintenant }) {
  const { debutAvant } = bornes(periode.jours, maintenant)
  const couvert = date => Boolean(date) && minuit(new Date(date)) <= debutAvant
  const nets = mouvements && mouvementsNets(mouvements)
  const sorties = nets?.filter(estSortieComptee)
  const cree = l => l.created_at
  const donnees = {
    sorties: sorties && mesurer(sorties, cree, periode, maintenant),
    cout: sorties && mesurer(sorties, cree, periode, maintenant, valeur),
    entrees: nets && mesurer(nets.filter(estEntreeComptee), cree, periode, maintenant),
    ouverts: ordres && mesurer(ordres.filter(o => o.statut !== "annule"), cree, periode, maintenant),
    termines: ordres && mesurer(ordres.filter(o => o.statut === "termine"), o => o.date_cloture, periode, maintenant),
  }
  // OR repris des anciens fichiers : terminés, sans date de clôture. On ne sait pas dans quelle période les compter.
  const sansDate = ordres?.filter(o => o.statut === "termine" && !o.date_cloture && new Date(o.created_at) >= debutAvant).length ?? 0
  return MESURES.map(m => {
    const d = donnees[m.id]
    if (!d) return { ...m, total: null, avant: null, barres: [], barresAvant: [], comparable: false, evolution: evolution(null, null) }
    const comparable = couvert(["ouverts", "termines"].includes(m.id) ? premiers.ordres : premiers.mouvements)
    if (m.id === "termines" && sansDate > 0) return {
      ...m, total: d.total || null, avant: null, barres: d.barres, barresAvant: [], comparable: false, sansDate,
      evolution: { sens: "inconnu", texte: "Date de clôture absente" },
    }
    return {
      ...m, sansDate: 0, total: d.total, avant: d.avant, barres: d.barres, barresAvant: d.barresAvant, comparable,
      sansPrix: m.euros ? valeurMouvements(d.lignes).manquants : 0,
      evolution: evolution(d.total, d.avant, { comparable, ...(m.euros && { baseMini: 100, unite: " €" }) }),
    }
  })
}

/**
 * Articles dont les sorties changent le plus : { hausses, baisses, plusSortis }, chacun [{ cle, nom, total, avant, ecart }].
 * On compte des sorties, pas des quantités : des litres et des pièces ne se comparent pas.
 */
export function articlesQuiBougent(mouvements, periode, maintenant, combien) {
  const { lignes, lignesAvant } = mesurer(mouvementsNets(mouvements).filter(estSortieComptee), m => m.created_at, periode, maintenant)
  const articles = new Map()
  const noter = (liste, champ) => {
    for (const m of liste) {
      const cle = `${siteDe(m)} ${m.article_id}`
      const vu = articles.get(cle) ?? { cle, nom: m.article_name || m.article_id, site: siteDe(m), total: 0, avant: 0 }
      articles.set(cle, { ...vu, [champ]: vu[champ] + 1 })
    }
  }
  noter(lignes, "total"); noter(lignesAvant, "avant")
  const tous = [...articles.values()].map(a => ({ ...a, ecart: a.total - a.avant }))
  const tri = (liste, ordre) => [...liste].sort((a, b) => ordre(a, b) || a.nom.localeCompare(b.nom)).slice(0, combien)
  return {
    hausses: tri(tous.filter(a => a.ecart > 0), (a, b) => b.ecart - a.ecart || b.total - a.total),
    baisses: tri(tous.filter(a => a.ecart < 0), (a, b) => a.ecart - b.ecart || b.avant - a.avant),
    plusSortis: tri(tous.filter(a => a.total > 0), (a, b) => b.total - a.total),
  }
}
