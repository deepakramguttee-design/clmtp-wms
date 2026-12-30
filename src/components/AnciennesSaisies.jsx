import { useState } from "react"

const VISIBLES = 5

/** Saisies gardées sur l'appareil et jamais envoyées : quels articles, quelle valeur, et quoi en faire. */
export default function AnciennesSaisies({ articles, resume, onOuvrir, onOublier }) {
  const [toutes, setToutes] = useState(false)
  if (articles.length === 0) return null
  const plusieurs = articles.length > 1
  return (
    <section className="anciennes-saisies" aria-label="Anciennes saisies à vérifier">
      <p><b>{articles.length} ancienne{plusieurs ? "s" : ""} saisie{plusieurs ? "s" : ""} à vérifier.</b> Gardée{plusieurs ? "s" : ""} sur cet appareil, jamais envoyée{plusieurs ? "s" : ""}. La liste montre les valeurs de la base.</p>
      <ul>
        {(toutes ? articles : articles.slice(0, VISIBLES)).map(p => (
          <li key={p.id}>
            <span><b>{p.sku || p.id}</b> {p.name}<small>Ancienne saisie : {resume(p)}</small></span>
            <button type="button" className="mag-second" onClick={() => onOuvrir(p)} aria-label={`Vérifier ${p.sku || p.id}`}>Vérifier</button>
            <button type="button" className="mag-second" onClick={() => onOublier(p.id)} aria-label={`Oublier la saisie de ${p.sku || p.id}`}>Oublier</button>
          </li>
        ))}
      </ul>
      {!toutes && articles.length > VISIBLES && <button type="button" className="mag-second" onClick={() => setToutes(true)}>Voir les {articles.length}</button>}
    </section>
  )
}
