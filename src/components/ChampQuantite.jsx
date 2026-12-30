import { useState } from "react"
import { analyserQuantite, avisQuantite, formatQuantite } from "../quantites.js"

/** Sous un champ de quantité : dit pourquoi la saisie n'est pas comprise. Rien si elle est vide ou valide. */
export function AvisQuantite({ saisie, positif = true }) {
  const avis = avisQuantite(saisie, { positif })
  return avis ? <div role="alert" style={{ fontSize: 11, color: "var(--fg-dc2626)", marginTop: 4, fontWeight: 600 }}>{avis}</div> : null
}

/**
 * Quantité déjà enregistrée, modifiable sur place. Le texte tapé reste local (« 2, » n'est pas encore un nombre) ;
 * seule une quantité valide est transmise. En quittant le champ, il réaffiche la valeur retenue.
 */
export function ChampQuantite({ valeur, onValeur, disabled, style }) {
  const [saisie, setSaisie] = useState(null)
  const changer = texte => {
    setSaisie(texte)
    const lu = analyserQuantite(texte, { positif: true })
    if (!lu.erreur && lu.valeur !== valeur) onValeur(lu.valeur)
  }
  return (
    <div>
      <input type="text" inputMode="decimal" value={saisie ?? formatQuantite(valeur)} disabled={disabled} style={style}
        onChange={e => changer(e.target.value)} onBlur={() => setSaisie(null)} />
      {saisie !== null && <AvisQuantite saisie={saisie} />}
    </div>
  )
}
