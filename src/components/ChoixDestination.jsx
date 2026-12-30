import { useCallback, useEffect, useId, useRef, useState } from "react"
import { MOTIFS_AUTRE, filtrerDestinations, libelleChoix, versDestination } from "../destination.js"

const TYPES = [["or", "Ordre de réparation", "Un OR ouvert"], ["chantier", "Chantier", "Un chantier en cours"], ["autre", "Autre", "À préciser"]]
const AFFICHES_MAX = 40

/** Listes du site, relues à chaque changement de « version » (après un refus). La dernière demande seule compte. */
function useListes(lister, version) {
  const [etat, setEtat] = useState({ listes: null, erreur: "" })
  const demande = useRef(0)
  const lire = useCallback(async () => {
    const n = ++demande.current
    setEtat(e => ({ ...e, erreur: "" }))
    try {
      const listes = await lister()
      if (n === demande.current) setEtat({ listes, erreur: "" })
    } catch (e) { if (n === demande.current) setEtat({ listes: null, erreur: e.message }) }
  }, [lister])
  useEffect(() => { lire(); return () => { demande.current++ } }, [lire, version])
  return { ...etat, lire }
}

function Liste({ type, listes, erreur, onRelire, onChoisir, onHorsListe }) {
  const [recherche, setRecherche] = useState("")
  const or = type === "or"
  const toutes = (or ? listes?.ordres : listes?.chantiers) ?? []
  const trouvees = filtrerDestinations(toutes, recherche)
  return (
    <div className="dest-liste">
      <input type="search" value={recherche} onChange={e => setRecherche(e.target.value)} autoComplete="off"
        aria-label={or ? "Rechercher un ordre de réparation" : "Rechercher un chantier"} placeholder={or ? "N° d'OR ou engin" : "Nom du chantier"}/>
      {!listes && !erreur && <p role="status">Lecture de la liste…</p>}
      {erreur && <div role="alert" className="dest-alerte"><p>{erreur}</p><button type="button" onClick={onRelire}>Réessayer</button></div>}
      {listes && trouvees.length === 0 && <p role="status">{toutes.length ? "Aucun résultat pour cette recherche." : or ? "Aucun OR ouvert sur ce site." : "Aucun chantier en cours sur ce site."}</p>}
      <ul>
        {trouvees.slice(0, AFFICHES_MAX).map(d => (
          <li key={d.id}><button type="button" onClick={() => onChoisir({ type, id: d.id, libelle: d.libelle, engin: d.engin })}><b>{d.libelle}</b>{d.engin && <span>{d.engin}</span>}</button></li>
        ))}
      </ul>
      {trouvees.length > AFFICHES_MAX && <p>{AFFICHES_MAX} affichés sur {trouvees.length} : précisez la recherche.</p>}
      {!or && <button type="button" className="dest-hors" onClick={onHorsListe}>Mon chantier n'est pas dans la liste</button>}
    </div>
  )
}

/** Bouton d'un choix : une fois touché, il porte une coche et le mot « Choisi », pas seulement une couleur. */
function BoutonChoix({ choisi, aide, children, ...reste }) {
  return <button type="button" aria-pressed={choisi} {...reste}><b>{children}</b>
    {choisi ? <span className="dest-coche"><i aria-hidden="true">✓</i> Choisi</span> : aide && <span>{aide}</span>}</button>
}

function Texte({ label, valeur, onValeur, exemple, autoFocus }) {
  const id = useId()
  return <div className="dest-texte"><label htmlFor={id}>{label}</label>
    <input id={id} type="text" maxLength={500} autoComplete="off" autoFocus={autoFocus} value={valeur} onChange={e => onValeur(e.target.value)} placeholder={exemple}/></div>
}

/**
 * « Pour quoi ? » : destination d'une sortie. choix : voir destination.js, null au départ. lister : fonction stable → listes du site.
 * precedente : destination de la pièce d'avant, proposée mais jamais choisie d'office. version : à augmenter pour relire les listes.
 */
export default function ChoixDestination({ choix, onChoix, lister, precedente = null, version = 0, bloque = false }) {
  const { listes, erreur, lire } = useListes(lister, version)
  const titre = useId()
  const choisi = choix?.id != null
  const type = choix?.type
  return (
    <fieldset className="dest" disabled={bloque} aria-labelledby={titre}>
      <legend id={titre}>Pour quoi ?</legend>
      {precedente && !versDestination(choix) && (
        <button type="button" className="dest-meme" onClick={() => onChoix(precedente)}><span>Même destination que la pièce d'avant ?</span><b>{libelleChoix(precedente)}</b><em>Touchez pour la reprendre</em></button>
      )}
      <div className="dest-types">
        {TYPES.map(([cle, nom, aide]) => (
          <BoutonChoix key={cle} choisi={type === cle} aide={aide} onClick={() => type !== cle && onChoix({ type: cle })}>{nom}</BoutonChoix>
        ))}
      </div>
      {choisi && <div className="dest-choisi" role="status"><p><b><i aria-hidden="true">✓</i> {libelleChoix(choix)}</b>{choix.engin && <span>{choix.engin}</span>}</p>
        <button type="button" onClick={() => onChoix({ type })}>Changer</button></div>}
      {!choisi && (type === "or" || (type === "chantier" && choix.nom === undefined)) &&
        <Liste key={type} type={type} listes={listes} erreur={erreur} onRelire={lire} onChoisir={onChoix} onHorsListe={() => onChoix({ type, nom: "" })}/>}
      {type === "chantier" && choix.nom !== undefined && <>
        <Texte autoFocus label="Nom du chantier" valeur={choix.nom} onValeur={nom => onChoix({ type, nom })} exemple="Exemple : Gare de Metz, voie 2"/>
        <button type="button" className="dest-hors" onClick={() => onChoix({ type })}>Revenir à la liste des chantiers</button>
      </>}
      {type === "autre" && <div className="dest-types dest-rapides" role="group" aria-label="Choix rapides">
        {MOTIFS_AUTRE.map(texte => <BoutonChoix key={texte} choisi={choix.texte === texte} onClick={() => onChoix({ type, texte: choix.texte === texte ? "" : texte })}>{texte}</BoutonChoix>)}
      </div>}
      {type === "autre" && <Texte label="Ou précisez (obligatoire)" valeur={choix.texte ?? ""} onValeur={texte => onChoix({ type, texte })} exemple="Exemple : entretien de l'atelier"/>}
    </fieldset>
  )
}
