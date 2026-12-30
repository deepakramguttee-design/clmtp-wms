import { useEffect, useState } from "react"
import { listerSauvegardes } from "../db.js"
import { formatQuantite } from "../quantites.js"
import { Avis, Bouton } from "./ReceptionScanVues.jsx"
import { Titre, dateHeure } from "./RemplacerStockVues.jsx"

const ORIGINES = { remplacement: "avant un remplacement", restauration: "avant une restauration" }

/** Sauvegardes du site, la plus récente en premier. onChoisir(sauvegarde) ouvre l'aperçu de restauration. */
export default function SauvegardesStock({ site, onChoisir }) {
  const [liste, setListe] = useState(null)
  const [erreur, setErreur] = useState("")
  const [essai, setEssai] = useState(0)

  useEffect(() => {
    let annule = false
    setErreur("")
    listerSauvegardes(site.id).then(l => { if (!annule) setListe(l) }, e => { if (!annule) setErreur(e.message) })
    return () => { annule = true }
  }, [site.id, essai])

  return (
    <section className="mag-bloc rst-pile">
      <Titre note={site.label}>Sauvegardes du stock</Titre>
      <p className="mag-vide">Une sauvegarde complète est faite avant chaque remplacement et chaque restauration.</p>
      {erreur && <Avis ton="erreur"><p>{erreur}</p><Bouton onClick={() => setEssai(n => n + 1)}>Réessayer</Bouton></Avis>}
      {!liste && !erreur && <p role="status">Chargement…</p>}
      {liste?.length === 0 && <p>Aucune sauvegarde : le stock de ce site n'a jamais été remplacé.</p>}
      {liste?.length > 0 && (
        <ul className="rst-sauvegardes">
          {liste.map(s => (
            <li key={s.id}>
              <div>
                <b>{dateHeure(s.cree_le)}</b>
                <span>N° {s.id}, {ORIGINES[s.origine] || s.origine}{s.auteur ? `, par ${s.auteur}` : ""}</span>
                <span>{Number(s.nb_articles).toLocaleString("fr-FR")} articles, stock total {formatQuantite(s.stock_total)}</span>
              </div>
              <Bouton onClick={() => onChoisir(s)} aria-label={`Restaurer la sauvegarde n° ${s.id}`}>Restaurer…</Bouton>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
