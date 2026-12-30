// Fiche d'un ordre de réparation : PDF et Excel.
import { formatDecimal } from "./montants.js"
import { creerPdf, dateFr, ecrireBloc, garderPlace, largeursColonnes, numeroterPages, STYLE_TABLEAU } from './exportPdf.js'
import { dateDuTemps } from './chronos.js'
import { LIGNES_BANDEAU, bandeauExcel, chargerLogo, dessinerLogoPdf, identiteSite } from './logoSociete.js'
import { OR_STATUTS } from './ordreChoix.js'
import { formatQuantite } from './quantites.js'
import { equipeOrdre, texteEquipe } from './techniciensOrdre.js'
import { SANS_PRIX, arrondiCentimes, formatPrix, formatTotal, noteSansPrix, prixArticle, valeurPieces } from './valeurStock.js'

/** Durée facturée : quart d'heure entamé. */
export const dureeFacturee = h => Math.ceil((Number(h) || 0) * 4) / 4

/** Temps terminés chiffrés. Un technicien sans taux n'est pas à 0 € : son coût est null et compté à part. */
export function mainDoeuvre(temps, tarifs) {
  const lignes = temps.filter(s => s.statut !== 'en_cours' && Number(s.duree_heures) > 0).map(s => {
    const taux = tarifs[s.technicien] ?? null, facturee = dureeFacturee(s.duree_heures)
    return { technicien: s.technicien || '—', date: dateDuTemps(s, false), reelle: Math.round(Number(s.duree_heures) * 100) / 100, facturee, taux, cout: taux === null ? null : arrondiCentimes(facturee * taux) }
  })
  return { lignes, total: arrondiCentimes(lignes.reduce((t, l) => t + (l.cout ?? 0), 0)), sansTaux: lignes.filter(l => l.cout === null).length }
}

/** Montants de la fiche, avec la mention de ce qui n'y est pas compté. */
export function totauxFiche(ordre, temps, tarifs) {
  const pieces = valeurPieces(ordre.pieces), mo = mainDoeuvre(temps, tarifs)
  const notePieces = noteSansPrix(pieces.manquants, 'pièce')
  const noteMO = mo.sansTaux ? `hors ${mo.sansTaux} temps sans taux` : ''
  const piecesConnues = !pieces.manquants || pieces.quantiteConnue > 0
  const moConnue = !mo.sansTaux || mo.sansTaux < mo.lignes.length
  const rien = (!piecesConnues || !ordre.pieces.length) && (!moConnue || !mo.lignes.length)
  return { pieces, mo, notePieces, noteMO, piecesConnues, moConnue, noteTotal: [notePieces, noteMO].filter(Boolean).join(', '), total: arrondiCentimes(pieces.total + mo.total), rien }
}

const entreParentheses = note => (note ? ` (${note})` : '')
const totalPiece = p => (prixArticle(p.prix) === null ? null : arrondiCentimes(prixArticle(p.prix) * (p.qte || 1)))
const compteur = o => (o.type_compteur === 'h'
  ? ['Heures moteur', o.heures_moteur != null ? `${String(o.heures_moteur).replace('.', ',')} h` : '—']
  : ['Kilométrage', o.kilometrage != null ? `${o.kilometrage.toLocaleString('fr-FR')} km` : '—'])
const priorite = o => (o.priorite ? o.priorite.charAt(0).toUpperCase() + o.priorite.slice(1) : '—')
const statut = o => OR_STATUTS[o.statut]?.label || o.statut

export function lignesFicheExcel(ordre, temps, tarifs) {
  const t = totauxFiche(ordre, temps, tarifs), equipe = equipeOrdre(ordre)
  // null et non "" : une case vide laisse le libellé déborder à droite au lieu de le couper.
  const total = (libelle, valeur) => [libelle, null, null, null, null, valeur]
  const montantPieces = t.piecesConnues ? t.pieces.total : SANS_PRIX, montantMO = t.moConnue ? t.mo.total : 'Taux non défini'
  return [
    ['ORDRE DE RÉPARATION', ordre.numero], [],
    ['INFORMATIONS GÉNÉRALES'],
    ['Machine', ordre.machine || '—'], ['Immatriculation', ordre.immat || '—'], ['Type de panne', ordre.typePanne || '—'],
    ...(equipe.length ? equipe : ['—']).map((nom, i) => [i ? null : 'Technicien(s)', nom]),
    ['Statut', statut(ordre)], ['Priorité', priorite(ordre)], ['Ouvert le', dateFr(ordre.dateOuverture) || '—'], ...(ordre.dateCloture ? [['Clôturé le', dateFr(ordre.dateCloture)]] : []),
    ['Description', ordre.description || null], ['Notes', ordre.notes || null], [],
    ['PIÈCES NÉCESSAIRES'],
    ['Désignation', 'Référence', 'Fournisseur', 'Qté', 'Prix unit. (€)', 'Total (€)'],
    ...ordre.pieces.map(p => [p.name || '—', p.id || '—', p.fournisseur || '—', p.qte || 1, prixArticle(p.prix) ?? SANS_PRIX, totalPiece(p)]),
    total('Total Pièces (€)' + entreParentheses(t.notePieces), montantPieces), [],
    ["MAIN D'ŒUVRE"],
    ['Technicien', 'Date', 'Durée réelle (h)', 'Durée facturée (h)', 'Taux (€/h)', 'Coût (€)'],
    ...t.mo.lignes.map(l => [l.technicien, l.date, l.reelle, l.facturee, l.taux ?? 'Non défini', l.cout]),
    total('Total MO (€)' + entreParentheses(t.noteMO), montantMO), [],
    ['RÉCAPITULATIF'],
    total('Total Pièces (€)' + entreParentheses(t.notePieces), montantPieces),
    total("Total Main d'œuvre (€)" + entreParentheses(t.noteMO), montantMO),
    total('TOTAL OR (€)' + entreParentheses(t.noteTotal), t.rien && t.noteTotal ? SANS_PRIX : t.total),
  ]
}

export function classeurFiche(XLSX, { ordre, temps, tarifs, siteId }) {
  const lignes = lignesFicheExcel(ordre, temps, tarifs)
  const ws = XLSX.utils.aoa_to_sheet([...bandeauExcel(identiteSite(siteId).nom), ...lignes])
  ws['!rows'] = LIGNES_BANDEAU
  ws['!cols'] = largeursColonnes(lignes.filter(l => l.length === 6 && l[1] !== null), [20, 24, 18, 18, 16, 16])
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, ('OR ' + ordre.numero).replace(/[\\/?*[\]:]/g, '-').slice(0, 31))
  return wb
}

function entete(doc, ordre, societe, tx) {
  const maintenant = new Date()
  doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.setTextColor(17, 24, 39); doc.text(societe, tx, 17)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(75, 85, 99); doc.text('Ordre de Réparation', tx, 23)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(26); doc.setTextColor(17, 24, 39); doc.text(ordre.numero, 196, 17, { align: 'right' })
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(107, 114, 128)
  doc.text(`Généré le ${dateFr(maintenant)} à ${maintenant.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`, 196, 24, { align: 'right' })
  doc.setDrawColor(229, 231, 235); doc.line(14, 32, 196, 32)
}

function informations(doc, ordre) {
  const infos = [['Machine', ordre.machine || '—'], ['Immatriculation', ordre.immat || '—'], compteur(ordre), ['Technicien(s)', texteEquipe(ordre) || '—'], ['Statut', statut(ordre)], ['Priorité', priorite(ordre)], ['Ouvert le', dateFr(ordre.dateOuverture) || '—'], ...(ordre.dateCloture ? [['Clôturé le', dateFr(ordre.dateCloture)]] : [])]
  const colonne = (liste, x) => liste.reduce((y, [libelle, valeur]) => {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(107, 114, 128); doc.text(libelle, x, y)
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(17, 24, 39)
    const lignes = doc.splitTextToSize(String(valeur), 84)
    doc.text(lignes, x, y + 5)
    return y + 13 + (lignes.length - 1) * 4.2
  }, 38)
  const moitie = Math.ceil(infos.length / 2)
  return Math.max(colonne(infos.slice(0, moitie), 14), colonne(infos.slice(moitie), 110)) + 4
}

function tableau(doc, autoTable, titre, y, options, totaux) {
  y = garderPlace(doc, y, 25)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(17, 24, 39); doc.text(titre, 14, y)
  autoTable(doc, { startY: y + 2, styles: { fontSize: 8, cellPadding: 2 }, ...STYLE_TABLEAU, margin: { left: 14, right: 14, bottom: 17 }, ...options })
  y = garderPlace(doc, doc.lastAutoTable.finalY + 5, 4)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(17, 24, 39)
  doc.text(totaux, 196, y, { align: 'right' })
  return y + 8
}

function bandeTotal(doc, y, t) {
  const montant = t.rien ? SANS_PRIX : formatPrix(t.total)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(12)
  const lignes = doc.splitTextToSize('TOTAL OR' + entreParentheses(t.noteTotal), 164 - doc.getTextWidth(montant))
  const hauteur = 13 + (lignes.length - 1) * 5
  y = garderPlace(doc, y, hauteur)
  doc.setFillColor(17, 24, 39); doc.roundedRect(14, y, 182, hauteur, 2, 2, 'F')
  doc.setTextColor(255, 255, 255); doc.text(lignes, 20, y + 8.5); doc.text(montant, 190, y + 8.5, { align: 'right' })
  return y + hauteur + 8
}

export async function pdfFiche({ jsPDF, autoTable }, { ordre, temps, tarifs, siteId }, charger) {
  const doc = creerPdf(jsPDF, { orientation: 'portrait' })
  const societe = identiteSite(siteId).nom, t = totauxFiche(ordre, temps, tarifs)
  entete(doc, ordre, societe, dessinerLogoPdf(doc, await chargerLogo(siteId, charger), 14, 10, 18))
  let y = informations(doc, ordre)
  if (ordre.typePanne) y = ecrireBloc(doc, 'Type de panne', ordre.typePanne, { y, taille: 10 })
  if (ordre.description) y = ecrireBloc(doc, 'Description', ordre.description, { y })
  if (ordre.pieces.length) {
    y = tableau(doc, autoTable, 'Pièces nécessaires', y, {
      head: [['Désignation', 'Réf.', 'Fournisseur', 'Qté', 'Prix unit.', 'Total']],
      body: ordre.pieces.map(p => [p.name || '—', p.id || '—', p.fournisseur || '—', formatQuantite(p.qte || 1), prixArticle(p.prix) === null ? SANS_PRIX : formatPrix(p.prix), totalPiece(p) === null ? '—' : formatPrix(totalPiece(p))]),
      columnStyles: { 0: { cellWidth: 60 }, 1: { cellWidth: 32 }, 2: { cellWidth: 30 }, 3: { cellWidth: 14, halign: 'center' }, 4: { cellWidth: 23, halign: 'right' }, 5: { cellWidth: 23, halign: 'right' } },
    }, `Total Pièces : ${formatTotal(t.pieces, 'pièce')}`)
  }
  if (t.mo.lignes.length) {
    const deux = n => formatDecimal(n, 2)
    y = tableau(doc, autoTable, "Main d'œuvre", y, {
      head: [['Technicien', 'Date', 'Durée réelle', 'Durée fact.', 'Taux (€/h)', 'Coût (€)']],
      body: t.mo.lignes.map(l => [l.technicien, l.date, `${deux(l.reelle)} h`, `${deux(l.facturee)} h`, l.taux === null ? 'Non défini' : deux(l.taux), l.cout === null ? '—' : deux(l.cout)]),
      columnStyles: { 0: { cellWidth: 62 }, 1: { cellWidth: 24 }, 2: { cellWidth: 24, halign: 'right' }, 3: { cellWidth: 24, halign: 'right', fontStyle: 'bold' }, 4: { cellWidth: 24, halign: 'right' }, 5: { cellWidth: 24, halign: 'right' } },
    }, `Total MO : ${t.moConnue ? formatPrix(t.mo.total) + entreParentheses(t.noteMO) : 'taux non défini'}`)
  }
  if (ordre.pieces.length || t.mo.lignes.length) y = bandeTotal(doc, y, t)
  if (ordre.notes) ecrireBloc(doc, 'Notes technicien', ordre.notes, { y })
  numeroterPages(doc, `${societe} — LogiWMS — ${ordre.numero}`, 105, 292)
  return doc
}
