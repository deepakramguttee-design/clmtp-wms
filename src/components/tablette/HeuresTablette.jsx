import { useCallback, useState } from "react"
import { ordresEnCours } from "../../accueilAtelier.js"
import { dateDuTemps } from "../../chronos.js"
import { lireSaisie, saisieInitiale } from "../../heures.js"
import { versSession } from "../../tablette.js"
import { mesHeures } from "../../tabletteDb.js"
import { CorrectionHeures } from "../HistoriqueHeures.jsx"
import { Champ, ChampsDuree } from "../SaisieHeures.jsx"
import { useLecture } from "./useLecture.js"

function texteDuree(heures) {
  const minutes = Math.round((Number(heures) || 0) * 60)
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`
}

function AjoutHeures({ ordres, envoi, onEnregistrer, onAnnuler }) {
  const [form, setForm] = useState(() => ({ ...saisieInitiale("technicien", {}, []), mode: "duree", ordreId: "" }))
  const [refus, setRefus] = useState("")
  const changer = champ => e => { setRefus(""); setForm(f => ({ ...f, [champ]: e.target.value })) }
  const envoyer = async e => {
    e.preventDefault()
    const ordre = ordres.find(o => String(o.id) === form.ordreId)
    if (!ordre) { setRefus("Choisissez l'ordre de réparation."); return }
    const lue = lireSaisie(form)
    setRefus(lue.refus ?? await onEnregistrer(ordre, lue.heures))
  }
  return (
    <form className="heu-form tab-form" onSubmit={envoyer} noValidate autoComplete="off" aria-label="Saisir des heures">
      <fieldset disabled={envoi}>
        <Champ nom="Ordre de réparation" large><select value={form.ordreId} onChange={changer("ordreId")}>
          <option value="">Choisir</option>
          {ordres.map(o => <option key={o.id} value={o.id}>{[o.numero, o.machine].filter(Boolean).join(", ")}</option>)}
        </select></Champ>
        <Champ nom="Date" large><input type="date" value={form.date} onChange={changer("date")}/></Champ>
        <ChampsDuree form={form} changer={changer}/>
        <Champ nom="Travail fait (facultatif)" large><input value={form.note} onChange={changer("note")}/></Champ>
      </fieldset>
      {refus && <p role="alert" className="tab-refus">{refus}</p>}
      <div className="tab-actions">
        <button type="submit" className="mag-fort" disabled={envoi}>{envoi ? "Enregistrement…" : "Enregistrer"}</button>
        <button type="button" className="mag-second" disabled={envoi} onClick={onAnnuler}>Annuler</button>
      </div>
    </form>
  )
}

function LigneHeures({ h, modifiable, envoi, onCorriger }) {
  const [ouverte, setOuverte] = useState(false)
  const temps = versSession(h), enCours = h.statut === "en_cours"
  return (
    <li className={enCours ? "heu-actif" : undefined}>
      <div className="heu-ligne">
        <div>
          <b className="tab-duree">{enCours ? "Chronomètre en marche" : texteDuree(h.duree_heures)}</b>
          <span className="tab-ligne">{[dateDuTemps(temps, false), h.numero, h.machine].filter(Boolean).join(", ")}</span>
          {h.note && <small>{h.note}</small>}
        </div>
        {modifiable && !ouverte && <button type="button" className="mag-second" disabled={envoi} onClick={() => setOuverte(true)} aria-label={`Corriger ${texteDuree(h.duree_heures)} sur ${h.numero}`}>Corriger</button>}
        {!modifiable && !enCours && <small>Ordre clos</small>}
      </div>
      {modifiable && ouverte && <CorrectionHeures session={temps} envoi={envoi} onCorriger={c => onCorriger(h, c)} onFermer={() => setOuverte(false)}/>}
    </li>
  )
}

/** Heures de la personne connectée : 31 derniers jours, ajout et correction. */
export default function HeuresTablette({ s, site }) {
  const lire = useCallback(() => mesHeures(s.jeton), [s.jeton])
  const { donnees, panne, relire } = useLecture(lire, s.surErreur)
  const [ajout, setAjout] = useState(false)
  const [avis, setAvis] = useState(null)
  const ouverts = ordresEnCours(site.ordres, site.siteId)
  const estOuvert = h => ouverts.some(o => String(o.id) === String(h.ordre_id))

  const ajouter = async (ordre, h) => {
    const { ok, erreur } = await s.envoyer({
      fonction: "tablette_saisir_heures", libelle: `${texteDuree(h.duree)} sur ${ordre.numero}`,
      parametres: { p_ordre_id: ordre.id, p_date: h.date, p_duree_heures: h.duree, p_note: h.note },
    })
    if (!ok) return erreur?.message ?? ""
    setAjout(false)
    setAvis({ texte: `${texteDuree(h.duree)} enregistrées sur ${ordre.numero}.` })
    relire()
    return ""
  }
  const corriger = async (h, c) => {
    setAvis(null)
    const { ok, erreur } = await s.envoyer({
      fonction: "tablette_corriger_heures", libelle: `Correction de vos heures sur ${h.numero}`,
      parametres: { p_id: h.id, p_duree_heures: c.duree, p_date: c.date, p_note: c.note },
    })
    if (ok) { setAvis({ texte: `Heures corrigées sur ${h.numero}.` }); relire() } else if (erreur) setAvis({ texte: erreur.message, refus: true })
    return ok
  }

  return (
    <div className="tel tab-fiche">
      <div className="tab-fiche-titre">
        <h2>Mes heures, 31 derniers jours</h2>
        {!ajout && <button type="button" className="mag-fort" disabled={!site.pret} onClick={() => { setAvis(null); setAjout(true) }}>Saisir des heures</button>}
      </div>
      {avis && <p role={avis.refus ? "alert" : "status"} className="tab-avis" data-ton={avis.refus ? "refus" : "ok"}>{avis.texte}</p>}
      {panne && <div role="alert" className="tab-avis" data-ton="refus"><p>{panne}</p><button type="button" className="mag-fort" onClick={relire}>Réessayer</button></div>}
      {ajout && <AjoutHeures ordres={ouverts} envoi={s.envoi} onEnregistrer={ajouter} onAnnuler={() => setAjout(false)}/>}
      {(!donnees || !site.pret) && !panne && !site.panne && <p role="status" className="tab-note">Chargement…</p>}
      {donnees?.length === 0 && <p className="tel-vide">Aucune heure sur cette période.</p>}
      {donnees?.length > 0 && site.pret && <div className="heu"><ul>
        {donnees.map(h => <LigneHeures key={h.id} h={h} modifiable={h.statut !== "en_cours" && estOuvert(h)} envoi={s.envoi} onCorriger={corriger}/>)}
      </ul></div>}
    </div>
  )
}
