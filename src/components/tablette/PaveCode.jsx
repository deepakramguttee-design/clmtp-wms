import { useEffect, useRef, useState } from "react"
import { LONGUEUR_CODE, messageOuverture, taperTouche } from "../../tablette.js"
import { fermerSession, ouvrirSession } from "../../tabletteDb.js"
import LogoTablette from "./LogoTablette.jsx"

const ABANDON_MS = 60000 // personne devant le pavé : retour aux noms
const TOUCHES = ["1", "2", "3", "4", "5", "6", "7", "8", "9"]

/** Pavé numérique. Le code n'est montré que par des points, et oublié dès l'envoi. */
export default function PaveCode({ personne, siteId, onOuverte, onRetour }) {
  const [code, setCode] = useState("")
  const [refus, setRefus] = useState("")
  const [envoi, setEnvoi] = useState(false)
  const verrou = useRef(false)
  const present = useRef(true)

  useEffect(() => { present.current = true; return () => { present.current = false } }, [])
  useEffect(() => {
    if (envoi) return undefined
    const id = setTimeout(onRetour, ABANDON_MS)
    return () => clearTimeout(id)
  }, [code, refus, envoi]) // eslint-disable-line react-hooks/exhaustive-deps

  const verifier = async complet => {
    if (verrou.current) return
    verrou.current = true
    setEnvoi(true)
    try {
      const reponse = await ouvrirSession(personne.id, complet)
      if (reponse.ok && present.current) onOuverte(reponse)
      else if (reponse.ok) fermerSession(reponse.jeton).catch(() => {}) // revenu aux noms entre-temps
      else setRefus(messageOuverture(reponse))
    } catch (e) { setRefus(e.message) } finally {
      verrou.current = false
      setEnvoi(false); setCode("")
    }
  }
  const taper = touche => {
    if (verrou.current) return
    const suivant = taperTouche(code, touche)
    setRefus(""); setCode(suivant)
    if (suivant.length === LONGUEUR_CODE) verifier(suivant)
  }

  return (
    <main className="tab">
      <header className="tab-tete"><LogoTablette siteId={siteId}/><button type="button" className="tab-retour" disabled={envoi} onClick={onRetour}>Retour aux noms</button><h1>{personne.nom}</h1></header>
      <div className="tab-page tab-code">
        <div className="tab-code-etat">
          <h2 id="tab-code-titre">Tapez votre code</h2>
          <p className="tab-points" role="img" aria-label={`${code.length} chiffre${code.length > 1 ? "s" : ""} sur ${LONGUEUR_CODE}`}>
            {Array.from({ length: LONGUEUR_CODE }, (_, i) => <i key={i} data-plein={i < code.length || undefined}/>)}
          </p>
          <p role="status" className="tab-note">{envoi ? "Vérification…" : ""}</p>
          {refus && <p role="alert" className="tab-avis" data-ton="refus">{refus}</p>}
        </div>
        <div className="tab-pave" role="group" aria-labelledby="tab-code-titre">
          {TOUCHES.map(t => <button key={t} type="button" disabled={envoi} onClick={() => taper(t)}>{t}</button>)}
          <button type="button" className="tab-pave-mot" disabled={envoi || !code} onClick={() => taper("vider")}>Vider</button>
          <button type="button" disabled={envoi} onClick={() => taper("0")}>0</button>
          <button type="button" className="tab-pave-mot" disabled={envoi || !code} onClick={() => taper("effacer")}>Effacer</button>
        </div>
      </div>
    </main>
  )
}
