import { useState } from "react";
import { SITES_EXTERNES, copierNumero } from "../liensExternes.js";

// Vrai lien (clic molette et clavier compris) : le navigateur ne le bloque pas comme un pop-up.
export default function LienExterne({ site, numero }) {
  const [message, setMessage] = useState("");
  const { nom, url } = SITES_EXTERNES[site];
  const surClic = async () => {
    const copie = await copierNumero(numero);
    setMessage(copie ? `${numero} copié : collez-le dans la recherche` : `Recherchez ${numero || "l'article"} sur ${nom}`);
  };
  return (
    <span style={{display:"inline-flex",flexDirection:"column",gap:2}}>
      <a href={url} target="_blank" rel="noopener noreferrer" onClick={surClic}
        aria-label={`Ouvrir ${nom} pour ${numero || "cet article"} (nouvel onglet)`}
        style={{padding:"5px 10px",background:"var(--bg-dbeafe)",color:"var(--fg-1e40af)",borderRadius:7,fontSize:12,fontWeight:600,textDecoration:"none",whiteSpace:"nowrap"}}>
        {nom} ↗
      </a>
      <span role="status" style={{fontSize:10,color:"var(--fg-555555)"}}>{message}</span>
    </span>
  );
}
