const SIGNES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
/** Texte du catalogue dans une page imprimée : « < 5 mm » s'affiche, et n'est jamais lu comme du code. */
export const echapperHtml = texte => String(texte ?? '').replace(/[&<>"']/g, c => SIGNES[c])
