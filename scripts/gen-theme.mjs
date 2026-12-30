// Genere src/theme/tokens.css a partir des variables --bg-*/--fg-*/--bd-* utilisees dans src/.
// Theme clair = couleurs d'origine (aucun changement visuel). Theme "neon" = derive par role.
// usage : node scripts/gen-theme.mjs
import fs from 'node:fs'
import path from 'node:path'

const SRC = 'src'
const OUT = 'src/theme/tokens.css'

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : /\.jsx?$/.test(e.name) ? [path.join(dir, e.name)] : [])
}
const tokens = new Set()
for (const f of walk(SRC)) {
  for (const m of fs.readFileSync(f, 'utf8').matchAll(/var\(--((?:bg|fg|bd)-[0-9a-f]{6})\)/g)) tokens.add(m[1])
}

const toHsl = hex => {
  const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, s, l]
}
const hsl = (h, s, l) => `hsl(${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`
const NEUTRAL_SAT = 0.18

// Surfaces du theme sombre, de la plus profonde a la plus claire
const SURF = { base: '#070b14', sunken: '#0b111d', card: '#0f1726', raised: '#162036', line: '#1f2b45' }

function neon(role, hex) {
  const [h, s, l] = toHsl(hex)
  const neutral = s < NEUTRAL_SAT || (s < 0.3 && (l > 0.93 || l < 0.2))
  if (role === 'bg') {
    if (hex === '1e2330') return 'var(--accent)' // boutons primaires et bandeaux sombres
    if (neutral) {
      if (l >= 0.985) return SURF.card
      if (l >= 0.955) return SURF.sunken
      if (l >= 0.9) return SURF.raised
      if (l >= 0.8) return SURF.line
      if (l >= 0.45) return hsl(220, 0.22, 0.34)
      return hsl(222, 0.3, 0.16)
    }
    if (l > 0.82) return hsl(h, Math.min(s, 0.55), 0.15) // fonds teintes pastel -> teinte sombre
    return hsl(h, Math.min(s, 0.8), Math.min(Math.max(l, 0.36), 0.48)) // boutons colores
  }
  if (role === 'fg') {
    if (hex === 'ffffff') return '#ffffff'
    if (neutral) {
      if (l < 0.25) return '#e9eef8'
      if (l < 0.42) return '#b4c0d6'
      if (l < 0.52) return '#8f9db8'
      return `#${hex}` // deja clair : texte pose sur fond sombre a l'origine
    }
    if (l < 0.5) return hsl(h, Math.min(s, 0.85), 0.72)
    if (l < 0.6) return hsl(h, Math.min(s, 0.9), 0.66)
    return `#${hex}`
  }
  // bordures
  if (hex === '1e2330') return 'var(--accent)'
  if (neutral) return l > 0.5 ? 'rgba(140,165,220,0.16)' : 'rgba(140,165,220,0.32)'
  if (l > 0.7) return hsl(h, Math.min(s, 0.6), 0.3)
  return hsl(h, Math.min(s, 0.85), 0.5)
}

const sorted = [...tokens].sort()
const light = sorted.map(t => `  --${t}:#${t.slice(3)};`).join('\n')
const dark = sorted.map(t => `  --${t}:${neon(t.slice(0, 2), t.slice(3))};`).join('\n')

fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, `/* FICHIER GENERE par scripts/gen-theme.mjs — ne pas modifier a la main. */
:root{
  --accent:#1e2330;
  --app-bg:#f5f5f0;
${light}
}
[data-theme="neon"]{
  --app-bg:${SURF.base};
${dark}
}
`)
console.log(`${sorted.length} variables ecrites dans ${OUT}`)
