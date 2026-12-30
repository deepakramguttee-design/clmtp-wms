import { useRef, useState } from "react";
import { importCatalogue } from "../db.js";
import { lireFichierCatalogue, texteDoublons, texteErreurs } from "../importCatalogue.js";

const LIMITE_LISTE = 50;
const boite = (fond, texte) => ({ background: `var(--bg-${fond})`, color: `var(--fg-${texte})`, borderRadius: 10, padding: "12px 14px", marginBottom: 12, fontSize: 13 });
const gris = { padding: "11px", background: "var(--bg-f3f4f6)", border: "none", borderRadius: 10, fontWeight: 600, cursor: "pointer", fontSize: 13 };

function Liste({ titre, lignes }) {
  if (!lignes.length) return null;
  return (
    <div role="alert" style={boite("fee2e2", "991b1b")}>
      <strong>{titre}</strong>
      <ul style={{ margin: "6px 0 0", paddingLeft: 18, maxHeight: 180, overflowY: "auto" }}>
        {lignes.slice(0, LIMITE_LISTE).map((l, i) => <li key={i}>{l}</li>)}
      </ul>
      {lignes.length > LIMITE_LISTE && <div>… et {lignes.length - LIMITE_LISTE} autre(s)</div>}
    </div>
  );
}

// Ce que l'import ne fera pas, ou fera sans que le fichier le montre.
function avertissements(a, catalogue, stockOverrides) {
  const codes = new Set(a.articles.map(x => x.id));
  const restants = catalogue.filter(c => !codes.has(c.id)).length;
  const suivis = a.articles.filter(x => stockOverrides[x.id] !== undefined && stockOverrides[x.id] !== x.stock).length;
  return [
    suivis > 0 && `${suivis} article(s) ont déjà un stock suivi par l'application, différent du fichier : le stock du fichier ne le remplacera PAS à l'écran.`,
    restants > 0 && `${restants} article(s) du catalogue actuel sont absents du fichier : ils sont conservés.`,
    a.sansStock > 0 && `${a.sansStock} case(s) Stock vide(s) : stock enregistré à 0.`,
    a.sansPrix > 0 && `${a.sansPrix} article(s) sans prix : le prix déjà enregistré sera effacé, l'article affichera « Sans prix ».`,
    a.absentes.length > 0 && `Colonnes absentes, valeurs remises par défaut : ${a.absentes.join(", ")}.`,
    a.ignorees.length > 0 && `Colonnes ignorées : ${a.ignorees.join(", ")}.`,
  ].filter(Boolean);
}

/** Choix du fichier → aperçu → confirmation. Rien n'est écrit avant la confirmation. */
export default function ImportCatalogue({ site, siteId, catalogue, stockOverrides, onImporte, onFermer }) {
  const [apercu, setApercu] = useState(null);
  const [erreur, setErreur] = useState("");
  const [occupe, setOccupe] = useState(false);
  const envoi = useRef(false);

  const choisir = async e => {
    const champ = e.target;
    const fichier = champ.files[0];
    if (!fichier) return;
    setApercu(null); setErreur("");
    setOccupe(true);
    try { setApercu(await lireFichierCatalogue(fichier)); } catch (err) { setErreur(err.message); }
    champ.value = ""; // le même fichier corrigé doit pouvoir être rechoisi
    setOccupe(false);
  };

  const confirmer = async () => {
    if (envoi.current || !apercu?.valide) return;
    envoi.current = true; setOccupe(true); setErreur("");
    let ok = false;
    try { ok = await importCatalogue(siteId, apercu.articles); } catch (err) { console.error(err); }
    envoi.current = false; setOccupe(false);
    if (ok) onImporte(apercu.articles);
    else setErreur("Import non confirmé par la base. Le détail est dans le bandeau d'erreur. Si la connexion a été coupée, rechargez la page pour vérifier avant de recommencer.");
  };

  const n = apercu?.articles.length ?? 0;
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000 }}>
      <div role="dialog" aria-modal="true" aria-labelledby="titre-import" style={{ background: "var(--bg-ffffff)", borderRadius: 20, padding: 30, width: "min(96vw,600px)", maxHeight: "92vh", overflowY: "auto", boxSizing: "border-box" }}>
        <h2 id="titre-import" style={{ fontSize: 17, fontWeight: 800, color: "var(--fg-1a1a1a)", margin: "0 0 16px" }}>📊 Import catalogue Excel — {site.label}</h2>
        <p style={{ fontSize: 13, color: "var(--fg-6b7280)", margin: "0 0 14px" }}>Colonnes obligatoires : <strong>SKU, Nom, Stock</strong>. Facultatives : Fournisseur, Catégorie, Stock minimum, Emplacement, Prix HT, Unité.</p>

        {erreur && <div role="alert" style={boite("fee2e2", "991b1b")}>{erreur}</div>}
        {apercu && <>
          <div style={boite("f3f4f6", "1a1a1a")}>
            <strong>{apercu.fichier}</strong> · onglet « {apercu.onglet} »
            {apercu.autres.length > 0 && <> · non lus : {apercu.autres.join(", ")}</>}
            <div style={{ marginTop: 6 }}><strong>{n}</strong> article(s) lisible(s) · <strong>{apercu.erreurs.length}</strong> erreur(s) · <strong>{apercu.doublons.length}</strong> code(s) en double</div>
          </div>
          <Liste titre="Erreurs à corriger dans le fichier" lignes={texteErreurs(apercu)} />
          <Liste titre="Codes en double" lignes={texteDoublons(apercu)} />
          {!apercu.valide && <div style={boite("fee2e2", "991b1b")}><strong>Import bloqué : rien n'a été enregistré.</strong> Corrigez le fichier puis choisissez-le à nouveau.</div>}
          {apercu.valide && avertissements(apercu, catalogue, stockOverrides).map(t => <div key={t} style={boite("fef3c7", "92400e")}>⚠️ {t}</div>)}
        </>}

        <label style={{ display: "block", padding: "16px", border: `2px dashed ${site.color}`, borderRadius: 12, textAlign: "center", cursor: "pointer", color: site.color, fontWeight: 600, fontSize: 14 }}>
          {occupe ? "⏳ Traitement en cours…" : apercu ? "📁 Choisir un autre fichier" : "📁 Choisir le fichier Excel"}
          <input type="file" accept=".xlsx,.xls,.csv" onChange={choisir} disabled={occupe} style={{ display: "none" }} />
        </label>
        <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
          <button onClick={onFermer} disabled={occupe} style={{ ...gris, flex: 1 }}>Annuler</button>
          {apercu?.valide && <button onClick={confirmer} disabled={occupe} style={{ ...gris, flex: 2, background: site.color, color: "var(--fg-ffffff)", fontWeight: 700 }}>Importer {n} article{n > 1 ? "s" : ""}</button>}
        </div>
      </div>
    </div>
  );
}
