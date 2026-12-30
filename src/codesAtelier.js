// Codes à 4 chiffres de l'atelier, côté administration : contrôle avant envoi et état affiché. La base revalide tout.

const TROP_SIMPLES = ['2580', '0852'] // colonne du pavé

function tropSimple(code) {
  const chiffres = [...code].map(Number)
  const suite = pas => chiffres.every((c, i) => i === 0 || c === (chiffres[i - 1] + pas + 10) % 10)
  return suite(0) || suite(1) || suite(-1) || code.slice(0, 2) === code.slice(2) || TROP_SIMPLES.includes(code)
}

/** Texte du refus, « » si le code peut partir. Ne contient jamais le code. */
export function verifierNouveauCode(code, confirmation) {
  if (!/^\d{4}$/.test(code)) return 'Le code doit avoir 4 chiffres.'
  if (code !== confirmation) return 'Les deux codes sont différents : retapez-les.'
  return tropSimple(code) ? 'Ce code est trop simple : évitez les suites et les répétitions.' : ''
}

/** Date de fin de blocage encore à venir, ou null. */
export function finBlocage(date, maintenant = Date.now()) {
  const fin = date ? new Date(date) : null
  return fin && fin.getTime() > maintenant ? fin : null
}

const heure = d => d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

export function etatPersonne({ code_defini: defini, bloque_jusqua: jusqua }, maintenant = Date.now()) {
  const fin = finBlocage(jusqua, maintenant)
  if (fin) return { texte: `Bloqué jusqu'au ${heure(fin)}`, bloque: true }
  return { texte: defini ? 'Code défini' : 'Pas encore de code', bloque: false }
}
