import Signature from "../Signature.jsx"
import { useEffect, useState } from "react"
import AccueilTablette from "./AccueilTablette.jsx"
import HeuresTablette from "./HeuresTablette.jsx"
import LogoTablette from "./LogoTablette.jsx"
import OrdresTablette from "./OrdresTablette.jsx"
import RetourTablette from "./RetourTablette.jsx"
import SortieTablette from "./SortieTablette.jsx"
import VerifierSaisie from "./VerifierSaisie.jsx"
import { useSession } from "./useSession.js"

const ALERTE_FIN_S = 20
const PAGES = { sortie: SortieTablette, retour: RetourTablette, ordres: OrdresTablette, heures: HeuresTablette }

/** Session ouverte : le nom et « Terminer » restent visibles sur tous les écrans. */
export default function SessionTablette({ session, siteId, site, noms, saisies, onFin }) {
  const s = useSession({ session, saisies, onFin })
  const [page, setPage] = useState({ nom: "accueil" })
  const [verifie, setVerifie] = useState(null) // résultat d'une vérification : { texte, refus }
  const aller = (nom, options = {}) => { setVerifie(null); setPage({ nom, ...options }) }
  const Page = PAGES[page.nom]
  useEffect(() => { window.scrollTo(0, 0) }, [page, s.doute])

  return (
    <main className="tab">
      <div className="tab-haut">
      <header className="tab-tete tab-tete-session">
        <LogoTablette siteId={siteId}/>
        {Page && !s.doute && <button type="button" className="tab-retour" onClick={() => aller("accueil")}>Accueil</button>}
        <h1>{s.personne.nom}</h1>
        <button type="button" className="mag-fort tab-terminer" onClick={s.terminer}>Terminer</button>
      </header>
      {s.reste <= ALERTE_FIN_S && <p role="alert" className="tab-bandeau">Fermeture dans {s.reste} s. Touchez l'écran pour continuer.</p>}
      </div>
      <div className="tab-page">
        {s.doute
          ? <VerifierSaisie s={s} onFini={r => { setPage({ nom: "accueil" }); setVerifie(r); site.charger() }}/>
          : <>
            {verifie && <p role={verifie.refus ? "alert" : "status"} className="tab-avis" data-ton={verifie.refus ? "refus" : "ok"}>{verifie.texte}</p>}
            {site.panne && <div role="alert" className="tab-avis" data-ton="refus"><p>{site.panne}</p><button type="button" className="mag-fort" onClick={site.charger}>Réessayer</button></div>}
            {Page ? <Page s={s} site={site} noms={noms} ordreId={page.ordreId} onAccueil={() => aller("accueil")}/> : <AccueilTablette s={s} site={site} onAller={aller}/>}
          </>}
        <Signature/>
      </div>
    </main>
  )
}
