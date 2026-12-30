import { homonymes } from "../chronos.js";
import { avancerTechniciens, choisirTechnicien, cleNom, nomsTechniciens, PLACES_TECHNICIEN } from "../techniciensOrdre.js";

const ETIQUETTE = { fontSize: 12, fontWeight: 600, color: "var(--fg-555555)", display: "block", marginBottom: 5 };
const CHAMP = { width: "100%", minHeight: 48, padding: "10px 14px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, fontSize: 13, boxSizing: "border-box", background: "var(--bg-ffffff)" };

// Techniciens du formulaire « Nouvel OR ». La ligne du 3e n'apparaît que si le 2e est rempli.
export default function ChampsTechniciens({ form, setForm, comptes, ordres, erreurNoms, listeSeule = false }) {
  const noms = nomsTechniciens(comptes, ordres);
  const estHomonyme = homonymes(comptes);
  const saisieLibre = !listeSeule && comptes.length <= 1;
  const visibles = PLACES_TECHNICIEN.filter(([champ]) => champ !== "technicien3" || cleNom(form.technicien2) || cleNom(form.technicien3));
  return <>
    {erreurNoms && <p role="alert" style={{ margin: 0, color: "var(--mag-rouge)", fontWeight: 700 }}>{erreurNoms}</p>}
    {visibles.map(([champ, libelle], i) => {
      const id = `nouvel-or-${champ}`;
      const { refus } = cleNom(form[champ]) ? choisirTechnicien(form, champ, form[champ]) : {};
      const pris = nom => PLACES_TECHNICIEN.some(([c]) => c !== champ && cleNom(form[c]) === cleNom(nom));
      const props = { id, value: form[champ], style: CHAMP, "aria-invalid": Boolean(refus) };
      return <div key={champ}>
        <label htmlFor={id} style={ETIQUETTE}>{libelle}{i > 0 && <span style={{ fontWeight: 400 }}> (facultatif)</span>}</label>
        {saisieLibre
          // Le 3e n'avance qu'en quittant le champ : pas pendant qu'on efface le 2e pour le corriger.
          ? <><input {...props} list={`${id}-noms`} autoComplete="off" placeholder="Nom du technicien"
              onChange={e => { const nom = e.target.value; setForm(p => ({ ...p, [champ]: nom })); }} onBlur={() => setForm(avancerTechniciens)}/>
              <datalist id={`${id}-noms`}>{noms.filter(n => !pris(n)).map(n => <option key={n} value={n}/>)}</datalist></>
          : <select {...props} onChange={e => { const nom = e.target.value; setForm(p => avancerTechniciens({ ...p, [champ]: nom })); }}>
              <option value="">{i > 0 ? "Aucun" : "Choisir un technicien"}</option>
              {noms.map(n => <option key={n} value={n} disabled={pris(n)}>{n}{estHomonyme(n) && " (homonyme)"}</option>)}
            </select>}
        {estHomonyme(form[champ]) && <p style={{ margin: "6px 0 0", color: "var(--mag-orange)", fontWeight: 600 }}>Plusieurs comptes portent ce nom.</p>}
        {refus && <p role="alert" style={{ margin: "6px 0 0", color: "var(--mag-rouge)", fontWeight: 700 }}>{refus}</p>}
      </div>;
    })}
  </>;
}
