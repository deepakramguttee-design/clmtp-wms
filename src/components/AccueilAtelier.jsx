import { useMemo } from "react"
import { derniersOrdres, ordresEnCours } from "../accueilAtelier.js"
import { nomAutreSite } from "../listeOrdres.js"
import CarteOrdre from "./CarteOrdre.jsx"

const OR_MONTRES = 5

/**
 * Accueil du téléphone, pour les comptes qui ont accès aux OR. ordres : ceux de tous les sites. statuts : { idStatut: { label } }.
 * onScanner : null si le compte n'a pas l'écran Scanner. onOrdre(ordre) ouvre la fiche.
 */
export default function AccueilAtelier({ prenom, ordres, siteId, statuts, onScanner, onListe, onNouvelOr, onOrdre }) {
  const enCours = useMemo(() => ordresEnCours(ordres).length, [ordres])
  const derniers = useMemo(() => derniersOrdres(ordres, OR_MONTRES), [ordres])
  return (
    <div className="tel">
      <div className="tel-hero">
        <h1>Bonjour{prenom ? ` ${prenom}` : ""}</h1>
        {onScanner && <button type="button" className="tel-scanner" onClick={onScanner}>
          <span aria-hidden="true" className="tel-barres"/>Scanner un article
        </button>}
      </div>
      <div className="tel-duo">
        <button type="button" onClick={onListe}><b>{ordres.length}</b>OR, dont {enCours} en cours</button>
        <button type="button" onClick={onNouvelOr}><b aria-hidden="true">+</b>Nouvel OR</button>
      </div>
      <section aria-labelledby="tel-derniers">
        <h2 id="tel-derniers">Derniers OR des 3 sites</h2>
        {derniers.length === 0 && <p className="tel-vide">Aucun ordre de réparation.</p>}
        {derniers.length > 0 && <ul>
          {derniers.map((o, i) => <li key={o.id}><CarteOrdre ordre={o} rang={i} statut={statuts[o.statut]?.label ?? o.statut} alertes={[nomAutreSite(o, siteId)].filter(Boolean)} onOuvrir={onOrdre}/></li>)}
        </ul>}
        {ordres.length > OR_MONTRES && <button type="button" className="mag-second tel-tout" onClick={onListe}>Voir tous les OR</button>}
      </section>
    </div>
  )
}
