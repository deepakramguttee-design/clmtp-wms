// ── ACCUEIL MAGASIN : CALCULS ────────────────────────────────────────────────
// Fonctions pures, sur les données déjà chargées par l'application.

import { nommerBl } from "./numeroBl.js"
import { libelleMouvement } from "./destination.js"
import { estEntreeComptee, estSortieComptee } from "./mouvementsComptes.js"
import { estRetour, mouvementsNets } from "./retours.js"

export const REPERE_MINIMUM = 66 // % de la jauge où se trouve le trait du minimum
const REMPLISSAGE_MIN = 3        // % : un stock à zéro garde un repère rouge visible
const CHARGEMENT_MAX = 500       // plafond de getMouvementsSite (db.js)
const JOURS = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"]
const JOURS_OUVRES = 5

/** Jauge d'un article : { remplissage en %, niveau }. Le minimum tombe toujours sur REPERE_MINIMUM. */
export function jauge(stock, minimum) {
  const niveau = stock <= 0 ? "rupture" : stock < minimum ? "bas" : "ok"
  const part = minimum > 0 ? (stock / minimum) * REPERE_MINIMUM : 100
  return { remplissage: Math.max(REMPLISSAGE_MIN, Math.min(100, part)), niveau }
}

/**
 * Articles sous leur minimum, même règle que la page « À commander » (StockCritique.jsx) : sans minimum, pas
 * d'alerte ; un article qui a des équivalents reste acceptable jusqu'à son seuil d'équivalence.
 * → { articles: [{ id, nom, fournisseur, stock, minimum }] du plus urgent au moins urgent, avecMinimum }.
 */
export function articlesACommander(products, { stockOverrides, seuilsOverrides, equivalences }) {
  const suivis = products.map(p => ({
    id: p.id, nom: p.name || p.id, fournisseur: p.fournisseur || "",
    stock: stockOverrides[p.id] ?? p.stock ?? 0,
    minimum: seuilsOverrides[p.id]?.seuil_min ?? p.min ?? 0,
  })).filter(a => a.minimum > 0)
  const couvert = a => {
    const seuil = seuilsOverrides[a.id]?.seuil_min_equivalence ?? 0
    return a.stock !== 0 && Boolean(equivalences[a.id]?.length) && seuil > 0 && a.stock >= seuil
  }
  const articles = suivis.filter(a => a.stock < a.minimum && !couvert(a))
    .sort((a, b) => a.stock / a.minimum - b.stock / b.minimum)
  return { articles, avecMinimum: suivis.length }
}

const dateDe = m => new Date(m.created_at || m.date)

/**
 * Nombre d'entrées et de sorties par jour, du lundi au vendredi de la semaine de maintenant ; samedi et
 * dimanche seulement s'il s'y est passé quelque chose. On compte des mouvements, pas des quantités : des mètres
 * et des pièces ne s'additionnent pas. incomplet : la semaine dépasse les mouvements chargés.
 */
export function totauxSemaine(mouvements, maintenant) {
  const [annee, mois, jour] = [maintenant.getFullYear(), maintenant.getMonth(), maintenant.getDate()]
  const lundi = jour - ((maintenant.getDay() + 6) % 7)
  const debuts = Array.from({ length: 8 }, (_, i) => new Date(annee, mois, lundi + i)) // minuit local, changement d'heure compris
  const nets = mouvementsNets(mouvements)
  const tous = JOURS.map((nom, i) => {
    const duJour = nets.filter(m => dateDe(m) >= debuts[i] && dateDe(m) < debuts[i + 1])
    return { nom, entrees: duJour.filter(estEntreeComptee).length, sorties: duJour.filter(estSortieComptee).length }
  })
  const jours = tous.filter((j, i) => i < JOURS_OUVRES || j.entrees + j.sorties > 0)
  const total = champ => tous.reduce((n, j) => n + j[champ], 0)
  return {
    jours, entrees: total("entrees"), sorties: total("sorties"),
    incomplet: mouvements.length >= CHARGEMENT_MAX && mouvements.every(m => dateDe(m) >= debuts[0]),
  }
}

/** Les derniers mouvements, prêts à afficher. L'heure pour aujourd'hui, sinon la date. */
export function derniersMouvements(mouvements, maintenant, nombre) {
  return [...mouvements].sort((a, b) => dateDe(b) - dateDe(a)).slice(0, nombre).map(m => {
    const date = dateDe(m)
    const quand = date.toDateString() === maintenant.toDateString()
      ? date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })
      : date.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" })
    return {
      id: m.id, quand, entree: m.type === "entree", quantite: m.quantite,
      nom: m.article_name || m.article_id || "Article inconnu",
      origine: estRetour(m) ? ["Retour", libelleMouvement(m).replace(/^Pièce rendue( — )?/, "")].filter(Boolean).join(", ") : m.num_bl ? nommerBl(m.num_bl) : m.reference || m.motif || "",
    }
  })
}
