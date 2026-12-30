import { useEffect, useMemo, useState } from "react"
import { coutsCharges, lireCoutsChantiers, partBudget, repartirCouts, texteCout } from "../coutsChantiers.js"
import { formatQuantite } from "../quantites.js"

const LECTURE = { site: null, complet: false, couts: null, raison: "" }

/** Stock consommé par chantier. Total de la base ; sans elle, calcul sur les mouvements chargés, signalé comme partiel. */
export function useCoutsChantiers(siteId, mouvements, chantiers) {
  const [lu, setLu] = useState(LECTURE)
  useEffect(() => {
    let actif = true
    setLu(LECTURE)
    lireCoutsChantiers(siteId).then(r => { if (actif) setLu({ ...r, site: siteId }) })
    return () => { actif = false }
  }, [siteId, chantiers.length]) // un chantier créé peut reprendre des sorties écrites à la main

  return useMemo(() => {
    const lecture = lu.site !== siteId
    const couts = lecture ? [] : lu.couts ?? coutsCharges(mouvements, chantiers)
    return { ...repartirCouts(couts, chantiers), lecture, complet: lu.complet, raison: lu.raison }
  }, [lu, siteId, mouvements, chantiers])
}

export function AvisPartiel({ couts, charges }) {
  if (couts.lecture || couts.complet) return null
  return <p className="cch-avis" role="alert"><b>Total partiel.</b> Il ne compte que les {formatQuantite(charges)} derniers mouvements : le vrai total peut être plus élevé. {couts.raison}</p>
}

/** Texte du stock consommé par un chantier. */
export function texteConsomme(cout, { lecture, complet }) {
  if (lecture) return "Lecture…"
  if (!cout) return complet ? "Aucun" : "Aucun dans ce total partiel"
  return texteCout(cout) + (complet ? "" : ", total partiel")
}

export function ConsommationCarte({ cout, budget, couts }) {
  const part = partBudget(cout, budget, couts.complet && !couts.lecture)
  const niveau = part && (part.pourcent >= 90 ? "haut" : part.pourcent >= 70 ? "moyen" : "bas")
  return (
    <div className="cch-carte">
      <p><span>Stock consommé</span> <b>{texteConsomme(cout, couts)}</b></p>
      {part && <><div className="cch-jauge" data-niveau={niveau}><i style={{ width: `${Math.min(100, part.pourcent)}%` }}/></div><p className="cch-part">{part.texte}</p></>}
    </div>
  )
}

/** Sorties dont le chantier n'est pas dans la liste : sans ce tableau, leur coût ne serait visible nulle part. */
export function ChantiersHorsListe({ couts }) {
  if (couts.lecture || couts.horsListe.length === 0) return null
  return (
    <section className="cch-hors" aria-labelledby="cch-hors">
      <h2 id="cch-hors">Chantiers qui ne sont pas dans la liste</h2>
      <p>Nom écrit à la main au moment de la sortie, ou chantier supprimé. Créez un chantier du même nom pour y rattacher les sorties écrites à la main.</p>
      <div className="cch-tableau" tabIndex={0} role="region" aria-labelledby="cch-hors">
        <table>
          <thead><tr><th>Nom noté</th><th className="droite">Quantité</th><th className="droite">Coût{couts.complet ? "" : " (partiel)"}</th></tr></thead>
          <tbody>{couts.horsListe.map((c, i) => <tr key={`${i} ${c.nom}`}><td>{c.nom}</td><td className="droite">{formatQuantite(c.quantite)}</td><td className="droite">{texteCout(c)}</td></tr>)}</tbody>
        </table>
      </div>
    </section>
  )
}
