import { useEffect, useState } from 'react'
import { useAuth } from './AuthContext.jsx'
import Signature from './components/Signature.jsx'
import { emailDeConnexion, messageConnexion } from './identifiant.js'
import { SITE_LOGOS, SITE_LABELS } from './logoSociete.js'

const SITES = ["clmtp_sable", "claisse_rail", "stmf"]
const nomSite = id => SITE_LABELS[id] || id

function Logo({ siteId, taille }) {
  const src = SITE_LOGOS[siteId]
  return <span className="cx-logo">{src && <img src={src} alt="" width={taille} height={taille}/>}</span>
}

function ChoixSite({ siteId, onSite, onSuite }) {
  return (
    <form className="cx-carte" onSubmit={e => { e.preventDefault(); onSuite() }}>
      <h1>Choisissez votre site</h1>
      <div className="cx-sites">
        {SITES.map(id => (
          <button key={id} type="button" aria-pressed={id === siteId} onClick={() => onSite(id)}>
            <Logo siteId={id} taille={40}/>{nomSite(id)}
          </button>
        ))}
      </div>
      <button type="submit" className="mag-fort">Continuer</button>
    </form>
  )
}

function Connexion({ siteId, onRetour }) {
  const { signIn, refus } = useAuth()
  const [saisie, setSaisie] = useState('')
  const [motDePasse, setMotDePasse] = useState('')
  const [visible, setVisible] = useState(false)
  const [enCours, setEnCours] = useState(false)
  const [erreur, setErreur] = useState('')

  useEffect(() => { if (refus) setEnCours(false) }, [refus])

  const connecter = async e => {
    e.preventDefault()
    if (!saisie.trim() || !motDePasse) { setErreur('Remplissez les deux champs.'); return }
    setEnCours(true); setErreur('')
    const { error } = await signIn(emailDeConnexion(saisie), motDePasse)
    if (!error) return
    setErreur(messageConnexion(error))
    setEnCours(false)
  }

  return (
    <form className="cx-carte" onSubmit={connecter} noValidate>
      <h1>Connexion</h1>
      <p className="cx-site">{nomSite(siteId)} <button type="button" onClick={onRetour}>Changer de site</button></p>
      {erreur && <p className="cx-erreur" role="alert">{erreur}</p>}
      <label htmlFor="cx-id">Identifiant ou email</label>
      <input id="cx-id" type="text" value={saisie} onChange={e => setSaisie(e.target.value)} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus/>
      <label htmlFor="cx-mdp">Mot de passe</label>
      <div className="cx-mdp">
        <input id="cx-mdp" type={visible ? "text" : "password"} value={motDePasse} onChange={e => setMotDePasse(e.target.value)} autoComplete="current-password"/>
        <button type="button" aria-pressed={visible} onClick={() => setVisible(v => !v)}>{visible ? "Cacher" : "Voir"}</button>
      </div>
      <button type="submit" className="mag-fort" disabled={enCours}>{enCours ? "Connexion…" : "Se connecter"}</button>
      <p className="cx-aide">Mot de passe oublié ? Demandez-en un nouveau à un administrateur.</p>
    </form>
  )
}

export default function Login({ siteId, setSiteId }) {
  const { refus } = useAuth()
  const [etape, setEtape] = useState('site')
  const suite = () => { localStorage.setItem('wms_site', siteId); setEtape('connexion') }
  return (
    <main className="cx">
      <style>{`@import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;600;700&display=swap');`}</style>
      <Logo siteId={siteId} taille={76}/>
      {refus && <p className="cx-erreur" role="alert">{refus}</p>}
      {etape === 'site'
        ? <ChoixSite siteId={siteId} onSite={setSiteId} onSuite={suite}/>
        : <Connexion siteId={siteId} onRetour={() => setEtape('site')}/>}
      <div className="signature-nuit"><Signature/></div>
    </main>
  )
}
