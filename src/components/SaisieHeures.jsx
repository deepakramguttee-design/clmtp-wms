import { useState } from "react";
import { MOI, TYPES_TRAVAIL, lireSaisie, saisieInitiale } from "../heures.js";
import { peutPointerAutrui } from "../chronos.js";

const MODES = [["fin", "Heure début → fin"], ["duree", "Durée directe"]];

export const Champ = ({ nom, large, children }) => <label className={large ? "heu-large" : undefined}><span>{nom}</span>{children}</label>;

/** Durée en heures et minutes entières. */
export function ChampsDuree({ form, changer }) {
  return <>
    <Champ nom="Heures"><input type="number" inputMode="numeric" min="0" max="24" step="1" value={form.heures} onChange={changer("heures")}/></Champ>
    <Champ nom="Minutes"><input type="number" inputMode="numeric" min="0" max="59" step="1" value={form.minutes} onChange={changer("minutes")}/></Champ>
  </>;
}

/**
 * Ajout d'heures à la main. onEnregistrer(heures) rend true si la base a confirmé ; sinon la saisie reste à l'écran.
 * Magasinier et admin choisissent la personne ; les autres saisissent les leurs.
 */
export default function SaisieHeures({ role, compte, ordre, personnes, erreurNoms, envoi, onEnregistrer, onFermer }) {
  const [form, setForm] = useState(() => saisieInitiale(role, ordre, personnes));
  const [refus, setRefus] = useState("");
  const poser = (champ, valeur) => { setRefus(""); setForm(f => ({ ...f, [champ]: valeur })); };
  const changer = champ => e => poser(champ, e.target.value);
  const autres = personnes.filter(p => String(p.id) !== String(compte?.id));

  const envoyer = async e => {
    e.preventDefault();
    const lue = lireSaisie(form);
    if (lue.refus) { setRefus(lue.refus); return; }
    if (await onEnregistrer(lue.heures)) onFermer();
  };

  return (
    <form className="heu-form" onSubmit={envoyer} noValidate aria-label="Ajouter des heures">
      <fieldset disabled={envoi}>
        <Champ nom="Date"><input type="date" value={form.date} onChange={changer("date")}/></Champ>
        <Champ nom="Type"><select value={form.type} onChange={changer("type")}>{TYPES_TRAVAIL.map(t => <option key={t}>{t}</option>)}</select></Champ>
        <div className="heu-large heu-modes">
          {MODES.map(([mode, nom]) => <button key={mode} type="button" className="mag-second" aria-pressed={form.mode === mode} onClick={() => poser("mode", mode)}>{nom}</button>)}
        </div>
        <Champ nom={form.mode === "fin" ? "Heure début" : "Heure début (facultative)"} large={form.mode === "duree"}><input type="time" value={form.debut} onChange={changer("debut")}/></Champ>
        {form.mode === "fin"
          ? <Champ nom="Heure fin"><input type="time" value={form.fin} onChange={changer("fin")}/></Champ>
          : <ChampsDuree form={form} changer={changer}/>}
        {peutPointerAutrui(role) && (
          <Champ nom="Personne" large>
            <select value={form.personne} onChange={changer("personne")}>
              <option value="">Choisir un nom</option>
              <option value={MOI}>Moi</option>
              {autres.map(p => <option key={p.id} value={p.id}>{p.nom}{p.homonyme && ` (homonyme, compte ${p.id})`}</option>)}
            </select>
          </Champ>
        )}
        {peutPointerAutrui(role) && erreurNoms && <p role="alert" className="heu-refus heu-large">{erreurNoms}</p>}
        <Champ nom="Description (facultative)" large><input value={form.note} onChange={changer("note")} placeholder="Travaux effectués"/></Champ>
      </fieldset>
      {refus && <p role="alert" className="heu-refus">{refus}</p>}
      <button type="submit" className="mag-fort" disabled={envoi}>{envoi ? "Enregistrement…" : "Enregistrer"}</button>
    </form>
  );
}
