import { useState } from "react"

/** Réponse perdue : rien d'autre ne part tant que cette saisie n'est pas éclaircie. onFini({ texte, refus }). */
export default function VerifierSaisie({ s, onFini }) {
  const [echec, setEchec] = useState("")
  const { libelle } = s.doute

  const verifier = async () => {
    setEchec("")
    const r = await s.reverifier()
    if (r.ok) { onFini({ texte: `Enregistré une seule fois : ${libelle}.` }); return }
    if (!r.erreur || r.erreur.hint === "SESSION_INVALIDE") return
    if (r.enDoute) setEchec(r.erreur.message)
    else onFini({ texte: `Non enregistré : ${libelle}. ${r.erreur.message}`, refus: true })
  }

  return (
    <section className="tab-verifier" aria-labelledby="tab-verifier">
      <h2 id="tab-verifier">Une saisie est à vérifier</h2>
      <p className="tab-verifier-quoi">{libelle}</p>
      <p>La base n'a pas répondu : cette saisie est peut-être déjà enregistrée. « Vérifier » la confirme, ou l'enregistre si elle ne l'était pas. Elle ne comptera qu'une fois.</p>
      {echec && <p role="alert" className="tab-avis" data-ton="refus">{echec}</p>}
      <button type="button" className="mag-fort" disabled={s.envoi} onClick={verifier}>{s.envoi ? "Vérification…" : "Vérifier"}</button>
      {echec && <button type="button" className="mag-second" disabled={s.envoi}
        onClick={() => { s.abandonner(); onFini({ texte: `Non vérifié : ${libelle}. Contrôlez avec le magasin avant de la refaire.`, refus: true }) }}>Continuer sans vérifier</button>}
    </section>
  )
}
