import { useCallback, useEffect, useState } from "react"
import { formatDecimal } from "../montants.js"
import { changerTaux, lireTaux, lireTauxHoraires } from "../tauxHoraires.js"

function LigneTaux({ ligne, onChange }) {
  const [saisie, setSaisie] = useState(null) // null : lecture seule
  const [refus, setRefus] = useState("")
  const [envoi, setEnvoi] = useState(false)
  const enregistrer = async e => {
    e.preventDefault()
    const lu = lireTaux(saisie)
    if (lu.refus) { setRefus(lu.refus); return }
    setEnvoi(true); setRefus("")
    try { onChange(await changerTaux(ligne.id, lu.taux)); setSaisie(null) } catch (panne) { setRefus(panne.message) } finally { setEnvoi(false) }
  }
  return (
    <li className="taux-ligne">
      <b>{ligne.technicien}</b>
      {saisie === null
        ? <><span>{formatDecimal(Number(ligne.taux_horaire), 2)} €/h</span>
          <button type="button" className="mag-second" aria-label={`Modifier le taux de ${ligne.technicien}`} onClick={() => setSaisie(String(Number(ligne.taux_horaire)).replace(".", ","))}>Modifier</button></>
        : <form onSubmit={enregistrer} noValidate>
          <input type="text" inputMode="decimal" autoComplete="off" autoFocus aria-label={`Taux de ${ligne.technicien} en euros par heure`} value={saisie} disabled={envoi} onChange={e => { setRefus(""); setSaisie(e.target.value) }}/>
          <button type="submit" className="mag-fort" disabled={envoi}>{envoi ? "Enregistrement…" : "Enregistrer"}</button>
          <button type="button" className="mag-second" disabled={envoi} onClick={() => { setRefus(""); setSaisie(null) }}>Annuler</button>
        </form>}
      {refus && <p role="alert" className="taux-refus">{refus}</p>}
    </li>
  )
}

/** Taux horaires de l'atelier (administrateur et responsables). */
export default function TauxHoraires() {
  const [lignes, setLignes] = useState(null)
  const [panne, setPanne] = useState("")
  const charger = useCallback(() => {
    setPanne("")
    lireTauxHoraires().then(setLignes, e => { console.error("[taux horaires]", e); setPanne("Les taux n'ont pas pu être lus. Vérifiez le réseau.") })
  }, [])
  useEffect(() => { charger() }, [charger])
  return (
    <div>
      <div><h1>Taux horaires</h1><p>Un changement s'applique à tous les OR, y compris les anciens.</p></div>
      {panne && <p role="alert" className="taux-refus">{panne} <button type="button" className="mag-second" onClick={charger}>Réessayer</button></p>}
      {!panne && !lignes && <p className="taux-vide">Lecture des taux…</p>}
      {lignes?.length === 0 && <p className="taux-vide">Aucun taux enregistré. Un administrateur les crée dans « Utilisateurs ».</p>}
      {lignes?.length > 0 && <ul className="taux">{lignes.map(l => <LigneTaux key={l.id} ligne={l} onChange={n => setLignes(prev => prev.map(x => (x.id === n.id ? n : x)))}/>)}</ul>}
    </div>
  )
}
