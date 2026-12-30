import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import { AvisQuantite } from "./ChampQuantite.jsx"
import { rechercherArticle } from "../rechercheArticle.js"
import { formatQuantite, lireQuantite, sommeQuantites } from "../quantites.js"

const CHOIX_MAX = 8
const RECHERCHE_MIN = 2
export const pluriel = (n, mot) => `${n} ${mot}${n > 1 ? "s" : ""}`

const CLASSES = { neutre: "mag-second rec-bt", fort: "mag-fort rec-bt", danger: "mag-second rec-bt danger" }

export function Bouton({ ton = "neutre", dense, ...reste }) {
  return <button type="button" className={dense ? `${CLASSES[ton]} dense` : CLASSES[ton]} {...reste}/>
}

export function Avis({ ton, titre, children }) {
  return (
    <div role={ton === "succes" ? "status" : "alert"} className={`rec-bandeau ${ton}`}>
      {titre && <strong>{titre}</strong>}
      {children}
    </div>
  )
}

/** Bouton qui demande confirmation sur place avant d'effacer. */
export function BoutonConfirme({ libelle, question, oui, onOui, disabled }) {
  const [demande, setDemande] = useState(false)
  if (!demande) return <Bouton disabled={disabled} onClick={() => setDemande(true)}>{libelle}</Bouton>
  return (
    <div className="rec-confirme">
      <span>{question}</span>
      <Bouton autoFocus onClick={() => setDemande(false)}>Annuler</Bouton>
      <Bouton ton="danger" disabled={disabled} onClick={() => { setDemande(false); onOui() }}>{oui}</Bouton>
    </div>
  )
}

export function ChampTexte({ libelle, note, style, ...reste }) {
  return (
    <label style={{ display: "block", minWidth: 0 }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: "var(--fg-555555)", display: "block", marginBottom: 5 }}>
        {libelle} {note && <span style={{ fontSize: 10, fontWeight: 400, color: "var(--fg-8a9ab8)" }}>{note}</span>}
      </span>
      <input type="text" autoComplete="off" {...reste}
        style={{ width: "100%", minHeight: 44, padding: "9px 12px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, fontSize: 16, outline: "none", boxSizing: "border-box", ...style }}/>
    </label>
  )
}

function NomArticle({ article }) {
  return (
    <div className="rec-article">
      <b>{article.name || article.id}</b>
      <span>{article.id}{article.fournisseur ? ` · ${article.fournisseur}` : ""}</span>
    </div>
  )
}

// Fleches haut et bas : meme colonne, ligne voisine. Entree ramene au champ de scan (data-retour-scan).
function changerDeLigne(e) {
  const pas = { ArrowUp: -1, ArrowDown: 1 }[e.key]
  if (!pas) return
  e.preventDefault()
  const champs = [...e.currentTarget.closest("table").querySelectorAll(`[data-colonne="${e.currentTarget.dataset.colonne}"]`)]
  champs[champs.indexOf(e.currentTarget) + pas]?.focus()
}

function CaseSaisie({ colonne, onValeur, ...reste }) {
  return <input type="text" inputMode="decimal" autoComplete="off" data-retour-scan="" data-colonne={colonne} className={`rec-saisie ${colonne}`} {...reste}
    onFocus={e => e.target.select()} onKeyDown={changerDeLigne} onChange={e => onValeur(e.target.value)}/>
}

function LigneReception({ ligne, rang, figee, voitPrix, onModifier, onSupprimer, onSeparer }) {
  const [part, setPart] = useState(null) // quantité à détacher ; null = séparation fermée
  const { article } = ligne
  const nom = article.name || article.id
  const detacher = () => { if (onSeparer(part)) setPart(null) }
  return <>
    <tr className="neuf">
      <td className="droite gris">{rang}</td>
      <td><b>{nom}</b></td>
      <td className="code">{article.id}</td>
      <td className="gris">{article.fournisseur || "—"}</td>
      <td>
        <CaseSaisie colonne="quantite" disabled={figee} value={ligne.quantite} aria-label={`Quantité de ${nom}`} onValeur={quantite => onModifier({ quantite })}/>
        <AvisQuantite saisie={ligne.quantite}/>
      </td>
      {voitPrix && <td><CaseSaisie colonne="prix" disabled={figee} value={ligne.prix} placeholder="Facultatif" aria-label={`Prix HT de ${nom}`} onValeur={prix => onModifier({ prix })}/></td>}
      <td className="actions">
        <Bouton dense disabled={figee} aria-expanded={part !== null} aria-label={`Séparer ${nom}`} onClick={() => setPart(p => (p === null ? "" : null))}>Séparer</Bouton>{" "}
        <Bouton dense ton="danger" disabled={figee} aria-label={`Supprimer ${nom}`} onClick={onSupprimer}>✕</Bouton>
      </td>
    </tr>
    {part !== null && !figee && (
      <tr>
        <td colSpan={voitPrix ? 7 : 6} className="droite">
          <label>Quantité à mettre sur une autre ligne{" "}
            <input autoFocus type="text" inputMode="decimal" autoComplete="off" value={part} onChange={e => setPart(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") detacher(); else if (e.key === "Escape") setPart(null) }} className="rec-saisie" style={{ width: 100 }}/>
          </label>{" "}
          <Bouton dense disabled={!part.trim()} onClick={detacher}>Détacher</Bouton>
        </td>
      </tr>
    )}
  </>
}

/** onModifier(id, champs), onSupprimer(id), onSeparer(id, quantite) → true si la separation a reussi. */
export function TableauLignes({ lignes, figee, voitPrix, onModifier, onSupprimer, onSeparer }) {
  const colonnes = [["N°", 44], ["Article"], ["Référence", "18%"], ["Fournisseur", "16%"], ["Quantité", 120], ...(voitPrix ? [["Prix HT €", 120]] : []), ["", 150]]
  return (
    <div className="rec-tableau">
      <table>
        <thead><tr>
          {colonnes.map(([titre, width]) => <th key={titre} scope="col" style={{ width }} className={["N°", "Quantité", "Prix HT €"].includes(titre) ? "droite" : undefined}>{titre}</th>)}
        </tr></thead>
        <tbody>
          {lignes.map((ligne, i) => (
            <LigneReception key={ligne.id} ligne={ligne} rang={i + 1} figee={figee} voitPrix={voitPrix}
              onModifier={champs => onModifier(ligne.id, champs)} onSupprimer={() => onSupprimer(ligne.id)} onSeparer={quantite => onSeparer(ligne.id, quantite)}/>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const contient = (article, texte) =>
  [article.name, article.id, article.sku, article.fournisseur].some(v => String(v || "").toLowerCase().includes(texte))

const CONSIGNES = {
  inconnu: "Code inconnu : cherchez l'article, ou ignorez ce code.",
  choix: "Plusieurs articles portent ce code : choisissez le bon.",
  propositions: "Pas de code exact. Articles proches, à vérifier avant de choisir :",
}

export function CodeATraiter({ element, products, figee, onChoisir, onIgnorer }) {
  const [recherche, setRecherche] = useState("")
  const texte = recherche.trim().toLowerCase()
  const cherche = texte.length >= RECHERCHE_MIN
  const trouves = cherche ? products.filter(a => contient(a, texte)) : rechercherArticle(element.code, products).articles
  return (
    <li>
      <div className="rec-code">
        <div><strong>{element.code}</strong><span> · scanné {element.nombre} fois</span></div>
        <Bouton ton="danger" disabled={figee} onClick={onIgnorer} aria-label={`Ignorer le code ${element.code}`}>Ignorer</Bouton>
      </div>
      <p className="rec-consigne">{CONSIGNES[element.statut] || CONSIGNES.inconnu}</p>
      <ChampTexte libelle="Chercher un article" placeholder="Nom, référence, fournisseur…" disabled={figee} value={recherche} onChange={e => setRecherche(e.target.value)}/>
      <div className="rec-choix">
        {trouves.slice(0, CHOIX_MAX).map((a, i) => (
          <Bouton key={`${a.id}-${i}`} disabled={figee} onClick={() => onChoisir(a)}><NomArticle article={a}/></Bouton>
        ))}
        {trouves.length > CHOIX_MAX && <span className="rec-note">{trouves.length - CHOIX_MAX} de plus : précisez la recherche.</span>}
        {cherche && trouves.length === 0 && <span className="rec-note">Aucun article trouvé.</span>}
      </div>
    </li>
  )
}

export function Recapitulatif({ liste, voitPrix, envoi, onRetour, onEnregistrer }) {
  const sansPrix = liste.lignes.filter(l => !l.prix.trim()).length
  const total = formatQuantite(sommeQuantites(liste.lignes.map(l => lireQuantite(l.quantite))))
  // Hors de #root, rendu inerte : la touche Tab reste dans la fenêtre.
  useEffect(() => {
    const page = document.getElementById("root")
    page.inert = true
    return () => { page.inert = false }
  }, [])
  return createPortal(
    <div role="dialog" aria-modal="true" aria-labelledby="recap-reception" className="rec-voile" onKeyDown={e => { if (e.key === "Escape" && !envoi) onRetour() }}>
      <div className="mag-dialogue rec-recap">
        <h2 id="recap-reception">Enregistrer cette réception ?</h2>
        <p>
          BL <strong>{liste.numBl.trim()}</strong>{liste.numBdc.trim() && <> · BDC <strong>{liste.numBdc.trim()}</strong></>} · {pluriel(liste.lignes.length, "ligne")} · quantité totale {total}
        </p>
        <ul>
          {liste.lignes.map(l => (
            <li key={l.id}>
              <NomArticle article={l.article}/>
              <div>
                <strong>+{formatQuantite(lireQuantite(l.quantite))}</strong>
                {voitPrix && l.prix.trim() && <div className="rec-note">{l.prix.trim()} € HT</div>}
              </div>
            </li>
          ))}
        </ul>
        {voitPrix && sansPrix > 0 && <p className="rec-note">{pluriel(sansPrix, "ligne")} sans prix : le stock augmente, mais aucun lot d'achat (FIFO) n'est créé.</p>}
        <div className="rec-pied">
          <Bouton autoFocus disabled={envoi} onClick={onRetour}>Retour</Bouton>
          <Bouton ton="fort" disabled={envoi} onClick={onEnregistrer}>{envoi ? "Enregistrement…" : "Enregistrer"}</Bouton>
        </div>
      </div>
    </div>,
    document.body,
  )
}
