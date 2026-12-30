import Signature from "../Signature.jsx"
import { useEffect, useRef, useState } from "react"
import { applyPrefs, loadPrefs, resolveTheme, savePrefs } from "../../theme/prefs.js"
import LogoTablette from "./LogoTablette.jsx"

function BoutonTheme() {
  const [prefs, setPrefs] = useState(loadPrefs)
  const sombre = resolveTheme(prefs.theme) === "neon"
  const changer = () => { const p = { ...prefs, theme: sombre ? "clair" : "neon" }; setPrefs(p); savePrefs(p); applyPrefs(p) }
  return <button type="button" className="mag-second" onClick={changer}>{sombre ? "Thème clair" : "Thème sombre"}</button>
}

/** Une déconnexion par erreur immobiliserait la tablette : question au milieu de l'écran, « Annuler » d'abord. */
function ConfirmerDeconnexion({ nom, onConfirmer, onAnnuler }) {
  const dialogue = useRef(null)
  useEffect(() => { dialogue.current?.showModal() }, [])
  return (
    <dialog ref={dialogue} className="tab-dialogue" aria-labelledby="tab-deco" onCancel={onAnnuler}>
      <h2 id="tab-deco">Déconnecter la tablette ?</h2>
      <p>Plus personne ne pourra l'utiliser. Pour la reconnecter, il faudra le mot de passe du compte « {nom} ».</p>
      <div className="tab-actions">
        <button type="button" className="mag-fort" autoFocus onClick={onAnnuler}>Annuler</button>
        <button type="button" className="mag-second tab-danger" onClick={onConfirmer}>Oui, déconnecter</button>
      </div>
    </dialog>
  )
}

/** Grands noms à toucher. */
export default function NomsTablette({ tablette, noms, panne, avis, onReessayer, onChoisir, onDeconnecter }) {
  const [quitter, setQuitter] = useState(false)
  return (
    <main className="tab">
      <header className="tab-tete tab-tete-noms"><LogoTablette siteId={tablette.site} grand/><h1>Touchez votre nom</h1><span>{tablette.nom}</span></header>
      <div className="tab-page">
        {avis && <p role="status" className="tab-avis">{avis}</p>}
        {panne && <div role="alert" className="tab-avis" data-ton="refus"><p>{panne}</p><button type="button" className="mag-fort" onClick={onReessayer}>Réessayer</button></div>}
        {noms.length > 0
          ? <ul className="tab-noms">{noms.map(p => <li key={p.id}><button type="button" onClick={() => onChoisir(p)}>{p.nom}</button></li>)}</ul>
          : !panne && <p className="tab-note">Aucun nom à afficher. Les comptes de ce site sont créés par un administrateur.</p>}
        <footer className="tab-pied">
          <BoutonTheme/>
          <button type="button" className="mag-second" onClick={() => setQuitter(true)}>Déconnecter la tablette</button>
          {quitter && <ConfirmerDeconnexion nom={tablette.nom} onConfirmer={onDeconnecter} onAnnuler={() => setQuitter(false)}/>}
        </footer>
        <Signature/>
      </div>
    </main>
  )
}
