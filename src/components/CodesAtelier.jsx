import { nomDeConnexion } from "../identifiant.js"
import { useCallback, useEffect, useRef, useState } from "react"
import { etatPersonne, finBlocage, verifierNouveauCode } from "../codesAtelier.js"
import { getUtilisateursSite } from "../db.js"
import { debloquerPersonne, debloquerTablette, definirCode, definirTablette, etatCodes } from "../tabletteDb.js"

const nomCompte = u => [u.prenom, u.nom].filter(Boolean).join(" ") || nomDeConnexion(u.email)
const seulementChiffres = texte => texte.replace(/\D/g, "").slice(0, 4)

/** Code tapé deux fois, masqué, oublié dès l'envoi. */
function FormCode({ personne, envoi, onEnregistrer, onAnnuler }) {
  const [code, setCode] = useState("")
  const [confirmation, setConfirmation] = useState("")
  const [refus, setRefus] = useState("")
  const premier = useRef(null)
  useEffect(() => { premier.current?.focus() }, [])
  const envoyer = async e => {
    e.preventDefault()
    const avis = verifierNouveauCode(code, confirmation)
    const aEnvoyer = code
    setCode(""); setConfirmation("")
    setRefus(avis || await onEnregistrer(aEnvoyer))
    premier.current?.focus()
  }
  const champ = { type: "password", inputMode: "numeric", autoComplete: "new-password", maxLength: 4, disabled: envoi }
  return (
    <form className="cod-form" onSubmit={envoyer} noValidate autoComplete="off" aria-label={`Code de ${personne.nom}`}>
      <label>Nouveau code (4 chiffres)<input ref={premier} {...champ} name="code-atelier" value={code} onChange={e => { setRefus(""); setCode(seulementChiffres(e.target.value)) }}/></label>
      <label>Même code encore une fois<input {...champ} name="code-atelier-bis" value={confirmation} onChange={e => { setRefus(""); setConfirmation(seulementChiffres(e.target.value)) }}/></label>
      <button type="submit" className="mag-fort" disabled={envoi || !code || !confirmation}>{envoi ? "Enregistrement…" : "Enregistrer le code"}</button>
      <button type="button" className="mag-second" disabled={envoi} onClick={onAnnuler}>Annuler</button>
      {refus && <p role="alert" className="cod-refus">{refus}</p>}
    </form>
  )
}

/** Comptes en lecture du site, à déclarer comme tablette ou à retirer. */
function Tablettes({ tablettes, comptes, envoi, onAgir }) {
  const [choix, setChoix] = useState("")
  const libres = comptes.filter(u => u.role === "lecteur" && u.actif !== false && !tablettes.some(t => String(t.id) === String(u.id)))
  const declarer = async e => {
    e.preventDefault()
    const compte = libres.find(u => String(u.id) === choix)
    if (compte && await onAgir(() => definirTablette(compte.id, true), `${nomCompte(compte)} est maintenant une tablette d'atelier.`)) setChoix("")
  }
  return <>
    <h3>Tablettes</h3>
    {tablettes.length === 0 && <p className="mag-vide">Aucune tablette déclarée sur ce site.</p>}
    <ul className="cod-liste">
      {tablettes.map(t => {
        const bloquee = Boolean(finBlocage(t.bloque_jusqua))
        return <li key={t.id}>
          <div><b>{t.nom}</b><small className={bloquee ? "cod-refus" : undefined}>{bloquee ? "Bloquée : trop de codes refusés" : `${t.echecs_24h} code${t.echecs_24h > 1 ? "s" : ""} refusé${t.echecs_24h > 1 ? "s" : ""} en 24 h`}{t.actif === false && ", compte désactivé"}</small></div>
          {(bloquee || t.echecs_24h > 0) && <button type="button" className={bloquee ? "mag-fort" : "mag-second"} disabled={envoi} onClick={() => onAgir(() => debloquerTablette(t.id), `${t.nom} : compteur remis à zéro.`)}>{bloquee ? "Débloquer" : "Remettre à zéro"}</button>}
          <button type="button" className="mag-second" disabled={envoi} onClick={() => onAgir(() => definirTablette(t.id, false), `${t.nom} n'est plus une tablette.`)}>Retirer</button>
        </li>
      })}
    </ul>
    <form className="cod-form" onSubmit={declarer}>
      <label>Déclarer un compte comme tablette<select value={choix} onChange={e => setChoix(e.target.value)} disabled={envoi}>
        <option value="">Choisir un compte en lecture</option>{libres.map(u => <option key={u.id} value={u.id}>{nomCompte(u)}</option>)}
      </select></label>
      <button type="submit" className="mag-second" disabled={envoi || !choix}>Déclarer</button>
      {libres.length === 0 && <p className="mag-vide">Seul un compte de rôle Lecteur peut devenir une tablette : créez-le ci-dessus, puis revenez ici.</p>}
    </form>
  </>
}

/** Administration des codes d'atelier et des tablettes (page Utilisateurs, admin seulement). */
export default function CodesAtelier({ siteId }) {
  const [etat, setEtat] = useState(null)
  const [comptes, setComptes] = useState([])
  const [panne, setPanne] = useState("")
  const [edition, setEdition] = useState(null)
  const [avis, setAvis] = useState(null)
  const [envoi, setEnvoi] = useState(false)
  const verrou = useRef(false)

  const charger = useCallback(async () => {
    try {
      const [lu, utilisateurs] = await Promise.all([etatCodes(siteId), getUtilisateursSite(siteId)])
      setEtat(lu); setComptes(utilisateurs); setPanne("")
    } catch (e) { setPanne(e.code === "PGRST202" ? "La mise à jour de la base doit d'abord être appliquée." : e.message) }
  }, [siteId])
  useEffect(() => { charger() }, [charger])

  /** Rend « » si la base a confirmé, sinon le texte du refus. */
  const executer = async (action, texte) => {
    if (verrou.current) return "Une action est déjà en cours."
    verrou.current = true
    setEnvoi(true); setAvis(null)
    try {
      await action()
      setAvis({ texte })
      return ""
    } catch (e) { return e.message } finally {
      verrou.current = false
      setEnvoi(false)
      charger()
    }
  }
  const agir = async (action, texte) => {
    const refus = await executer(action, texte)
    if (refus) setAvis({ texte: refus, refus: true })
    return !refus
  }
  const enregistrerCode = p => async code => {
    const refus = await executer(() => definirCode(p.id, code), `Le code de ${p.nom} est enregistré.`)
    if (!refus) setEdition(null)
    return refus
  }

  return (
    <section className="mag-bloc cod" aria-labelledby="cod-titre">
      <h2 id="cod-titre">Codes de l'atelier</h2>
      <p>Chaque personne ouvre la tablette avec son nom et son code. Un code enregistré ne peut plus être relu : en cas d'oubli, définissez-en un nouveau.</p>
      {avis && <p role={avis.refus ? "alert" : "status"} className={avis.refus ? "cod-refus" : "cod-ok"}>{avis.texte}</p>}
      {panne && <p role="alert" className="cod-refus">{panne} <button type="button" className="mag-second" onClick={charger}>Réessayer</button></p>}
      {!etat && !panne && <p className="mag-vide">Chargement…</p>}
      {etat && <>
        <h3>Personnes</h3>
        {etat.personnes.length === 0 && <p className="mag-vide">Aucune personne active sur ce site.</p>}
        <ul className="cod-liste">
          {etat.personnes.map(p => {
            const { texte, bloque } = etatPersonne(p)
            return <li key={p.id}>
              <div><b>{p.nom}</b><small className={bloque ? "cod-refus" : undefined}>{texte}</small></div>
              {bloque && <button type="button" className="mag-fort" disabled={envoi} onClick={() => agir(() => debloquerPersonne(p.id), `${p.nom} peut de nouveau taper son code.`)} aria-label={`Débloquer ${p.nom}`}>Débloquer</button>}
              {edition !== p.id && <button type="button" className="mag-second" disabled={envoi} onClick={() => { setAvis(null); setEdition(p.id) }} aria-label={`${p.code_defini ? "Changer" : "Définir"} le code de ${p.nom}`}>{p.code_defini ? "Changer le code" : "Définir le code"}</button>}
              {edition === p.id && <FormCode personne={p} envoi={envoi} onEnregistrer={enregistrerCode(p)} onAnnuler={() => setEdition(null)}/>}
            </li>
          })}
        </ul>
        <Tablettes tablettes={etat.tablettes} comptes={comptes} envoi={envoi} onAgir={agir}/>
      </>}
    </section>
  )
}
