import { identiteSite } from "../../logoSociete.js"

/** Logo du site sur fond blanc ; le nom du site si le site n'a pas de logo. */
export default function LogoTablette({ siteId, grand = false }) {
  const { nom, logoUrl } = identiteSite(siteId)
  if (!nom) return null
  const cote = grand ? 150 : 64
  return <span className={grand ? "tab-logo tab-logo-grand" : "tab-logo"}>{logoUrl ? <img src={logoUrl} alt={nom} width={cote} height={cote}/> : nom}</span>
}
