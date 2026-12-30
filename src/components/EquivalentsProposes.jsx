import { formatQuantite } from "../quantites.js"

/** Équivalents en stock d'une pièce introuvable ou à zéro. propositions : equivalentsEnStock(). Rien à proposer : rien d'affiché. */
export default function EquivalentsProposes({ propositions, onChoisir }) {
  if (!propositions.length) return null
  return (
    <div className="scan-avis eqp" data-ton="attention" role="status">
      <b>{propositions.length > 1 ? "Équivalents en stock" : "Équivalent en stock"}</b>
      {propositions.map(({ reference, article, stock }) => (
        <button key={article.id} type="button" className="scan-ligne" onClick={() => onChoisir(article)}>
          <span><b>{article.id}, {article.name}</b>Remplace {reference}. {formatQuantite(stock)} en stock{article.location ? `, ${article.location}` : ""}</span>
        </button>
      ))}
    </div>
  )
}
