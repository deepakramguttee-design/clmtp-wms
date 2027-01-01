import { identiteSite } from "../logoSociete.js"

/** Vrai logo de la société dans un cadre large ; administration.css rogne le blanc autour. Le nom si le site n'a pas de logo. */
export default function LogoSite({ siteId }) {
  const { nom, logoUrl } = identiteSite(siteId)
  return <span className={`adm-logo ${siteId}`}>{logoUrl ? <img src={logoUrl} alt={nom} width="100" height="100"/> : nom}</span>
}
