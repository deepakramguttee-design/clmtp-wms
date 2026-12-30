// PDF d'une demande de devis. Les phrases adressées au fournisseur sont des textes officiels : ne pas les modifier.
import { creerPdf, dateFr, ecrireBloc, numeroterPages, STYLE_TABLEAU } from './exportPdf.js'
import { chargerLogo, dessinerLogoPdf, identiteSite } from './logoSociete.js'
import { formatQuantite } from './quantites.js'

export async function pdfBonCommande({ jsPDF, autoTable }, { numero, site, creePar, fournisseurs, lignes, notes }, charger) {
  const doc = creerPdf(jsPDF, { orientation: 'portrait' })
  const maintenant = new Date(), date = dateFr(maintenant), societe = identiteSite(site).nom
  const tx = dessinerLogoPdf(doc, await chargerLogo(site, charger), 15, 12, 22)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.setTextColor(17, 24, 39); doc.text(societe, tx, 20)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(75, 85, 99); doc.text("Gestion d'entrepôt — LogiWMS", tx, 27)

  doc.setFillColor(17, 24, 39); doc.roundedRect(135, 12, 60, 26, 3, 3, 'F')
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(255, 255, 255); doc.text('DEMANDE DE DEVIS', 165, 20, { align: 'center' })
  doc.setFontSize(14); doc.text(numero || '', 165, 30, { align: 'center' })

  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(107, 114, 128)
  doc.text(`Date : ${date} à ${maintenant.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`, 135, 44)
  doc.text(`Site : ${societe}`, 135, 50)
  const auteur = doc.splitTextToSize(`Créé par : ${creePar || '—'}`, 60)
  doc.text(auteur, 135, 56)

  // Le cadre grandit avec la liste des fournisseurs, et tout ce qui suit descend d'autant.
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11)
  const noms = doc.splitTextToSize(fournisseurs || '—', 102)
  const plus = Math.max(0, (noms.length - 2) * 4.6, (auteur.length - 3) * 4)
  doc.setFillColor(249, 250, 251); doc.roundedRect(15, 40, 112, 24 + plus, 3, 3, 'F')
  doc.setFontSize(8); doc.setTextColor(107, 114, 128); doc.text('FOURNISSEUR(S)', 20, 47)
  doc.setFontSize(11); doc.setTextColor(17, 24, 39); doc.text(noms, 20, noms.length > 1 ? 54 : 57)
  doc.setDrawColor(229, 231, 235); doc.line(15, 68 + plus, 195, 68 + plus)

  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(17, 24, 39); doc.text('Bonjour,', 15, 76 + plus)
  const intro = doc.splitTextToSize("Pourriez-vous nous faire un devis (délais / disponibilité) sous l'entité CLMTP SABLE SUR SARTHE pour les références ci-dessous :", 180)
  doc.text(intro, 15, 84 + plus)

  autoTable(doc, {
    head: [['Réf.', 'Désignation', 'Qté']],
    body: lignes.map(l => [l.reference || '—', l.designation, formatQuantite(parseFloat(l.quantite) || 0)]),
    startY: 90 + plus + intro.length * 6, styles: { fontSize: 9, cellPadding: 3 }, ...STYLE_TABLEAU,
    columnStyles: { 0: { cellWidth: 42, fontStyle: 'bold', font: 'courier' }, 1: { cellWidth: 118 }, 2: { cellWidth: 20, halign: 'center' } },
    margin: { left: 15, right: 15, bottom: 20 },
  })
  if (notes) ecrireBloc(doc, 'NOTES :', notes, { x: 15, y: doc.lastAutoTable.finalY + 12 })

  numeroterPages(doc, `${societe} — LogiWMS`, 105, 290)
  for (let i = 1; i <= doc.getNumberOfPages(); i++) { doc.setPage(i); doc.text(`${numero} — Imprimé le ${date}`, 105, 285, { align: 'center' }) }
  return doc
}
