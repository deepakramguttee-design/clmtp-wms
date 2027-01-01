import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import { AuthProvider } from './AuthContext.jsx'
import ErrorBoundary from './ErrorBoundary.jsx'
import PorteTablette from './components/tablette/PorteTablette.jsx'
import './theme/tokens.css'
import './theme/theme.css'
import './theme/magasin.css'
import BandeauVersion from './components/BandeauVersion.jsx'
import './theme/pages-nuit.css'
import './theme/administration.css'
import './theme/telephone.css'
import './theme/scanner.css'
import './theme/techniciens.css'
import './theme/chronos.css'
import './theme/heures.css'
import './theme/ordre-lecture.css'
import './theme/remplacer.css'
import './theme/tablette.css'
import './theme/destination.css'
import './theme/retours.css'
import './theme/mouvements.css'
import './theme/chantiers.css'
import './theme/pages-communes.css'
import './theme/connexion.css'
import { applyPrefs, loadPrefs } from './theme/prefs.js'

applyPrefs(loadPrefs())

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <BandeauVersion />
      <AuthProvider>
        <PorteTablette><App /></PorteTablette>
      </AuthProvider>
    </ErrorBoundary>
  </React.StrictMode>,
)
