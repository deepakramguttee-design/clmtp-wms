import { useRef, useState } from "react"
import { definirSeuil } from "../db.js"
import { SEUIL_ACHAT_UNIQUE, analyserQuantiteOuZero, analyserSeuil, formatQuantite } from "../quantites.js"
import { clesUniques } from "../clesListe.js"

const PAGE_SIZE = 50

const STATUT_CFG = {
  ok:       { bg:"var(--bg-d1fae5)", text:"var(--bg-065f46)", label:"OK" },
  critique: { bg:"var(--bg-fef3c7)", text:"var(--bg-d97706)", label:"Critique" },
  rupture:  { bg:"var(--bg-fee2e2)", text:"var(--bg-dc2626)", label:"Rupture" },
  unique:   { bg:"var(--bg-f3f4f6)", text:"var(--fg-555555)", label:"Achat unique" },
}

export default function SeuilsStock({ products, stockOverrides, equivalences, seuilsOverrides, setSeuilsOverrides, siteId }) {
  const [search, setSearch]           = useState("")
  const [filterStatut, setFilterStatut] = useState("tous")
  const [filterEquiv, setFilterEquiv]   = useState("tous")
  const [editing, setEditing]           = useState(null)
  const [editVal, setEditVal]           = useState("")
  const [page, setPage]                 = useState(1)
  const [saving, setSaving]             = useState(null)
  const [erreur, setErreur]             = useState("")
  const envoiEnCours                    = useRef(false) // Entrée puis blur : un seul enregistrement

  const getStock        = p => stockOverrides[p.id] !== undefined ? stockOverrides[p.id] : (p.stock ?? 0)
  const getSeuilMin     = p => seuilsOverrides[p.id]?.seuil_min ?? p.min ?? 0
  const getSeuilMinEquiv= p => seuilsOverrides[p.id]?.seuil_min_equivalence ?? 0
  const hasEquiv        = p => !!(equivalences[p.id]?.length)

  const getStatut = p => {
    const stock = getStock(p)
    const sm  = getSeuilMin(p)
    if (sm === SEUIL_ACHAT_UNIQUE) return "unique" // pas de réapprovisionnement prévu : aucune alerte, même à zéro
    if (stock === 0) return "rupture"
    const sme = getSeuilMinEquiv(p)
    if (sm > 0 && stock < sm) {
      if (hasEquiv(p) && sme > 0 && stock >= sme) return "ok"
      return "critique"
    }
    return "ok"
  }

  const enriched = products.map(p => ({
    ...p,
    _stock:        getStock(p),
    _seuilMin:     getSeuilMin(p),
    _seuilMinEquiv:getSeuilMinEquiv(p),
    _hasEquiv:     hasEquiv(p),
    _statut:       getStatut(p),
  }))

  const filtered = enriched.filter(p => {
    if (filterStatut !== "tous" && p._statut !== filterStatut) return false
    if (filterEquiv === "avec" && !p._hasEquiv) return false
    if (filterEquiv === "sans" && p._hasEquiv) return false
    if (search) {
      const q = search.toLowerCase()
      if (!(p.name||"").toLowerCase().includes(q) && !(p.id||"").toLowerCase().includes(q)) return false
    }
    return true
  })

  const paginated = filtered.slice(0, page * PAGE_SIZE)
  const cles = clesUniques(paginated)

  const startEdit = (p, field) => {
    setEditing({ id: p.id, field })
    const seuil = field === "seuil_min" ? p._seuilMin : p._seuilMinEquiv
    setEditVal(seuil === SEUIL_ACHAT_UNIQUE ? "-1" : formatQuantite(seuil))
  }

  const saveEdit = async p => {
    if (!editing || editing.id !== p.id || envoiEnCours.current) return
    const { valeur: val, erreur: refus } = (editing.field === "seuil_min" ? analyserSeuil : analyserQuantiteOuZero)(editVal)
    // Saisie illisible : rien n'est envoyé, le champ reste ouvert pour être corrigé.
    if (refus) { setErreur(`Seuil de ${p.name || p.id} : ${refus}.`); return }
    const field = editing.field
    const actuel = field === "seuil_min" ? p._seuilMin : p._seuilMinEquiv
    // Valeur inchangée (simple clic puis sortie du champ) : rien à enregistrer.
    if (val === actuel) { setEditing(null); return }
    // Le seuil non modifié part TOUJOURS à null : le serveur garde sa valeur. La valeur affichée
    // n'est transmise que comme valeur de création (ligne absente en base) : un poste dont la
    // liste est périmée n'écrase plus le seuil posé entre-temps par un autre poste.
    const seuilMin  = field === "seuil_min" ? val : null
    const seuilEquiv= field === "seuil_min_equivalence" ? val : null
    envoiEnCours.current = true
    setSaving(p.id)
    setErreur("")
    try {
      const ligne = await definirSeuil(p.id, siteId, seuilMin, seuilEquiv, { seuilMin: p._seuilMin, seuilMinEquivalence: p._seuilMinEquiv })
      setSeuilsOverrides(prev => ({
        ...prev,
        [p.id]: { seuil_min: ligne.seuil_min, seuil_min_equivalence: ligne.seuil_min_equivalence }
      }))
    } catch (e) {
      setErreur(`Seuil de ${p.id} non enregistré : ${e.message}`)
    } finally {
      envoiEnCours.current = false
      setSaving(null)
      setEditing(null)
    }
  }

  const cancelEdit = () => setEditing(null)

  const stats = {
    ok:       enriched.filter(p => p._statut === "ok").length,
    critique: enriched.filter(p => p._statut === "critique").length,
    rupture:  enriched.filter(p => p._statut === "rupture").length,
    unique:   enriched.filter(p => p._statut === "unique").length,
    avecEquiv:enriched.filter(p => p._hasEquiv).length,
  }

  return (
    <div style={{display:"flex",flexDirection:"column",gap:20}}>
      <div>
        <h1 style={{fontSize:22,fontWeight:900,color:"var(--fg-1a1a1a)",margin:0}}>Seuils critiques</h1>
        <p style={{color:"var(--fg-6b7280)",fontSize:13,margin:"4px 0 0"}}>{products.length} références · Cliquez sur un seuil pour le modifier en ligne. Tapez -1 pour un article acheté une seule fois : il n'aura plus d'alerte, même à zéro.</p>
      </div>

      <div className="pc-compteurs" style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(140px,1fr))",gap:12}}>
        {[
          {label:"OK",               value:stats.ok,        icon:"✅", color:"var(--fg-059669)"},
          {label:"Achat unique",     value:stats.unique,    icon:"1️⃣", color:"var(--fg-555555)"},
          {label:"Critique",         value:stats.critique,  icon:"⚠️", color:"var(--fg-d97706)"},
          {label:"Rupture",          value:stats.rupture,   icon:"🔴", color:"var(--fg-dc2626)"},
          {label:"Avec équivalence", value:stats.avecEquiv, icon:"↔️", color:"var(--fg-1e40af)"},
        ].map((k,i) => (
          <div key={i} style={{background:"var(--bg-ffffff)",borderRadius:14,padding:"14px 16px",border:"1px solid var(--bd-e0e0d8)"}}>
            <div style={{fontSize:20,marginBottom:6}}>{k.icon}</div>
            <div style={{fontSize:22,fontWeight:900,color:k.color,lineHeight:1}}>{k.value}</div>
            <div style={{fontSize:11,color:"var(--fg-6b7280)",marginTop:4}}>{k.label}</div>
          </div>
        ))}
      </div>

      <div style={{background:"var(--bg-ffffff)",borderRadius:14,padding:"12px 16px",border:"1px solid var(--bd-e0e0d8)",display:"flex",gap:10,flexWrap:"wrap",alignItems:"center"}}>
        <input value={search} onChange={e=>{setSearch(e.target.value);setPage(1)}}
          placeholder="Référence ou désignation…"
          style={{padding:"8px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none",minWidth:220}}/>
        <select value={filterStatut} onChange={e=>{setFilterStatut(e.target.value);setPage(1)}}
          style={{padding:"8px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none",background:"var(--bg-ffffff)"}}>
          <option value="tous">Tous les statuts</option>
          <option value="ok">OK</option>
          <option value="unique">Achat unique (-1)</option>
          <option value="critique">Critique</option>
          <option value="rupture">Rupture</option>
        </select>
        <select value={filterEquiv} onChange={e=>{setFilterEquiv(e.target.value);setPage(1)}}
          style={{padding:"8px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none",background:"var(--bg-ffffff)"}}>
          <option value="tous">Toutes les réfs</option>
          <option value="avec">↔️ Avec équivalence</option>
          <option value="sans">Sans équivalence</option>
        </select>
        {(search || filterStatut !== "tous" || filterEquiv !== "tous") && (
          <button onClick={()=>{setSearch("");setFilterStatut("tous");setFilterEquiv("tous");setPage(1)}}
            style={{padding:"8px 12px",background:"var(--bg-fee2e2)",color:"var(--fg-dc2626)",border:"none",borderRadius:9,cursor:"pointer",fontSize:12,fontWeight:600}}>
            Effacer
          </button>
        )}
        <span style={{color:"var(--fg-6b7280)",fontSize:12,marginLeft:"auto"}}>{filtered.length} résultats</span>
      </div>

      {erreur && (
        <div role="alert" style={{display:"flex",alignItems:"center",gap:10,background:"var(--bg-fee2e2)",color:"var(--fg-991b1b)",border:"1px solid var(--bd-fca5a5)",borderRadius:10,padding:"10px 14px",fontSize:13,fontWeight:600}}>
          <span style={{flex:1}}>{erreur}</span>
          <button onClick={()=>setErreur("")} style={{padding:"5px 10px",background:"var(--bg-ffffff)",color:"var(--fg-991b1b)",border:"1px solid var(--bd-fca5a5)",borderRadius:7,fontWeight:700,cursor:"pointer",fontSize:12}}>Fermer</button>
        </div>
      )}

      <div style={{background:"var(--bg-ffffff)",borderRadius:14,border:"1px solid var(--bd-e0e0d8)",overflow:"hidden"}}>
        <div style={{overflowX:"auto"}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
            <thead>
              <tr style={{background:"var(--bg-f9fafb)",borderBottom:"1px solid var(--bd-e0e0d8)"}}>
                {["Référence","Désignation","Stock actuel","Seuil min","Seuil min (équiv.)","Équivalence","Statut"].map(h => (
                  <th key={h} style={{padding:"10px 12px",textAlign:"left",fontWeight:700,color:"var(--fg-374151)",fontSize:11,whiteSpace:"nowrap"}}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {paginated.length === 0
                ? <tr><td colSpan={7} style={{padding:32,textAlign:"center",color:"var(--fg-6b7280)"}}>Aucune référence trouvée</td></tr>
                : paginated.map((p, i) => {
                  const s          = STATUT_CFG[p._statut]
                  const isEditMin  = editing?.id === p.id && editing?.field === "seuil_min"
                  const isEditEquiv= editing?.id === p.id && editing?.field === "seuil_min_equivalence"
                  const isSaving   = saving === p.id
                  return (
                    <tr key={cles[i]} style={{borderBottom:"1px solid var(--bd-f3f4f6)",background:i%2===0?"var(--bg-ffffff)":"var(--bg-fafafa)"}}>
                      <td style={{padding:"9px 12px",fontWeight:700,color:"var(--fg-1e2330)",fontFamily:"monospace",fontSize:11}}>{p.id||p.sku||"—"}</td>
                      <td style={{padding:"9px 12px",maxWidth:220,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}} title={p.name||""}>{p.name||"—"}</td>
                      <td style={{padding:"9px 12px",textAlign:"center",fontWeight:700,fontSize:14,
                        color:p._statut==="unique"?"var(--fg-555555)":p._stock===0?"var(--fg-dc2626)":p._stock<p._seuilMin?"var(--fg-d97706)":"var(--fg-059669)"}}>{formatQuantite(p._stock)}</td>
                      <td style={{padding:"9px 12px",textAlign:"center"}}>
                        {isEditMin
                          ? <input autoFocus type="text" inputMode="decimal" value={editVal}
                              onChange={e=>setEditVal(e.target.value)}
                              onBlur={()=>saveEdit(p)}
                              onKeyDown={e=>e.key==="Enter"?saveEdit(p):e.key==="Escape"&&cancelEdit()}
                              style={{width:70,padding:"4px 8px",border:"2px solid var(--bd-1e2330)",borderRadius:7,fontSize:13,outline:"none",textAlign:"center"}}/>
                          : <button onClick={()=>startEdit(p,"seuil_min")} disabled={isSaving}
                              style={{padding:"4px 12px",background:"var(--bg-f3f4f6)",border:"1px dashed var(--bd-d1d5db)",borderRadius:7,cursor:"pointer",fontSize:12,fontWeight:700,minWidth:50}}>
                              {isSaving?"⏳":p._seuilMin===SEUIL_ACHAT_UNIQUE?"-1":(formatQuantite(p._seuilMin||null)||"—")}
                            </button>
                        }
                      </td>
                      <td style={{padding:"9px 12px",textAlign:"center"}}>
                        {p._hasEquiv
                          ? isEditEquiv
                            ? <input autoFocus type="text" inputMode="decimal" value={editVal}
                                onChange={e=>setEditVal(e.target.value)}
                                onBlur={()=>saveEdit(p)}
                                onKeyDown={e=>e.key==="Enter"?saveEdit(p):e.key==="Escape"&&cancelEdit()}
                                style={{width:70,padding:"4px 8px",border:"2px solid var(--bd-1e2330)",borderRadius:7,fontSize:13,outline:"none",textAlign:"center"}}/>
                            : <button onClick={()=>startEdit(p,"seuil_min_equivalence")} disabled={isSaving}
                                style={{padding:"4px 12px",background:"var(--bg-eff6ff)",border:"1px dashed var(--bd-93c5fd)",borderRadius:7,cursor:"pointer",fontSize:12,fontWeight:700,minWidth:50}}>
                                {isSaving?"⏳":(formatQuantite(p._seuilMinEquiv||null)||"—")}
                              </button>
                          : <span style={{color:"var(--fg-d1d5db)",fontSize:12}}>N/A</span>
                        }
                      </td>
                      <td style={{padding:"9px 12px"}}>
                        {p._hasEquiv
                          ? <span style={{background:"var(--bg-dbeafe)",color:"var(--fg-1e40af)",padding:"2px 8px",borderRadius:20,fontSize:10,fontWeight:700}}>Équivalence</span>
                          : <span style={{color:"var(--fg-d1d5db)",fontSize:11}}>—</span>
                        }
                      </td>
                      <td style={{padding:"9px 12px"}}>
                        <span style={{background:s.bg,color:s.text,padding:"3px 10px",borderRadius:20,fontSize:11,fontWeight:700}}>{s.label}</span>
                      </td>
                    </tr>
                  )
                })
              }
            </tbody>
          </table>
        </div>
        {filtered.length > paginated.length && (
          <div style={{padding:"14px 20px",borderTop:"1px solid var(--bd-f3f4f6)",textAlign:"center"}}>
            <button onClick={()=>setPage(p=>p+1)}
              style={{padding:"9px 24px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:9,cursor:"pointer",fontSize:13,fontWeight:600,color:"var(--fg-1a1a1a)"}}>
              Voir plus ({filtered.length - paginated.length} restants)
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
