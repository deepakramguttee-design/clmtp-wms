import React from 'react'

// Une erreur de rendu affichait un ecran blanc. Elle affiche maintenant un message
// et un moyen de repartir, sans exposer le detail technique a l'ecran.
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { enErreur: false }
  }

  static getDerivedStateFromError() {
    return { enErreur: true }
  }

  componentDidCatch(erreur, info) {
    console.error('Erreur de rendu', erreur, info && info.componentStack)
  }

  render() {
    if (!this.state.enErreur) return this.props.children
    return (
      <div role="alert" style={{ maxWidth: 480, margin: '15vh auto', padding: 28, textAlign: 'center', fontFamily: 'system-ui, sans-serif' }}>
        <h1 style={{ fontSize: 20, marginBottom: 10 }}>Cette page a rencontré une erreur</h1>
        <p style={{ fontSize: 14, opacity: 0.75, marginBottom: 20 }}>
          Rien n'a été enregistré depuis l'erreur. Revenez à l'accueil ; si le problème revient sur la même page, signalez-la.
        </p>
        <button onClick={() => { window.location.href = '/' }} style={{ padding: '12px 24px', background: '#1d4ed8', color: '#ffffff', border: 'none', borderRadius: 10, fontWeight: 700, cursor: 'pointer' }}>
          Revenir à l'accueil
        </button>
      </div>
    )
  }
}
