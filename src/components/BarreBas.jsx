import { libelleCourt } from "../navigation.js"

/** Barre du bas du téléphone. pages : [{ id, label }] ; pastilles : { idPage: nombre } ; onPlus ouvre le menu complet. */
export default function BarreBas({ pages, page, onPage, pastilles, menuOuvert, onPlus }) {
  return (
    <nav className="mobile-bottom-nav bb" aria-label="Pages principales">
      {pages.map(p => (
        <button key={p.id} type="button" title={p.label} aria-current={p.id === page ? "page" : undefined} onClick={() => onPage(p.id)}>
          <span className="bb-libelle">{libelleCourt(p)}</span>
          {pastilles[p.id] > 0 && <span className="bh-pastille">{pastilles[p.id]}</span>}
        </button>
      ))}
      <button type="button" aria-expanded={menuOuvert} onClick={onPlus}><span className="bb-libelle">Plus</span></button>
    </nav>
  )
}
