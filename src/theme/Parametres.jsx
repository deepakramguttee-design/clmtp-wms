import { useEffect, useRef } from 'react'
import { ACCENTS, THEMES, ZOOMS, FONTS, DEFAULT_PREFS } from './prefs.js'

function Segment({ label, options, value, onChange }) {
  return (
    <div className="prm-group">
      <div className="prm-label">{label}</div>
      <div className="prm-seg" role="group" aria-label={label}>
        {options.map(([id, text]) => (
          <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)}>{text}</button>
        ))}
      </div>
    </div>
  )
}

function Bascule({ titre, detail, checked, onChange }) {
  return (
    <div className="prm-row">
      <div><strong>{titre}</strong><span>{detail}</span></div>
      <button type="button" className="prm-switch" role="switch" aria-checked={checked} aria-label={titre} onClick={() => onChange(!checked)} />
    </div>
  )
}

export default function Parametres({ prefs, onChange, onClose }) {
  const closeRef = useRef(null)
  const set = patch => onChange({ ...prefs, ...patch })

  useEffect(() => {
    closeRef.current?.focus()
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const neonActif = document.documentElement.dataset.theme === 'neon'

  return (
    <div className="prm-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <aside className="prm-panel" role="dialog" aria-modal="true" aria-labelledby="prm-titre">
        <div className="prm-head">
          <div>
            <div className="prm-title" id="prm-titre">Paramètres d'affichage</div>
            <div className="prm-sub">Enregistrés sur cet appareil uniquement.</div>
          </div>
          <button ref={closeRef} type="button" className="prm-close" aria-label="Fermer les paramètres" onClick={onClose}>✕</button>
        </div>

        <Segment label="Thème" value={prefs.theme} onChange={theme => set({ theme })} options={Object.entries(THEMES)} />

        <div className="prm-group">
          <div className="prm-label">Couleur d'accent</div>
          <div className="prm-swatches">
            {Object.entries(ACCENTS).map(([id, a]) => (
              <button key={id} type="button" className="prm-swatch" title={a.label} aria-label={`Accent ${a.label}`}
                aria-pressed={prefs.accent === id} disabled={!neonActif}
                style={{ background: a.value, opacity: neonActif ? 1 : 0.35 }} onClick={() => set({ accent: id })} />
            ))}
          </div>
          {!neonActif && <div className="prm-note">La couleur d'accent s'applique au thème Néon.</div>}
        </div>

        <Segment label="Taille d'affichage" value={prefs.zoom} onChange={zoom => set({ zoom })} options={ZOOMS.map(z => [z, `${z} %`])} />
        <Segment label="Police" value={prefs.font} onChange={font => set({ font })} options={Object.entries(FONTS)} />

        <div className="prm-group">
          <div className="prm-label">Confort</div>
          <Bascule titre="Animations" detail="Transitions et entrées de page" checked={prefs.animations} onChange={animations => set({ animations })} />
          <Bascule titre="Grille de fond" detail="Trame technique du thème Néon" checked={prefs.fond} onChange={fond => set({ fond })} />
          <Bascule titre="Contraste renforcé" detail="Textes secondaires plus lisibles en atelier" checked={prefs.contraste} onChange={contraste => set({ contraste })} />
        </div>

        <button type="button" className="prm-reset" onClick={() => onChange({ ...DEFAULT_PREFS })}>Rétablir les réglages d'origine</button>
      </aside>
    </div>
  )
}
