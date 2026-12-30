import { useEffect } from "react"
import { createPortal } from "react-dom"
import { formatPrixUnitaire } from "../../montants.js"
import { lirePrix } from "../../prix.js"
import { formatQuantite, lireQuantite, stockApres } from "../../quantites.js"
import { Avis, Bouton, pluriel } from "../ReceptionScanVues.jsx"

/** Récapitulatif avant l'envoi. details : [[libellé, valeur]], les lignes vides sont déjà retirées. */
export default function ConfirmerMouvement({ type, lignes, details, stockDe, envoi, erreur, enPause, onRetour, onConfirmer }) {
  const entree = type === "entree"
  // Hors de #root, rendu inerte : la touche Tab reste dans la fenêtre.
  useEffect(() => {
    const page = document.getElementById("root")
    page.inert = true
    return () => { page.inert = false }
  }, [])
  return createPortal(
    <div role="dialog" aria-modal="true" aria-labelledby="mvt-confirmer" className="rec-voile" inert={enPause ? "" : undefined} onKeyDown={e => { if (e.key === "Escape" && !envoi) onRetour() }}>
      <div className="mag-dialogue rec-recap mvt-recap" data-type={type}>
        <h2 id="mvt-confirmer">{entree ? "Enregistrer cette entrée ?" : "Enregistrer cette sortie ?"}</h2>
        <p>{pluriel(lignes.length, "article")}</p>
        <ul>
          {lignes.map(l => (
            <li key={l.cle}>
              <div className="rec-article"><b>{l.article.name}</b><span>{l.article.id}, stock {formatQuantite(stockDe(l.article))} puis {formatQuantite(stockApres(type, stockDe(l.article), l.quantite))}</span></div>
              <div><strong>{entree ? "+" : "−"}{formatQuantite(lireQuantite(l.quantite))}</strong>{entree && l.prix.trim() && <div className="rec-note">{formatPrixUnitaire(lirePrix(l.prix).valeur)} l'unité</div>}</div>
            </li>
          ))}
        </ul>
        <dl>{details.map(([nom, valeur]) => <div key={nom}><dt>{nom}</dt><dd>{valeur}</dd></div>)}</dl>
        {erreur && <Avis ton="erreur">{erreur}</Avis>}
        <div className="rec-pied">
          <Bouton autoFocus disabled={envoi} onClick={onRetour}>Modifier</Bouton>
          <Bouton ton="fort" disabled={envoi} onClick={onConfirmer}>{envoi ? "Enregistrement…" : "Confirmer"}</Bouton>
        </div>
      </div>
    </div>,
    document.body,
  )
}
