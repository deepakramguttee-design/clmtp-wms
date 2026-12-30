import { ordresEnCours } from "../../accueilAtelier.js"
import MesChronos from "./MesChronos.jsx"

export default function AccueilTablette({ s, site, onAller }) {
  const enCours = ordresEnCours(site.ordres).length
  return (
    <div className="tel tab-accueil">
      <div className="tab-tuiles">
        <button type="button" className="tel-scanner" onClick={() => onAller("sortie")}><span aria-hidden="true" className="tel-barres"/>Sortir une pièce</button>
        <button type="button" onClick={() => onAller("retour")}>Rendre une pièce<small>Pièce sortie, non utilisée</small></button>
        <button type="button" onClick={() => onAller("ordres")}>Ordres de réparation<small>{site.pret ? `${site.ordres.length} OR, dont ${enCours} en cours` : "Chargement…"}</small></button>
        <button type="button" onClick={() => onAller("heures")}>Mes heures<small>Saisir ou corriger</small></button>
      </div>
      <MesChronos s={s} onOrdre={ordreId => onAller("ordres", { ordreId })} onLancer={() => onAller("ordres")}/>
      <p className="tab-note">Les réceptions de marchandises se font sur l'ordinateur du magasin.</p>
    </div>
  )
}
