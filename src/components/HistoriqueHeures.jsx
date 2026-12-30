import { formatDecimal } from "../montants.js"
import { useState } from "react";
import { dateDuTemps } from "../chronos.js";
import { correctionInitiale, dateModifiable, lireCorrection, peutChangerHeures } from "../heures.js";
import { Champ, ChampsDuree } from "./SaisieHeures.jsx";

const heure = d => new Date(d).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

// onCorriger(correction) rend true si la base a confirmé ; sinon la saisie reste à l'écran.
export function CorrectionHeures({ session, envoi, onCorriger, onFermer }) {
  const [form, setForm] = useState(() => correctionInitiale(session));
  const [refus, setRefus] = useState("");
  const changer = champ => e => { setRefus(""); setForm(f => ({ ...f, [champ]: e.target.value })); };
  const envoyer = async e => {
    e.preventDefault();
    const lue = lireCorrection(form, session);
    if (lue.refus) { setRefus(lue.refus); return; }
    if (await onCorriger(lue.correction)) onFermer();
  };
  return (
    <form className="heu-form" onSubmit={envoyer} noValidate aria-label="Corriger ce temps">
      <fieldset disabled={envoi}>
        <ChampsDuree form={form} changer={changer}/>
        {dateModifiable(session)
          ? <Champ nom="Date" large><input type="date" value={form.date} onChange={changer("date")}/></Champ>
          : <p className="heu-note heu-large">La date est celle du départ : elle ne se change pas.</p>}
        <Champ nom="Description (facultative)" large><input value={form.note} onChange={changer("note")}/></Champ>
      </fieldset>
      {refus && <p role="alert" className="heu-refus">{refus}</p>}
      <div className="heu-actions">
        <button type="submit" className="mag-fort" disabled={envoi}>{envoi ? "Enregistrement…" : "Enregistrer la correction"}</button>
        <button type="button" className="mag-second" disabled={envoi} onClick={onFermer}>Annuler</button>
      </div>
    </form>
  );
}

function Ligne({ session, modifiable, envoi, cout, onCorriger, onSupprimer }) {
  const [ouverte, setOuverte] = useState(false);
  const actif = session.statut === "en_cours";
  const nom = session.technicien || "sans nom";
  return (
    <li className={actif ? "heu-actif" : undefined}>
      <div className="heu-ligne">
        <div>
          <b>{actif ? "En cours…" : `${formatDecimal(Number(session.duree_heures) || 0, 2)} h`}</b>
          {!actif && session.ended_at && <span> → {heure(session.ended_at)}</span>}
          {!actif && cout > 0 && <span className="heu-cout"> = {formatDecimal(cout, 2)} €</span>}
          <small>{[session.type, dateDuTemps(session), session.technicien].filter(Boolean).join(" · ")}</small>
          {session.description && <small>{session.description}</small>}
        </div>
        {modifiable && !actif && !ouverte && <div className="heu-actions">
          <button type="button" className="mag-second" disabled={envoi} onClick={() => setOuverte(true)} aria-label={`Corriger ce temps de ${nom}`}>Corriger</button>
          <button type="button" className="mag-second heu-supprimer" disabled={envoi} onClick={onSupprimer} aria-label={`Supprimer ce temps de ${nom}`}>Supprimer</button>
        </div>}
      </div>
      {modifiable && ouverte && <CorrectionHeures session={session} envoi={envoi} onCorriger={onCorriger} onFermer={() => setOuverte(false)}/>}
    </li>
  );
}

/** Temps d'un OR. coutDe(session) : coût en euros, 0 sans tarif. clos : rien ne se change tant que l'OR n'est pas rouvert. */
export default function HistoriqueHeures({ temps, role, compte, clos, coutDe, total, coutTotal }) {
  const { sessions, envoi } = temps;
  return (
    <section className="heu" aria-label="Temps enregistrés">
      <h3>Temps enregistrés</h3>
      {temps.chargement && <p className="heu-note">Chargement…</p>}
      {!temps.chargement && !temps.panneLecture && sessions.length === 0 && <p className="heu-note">Aucun temps enregistré.</p>}
      <ul>
        {sessions.map(s => <Ligne key={s.id} session={s} modifiable={!clos && peutChangerHeures(role, compte, s)} envoi={envoi} cout={coutDe(s)}
          onCorriger={c => temps.corrigerTemps(s.id, c)} onSupprimer={() => temps.supprimerSession(s.id)}/>)}
      </ul>
      {sessions.length > 0 && <p className="heu-total">Total : {formatDecimal(total, 2)} h{coutTotal > 0 && <span className="heu-cout"> = {formatDecimal(coutTotal, 2)} €</span>}</p>}
    </section>
  );
}
