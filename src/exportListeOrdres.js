// Liste des ordres de réparation : PDF et Excel.
import { creerPdf, dateFr, largeursColonnes, numeroterPages, STYLE_TABLEAU } from './exportPdf.js'
import { LIGNES_BANDEAU, bandeauExcel, chargerLogo, dessinerLogoPdf, identiteSite } from './logoSociete.js'
import { OR_STATUTS } from './ordreChoix.js'
import { texteEquipe } from './techniciensOrdre.js'
import { SANS_PRIX, formatPrix, formatTotal, noteSansPrix, valeurPieces } from './valeurStock.js'

const ENTETES = ['Numéro', 'Machine', 'Immatriculation', 'Type de panne', 'Technicien', 'Statut', 'Priorité', 'Coût (€)', 'Date ouverture', 'Date clôture', 'Nb pièces', 'Description', 'Pièces sans prix']
const statut = s => OR_STATUTS[s]?.label || s || '—'
const majuscule = t => (t ? t.charAt(0).toUpperCase() + t.slice(1) : '—')

/** Case « coût total » : le montant seul, la mention des pièces sans prix va dans le libellé. */
export function blocCout(ordres) {
  const pieces = ordres.flatMap(o => o.pieces)
  if (!pieces.length) return { l: 'Coût total', v: '—' }
  const valeur = valeurPieces(pieces)
  if (valeur.manquants && !valeur.quantiteConnue) return { l: 'Coût total', v: SANS_PRIX }
  return { l: valeur.manquants ? `Coût (${noteSansPrix(valeur.manquants, 'pièce')})` : 'Coût total', v: formatPrix(valeur.total) }
}

export function lignesListeExcel(ordres) {
  return [ENTETES, ...ordres.map(o => {
    const { total, manquants, quantiteConnue } = valeurPieces(o.pieces)
    const cout = quantiteConnue ? total : manquants ? SANS_PRIX : ''
    return [o.numero, o.machine, o.immat || '', o.typePanne || '', texteEquipe(o), statut(o.statut), majuscule(o.priorite), cout, dateFr(o.dateOuverture), dateFr(o.dateCloture), o.pieces.length, o.description || '', manquants || '']
  })]
}

export function classeurListe(XLSX, ordres, siteId) {
  const lignes = lignesListeExcel(ordres)
  const ws = XLSX.utils.aoa_to_sheet([...bandeauExcel(identiteSite(siteId).nom), ...lignes])
  ws['!rows'] = LIGNES_BANDEAU
  ws['!cols'] = largeursColonnes(lignes, [18, 30, 16, 20, 20, 16, 12, 12, 16, 16, 10, 20, 16])
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Ordres de Réparation')
  return wb
}

export async function pdfListe({ jsPDF, autoTable }, { ordres, siteId, filtre, recherche }, charger) {
  const doc = creerPdf(jsPDF, { orientation: 'landscape' })
  const maintenant = new Date(), societe = identiteSite(siteId).nom
  const tx = dessinerLogoPdf(doc, await chargerLogo(siteId, charger), 10, 8, 18)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.setTextColor(17, 24, 39); doc.text(societe, tx, 15)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.setTextColor(75, 85, 99); doc.text('Ordres de Réparation', tx, 22)
  doc.setFontSize(8); doc.setTextColor(107, 114, 128)
  doc.text(`Exporté le ${dateFr(maintenant)} à ${maintenant.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`, 287, 10, { align: 'right' })
  const libelle = `Filtre : ${filtre === 'tous' ? 'Tous' : statut(filtre)}${recherche ? ` · "${recherche}"` : ''}`
  doc.text(doc.splitTextToSize(libelle, 150).slice(0, 3), 287, 16, { align: 'right' })

  const nombre = s => ordres.filter(o => o.statut === s).length
  const blocs = [{ l: 'Total', v: ordres.length }, { l: 'Ouverts', v: nombre('ouvert') }, { l: 'En cours', v: nombre('en_cours') }, { l: 'En attente', v: nombre('en_attente') }, { l: 'Terminés', v: nombre('termine') }, blocCout(ordres)]
  blocs.forEach(({ l, v }, i) => {
    const x = 10 + i * 46.6
    doc.setFillColor(243, 244, 246); doc.roundedRect(x, 29, 44, 14, 2, 2, 'F')
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(17, 24, 39); doc.text(String(v), x + 22, 37, { align: 'center' })
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(107, 114, 128); doc.text(l, x + 22, 42, { align: 'center' })
  })

  autoTable(doc, {
    head: [['Numéro', 'Machine', 'Immat.', 'Type de panne', 'Technicien', 'Statut', 'Priorité', 'Coût', 'Ouvert le']],
    body: ordres.map(o => [o.numero, o.machine || '—', o.immat || '—', o.typePanne || '—', texteEquipe(o) || '—', statut(o.statut), majuscule(o.priorite), o.pieces.length ? formatTotal(valeurPieces(o.pieces), 'pièce') : '—', dateFr(o.dateOuverture) || '—']),
    startY: 47, styles: { fontSize: 8, cellPadding: 2.5 }, ...STYLE_TABLEAU,
    columnStyles: { 0: { cellWidth: 28, fontStyle: 'bold' }, 1: { cellWidth: 42 }, 2: { cellWidth: 20 }, 3: { cellWidth: 52 }, 4: { cellWidth: 48 }, 5: { cellWidth: 24 }, 6: { cellWidth: 18 }, 7: { cellWidth: 23, halign: 'right' }, 8: { cellWidth: 22 } },
    margin: { left: 10, right: 10 },
  })
  numeroterPages(doc, `${societe} — LogiWMS`, 148.5, 205)
  return doc
}
