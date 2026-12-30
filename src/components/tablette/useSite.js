import { useCallback, useRef, useState } from "react"
import { getCatalogueComplet, getOrdresTousSites, getParcVehicules, getStockOverridesSite, listerChargementsRates, reinitialiserChargementsRates } from "../../db.js"

const VIDE = { articles: [], retires: [], stocks: {}, ordres: [], parc: [], pret: false, chargement: false, panne: "" }

/** Données du site en lecture (aucune donnée personnelle), et les OR de tous les sites. Relues à chaque ouverture de session. */
export function useSite(siteId) {
  const [donnees, setDonnees] = useState(VIDE)
  const demande = useRef(0)

  const charger = useCallback(async () => {
    const numero = ++demande.current
    setDonnees(d => ({ ...d, chargement: true, panne: "" }))
    reinitialiserChargementsRates()
    let lues = null
    try {
      lues = await Promise.all([getCatalogueComplet(siteId), getStockOverridesSite(siteId), getOrdresTousSites(), getParcVehicules()])
    } catch { /* annoncé par la panne ci-dessous */ }
    if (numero !== demande.current) return
    const rates = listerChargementsRates()
    if (!lues || rates.length) {
      setDonnees(d => ({ ...d, chargement: false, panne: `Lecture impossible${rates.length ? ` : ${rates.join(", ")}` : ""}. Vérifiez le réseau.` }))
      return
    }
    const [catalogue, stocks, ordres, parc] = lues
    setDonnees({
      articles: catalogue.filter(a => a.actif), retires: catalogue.filter(a => !a.actif), stocks, ordres, parc, pret: true, chargement: false, panne: "",
    })
  }, [siteId])

  const poserOrdre = useCallback(ordre => setDonnees(d => ({
    ...d, ordres: d.ordres.some(o => o.id === ordre.id) ? d.ordres.map(o => (o.id === ordre.id ? ordre : o)) : [ordre, ...d.ordres],
  })), [])
  const poserStocks = useCallback(stocks => setDonnees(d => ({ ...d, stocks: { ...d.stocks, ...stocks } })), [])
  const stockDe = article => donnees.stocks[article.id] ?? article.stock ?? 0

  return { ...donnees, siteId, charger, poserOrdre, poserStocks, stockDe }
}
