import { useState } from "react"
import { controlerBl } from "../doublonsBl.js"
import { NUM_BL_MAX } from "../numeroBl.js"
import { formatQuantite } from "../quantites.js"

const dateHeure = iso => {
  const d = new Date(iso)
  return `${d.toLocaleDateString("fr-FR")} à ${d.toLocaleTimeString("fr-FR", { hour:"2-digit", minute:"2-digit" })}`
}

export function ChampNumBl({ valeur, onChange }) {
  const champ = <input value={valeur} onChange={e=>onChange(e.target.value)} maxLength={NUM_BL_MAX} aria-label="N° de BL"
    placeholder="N° du bon de livraison…"
    style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box",fontFamily:"monospace"}}/>
  return (
    <div style={{marginBottom:12}}>
      <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>
        N° de BL <span style={{fontSize:10,color:"var(--fg-8a9ab8)",fontWeight:400}}>(Bon de livraison du fournisseur)</span>
      </label>
      {champ}
    </div>
  )
}

function Doublon({ d }) {
  return (
    <li style={{padding:"9px 12px",background:"var(--bg-f9fafb)",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:16,color:"var(--fg-1a1a1a)"}}>
      <div style={{fontWeight:700}}>{d.article_name || d.article_id} <span style={{fontSize:15,fontWeight:400,color:"var(--fg-6b7280)"}}>{d.article_id}</span></div>
      <div style={{marginTop:3}}>
        {dateHeure(d.created_at)} · <strong style={{color:"var(--fg-059669)"}}>+{formatQuantite(d.quantite)}</strong> · {d.auteur || "auteur non enregistré"}
      </div>
      {d.fournisseur_inconnu && (
        <div style={{marginTop:3,fontSize:15,color:"var(--fg-92400e)"}}>Fournisseur inconnu d'un côté : à vérifier sur le BL papier.</div>
      )}
    </li>
  )
}

export function FenetreControleBl({ question, onReponse }) {
  const { numBl, total, doublons, panne } = question
  const autres = total - doublons.length
  return (
    <div role="alertdialog" aria-modal="true" aria-labelledby="controle-bl-titre"
      onKeyDown={e=>{ if (e.key === "Escape") onReponse(false) }}
      style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1100}}>
      <div style={{background:"var(--bg-ffffff)",borderRadius:20,padding:28,width:"min(96vw,540px)",maxHeight:"90vh",overflowY:"auto",boxSizing:"border-box",boxShadow:"0 20px 60px rgba(0,0,0,0.2)"}}>
        <h2 id="controle-bl-titre" style={{fontSize:20,fontWeight:800,color:"var(--fg-1a1a1a)",margin:"0 0 10px"}}>
          {panne ? "⚠️ BL non vérifié" : "⚠️ BL déjà saisi"}
        </h2>
        <p style={{fontSize:16,color:"var(--fg-555555)",margin:"0 0 14px",lineHeight:1.5,overflowWrap:"anywhere"}}>
          {panne
            ? <>{panne} Le BL <strong>{numBl}</strong> a peut-être déjà été enregistré : contrôlez l'historique, ou annulez et réessayez.</>
            : <>Le BL <strong>{numBl}</strong> est déjà enregistré pour {doublons.length > 1 ? "ces entrées" : "cette entrée"}. S'il s'agit d'un autre lot du même BL, enregistrez quand même.</>}
        </p>
        {doublons.length > 0 && (
          <ul style={{listStyle:"none",margin:"0 0 14px",padding:0,display:"flex",flexDirection:"column",gap:8}}>
            {doublons.map(d => <Doublon key={d.id} d={d}/>)}
          </ul>
        )}
        {autres > 0 && <p style={{fontSize:15,color:"var(--fg-6b7280)",margin:"0 0 14px"}}>{`et ${autres} autre${autres > 1 ? "s" : ""}, plus ancienne${autres > 1 ? "s" : ""}.`}</p>}
        <div style={{display:"flex",gap:10}}>
          <button autoFocus onClick={()=>onReponse(false)} style={{flex:1,padding:"14px",background:"var(--bg-f3f4f6)",color:"var(--fg-1a1a1a)",border:"none",borderRadius:10,fontWeight:600,fontSize:16,cursor:"pointer"}}>Annuler</button>
          <button onClick={()=>onReponse(true)} style={{flex:2,padding:"14px",background:"var(--bg-dc2626)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,fontWeight:800,cursor:"pointer",fontSize:16}}>Enregistrer quand même</button>
        </div>
      </div>
    </div>
  )
}

// controler(siteId, numBl, articles) : promesse, true si l'entree peut etre enregistree.
// fenetre : a placer dans la page ; elle s'affiche quand l'utilisateur doit decider.
export function useControleBl() {
  const [attente, setAttente] = useState(null) // { question, repondre }
  const demander = question => new Promise(resolve => {
    setAttente({ question, repondre: choix => { setAttente(null); resolve(choix) } })
  })
  return {
    controler: (siteId, numBl, articles) => controlerBl(siteId, numBl, articles, demander),
    fenetre: attente && <FenetreControleBl question={attente.question} onReponse={attente.repondre}/>,
  }
}
