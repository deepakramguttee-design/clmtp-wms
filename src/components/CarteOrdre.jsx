import { piecesSorties } from "../accueilAtelier.js"

/** Un OR sur téléphone : numéro, état, engin, pièces sorties. alertes : textes à signaler (urgent, chrono oublié). */
export default function CarteOrdre({ ordre, rang, statut, alertes = [], onOuvrir }) {
  const pieces = piecesSorties(ordre)
  return (
    <button type="button" className="tel-or" onClick={() => onOuvrir(ordre)}>
      <span className="tel-or-tete"><b>{ordre.numero}</b><span>{statut}</span></span>
      <span className="tel-or-machine">{[ordre.machine, ordre.immat].filter(Boolean).join(", ") || "Machine non renseignée"}</span>
      {alertes.length > 0 && <span className="tel-or-alerte">{alertes.join(", ")}</span>}
      <span className="tel-or-pieces">{pieces ? `Pièces sorties : ${pieces.sorties} sur ${pieces.total}` : "Aucune pièce inscrite"}</span>
      {pieces && <span aria-hidden="true" className="mag-jauge" style={{ "--w": `${pieces.part}%`, "--rang": rang }}><i/></span>}
    </button>
  )
}
