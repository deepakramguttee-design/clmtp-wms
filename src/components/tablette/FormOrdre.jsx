import { useState } from "react"
import { OR_PRIORITES_CHOIX, PANNE_OPTIONS } from "../../ordreChoix.js"
import { avancerTechniciens, equipeEnDouble } from "../../techniciensOrdre.js"
import ChampsTechniciens from "../ChampsTechniciens.jsx"
import { Champ } from "../SaisieHeures.jsx"

const PROPOSITIONS = 6
const AUTRE = "Autre"

function vehicules(parc, texte) {
  const cherche = texte.trim().toLowerCase()
  if (cherche.length < 2) return []
  return parc.filter(v => [v.num, v.name, v.marque, v.modele, v.immat].filter(Boolean).join(" ").toLowerCase().includes(cherche)).slice(0, PROPOSITIONS)
}
const nomVehicule = v => (v.num ? `${v.num} — ${v.name}` : v.name)

const depuisOrdre = o => ({ machine: o.machine ?? "", immat: o.immat ?? "", typePanne: o.typePanne ?? "", priorite: o.priorite ?? "normale", description: o.description ?? "", notes: o.notes ?? "" })
const vide = technicien => ({ machine: "", immat: "", typePanne: "", priorite: "normale", description: "", technicien, technicien2: "", technicien3: "" })

/** Création (ordre absent, avec les techniciens) ou modification. onEnregistrer(form) rend un texte de refus, « » si c'est fait. */
export default function FormOrdre({ ordre, technicien, parc, noms, envoi, onEnregistrer, onAnnuler }) {
  const [form, setForm] = useState(() => (ordre ? depuisOrdre(ordre) : vide(technicien)))
  const [autre, setAutre] = useState(Boolean(form.typePanne) && !PANNE_OPTIONS.includes(form.typePanne))
  const [cherche, setCherche] = useState(false)
  const [refus, setRefus] = useState("")
  const poser = champs => { setRefus(""); setForm(f => ({ ...f, ...champs })) }
  const changer = champ => e => poser({ [champ]: e.target.value })
  const proposes = cherche ? vehicules(parc, form.machine) : []

  const envoyer = async e => {
    e.preventDefault()
    if (!form.machine.trim()) { setRefus("Indiquez la machine."); return }
    if (!form.typePanne.trim()) { setRefus("Choisissez le type de panne."); return }
    if (!ordre && equipeEnDouble(form)) { setRefus("La même personne est indiquée deux fois."); return }
    // Seuls les champs touchés changent : un champ absent de la fiche ne devient pas « ».
    const avant = ordre && depuisOrdre(ordre)
    const touches = ordre ? Object.fromEntries(Object.entries(form).filter(([c, v]) => v !== avant[c])) : avancerTechniciens(form)
    setRefus(await onEnregistrer(touches))
  }

  return (
    <form className="heu-form tab-form" onSubmit={envoyer} noValidate autoComplete="off" aria-label={ordre ? "Modifier l'ordre" : "Nouvel ordre de réparation"}>
      <fieldset disabled={envoi}>
        <Champ nom="Machine (numéro, nom ou immatriculation)" large><input value={form.machine} onChange={e => { setCherche(true); changer("machine")(e) }}/></Champ>
        {proposes.length > 0 && <div className="heu-large tab-propositions" role="group" aria-label="Véhicules proposés">
          {proposes.map(v => <button key={v.id} type="button" className="mag-second" onClick={() => { setCherche(false); poser({ machine: nomVehicule(v), immat: v.immat || "" }) }}>{nomVehicule(v)}{v.immat && <small>{v.immat}</small>}</button>)}
        </div>}
        <Champ nom="Immatriculation"><input value={form.immat} onChange={changer("immat")}/></Champ>
        <Champ nom="Priorité"><select value={form.priorite} onChange={changer("priorite")}>{OR_PRIORITES_CHOIX.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Champ>
        <Champ nom="Type de panne" large>
          <select value={autre ? AUTRE : form.typePanne} onChange={e => { const v = e.target.value; setAutre(v === AUTRE); poser({ typePanne: v === AUTRE ? "" : v }) }}>
            <option value="">Choisir</option>{PANNE_OPTIONS.map(p => <option key={p}>{p}</option>)}<option>{AUTRE}</option>
          </select>
        </Champ>
        {autre && <Champ nom="Précisez la panne" large><input value={form.typePanne} onChange={changer("typePanne")}/></Champ>}
        <Champ nom="Travail à faire" large><textarea rows={3} value={form.description} onChange={changer("description")}/></Champ>
        {ordre ? <Champ nom="Notes" large><textarea rows={3} value={form.notes} onChange={changer("notes")}/></Champ>
          : <div className="heu-large tab-equipe"><ChampsTechniciens form={form} setForm={setForm} comptes={noms} ordres={[]} listeSeule/></div>}
      </fieldset>
      {refus && <p role="alert" className="tab-refus">{refus}</p>}
      <div className="tab-actions">
        <button type="submit" className="mag-fort" disabled={envoi}>{envoi ? "Enregistrement…" : ordre ? "Enregistrer" : "Créer l'ordre"}</button>
        <button type="button" className="mag-second" disabled={envoi} onClick={onAnnuler}>Annuler</button>
      </div>
    </form>
  )
}
