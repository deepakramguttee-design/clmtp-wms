import { useState, useEffect, useMemo, useRef } from "react";
import { supabase } from "../supabase.js";
import { getOutillage } from "../db.js";
import { statutSuivant } from "../statutSuivant.js";
import LienExterne from "./LienExterne.jsx";

const STATUTS = {
  "Disponible":             { bg: "var(--bg-d1fae5)", text: "var(--bg-065f46)" },
  "En cours d'utilisation": { bg: "var(--bg-fef3c7)", text: "var(--bg-92400e)" },
  "Endommagé":              { bg: "var(--bg-fee2e2)", text: "var(--bg-991b1b)" },
  "Retiré":                 { bg: "var(--bg-f3f4f6)", text: "var(--bg-555555)" },
  "Service":                { bg: "var(--bg-dbeafe)", text: "var(--bg-1e40af)" },
  "Manquant":               { bg: "var(--bg-f3e8ff)", text: "var(--bg-6b21a8)" },
  "Volé":                   { bg: "var(--bg-fce7f3)", text: "var(--bg-9d174d)" },
};

const SITE_LABELS = {
  clmtp_sable:  "CLMTP Sablé",
  stmf:         "STMF",
  claisse_rail: "Claisse Rail",
};

const PAGE_SIZE = 100;

// ── SOUS-COMPOSANTS ───────────────────────────────────────────────────────────

function StatutBadge({ statut }) {
  const c = STATUTS[statut] || { bg: "var(--bg-f3f4f6)", text: "var(--bg-555555)" };
  return (
    <span style={{ background: c.bg, color: c.text, padding: "3px 9px", borderRadius: 20, fontSize: 11, fontWeight: 700, whiteSpace: "nowrap" }}>
      {statut || "—"}
    </span>
  );
}

function Spinner() {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", padding: 60, gap: 12, color: "var(--fg-6b7280)", fontSize: 14 }}>
      <div style={{ width: 20, height: 20, border: "2px solid var(--bd-e0e0d8)", borderTopColor: "var(--bd-3b82f6)", borderRadius: "50%", animation: "spin 0.8s linear infinite" }} />
      Chargement…
    </div>
  );
}

// ── MODAL ÉDITION ─────────────────────────────────────────────────────────────
function ModalEdit({ equip, onClose, onSaved, personnes, localisations }) {
  const locInList = localisations.includes(equip.localisation || "");
  const [form, setForm] = useState({
    statut:      equip.statut      || "Disponible",
    assigne_a:   equip.assigne_a   || "",
    localisation:equip.localisation|| "",
    notes:       equip.notes       || "",
  });
  // "__autre__" quand la localisation de l'équipement n'est pas dans la liste
  const [locChoice, setLocChoice] = useState(locInList ? (equip.localisation || "") : "__autre__");
  const [saving, setSaving]       = useState(false);
  const [error, setError]         = useState(null);
  const assigneRef                = useRef(null);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const handleLocChoice = (val) => {
    setLocChoice(val);
    if (val !== "__autre__") set("localisation", val);
    else set("localisation", "");
  };

  const handleSave = async () => {
    setSaving(true); setError(null);
    const payload = {
      statut:       form.statut,
      assigne_a:    form.assigne_a   || null,
      localisation: form.localisation|| null,
      notes:        form.notes       || null,
    };
    const { error: err } = await supabase
      .from("equipements")
      .update(payload)
      .eq("id", equip.id);
    setSaving(false);
    if (err) { setError(err.message); return; }
    onSaved({ ...equip, ...payload });
  };

  const handlePretRapide = () => {
    set("statut", "En cours d'utilisation");
    set("assigne_a", "");
    setTimeout(() => assigneRef.current?.focus(), 50);
  };

  const inputStyle = {
    width: "100%", padding: "9px 12px", border: "1px solid var(--bd-e0e0d8)",
    borderRadius: 9, fontSize: 13, outline: "none", boxSizing: "border-box",
    background: "var(--bg-ffffff)", color: "var(--fg-1a1a1a)",
  };
  const labelStyle = { fontSize: 11, fontWeight: 600, color: "var(--fg-666666)", display: "block", marginBottom: 5 };

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.65)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, backdropFilter: "blur(3px)" }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ background: "var(--bg-ffffff)", borderRadius: 20, padding: 28, width: "min(96vw,500px)", maxHeight: "90vh", overflowY: "auto", boxShadow: "0 8px 32px rgba(0,0,0,.12)", border: "1px solid var(--bd-e0e0d8)" }}>

        {/* Header */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 20 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 800, color: "var(--fg-1a1a1a)" }}>Modifier l'équipement</div>
            <div style={{ fontSize: 12, color: "var(--fg-6b7280)", marginTop: 4 }}>
              {equip.code && <span style={{ fontFamily: "monospace", color: "var(--fg-a78bfa)", marginRight: 8 }}>#{equip.code}</span>}
              {equip.nom}
            </div>
          </div>
          <button onClick={onClose}
            style={{ background: "var(--bg-f5f5f0)", border: "1px solid var(--bd-e0e0d8)", borderRadius: 8, padding: "6px 11px", cursor: "pointer", color: "var(--fg-666666)", fontSize: 14, lineHeight: 1 }}>✕</button>
        </div>

        {/* Bouton Prêt rapide */}
        <button onClick={handlePretRapide}
          style={{ width: "100%", padding: "11px", background: "linear-gradient(135deg,var(--bg-f59e0b),var(--bg-d97706))", border: "none", borderRadius: 10, fontWeight: 800, cursor: "pointer", fontSize: 13, color: "var(--fg-ffffff)", marginBottom: 18, display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
          Prêt rapide — En cours d'utilisation
        </button>

        {/* Champs */}
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>

          {/* Statut */}
          <div>
            <label style={labelStyle}>Statut</label>
            <select value={form.statut} onChange={e => set("statut", e.target.value)}
              style={{ ...inputStyle, cursor: "pointer" }}>
              {Object.keys(STATUTS).map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>

          {/* Assigné à — select depuis la liste des personnes uniques */}
          <div>
            <label style={labelStyle}>Assigné à</label>
            <select
              ref={assigneRef}
              value={form.assigne_a}
              onChange={e => set("assigne_a", e.target.value)}
              style={{ ...inputStyle, cursor: "pointer" }}>
              <option value="">— Non assigné —</option>
              {personnes.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>

          {/* Localisation — select + option Autre */}
          <div>
            <label style={labelStyle}>Localisation</label>
            <select value={locChoice} onChange={e => handleLocChoice(e.target.value)}
              style={{ ...inputStyle, cursor: "pointer" }}>
              <option value="">— Non définie —</option>
              {localisations.map(l => <option key={l} value={l}>{l}</option>)}
              <option value="__autre__">Autre…</option>
            </select>
            {locChoice === "__autre__" && (
              <input
                type="text"
                value={form.localisation}
                onChange={e => set("localisation", e.target.value)}
                placeholder="Précisez la localisation…"
                style={{ ...inputStyle, marginTop: 8 }}
                autoFocus
              />
            )}
          </div>

          {/* Notes */}
          <div>
            <label style={labelStyle}>Notes</label>
            <textarea
              value={form.notes}
              onChange={e => set("notes", e.target.value)}
              placeholder="Observations, numéro de tâche…"
              rows={3}
              style={{ ...inputStyle, resize: "vertical" }}
            />
          </div>
        </div>

        {error && (
          <div style={{ marginTop: 12, padding: "8px 12px", background: "rgba(220,38,38,.15)", border: "1px solid rgba(220,38,38,.3)", borderRadius: 8, color: "var(--fg-fca5a5)", fontSize: 12 }}>
            {error}
          </div>
        )}

        {/* Actions */}
        <div style={{ display: "flex", gap: 10, marginTop: 20 }}>
          <button onClick={onClose}
            style={{ flex: 1, padding: "11px", background: "var(--bg-f5f5f0)", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, fontWeight: 600, cursor: "pointer", color: "var(--fg-666666)", fontSize: 13 }}>
            Annuler
          </button>
          <button onClick={handleSave} disabled={saving}
            style={{ flex: 2, padding: "11px", background: saving ? "rgba(59,130,246,.4)" : "var(--bg-3b82f6)", border: "none", borderRadius: 10, fontWeight: 700, cursor: saving ? "not-allowed" : "pointer", color: "var(--fg-ffffff)", fontSize: 14 }}>
            {saving ? "Enregistrement…" : "Enregistrer"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── COMPOSANT PRINCIPAL ───────────────────────────────────────────────────────
export default function InventaireOutillage({ user, siteId }) {
  const [equipements, setEquipements] = useState([]);
  const [loading, setLoading]         = useState(true);
  const [search, setSearch]           = useState("");
  const [filterSite, setFilterSite]   = useState(siteId || "tous");
  const [filterCat, setFilterCat]     = useState("tous");
  const [filterStatut, setFilterStatut] = useState("tous");
  const [page, setPage]               = useState(0);
  const [editing, setEditing]         = useState(null); // équipement en cours d'édition

  useEffect(() => {
    setLoading(true);
    getOutillage().then(lignes => {
      setEquipements(lignes || []);
      setLoading(false);
    });
  }, []);

  const handleSaved = (updated) => {
    setEquipements(prev => prev.map(e => e.id === updated.id ? updated : e));
    setEditing(null);
  };

  const categories = useMemo(() =>
    [...new Set(equipements.map(e => e.categorie).filter(Boolean))].sort(),
    [equipements]
  );

  const personnes = useMemo(() =>
    [...new Set(equipements.map(e => e.assigne_a).filter(Boolean))].sort(),
    [equipements]
  );

  const localisations = useMemo(() =>
    [...new Set(equipements.map(e => e.localisation).filter(Boolean))].sort(),
    [equipements]
  );

  const horsStatut = useMemo(() => {
    const q = search.toLowerCase();
    return equipements.filter(e => {
      if (filterSite   !== "tous" && e.site      !== filterSite)   return false;
      if (filterCat    !== "tous" && e.categorie !== filterCat)    return false;
      if (q && ![e.nom, e.code, e.modele, e.fabricant, e.assigne_a, e.numero_serie]
                .some(v => (v||"").toLowerCase().includes(q)))     return false;
      return true;
    });
  }, [equipements, filterSite, filterCat, search]);

  const filtered = useMemo(() =>
    filterStatut === "tous" ? horsStatut : horsStatut.filter(e => e.statut === filterStatut),
    [horsStatut, filterStatut]
  );

  const passerAuStatutSuivant = () =>
    setFilterStatut(actuel => statutSuivant(actuel, Object.keys(STATUTS), horsStatut.map(e => e.statut)));

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const pageRows   = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  useEffect(() => { setPage(0); }, [search, filterSite, filterCat, filterStatut]);

  const stats = useMemo(() => ({
    total:      equipements.length,
    disponible: equipements.filter(e => e.statut === "Disponible").length,
    en_cours:   equipements.filter(e => e.statut === "En cours d'utilisation").length,
    endommage:  equipements.filter(e => ["Endommagé","Volé","Manquant"].includes(e.statut)).length,
  }), [equipements]);

  const TH = ({ children }) => (
    <th style={{ padding: "10px 12px", textAlign: "left", fontSize: 10, fontWeight: 700, color: "var(--fg-8a9ab8)", textTransform: "uppercase", letterSpacing: 0.5, whiteSpace: "nowrap" }}>
      {children}
    </th>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>

      {/* Modal */}
      {editing && <ModalEdit equip={editing} onClose={() => setEditing(null)} onSaved={handleSaved} personnes={personnes} localisations={localisations} />}

      {/* Header */}
      <div>
        <h1 style={{ fontSize: 22, fontWeight: 900, color: "var(--fg-1e2330)", margin: 0 }}>Inventaire outillage</h1>
        <p style={{ color: "var(--fg-6b7280)", fontSize: 13, margin: "4px 0 0" }}>
          {equipements.length} équipements · {stats.disponible} disponibles · {stats.en_cours} en cours
        </p>
      </div>

      {/* Stats */}
      <div className="pc-compteurs" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(150px,1fr))", gap: 12 }}>
        {[
          { l: "Total",       v: stats.total,      icon: "🔧", color: "var(--fg-1e2330)" },
          { l: "Disponibles", v: stats.disponible, icon: "✅", color: "var(--fg-065f46)" },
          { l: "En cours",    v: stats.en_cours,   icon: "🔨", color: "var(--fg-92400e)" },
          { l: "Incidents",   v: stats.endommage,  icon: "⚠️", color: "var(--fg-dc2626)" },
        ].map(k => (
          <div key={k.l} style={{ background: "var(--bg-ffffff)", borderRadius: 14, padding: "16px 18px", border: "1px solid var(--bd-e0e0d8)", boxShadow: "0 1px 3px rgba(0,0,0,.05)" }}>
            <div style={{ fontSize: 20, marginBottom: 6 }}>{k.icon}</div>
            <div style={{ fontSize: 22, fontWeight: 900, color: k.color, letterSpacing: -0.5 }}>{k.v}</div>
            <div style={{ fontSize: 12, color: "var(--fg-6b7280)", marginTop: 4 }}>{k.l}</div>
          </div>
        ))}
      </div>

      {/* Filtres */}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Code, description, modèle, assigné…"
          style={{ flex: 1, minWidth: 240, padding: "10px 16px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, fontSize: 14, outline: "none" }}
        />
        <select value={filterSite} onChange={e => setFilterSite(e.target.value)}
          style={{ padding: "10px 14px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, fontSize: 13, outline: "none", background: "var(--bg-ffffff)" }}>
          <option value="tous">Tous les sites</option>
          {Object.entries(SITE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          <option value="">Non assigné</option>
        </select>
        <select value={filterCat} onChange={e => setFilterCat(e.target.value)}
          style={{ padding: "10px 14px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, fontSize: 13, outline: "none", background: "var(--bg-ffffff)", maxWidth: 220 }}>
          <option value="tous">Toutes catégories</option>
          {categories.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={filterStatut} onChange={e => setFilterStatut(e.target.value)}
          style={{ padding: "10px 14px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, fontSize: 13, outline: "none", background: "var(--bg-ffffff)" }}>
          <option value="tous">Tous les statuts</option>
          {Object.keys(STATUTS).map(s => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>

      {/* Tableau */}
      {loading ? <Spinner /> : (
        <>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <span style={{ fontSize: 13, color: "var(--fg-6b7280)" }}>
              {filtered.length} résultat{filtered.length !== 1 ? "s" : ""}
              {filtered.length !== equipements.length ? ` (sur ${equipements.length})` : ""}
            </span>
            {totalPages > 1 && (
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <button onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0}
                  style={{ padding: "5px 12px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 8, background: "var(--bg-ffffff)", cursor: page === 0 ? "not-allowed" : "pointer", color: page === 0 ? "var(--fg-d1d5db)" : "var(--fg-555555)", fontWeight: 600, fontSize: 13 }}>←</button>
                <span style={{ fontSize: 13, color: "var(--fg-555555)", fontWeight: 600 }}>{page + 1} / {totalPages}</span>
                <button onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1}
                  style={{ padding: "5px 12px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 8, background: "var(--bg-ffffff)", cursor: page >= totalPages - 1 ? "not-allowed" : "pointer", color: page >= totalPages - 1 ? "var(--fg-d1d5db)" : "var(--fg-555555)", fontWeight: 600, fontSize: 13 }}>→</button>
              </div>
            )}
          </div>

          {filtered.length === 0 ? (
            <div style={{ background: "var(--bg-ffffff)", borderRadius: 16, border: "1px solid var(--bd-e0e0d8)", padding: 60, textAlign: "center", color: "var(--fg-8a9ab8)" }}>
              <div style={{ fontSize: 40, marginBottom: 12 }}>🔧</div>
              <div style={{ fontWeight: 700, color: "var(--fg-555555)", fontSize: 15 }}>Aucun équipement trouvé</div>
              <div style={{ fontSize: 13, marginTop: 6 }}>Modifiez vos critères de recherche.</div>
            </div>
          ) : (
            <div style={{ background: "var(--bg-ffffff)", borderRadius: 14, border: "1px solid var(--bd-e0e0d8)", overflow: "hidden" }}>
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead>
                    <tr style={{ background: "var(--bg-1e2330)" }}>
                      <TH>Code</TH>
                      <TH>Fabricant</TH>
                      <TH>Description</TH>
                      <TH>Modèle</TH>
                      <TH>Catégorie</TH>
                      <TH>Site</TH>
                      <th style={{ padding: "10px 12px", textAlign: "left", fontSize: 10, fontWeight: 700, color: "var(--fg-8a9ab8)", textTransform: "uppercase", letterSpacing: 0.5 }}>
                        <button type="button" onClick={passerAuStatutSuivant}
                          title="Cliquer pour afficher le statut suivant"
                          style={{ padding: 0, background: "none", border: "none", cursor: "pointer", font: "inherit", color: "inherit", textTransform: "inherit", letterSpacing: "inherit", whiteSpace: "nowrap", textDecoration: filterStatut === "tous" ? "none" : "underline" }}>
                          {filterStatut === "tous" ? "Statut" : `Statut : ${filterStatut}`} ▸
                        </button>
                      </th>
                      <TH>Assigné à</TH>
                      <TH>Suivi</TH>
                      <TH></TH>
                    </tr>
                  </thead>
                  <tbody>
                    {pageRows.map((e, i) => (
                      <tr key={e.id} style={{ borderBottom: "1px solid var(--bd-f3f4f6)", background: i % 2 === 0 ? "var(--bg-ffffff)" : "var(--bg-fafafa)" }}>
                        <td style={{ padding: "9px 12px", fontFamily: "monospace", fontWeight: 700, fontSize: 12, color: "var(--fg-7c3aed)", whiteSpace: "nowrap" }}>
                          {e.code || "—"}
                        </td>
                        <td style={{ padding: "9px 12px", fontSize: 12, color: "var(--fg-6b7280)", whiteSpace: "nowrap" }}>
                          {e.fabricant || "—"}
                        </td>
                        <td style={{ padding: "9px 12px", maxWidth: 280 }}>
                          <div style={{ fontWeight: 600, fontSize: 13, color: "var(--fg-1e2330)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.nom}</div>
                          {e.numero_serie && <div style={{ fontSize: 10, color: "var(--fg-8a9ab8)", marginTop: 2 }}>S/N {e.numero_serie}</div>}
                        </td>
                        <td style={{ padding: "9px 12px", fontSize: 12, color: "var(--fg-555555)", whiteSpace: "nowrap" }}>
                          {e.modele || "—"}
                        </td>
                        <td style={{ padding: "9px 12px", fontSize: 12, color: "var(--fg-555555)" }}>
                          {e.categorie || "—"}
                        </td>
                        <td style={{ padding: "9px 12px", whiteSpace: "nowrap" }}>
                          {e.site ? (
                            <span style={{ background: "var(--bg-f0f9ff)", color: "var(--fg-0369a1)", padding: "2px 8px", borderRadius: 99, fontSize: 11, fontWeight: 600 }}>
                              {SITE_LABELS[e.site] || e.site}
                            </span>
                          ) : <span style={{ color: "var(--fg-8a9ab8)", fontSize: 12 }}>—</span>}
                        </td>
                        <td style={{ padding: "9px 12px", whiteSpace: "nowrap" }}>
                          <StatutBadge statut={e.statut} />
                        </td>
                        <td style={{ padding: "9px 12px", fontSize: 12, color: "var(--fg-555555)", whiteSpace: "nowrap" }}>
                          {e.assigne_a || <span style={{ color: "var(--fg-8a9ab8)" }}>—</span>}
                        </td>
                        <td style={{ padding: "9px 12px" }}><LienExterne site="onekey" numero={e.code} /></td>
                        <td style={{ padding: "9px 8px", whiteSpace: "nowrap" }}>
                          <button onClick={() => setEditing(e)}
                            style={{ padding: "5px 12px", background: "var(--bg-1e2330)", color: "var(--fg-ffffff)", border: "none", borderRadius: 7, cursor: "pointer", fontSize: 12, fontWeight: 600 }}>
                            Modifier
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
