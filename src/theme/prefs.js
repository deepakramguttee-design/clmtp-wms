// Preferences d'affichage : stockees dans le navigateur, appliquees sur <html>.
const KEY = 'clmtp_prefs_v1'

export const ACCENTS = {
  azur: { label: 'Azur', value: '#3d74ff' },
  cyan: { label: 'Cyan', value: '#0e8fb3' },
  violet: { label: 'Violet', value: '#7a5cff' },
  emeraude: { label: 'Émeraude', value: '#0b9a6c' },
  ambre: { label: 'Ambre', value: '#cc7a06' },
  magenta: { label: 'Magenta', value: '#d6338a' },
}
export const THEMES = { clair: 'Clair', neon: 'Néon', auto: 'Automatique' }
export const ZOOMS = [90, 100, 110, 125]
export const FONTS = { technique: 'Technique', standard: 'Standard' }

export const DEFAULT_PREFS = Object.freeze({
  theme: 'clair',
  accent: 'azur',
  zoom: 100,
  font: 'technique',
  animations: true,
  fond: true,
  contraste: false,
})

// Ne garde que des valeurs connues : le contenu du localStorage n'est pas fiable.
export function sanitizePrefs(raw) {
  const p = raw && typeof raw === 'object' ? raw : {}
  return {
    theme: Object.hasOwn(THEMES, p.theme) ? p.theme : DEFAULT_PREFS.theme,
    accent: Object.hasOwn(ACCENTS, p.accent) ? p.accent : DEFAULT_PREFS.accent,
    zoom: ZOOMS.includes(p.zoom) ? p.zoom : DEFAULT_PREFS.zoom,
    font: Object.hasOwn(FONTS, p.font) ? p.font : DEFAULT_PREFS.font,
    animations: typeof p.animations === 'boolean' ? p.animations : DEFAULT_PREFS.animations,
    fond: typeof p.fond === 'boolean' ? p.fond : DEFAULT_PREFS.fond,
    contraste: typeof p.contraste === 'boolean' ? p.contraste : DEFAULT_PREFS.contraste,
  }
}

export function loadPrefs() {
  try {
    return sanitizePrefs(JSON.parse(localStorage.getItem(KEY) || 'null'))
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

export function savePrefs(prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(sanitizePrefs(prefs)))
  } catch {
    // stockage plein ou navigation privee : les preferences restent valables pour la session
  }
}

export function resolveTheme(theme) {
  if (theme !== 'auto') return theme
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'neon' : 'clair'
}

export function applyPrefs(prefs) {
  const p = sanitizePrefs(prefs)
  const el = document.documentElement
  const theme = resolveTheme(p.theme)
  el.dataset.theme = theme
  el.dataset.font = p.font
  el.dataset.anim = p.animations ? 'on' : 'off'
  el.dataset.fond = p.fond ? 'on' : 'off'
  el.dataset.contraste = p.contraste ? 'on' : 'off'
  el.style.setProperty('--zoom', String(p.zoom / 100))
  if (theme === 'neon') el.style.setProperty('--accent', ACCENTS[p.accent].value)
  else el.style.removeProperty('--accent')
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'neon' ? '#070b14' : '#1e2330')
}
