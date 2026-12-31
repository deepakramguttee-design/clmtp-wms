import { formatDecimal } from "../montants.js"
import { useState, useEffect, useRef } from "react"
import { chargerJsPdf } from "../exportPdf.js"
import { pdfBonCommande } from "../exportBonCommande.js"
import { ligneRelue, montantLigne, nouvelleLigne, prixPropose, totauxCommande } from "../lignesCommande.js"
import { SANS_PRIX, formatPrix, noteSansPrix, prixArticle } from "../valeurStock.js"
import {
  getBonsCommande, createBonCommande, updateBonCommande, deleteBonCommande,
  getBonCommandeLignes, saveBonCommandeLignes, getNextBCNumero,
  getFiltrationVehicules, getFiltrationEngins,
  getDDVFournisseurs, syncDDVFournisseurs, updateDDVFournisseur, deleteDDVFournisseur,
  getCatalogue,
} from "../db.js"

const SITES_LABEL = { clmtp_sable:"CLMTP SABLÉ", claisse_rail:"CLAISSE RAIL", stmf:"STMF" }

const BC_STATUTS = {
  brouillon:  { bg:"var(--bg-f3f4f6)", text:"var(--bg-555555)",    label:"Brouillon"  },
  envoye:     { bg:"var(--bg-dbeafe)", text:"var(--bg-1e40af)", label:"Envoyé"     },
  devis_recu: { bg:"var(--bg-fef3c7)", text:"var(--bg-d97706)", label:"Devis reçu" },
  commande:   { bg:"var(--bg-d1fae5)", text:"var(--bg-065f46)", label:"Commandé"   },
}

const DDV_S = {
  en_attente: { bg:"var(--bg-f3f4f6)", text:"var(--bg-6b7280)", label:"En attente" },
  envoye:     { bg:"var(--bg-dbeafe)", text:"var(--bg-1e40af)", label:"Envoyé"     },
  devis_recu: { bg:"var(--bg-fef3c7)", text:"var(--bg-d97706)", label:"Devis reçu" },
  commande:   { bg:"var(--bg-d1fae5)", text:"var(--bg-065f46)", label:"Commandé"   },
}

function buildMailto(fourn, bcNumero, lignes) {
  const sujet = encodeURIComponent(`Demande de devis ${bcNumero} - CLMTP`)
  const corps = lignes.length
    ? lignes.map((l,i) => `${i+1}. Réf: ${l.reference||"—"} | ${l.designation} | Qté: ${l.quantite}`).join("\n")
    : "(aucune ligne)"
  const body = encodeURIComponent(
    `Bonjour,\n\nNous vous adressons la présente demande de devis ${bcNumero}.\n\nArticles demandés :\n${corps}\n\nCordialement,\nCLMTP SABLÉ`
  )
  return `mailto:${fourn.email||""}?subject=${sujet}&body=${body}`
}

// ── MODAL ENVOI ───────────────────────────────────────────────────────────────
function SendModal({ ddvFourns, bcNumero, lignes, onClose, onSent }) {
  const [sentIds, setSentIds] = useState(new Set(ddvFourns.filter(f=>f.statut==="envoye").map(f=>f.id)))

  const send = async (f) => {
    window.open(buildMailto(f, bcNumero, lignes))
    await updateDDVFournisseur(f.id, { statut:"envoye", date_envoi: new Date().toISOString() })
    setSentIds(p => new Set([...p, f.id]))
    onSent(f.id)
  }

  const sendAll = async () => {
    const toSend = ddvFourns.filter(f => f.email && !sentIds.has(f.id))
    for (let i=0; i<toSend.length; i++) {
      const f = toSend[i]
      setTimeout(() => window.open(buildMailto(f, bcNumero, lignes)), 400*i)
      await updateDDVFournisseur(f.id, { statut:"envoye", date_envoi: new Date().toISOString() })
      onSent(f.id)
    }
    setSentIds(new Set(ddvFourns.map(f=>f.id)))
  }

  return (
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
      <div style={{background:"var(--bg-ffffff)",borderRadius:16,padding:28,width:"100%",maxWidth:540,boxShadow:"0 20px 60px rgba(0,0,0,0.2)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20}}>
          <h2 style={{margin:0,fontSize:17,fontWeight:800}}>Envoyer aux fournisseurs</h2>
          <button onClick={onClose} style={{background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,padding:"5px 11px",cursor:"pointer",fontSize:14}}>✕</button>
        </div>
        <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:18,maxHeight:320,overflowY:"auto"}}>
          {ddvFourns.map(f => {
            const sent = sentIds.has(f.id)
            return (
              <div key={f.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"10px 14px",background:"var(--bg-f9fafb)",borderRadius:10,border:"1px solid var(--bd-e0e0d8)"}}>
                <div>
                  <div style={{fontWeight:700,fontSize:13}}>{f.fournisseur_nom}</div>
                  <div style={{color:"var(--fg-6b7280)",fontSize:11}}>{f.email || <em>Pas d'email renseigné</em>}</div>
                </div>
                {sent
                  ? <span style={{color:"var(--fg-059669)",fontWeight:700,fontSize:12,whiteSpace:"nowrap"}}>Envoyé</span>
                  : <button onClick={()=>send(f)} disabled={!f.email}
                      style={{padding:"6px 14px",background:f.email?"var(--bg-dbeafe)":"var(--bg-f3f4f6)",color:f.email?"var(--fg-1e40af)":"var(--fg-9ca3af)",border:"none",borderRadius:8,cursor:f.email?"pointer":"not-allowed",fontSize:12,fontWeight:700,whiteSpace:"nowrap"}}>
                      Envoyer
                    </button>
                }
              </div>
            )
          })}
        </div>
        <div style={{display:"flex",justifyContent:"space-between",borderTop:"1px solid var(--bd-f3f4f6)",paddingTop:14,gap:10}}>
          <button onClick={onClose} style={{padding:"9px 18px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:9,cursor:"pointer",fontSize:13,fontWeight:600}}>Fermer</button>
          <button onClick={sendAll} style={{padding:"9px 20px",background:"var(--bg-1e2330)",color:"var(--fg-ffffff)",border:"none",borderRadius:9,cursor:"pointer",fontSize:13,fontWeight:700}}>
            Tout envoyer
          </button>
        </div>
      </div>
    </div>
  )
}

// ── SUIVI FOURNISSEURS ────────────────────────────────────────────────────────
function DDVSuivi({ ddvFourns, setDdvFourns }) {
  const [devisModal, setDevisModal] = useState(null)
  const [devisForm, setDevisForm] = useState({ prix:"", notes:"" })

  const prices = ddvFourns.filter(f=>f.prix_total_recu>0).map(f=>parseFloat(f.prix_total_recu))
  const minPrix = prices.length ? Math.min(...prices) : null

  const openDevis = (f) => { setDevisForm({ prix:f.prix_total_recu||"", notes:f.notes_reponse||"" }); setDevisModal(f) }

  const saveDevis = async () => {
    const updates = { statut:"devis_recu", prix_total_recu:parseFloat(devisForm.prix)||0, notes_reponse:devisForm.notes, date_reponse:new Date().toISOString() }
    await updateDDVFournisseur(devisModal.id, updates)
    setDdvFourns(p => p.map(f => f.id===devisModal.id ? {...f,...updates} : f))
    setDevisModal(null)
  }

  const markCommande = async (f) => {
    await updateDDVFournisseur(f.id, { statut:"commande" })
    setDdvFourns(p => p.map(x => x.id===f.id ? {...x,statut:"commande"} : x))
  }

  const remove = async (f) => {
    if (!confirm(`Retirer ${f.fournisseur_nom} du suivi ?`)) return
    await deleteDDVFournisseur(f.id)
    setDdvFourns(p => p.filter(x => x.id!==f.id))
  }

  if (!ddvFourns.length) return null

  return (
    <div style={{background:"var(--bg-ffffff)",borderRadius:14,border:"1px solid var(--bd-e0e0d8)",overflow:"hidden"}}>
      <div style={{padding:"12px 18px",borderBottom:"1px solid var(--bd-f3f4f6)",fontWeight:700,fontSize:14,color:"var(--fg-1a1a1a)"}}>
        Suivi des fournisseurs ({ddvFourns.length})
      </div>
      <div style={{overflowX:"auto"}}>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:12}}>
          <thead>
            <tr style={{background:"var(--bg-f9fafb)",borderBottom:"1px solid var(--bd-e0e0d8)"}}>
              {["Fournisseur","Email","Statut","Prix reçu","Notes réponse","Date envoi","Actions"].map(h=>(
                <th key={h} style={{padding:"9px 12px",textAlign:"left",fontWeight:700,color:"var(--fg-374151)",fontSize:10,whiteSpace:"nowrap"}}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ddvFourns.map((f,i) => {
              const s = DDV_S[f.statut]||DDV_S.en_attente
              const isBest = minPrix!==null && parseFloat(f.prix_total_recu)===minPrix && f.prix_total_recu>0
              return (
                <tr key={f.id} style={{borderBottom:"1px solid var(--bd-f3f4f6)",background:isBest?"var(--bg-f0fdf4)":i%2===0?"var(--bg-ffffff)":"var(--bg-fafafa)"}}>
                  <td style={{padding:"9px 12px",fontWeight:700,fontSize:12}}>
                    {isBest && <span title="Meilleur prix" style={{marginRight:4}}>🏆</span>}
                    {f.fournisseur_nom}
                  </td>
                  <td style={{padding:"9px 12px",color:"var(--fg-6b7280)",fontSize:11}}>{f.email||"—"}</td>
                  <td style={{padding:"9px 12px"}}>
                    <span style={{background:s.bg,color:s.text,padding:"2px 8px",borderRadius:20,fontSize:10,fontWeight:700,whiteSpace:"nowrap"}}>{s.label}</span>
                  </td>
                  <td style={{padding:"9px 12px",fontWeight:700,color:isBest?"var(--fg-059669)":"var(--fg-1a1a1a)",whiteSpace:"nowrap"}}>
                    {f.prix_total_recu>0 ? `${formatDecimal(parseFloat(f.prix_total_recu), 2)} €` : "—"}
                  </td>
                  <td style={{padding:"9px 12px",color:"var(--fg-6b7280)",maxWidth:160,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}} title={f.notes_reponse||""}>{f.notes_reponse||"—"}</td>
                  <td style={{padding:"9px 12px",color:"var(--fg-6b7280)",whiteSpace:"nowrap",fontSize:11}}>
                    {f.date_envoi ? new Date(f.date_envoi).toLocaleDateString("fr-FR") : "—"}
                  </td>
                  <td style={{padding:"9px 12px"}}>
                    <div style={{display:"flex",gap:4,flexWrap:"wrap"}}>
                      {f.statut!=="commande" && (
                        <button onClick={()=>openDevis(f)} style={{padding:"4px 9px",background:"var(--bg-fef3c7)",color:"var(--fg-d97706)",border:"none",borderRadius:6,cursor:"pointer",fontSize:11,fontWeight:700,whiteSpace:"nowrap"}}>Devis reçu</button>
                      )}
                      {f.statut==="devis_recu" && (
                        <button onClick={()=>markCommande(f)} style={{padding:"4px 9px",background:"var(--bg-d1fae5)",color:"var(--fg-065f46)",border:"none",borderRadius:6,cursor:"pointer",fontSize:11,fontWeight:700,whiteSpace:"nowrap"}}>Commander</button>
                      )}
                      <button onClick={()=>remove(f)} style={{padding:"4px 8px",background:"var(--bg-fee2e2)",border:"none",borderRadius:6,cursor:"pointer",fontSize:11,color:"var(--fg-dc2626)",fontWeight:700}}>✕</button>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {devisModal && (
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.4)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
          <div style={{background:"var(--bg-ffffff)",borderRadius:16,padding:24,width:"100%",maxWidth:400,boxShadow:"0 20px 60px rgba(0,0,0,0.2)"}}>
            <h3 style={{margin:"0 0 16px",fontSize:15,fontWeight:800}}>Devis reçu — {devisModal.fournisseur_nom}</h3>
            <div style={{display:"flex",flexDirection:"column",gap:12}}>
              <div>
                <label style={{fontSize:12,fontWeight:700,color:"var(--fg-555555)",display:"block",marginBottom:4}}>Prix total reçu (€)</label>
                <input type="number" step="0.01" min="0" value={devisForm.prix} onChange={e=>setDevisForm(p=>({...p,prix:e.target.value}))}
                  placeholder="0.00" style={{width:"100%",padding:"9px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
              </div>
              <div>
                <label style={{fontSize:12,fontWeight:700,color:"var(--fg-555555)",display:"block",marginBottom:4}}>Notes / conditions</label>
                <textarea value={devisForm.notes} onChange={e=>setDevisForm(p=>({...p,notes:e.target.value}))} rows={3}
                  placeholder="Délai, conditions, remarques…"
                  style={{width:"100%",padding:"9px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none",resize:"vertical",boxSizing:"border-box",fontFamily:"inherit"}}/>
              </div>
            </div>
            <div style={{display:"flex",gap:10,justifyContent:"flex-end",marginTop:16}}>
              <button onClick={()=>setDevisModal(null)} style={{padding:"8px 16px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:9,cursor:"pointer",fontSize:13,fontWeight:600}}>Annuler</button>
              <button onClick={saveDevis} style={{padding:"8px 18px",background:"var(--bg-d97706)",color:"var(--fg-ffffff)",border:"none",borderRadius:9,cursor:"pointer",fontSize:13,fontWeight:700}}>Enregistrer</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ── LIGNE ROW ─────────────────────────────────────────────────────────────────
const SRC_BADGE = {
  milwaukee: { bg:"var(--bg-dbeafe)", text:"var(--bg-1e40af)", label:"M" },
  filtration: { bg:"var(--bg-d1fae5)", text:"var(--bg-065f46)", label:"F" },
  catalogue:  { bg:"var(--bg-ede9fe)", text:"var(--bg-6d28d9)", label:"C" },
}

function LigneRow({ ligne, index, products, filtrationData, catalogueData, onChange, onRemove }) {
  const [query, setQuery] = useState(ligne.reference || "")
  const [suggs, setSuggs] = useState([])
  const [open, setOpen] = useState(false)
  const [dropRect, setDropRect] = useState(null)
  const inputRef = useRef(null)

  const openDrop = () => {
    if (inputRef.current) {
      const r = inputRef.current.getBoundingClientRect()
      setDropRect({ top: r.bottom + 2, left: r.left, width: r.width })
    }
    setOpen(true)
  }

  const search = (q) => {
    setQuery(q); onChange(index, "reference", q)
    if (!q.trim()) { setSuggs([]); setOpen(false); return }
    const ql = q.toLowerCase()
    if (ligne.source === "ref_unified") {
      const results = []
      ;(products||[]).filter(p =>
        (p.name||"").toLowerCase().includes(ql)||(p.id||"").toLowerCase().includes(ql)||(p.sku||"").toLowerCase().includes(ql)
      ).slice(0,5).forEach(p => results.push({ ref:p.id||p.sku||"", label:p.name||p.nom||"", prix:p.prix||0, _source:"milwaukee" }))
      filtrationData.filter(f =>
        f.ref.toLowerCase().includes(ql)||f.label.toLowerCase().includes(ql)
      ).slice(0,5).forEach(f => results.push({ ...f, _source:"filtration" }))
      ;(catalogueData||[]).filter(c =>
        (c.name||"").toLowerCase().includes(ql)||(c.id||"").toLowerCase().includes(ql)||(c.sku||"").toLowerCase().includes(ql)
      ).slice(0,5).forEach(c => results.push({ ref:c.id||c.sku||"", label:c.name||"", prix:c.prix||0, _source:"catalogue" }))
      setSuggs(results.slice(0,12))
    } else if (ligne.source === "catalogue_milwaukee") {
      setSuggs((products||[]).filter(p=>
        (p.name||"").toLowerCase().includes(ql)||(p.id||"").toLowerCase().includes(ql)||(p.sku||"").toLowerCase().includes(ql)
      ).slice(0,8).map(p=>({ ref:p.id||p.sku||"", label:p.name||p.nom||"", prix:p.prix||0, _source:"milwaukee" })))
    } else if (ligne.source === "filtration") {
      setSuggs(filtrationData.filter(f=>
        f.ref.toLowerCase().includes(ql)||f.label.toLowerCase().includes(ql)
      ).slice(0,8).map(f=>({ ...f, _source:"filtration" })))
    }
    openDrop()
  }

  const pick = (s) => {
    setQuery(s.ref); setSuggs([]); setOpen(false)
    onChange(index, "reference", s.ref)
    onChange(index, "designation", s.label)
    onChange(index, "_badge", s._source)
    const prix = prixPropose(ligne, s.prix)
    if (prix !== null) onChange(index, "prix_unitaire", prix)
  }

  const effectiveBadge = ligne._badge
  const badge = effectiveBadge === "milwaukee"
    ? {bg:"var(--bg-dbeafe)",text:"var(--bg-1e40af)",label:"Milwaukee"}
    : effectiveBadge === "filtration"
    ? {bg:"var(--bg-d1fae5)",text:"var(--bg-065f46)",label:"Filtration"}
    : effectiveBadge === "catalogue"
    ? {bg:"var(--bg-ede9fe)",text:"var(--bg-6d28d9)",label:"Catalogue"}
    : ligne.source === "ref_unified"
    ? {bg:"var(--bg-f3f4f6)",text:"var(--bg-555555)",label:"Réf."}
    : ligne.source === "designation"
    ? {bg:"var(--bg-fef3c7)",text:"var(--bg-d97706)",label:"Désignation"}
    : ligne.source === "catalogue_milwaukee"
    ? {bg:"var(--bg-dbeafe)",text:"var(--bg-1e40af)",label:"Milwaukee"}
    : ligne.source === "filtration"
    ? {bg:"var(--bg-d1fae5)",text:"var(--bg-065f46)",label:"Filtration"}
    : {bg:"var(--bg-f3f4f6)",text:"var(--bg-555555)",label:"Libre"}

  const hasAutocomplete = ligne.source === "ref_unified" || ligne.source === "catalogue_milwaukee" || ligne.source === "filtration"
  const montant = montantLigne(ligne)

  return (
    <tr style={{borderBottom:"1px solid var(--bd-f3f4f6)"}}>
      <td style={{padding:"8px 10px",verticalAlign:"top",minWidth:160}}>
        <span style={{background:badge.bg,color:badge.text,padding:"2px 7px",borderRadius:99,fontSize:10,fontWeight:700,display:"inline-block",marginBottom:4}}>{badge.label}</span>
        {hasAutocomplete ? (
          <div style={{position:"relative"}}>
            <input ref={inputRef} value={query}
              onChange={e=>search(e.target.value)}
              onFocus={()=>{ if(query) openDrop() }}
              onBlur={()=>setTimeout(()=>setOpen(false),180)}
              placeholder={ligne.source==="ref_unified"?"Réf. / désignation…":ligne.source==="catalogue_milwaukee"?"Réf. / nom article…":"Réf. filtration…"}
              style={{width:"100%",padding:"6px 9px",border:"1px solid var(--bd-e0e0d8)",borderRadius:8,fontSize:12,outline:"none",boxSizing:"border-box"}}/>
            {open&&suggs.length>0&&dropRect&&(
              <div style={{position:"fixed",top:dropRect.top,left:dropRect.left,width:dropRect.width,background:"var(--bg-ffffff)",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,zIndex:9999,boxShadow:"0 8px 24px rgba(0,0,0,0.14)",maxHeight:260,overflowY:"auto"}}>
                {suggs.map((s,i)=>{
                  const sb = SRC_BADGE[s._source]
                  return (
                    <div key={i} onMouseDown={()=>pick(s)} style={{padding:"8px 12px",cursor:"pointer",borderBottom:"1px solid var(--bd-f3f4f6)",display:"flex",gap:8,alignItems:"flex-start"}}
                      onMouseEnter={e=>e.currentTarget.style.background="#f9fafb"}
                      onMouseLeave={e=>e.currentTarget.style.background="#fff"}>
                      {sb&&<span style={{background:sb.bg,color:sb.text,fontSize:9,fontWeight:800,padding:"2px 5px",borderRadius:99,flexShrink:0,marginTop:2}}>{sb.label}</span>}
                      <div>
                        <div style={{fontWeight:700,fontFamily:"monospace",fontSize:11,color:"var(--fg-1e2330)"}}>{s.ref||"—"}</div>
                        <div style={{color:"var(--fg-6b7280)",fontSize:11,marginTop:1}}>{s.label}</div>
                        {s.prix>0&&<div style={{color:"var(--fg-059669)",fontSize:11,fontWeight:700}}>{formatDecimal(s.prix, 2)} €</div>}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        ) : (
          <input value={ligne.reference||""} onChange={e=>onChange(index,"reference",e.target.value)}
            placeholder="Référence…"
            style={{width:"100%",padding:"6px 9px",border:"1px solid var(--bd-e0e0d8)",borderRadius:8,fontSize:12,outline:"none",boxSizing:"border-box"}}/>
        )}
      </td>
      <td style={{padding:"8px 10px",verticalAlign:"top"}}>
        <input value={ligne.designation} onChange={e=>onChange(index,"designation",e.target.value)}
          placeholder="Désignation *"
          style={{width:"100%",padding:"6px 9px",border:"1px solid var(--bd-e0e0d8)",borderRadius:8,fontSize:12,outline:"none",boxSizing:"border-box"}}/>
      </td>
      <td style={{padding:"8px 10px",verticalAlign:"top",width:80}}>
        <input type="number" value={ligne.quantite} onChange={e=>onChange(index,"quantite",e.target.value)}
          min="0" step="any"
          style={{width:"100%",padding:"6px 9px",border:"1px solid var(--bd-e0e0d8)",borderRadius:8,fontSize:12,outline:"none",textAlign:"center",boxSizing:"border-box"}}/>
      </td>
      <td style={{padding:"8px 10px",verticalAlign:"top",width:110}}>
        <input type="number" value={ligne.prix_unitaire} onChange={e=>onChange(index,"prix_unitaire",e.target.value)}
          min="0" step="0.01" placeholder="Prix ?"
          style={{width:"100%",padding:"6px 9px",border:"1px solid var(--bd-e0e0d8)",borderRadius:8,fontSize:12,outline:"none",textAlign:"right",boxSizing:"border-box"}}/>
      </td>
      <td style={{padding:"8px 10px",verticalAlign:"top",width:110,textAlign:"right"}}>
        <div style={{padding:"6px 9px",background:"var(--bg-f9fafb)",borderRadius:8,fontSize:13,fontWeight:700,color:"var(--fg-1a1a1a)",border:"1px solid var(--bd-e0e0d8)"}}>
          {montant===null?"—":formatDecimal(montant, 2)}
        </div>
      </td>
      <td style={{padding:"8px 10px",verticalAlign:"top",textAlign:"center",width:44}}>
        <button onClick={()=>onRemove(index)} style={{background:"var(--bg-fee2e2)",border:"none",borderRadius:7,padding:"5px 9px",cursor:"pointer",color:"var(--fg-dc2626)",fontSize:13,fontWeight:700}}>✕</button>
      </td>
    </tr>
  )
}

// ── FORM ──────────────────────────────────────────────────────────────────────
function FormBC({ bc, siteId, user, products, fournisseurs, onSaved, onCancel }) {
  const isNew = !bc?.id
  const [form, setForm] = useState({
    fournisseur_id: bc?.fournisseur_id || "",
    fournisseur_nom: bc?.fournisseur_nom || "",
    site: bc?.site || siteId,
    statut: bc?.statut || "brouillon",
    notes: bc?.notes || "",
  })
  const [lignes, setLignes] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [filtrationData, setFiltrationData] = useState([])
  const [catalogueData, setCatalogueData] = useState([])
  const [selectedFourn, setSelectedFourn] = useState([])
  const [ddvFourns, setDdvFourns] = useState([])
  const [sendModal, setSendModal] = useState(false)
  const bcCree = useRef(null)

  useEffect(() => {
    Promise.all([getFiltrationVehicules(), getFiltrationEngins(), getCatalogue(siteId)]).then(([vehicules, engins, cat]) => {
      const items = []
      const vFields = ["filtre_air","filtre_habitacle","filtre_gasoil","filtre_huile","plaquette_avant","plaquette_arriere","disque_avant","disque_arriere","pneu"]
      const vLabels = ["Filtre air","Filtre habitacle","Filtre gasoil","Filtre huile","Plaquette avant","Plaquette arrière","Disque avant","Disque arrière","Pneu"]
      vehicules.forEach(v => vFields.forEach((f,fi) => { if(v[f]) items.push({ref:v[f],label:`${vLabels[fi]} — ${v.designation||""}`,prix:0}) }))
      const eFields = ["f_hydraulique","f_moteur","f_air_secu","f_air_princ","f_go","f_adblue","dessiccateur","f_aeration","f_transmission","courroie"]
      const eLabels = ["Filtre hydraulique","Filtre moteur","Filtre air sécurité","Filtre air principal","Filtre GO","Filtre AdBlue","Dessiccateur","Filtre aération","Filtre transmission","Courroie"]
      engins.forEach(e => eFields.forEach((f,fi) => { if(e[f]) items.push({ref:e[f],label:`${eLabels[fi]} — ${e.engin||e.code||""}`,prix:0}) }))
      setFiltrationData(items)
      setCatalogueData(cat)
    })
    if (!isNew) {
      Promise.all([getBonCommandeLignes(bc.id), getDDVFournisseurs(bc.id)]).then(([ls, ddvs]) => {
        setLignes(ls.map(l => ({...ligneRelue(l), _key: Math.random()})))
        setDdvFourns(ddvs)
        const ids = ddvs.map(d => String(d.fournisseur_id))
        setSelectedFourn(ids)
        if (ddvs[0]) setForm(p => ({...p, fournisseur_id:String(ddvs[0].fournisseur_id), fournisseur_nom:ddvs[0].fournisseur_nom}))
        setLoading(false)
      })
    } else setLoading(false)
  }, [])

  const { ht:totalHT, tva, ttc:totalTTC, manquants:sansPrix, connu:prixConnus } = totauxCommande(lignes)
  const montantAffiche = m => sansPrix && !prixConnus ? SANS_PRIX : formatPrix(m)

  const toggleFourn = (id) => {
    const sid = String(id)
    setSelectedFourn(prev => {
      const next = prev.includes(sid) ? prev.filter(x=>x!==sid) : [...prev, sid]
      const first = fournisseurs.find(f=>String(f.id)===next[0])
      setForm(fp => ({...fp, fournisseur_id:next[0]||"", fournisseur_nom:first?.nom||""}))
      return next
    })
  }

  const addLigne = (source) => setLignes(p => [...p, nouvelleLigne(source)])
  const updateLigne = (i, field, val) => setLignes(p => p.map((l,idx) => idx!==i ? l : {...l,[field]:val,montant_ligne:(field==="quantite"?(parseFloat(val)||0)*(parseFloat(l.prix_unitaire)||0):(parseFloat(l.quantite)||0)*(parseFloat(field==="prix_unitaire"?val:l.prix_unitaire)||0))}))
  const removeLigne = (i) => setLignes(p => p.filter((_,idx)=>idx!==i))

  const buildPayload = (numero) => {
    const first = fournisseurs.find(f=>String(f.id)===selectedFourn[0])
    return {
      numero: numero || bc?.numero,
      fournisseur_id: first?.id || null,
      fournisseur_nom: first?.nom || form.fournisseur_nom,
      site: form.site,
      statut: isNew ? "brouillon" : form.statut,
      created_by: `${user?.prenom||""} ${user?.nom||""}`.trim(),
      total_ht: parseFloat(totalHT.toFixed(2)),
      total_ttc: parseFloat(totalTTC.toFixed(2)),
      notes: form.notes,
    }
  }

  const validate = () => {
    if (!selectedFourn.length) { alert("Sélectionnez au moins un fournisseur."); return false }
    if (!lignes.length) { alert("Ajoutez au moins une ligne."); return false }
    if (lignes.some(l => !l.designation.trim())) { alert("Toutes les lignes doivent avoir une désignation."); return false }
    return true
  }

  const doSave = async () => {
    const dejaCree = bcCree.current ?? bc // un nouvel essai complète le devis déjà créé, sans en faire un second
    const aCreer = !dejaCree?.id
    const payload = buildPayload(aCreer ? await getNextBCNumero(form.site) : dejaCree.numero)
    let savedBc
    if (aCreer) {
      savedBc = await createBonCommande(payload)
      bcCree.current = savedBc
    } else {
      if (!await updateBonCommande(dejaCree.id, payload)) return null
      savedBc = {...dejaCree, ...payload, id:dejaCree.id}
    }
    if (!savedBc) return null
    if (!await saveBonCommandeLignes(savedBc.id, lignes)) return null
    const fournsToSync = fournisseurs
      .filter(f => selectedFourn.includes(String(f.id)))
      .map(f => ({ fournisseur_id:f.id, fournisseur_nom:f.nom, email:f.email||"" }))
    const updatedDdvs = await syncDDVFournisseurs(savedBc.id, fournsToSync)
    if (!updatedDdvs) return null
    setDdvFourns(updatedDdvs)
    return savedBc
  }

  const saveDraft = async () => {
    if (!validate()) return
    setSaving(true)
    const saved = await doSave()
    setSaving(false)
    if (saved) onSaved(saved, isNew)
  }

  const openSendModal = async () => {
    if (!validate()) return
    setSaving(true)
    const saved = await doSave()
    setSaving(false)
    if (saved) setSendModal(true)
  }

  const generatePDF = async () => {
    if (!validate()) return
    setSaving(true)
    const currentBc = await doSave()
    setSaving(false)
    if (!currentBc) return

    const fournsLabel = fournisseurs.filter(f=>selectedFourn.includes(String(f.id))).map(f=>f.nom).join(", ") || form.fournisseur_nom
    const doc = await pdfBonCommande(await chargerJsPdf(), {
      numero:currentBc.numero, site:form.site, creePar:buildPayload().created_by, fournisseurs:fournsLabel, lignes, notes:form.notes,
    })
    doc.save(`${currentBc.numero||"DDV_CLMTP"}_${new Date().toLocaleDateString("fr-FR").replace(/\//g,"-")}.pdf`)
    onSaved(currentBc, isNew)
  }

  if (loading) return <div style={{textAlign:"center",padding:40,color:"#6b7280"}}>Chargement…</div>

  return (
    <div style={{display:"flex",flexDirection:"column",gap:20}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",flexWrap:"wrap",gap:10}}>
        <div>
          <button onClick={onCancel} style={{background:"#f3f4f6",border:"none",borderRadius:8,padding:"7px 14px",cursor:"pointer",fontSize:13,fontWeight:600,marginBottom:8,display:"block"}}>← Retour à la liste</button>
          <h1 style={{fontSize:22,fontWeight:900,color:"#1a1a1a",margin:0}}>{isNew?"Nouvelle demande de devis":`Éditer ${bc.numero}`}</h1>
          <p style={{color:"#6b7280",fontSize:13,margin:"4px 0 0"}}>Sélectionnez les fournisseurs, le site et les articles à commander</p>
        </div>
        <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
          <button onClick={saveDraft} disabled={saving} style={{background:"#fff",color:"#1e2330",border:"2px solid #1e2330",borderRadius:10,padding:"10px 18px",fontWeight:700,cursor:saving?"not-allowed":"pointer",fontSize:13,opacity:saving?.7:1}}>
            {saving?"Sauvegarde…":"Enregistrer brouillon"}
          </button>
          {!isNew && (
            <button onClick={openSendModal} disabled={saving||!selectedFourn.length}
              style={{background:"var(--bg-dbeafe)",color:"var(--fg-1e40af)",border:"none",borderRadius:10,padding:"11px 18px",fontWeight:700,cursor:saving||!selectedFourn.length?"not-allowed":"pointer",fontSize:13,opacity:saving?.7:1}}>
              Envoyer aux fournisseurs
            </button>
          )}
          <button onClick={generatePDF} disabled={saving} style={{background:"var(--bg-1e2330)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,padding:"11px 20px",fontWeight:700,cursor:saving?"not-allowed":"pointer",fontSize:13,opacity:saving?.7:1}}>
            Générer PDF
          </button>
        </div>
      </div>

      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(260px,1fr))",gap:14}}>
        {/* Fournisseurs multi-select */}
        <div style={{background:"var(--bg-ffffff)",borderRadius:14,padding:"16px 20px",border:"1px solid var(--bd-e0e0d8)",gridColumn:"1/-1"}}>
          <label style={{fontSize:12,fontWeight:700,color:"var(--fg-555555)",display:"block",marginBottom:8}}>
            Fournisseurs *
            {selectedFourn.length>0 && <span style={{marginLeft:8,background:"var(--bg-1e2330)",color:"var(--fg-ffffff)",padding:"2px 8px",borderRadius:20,fontSize:10,fontWeight:700}}>{selectedFourn.length} sélectionné{selectedFourn.length!==1?"s":""}</span>}
          </label>
          {fournisseurs.length===0
            ? <p style={{color:"var(--fg-9ca3af)",fontSize:13,margin:0}}>Aucun fournisseur disponible — ajoutez-en dans la page Fournisseurs.</p>
            : <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(200px,1fr))",gap:8,maxHeight:200,overflowY:"auto"}}>
                {fournisseurs.map(f => {
                  const sel = selectedFourn.includes(String(f.id))
                  return (
                    <label key={f.id} style={{display:"flex",alignItems:"flex-start",gap:8,padding:"9px 12px",background:sel?"var(--bg-eff6ff)":"var(--bg-f9fafb)",border:sel?"1.5px solid var(--bd-93c5fd)":"1.5px solid var(--bd-e0e0d8)",borderRadius:9,cursor:"pointer",fontSize:13}}>
                      <input type="checkbox" checked={sel} onChange={()=>toggleFourn(f.id)} style={{accentColor:"var(--bg-1e2330)",marginTop:2,flexShrink:0}}/>
                      <div>
                        <div style={{fontWeight:700,fontSize:12,color:"var(--fg-1a1a1a)"}}>{f.nom}</div>
                        {f.email && <div style={{color:"var(--fg-6b7280)",fontSize:10,marginTop:1}}>{f.email}</div>}
                      </div>
                    </label>
                  )
                })}
              </div>
          }
        </div>

        <div style={{background:"var(--bg-ffffff)",borderRadius:14,padding:"16px 20px",border:"1px solid var(--bd-e0e0d8)"}}>
          <label style={{fontSize:12,fontWeight:700,color:"var(--fg-555555)",display:"block",marginBottom:8}}>Site *</label>
          <select value={form.site} onChange={e=>setForm(p=>({...p,site:e.target.value}))} style={{width:"100%",padding:"10px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",background:"var(--bg-ffffff)"}}>
            <option value="clmtp_sable">CLMTP SABLÉ</option>
            <option value="claisse_rail">CLAISSE RAIL</option>
            <option value="stmf">STMF</option>
          </select>
        </div>

        {!isNew && (
          <div style={{background:"var(--bg-ffffff)",borderRadius:14,padding:"16px 20px",border:"1px solid var(--bd-e0e0d8)"}}>
            <label style={{fontSize:12,fontWeight:700,color:"var(--fg-555555)",display:"block",marginBottom:8}}>Statut</label>
            <select value={form.statut} onChange={e=>setForm(p=>({...p,statut:e.target.value}))} style={{width:"100%",padding:"10px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",background:"var(--bg-ffffff)"}}>
              <option value="brouillon">Brouillon</option>
              <option value="envoye">Envoyé</option>
              <option value="devis_recu">Devis reçu</option>
              <option value="commande">Commandé</option>
            </select>
          </div>
        )}

        <div style={{background:"var(--bg-ffffff)",borderRadius:14,padding:"16px 20px",border:"1px solid var(--bd-e0e0d8)",gridColumn:"1/-1"}}>
          <label style={{fontSize:12,fontWeight:700,color:"var(--fg-555555)",display:"block",marginBottom:8}}>Notes / Instructions de livraison</label>
          <textarea value={form.notes} onChange={e=>setForm(p=>({...p,notes:e.target.value}))} rows={2} placeholder="Délai de livraison souhaité, adresse, remarques…" style={{width:"100%",padding:"10px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",resize:"vertical",fontFamily:"'DM Sans',sans-serif",boxSizing:"border-box"}}/>
        </div>
      </div>

      <div style={{background:"var(--bg-ffffff)",borderRadius:14,border:"1px solid var(--bd-e0e0d8)",overflow:"hidden"}}>
        <div style={{padding:"14px 20px",borderBottom:"1px solid var(--bd-f3f4f6)",display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
          <div style={{fontWeight:700,fontSize:15,color:"var(--fg-1a1a1a)"}}>Lignes ({lignes.length})</div>
          <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
            <button onClick={()=>addLigne("ref_unified")} style={{padding:"7px 13px",background:"var(--bg-f3f4f6)",color:"var(--fg-1a1a1a)",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,cursor:"pointer",fontSize:12,fontWeight:700}}>+ Référence</button>
            <button onClick={()=>addLigne("designation")} style={{padding:"7px 13px",background:"var(--bg-fef3c7)",color:"var(--fg-d97706)",border:"1px solid var(--bd-fcd34d)",borderRadius:9,cursor:"pointer",fontSize:12,fontWeight:700}}>+ Désignation</button>
            <button onClick={()=>addLigne("libre")} style={{padding:"7px 13px",background:"var(--bg-f9fafb)",color:"var(--fg-6b7280)",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,cursor:"pointer",fontSize:12,fontWeight:700}}>+ Ligne libre</button>
          </div>
        </div>
        {lignes.length === 0 ? (
          <div style={{padding:32,textAlign:"center",color:"var(--fg-6b7280)",fontSize:13}}>
            <div style={{fontSize:32,marginBottom:8}}>📋</div>
            Ajoutez des articles via les boutons ci-dessus
          </div>
        ) : (
          <div style={{overflowX:"auto"}}>
            <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
              <thead>
                <tr style={{background:"var(--bg-f9fafb)",borderBottom:"1px solid var(--bd-e0e0d8)"}}>
                  {["Référence","Désignation","Qté","P.U. HT (€)","Montant (€)",""].map(h=>(
                    <th key={h} style={{padding:"10px 10px",textAlign:["Qté","P.U. HT (€)","Montant (€)"].includes(h)?"right":"left",fontSize:11,fontWeight:700,color:"var(--fg-374151)",whiteSpace:"nowrap"}}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {lignes.map((l,i)=>(
                  <LigneRow key={l._key||i} ligne={l} index={i} products={products} filtrationData={filtrationData} catalogueData={catalogueData} onChange={updateLigne} onRemove={removeLigne}/>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div style={{padding:"14px 20px",borderTop:"1px solid var(--bd-f3f4f6)",display:"flex",justifyContent:"flex-end"}}>
          <div style={{background:"var(--bg-f9fafb)",borderRadius:12,padding:"16px 20px",minWidth:240,border:"1px solid var(--bd-e0e0d8)"}}>
            <div style={{display:"flex",justifyContent:"space-between",gap:24,marginBottom:7}}>
              <span style={{color:"var(--fg-6b7280)",fontSize:13}}>Total HT{sansPrix>0&&prixConnus?` (${noteSansPrix(sansPrix)})`:""}</span>
              <span style={{fontWeight:700,fontSize:14}}>{montantAffiche(totalHT)}</span>
            </div>
            <div style={{display:"flex",justifyContent:"space-between",gap:24,marginBottom:10}}>
              <span style={{color:"var(--fg-6b7280)",fontSize:13}}>TVA (20%)</span>
              <span style={{fontWeight:600,fontSize:13}}>{montantAffiche(tva)}</span>
            </div>
            <div style={{display:"flex",justifyContent:"space-between",gap:24,borderTop:"2px solid var(--bd-1e2330)",paddingTop:10}}>
              <span style={{fontWeight:800,fontSize:15}}>Total TTC</span>
              <span style={{fontWeight:900,fontSize:17,color:"var(--fg-059669)"}}>{montantAffiche(totalTTC)}</span>
            </div>
          </div>
        </div>
      </div>

      {!isNew && <DDVSuivi ddvFourns={ddvFourns} setDdvFourns={setDdvFourns} />}

      {sendModal && (
        <SendModal
          ddvFourns={ddvFourns}
          bcNumero={bcCree.current?.numero ?? bc?.numero}
          lignes={lignes}
          onClose={()=>setSendModal(false)}
          onSent={(id)=>setDdvFourns(p=>p.map(f=>f.id===id?{...f,statut:"envoye",date_envoi:new Date().toISOString()}:f))}
        />
      )}
    </div>
  )
}

// ── LISTE ─────────────────────────────────────────────────────────────────────
export default function BonsCommande({ siteId, user, products, fournisseurs }) {
  const [view, setView] = useState("list")
  const [bcs, setBcs] = useState([])
  const [loading, setLoading] = useState(true)
  const [editBc, setEditBc] = useState(null)
  const [filterStatut, setFilterStatut] = useState("tous")
  const [filterFourn, setFilterFourn] = useState("")
  const [filterSearch, setFilterSearch] = useState("")

  useEffect(() => {
    setLoading(true)
    getBonsCommande(siteId).then(d => { setBcs(d); setLoading(false) })
  }, [siteId])

  const handleSaved = (bc, isNew) => {
    setBcs(prev => isNew ? [bc,...prev] : prev.map(b=>b.id===bc.id?bc:b))
    setView("list")
  }

  const handleDelete = async (id) => {
    if (!confirm("Supprimer définitivement cette demande de devis ?")) return
    if (!await deleteBonCommande(id)) return
    setBcs(prev => prev.filter(b=>b.id!==id))
  }

  if (view==="form") {
    return <FormBC bc={editBc} siteId={siteId} user={user} products={products} fournisseurs={fournisseurs}
      onSaved={handleSaved} onCancel={()=>setView("list")}/>
  }

  const filtered = bcs.filter(b => {
    if (filterStatut!=="tous" && b.statut!==filterStatut) return false
    if (filterFourn && !(b.fournisseur_nom||"").toLowerCase().includes(filterFourn.toLowerCase())) return false
    if (filterSearch && !(b.numero||"").toLowerCase().includes(filterSearch.toLowerCase())) return false
    return true
  })

  const stats = {
    total: bcs.length,
    brouillon: bcs.filter(b=>b.statut==="brouillon").length,
    envoye: bcs.filter(b=>b.statut==="envoye").length,
    devis_recu: bcs.filter(b=>b.statut==="devis_recu").length,
    commande: bcs.filter(b=>b.statut==="commande").length,
    montant: bcs.reduce((s,b)=>s+(parseFloat(b.total_ttc)||0),0),
  }

  return (
    <div style={{display:"flex",flexDirection:"column",gap:20}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
        <div>
          <h1 style={{fontSize:22,fontWeight:900,color:"var(--fg-1a1a1a)",margin:0}}>Demandes de devis</h1>
          <p style={{color:"var(--fg-6b7280)",fontSize:13,margin:"4px 0 0"}}>{bcs.length} demande{bcs.length!==1?"s":""} · {SITES_LABEL[siteId]||siteId}</p>
        </div>
        <button onClick={()=>{setEditBc(null);setView("form")}} style={{background:"var(--bg-1e2330)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,padding:"11px 20px",fontWeight:700,cursor:"pointer",fontSize:14}}>
          Nouvelle DDV
        </button>
      </div>

      <div className="pc-compteurs" style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(140px,1fr))",gap:12}}>
        {[
          {label:"Total",      value:stats.total,                   icon:"📋",color:"var(--fg-1a1a1a)"},
          {label:"Brouillons", value:stats.brouillon,               icon:"📝",color:"var(--fg-555555)"},
          {label:"Envoyés",    value:stats.envoye,                  icon:"📤",color:"var(--fg-1e40af)"},
          {label:"Devis reçus",value:stats.devis_recu,              icon:"📩",color:"var(--fg-d97706)"},
          {label:"Commandés",  value:stats.commande,                icon:"✅",color:"var(--fg-059669)"},
          {label:"Total TTC",  value:formatDecimal(stats.montant, 2)+" €", icon:"💶",color:"var(--fg-7c3aed)"},
        ].map((k,i)=>(
          <div key={i} style={{background:"var(--bg-ffffff)",borderRadius:14,padding:"14px 16px",border:"1px solid var(--bd-e0e0d8)"}}>
            <div style={{fontSize:20,marginBottom:6}}>{k.icon}</div>
            <div style={{fontSize:k.label==="Total TTC"?16:22,fontWeight:900,color:k.color,lineHeight:1}}>{k.value}</div>
            <div style={{fontSize:11,color:"var(--fg-6b7280)",marginTop:4}}>{k.label}</div>
          </div>
        ))}
      </div>

      <div style={{background:"var(--bg-ffffff)",borderRadius:14,padding:"14px 18px",border:"1px solid var(--bd-e0e0d8)",display:"flex",gap:10,flexWrap:"wrap"}}>
        <input value={filterSearch} onChange={e=>setFilterSearch(e.target.value)} placeholder="Numéro DDV…" style={{padding:"8px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none",minWidth:140}}/>
        <select value={filterStatut} onChange={e=>setFilterStatut(e.target.value)} style={{padding:"8px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none",background:"var(--bg-ffffff)"}}>
          <option value="tous">Tous les statuts</option>
          {Object.entries(BC_STATUTS).map(([k,v])=><option key={k} value={k}>{v.label}</option>)}
        </select>
        <input value={filterFourn} onChange={e=>setFilterFourn(e.target.value)} placeholder="Fournisseur…" style={{padding:"8px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none",minWidth:160}}/>
        {(filterSearch||filterStatut!=="tous"||filterFourn)&&(
          <button onClick={()=>{setFilterSearch("");setFilterStatut("tous");setFilterFourn("")}} style={{padding:"8px 12px",background:"var(--bg-fee2e2)",color:"var(--fg-dc2626)",border:"none",borderRadius:9,cursor:"pointer",fontSize:12,fontWeight:600}}>Effacer</button>
        )}
      </div>

      {loading ? (
        <div style={{textAlign:"center",padding:40,color:"var(--fg-6b7280)"}}>Chargement…</div>
      ) : filtered.length===0 ? (
        <div style={{background:"var(--bg-ffffff)",borderRadius:14,padding:40,border:"1px solid var(--bd-e0e0d8)",textAlign:"center",color:"var(--fg-6b7280)"}}>
          <div style={{fontSize:40,marginBottom:12}}>🛒</div>
          <div style={{fontWeight:700,fontSize:16,marginBottom:6}}>{bcs.length===0?"Aucune demande de devis":"Aucun résultat"}</div>
          <div style={{fontSize:13}}>{bcs.length===0?"Créez votre première demande de devis":"Modifiez les filtres de recherche"}</div>
        </div>
      ) : (
        <div style={{background:"var(--bg-ffffff)",borderRadius:14,border:"1px solid var(--bd-e0e0d8)",overflow:"hidden"}}>
          <div style={{overflowX:"auto"}}>
            <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
              <thead>
                <tr style={{background:"var(--bg-f9fafb)",borderBottom:"1px solid var(--bd-e0e0d8)"}}>
                  {["Numéro","Fournisseurs","Site","Date","Statut","Total HT","Total TTC","Actions"].map(h=>(
                    <th key={h} style={{padding:"11px 14px",textAlign:["Total HT","Total TTC"].includes(h)?"right":"left",fontWeight:700,color:"var(--fg-374151)",fontSize:11,whiteSpace:"nowrap"}}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((bc,i)=>{
                  const s = BC_STATUTS[bc.statut]||BC_STATUTS.brouillon
                  return (
                    <tr key={bc.id} style={{borderBottom:"1px solid var(--bd-f3f4f6)",background:i%2===0?"var(--bg-ffffff)":"var(--bg-fafafa)"}}>
                      <td style={{padding:"11px 14px",fontWeight:700,color:"var(--fg-1e2330)",fontFamily:"monospace",fontSize:12}}>{bc.numero}</td>
                      <td style={{padding:"11px 14px",fontWeight:600,fontSize:12}}>{bc.fournisseur_nom||"—"}</td>
                      <td style={{padding:"11px 14px",color:"var(--fg-6b7280)",fontSize:12}}>{SITES_LABEL[bc.site]||bc.site}</td>
                      <td style={{padding:"11px 14px",color:"var(--fg-6b7280)",fontSize:12,whiteSpace:"nowrap"}}>{new Date(bc.date_creation||bc.created_at).toLocaleDateString("fr-FR")}</td>
                      <td style={{padding:"11px 14px"}}>
                        <span style={{background:s.bg,color:s.text,padding:"3px 10px",borderRadius:20,fontSize:11,fontWeight:700,whiteSpace:"nowrap"}}>{s.label}</span>
                      </td>
                      <td style={{padding:"11px 14px",fontWeight:700,textAlign:"right",whiteSpace:"nowrap"}}>{formatPrix(prixArticle(bc.total_ht))}</td>
                      <td style={{padding:"11px 14px",fontWeight:700,textAlign:"right",color:"var(--fg-059669)",whiteSpace:"nowrap"}}>{formatPrix(prixArticle(bc.total_ttc))}</td>
                      <td style={{padding:"11px 14px"}}>
                        <div style={{display:"flex",gap:6}}>
                          <button onClick={()=>{setEditBc(bc);setView("form")}} style={{padding:"5px 11px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:7,cursor:"pointer",fontSize:12,fontWeight:600}}>Éditer</button>
                          <button onClick={()=>handleDelete(bc.id)} style={{padding:"5px 11px",background:"var(--bg-fee2e2)",border:"none",borderRadius:7,cursor:"pointer",fontSize:12,color:"var(--fg-dc2626)",fontWeight:600}}>🗑</button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
