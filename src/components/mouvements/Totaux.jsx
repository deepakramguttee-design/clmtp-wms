import { useEffect, useState } from "react"
import { compterSite } from "../../historique.js"
import { estEntreeComptee, estSortieComptee } from "../../mouvementsComptes.js"
import { formatQuantite, sommeQuantites } from "../../quantites.js"
import { mouvementsNets } from "../../retours.js"

/**
 * Chiffres en tête de page. Le nombre de mouvements vient de la base. Les quantités sont additionnées sur les
 * mouvements chargés (500 au plus) : tant que ce n'est pas tout l'historique, l'écran le dit.
 */
export default function Totaux({ mouvements, siteId }) {
  const [total, setTotal] = useState(null) // null : pas encore lu, ou lecture en panne
  const charges = mouvements.length
  useEffect(() => {
    let actif = true
    compterSite(siteId).then(n => { if (actif) setTotal(n) }, () => { if (actif) setTotal(null) })
    return () => { actif = false }
  }, [siteId, charges])

  const jour = new Date().toDateString()
  const nets = mouvementsNets(mouvements)
  const somme = garder => formatQuantite(sommeQuantites(nets.filter(garder).map(m => m.quantite)))
  const portee = total !== null && total <= charges ? "" : `sur les ${formatQuantite(charges)} derniers`
  const chiffres = [
    ["Mouvements", formatQuantite(total ?? charges), total === null ? portee : ""],
    ["Aujourd'hui", mouvements.filter(m => new Date(m.created_at || m.date).toDateString() === jour).length, ""],
    ["Quantité entrée", somme(estEntreeComptee), portee], ["Quantité sortie", somme(estSortieComptee), portee],
  ]
  return <dl className="mvt-totaux">{chiffres.map(([nom, valeur, note]) => <div key={nom}><dt>{nom}</dt><dd>{valeur}{note && <small>{note}</small>}</dd></div>)}</dl>
}
