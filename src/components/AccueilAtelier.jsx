import { useMemo } from "react"
import { ordresEnCours } from "../accueilAtelier.js"
import CarteOrdre from "./CarteOrdre.jsx"

const OR_MONTRES = 5

/**
 * Accueil du téléphone, pour les comptes qui ont accès aux OR. statuts : { idStatut: { label } }.
 * onScanner : null si le compte n'a pas l'écran Scanner. onOrdre(ordre) ouvre la fiche.
 */
export default function AccueilAtelier({ prenom, ordres, siteId, statuts, onScanner, onListe, onNouvelOr, onOrdre }) {
  const enCours = useMemo(() => ordresEnCours(ordres, siteId), [ordres, siteId])
  return (
    <div className="tel">
      <div className="tel-hero">
        <h1>Bonjour{prenom ? ` ${prenom}` : ""}</h1>
        {onScanner && <button type="button" className="tel-scanner" onClick={onScanner}>
          <span aria-hidden="true" className="tel-barres"/>Scanner un article
        </button>}
      </div>
      <div className="tel-duo">
        <button type="button" onClick={onListe}><b>{enCours.length}</b>OR en cours</button>
        <button type="button" onClick={onNouvelOr}><b aria-hidden="true">+</b>Nouvel OR</button>
      </div>
      <section aria-labelledby="tel-en-cours">
        <h2 id="tel-en-cours">En cours</h2>
        {enCours.length === 0 && <p className="tel-vide">Aucun OR en cours sur ce site.</p>}
        {enCours.length > 0 && <ul>
          {enCours.slice(0, OR_MONTRES).map((o, i) => <li key={o.id}><CarteOrdre ordre={o} rang={i} statut={statuts[o.statut]?.label ?? o.statut} onOuvrir={onOrdre}/></li>)}
        </ul>}
        {enCours.length > OR_MONTRES && <button type="button" className="mag-second tel-tout" onClick={onListe}>Voir tous les OR</button>}
      </section>
    </div>
  )
}
