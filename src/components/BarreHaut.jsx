import { useEffect, useId, useRef, useState } from "react"
import { identiteSite } from "../logoSociete.js"
import { ACCUEIL } from "../navigation.js"

// Boutons plutôt qu'une liste <select> : une douchette qui écrit dans un <select> changerait de site toute seule.
function Menu({ libelle, titre, children }) {
  const [ouvert, setOuvert] = useState(false)
  const zone = useRef(null)
  const bouton = useRef(null)
  const id = useId()
  useEffect(() => {
    if (!ouvert) return undefined
    const dehors = e => { if (!zone.current.contains(e.target)) setOuvert(false) }
    document.addEventListener("pointerdown", dehors)
    return () => document.removeEventListener("pointerdown", dehors)
  }, [ouvert])
  const fermer = () => { setOuvert(false); bouton.current?.focus() }
  return (
    <div className="bh-menu" ref={zone} onKeyDown={e => { if (e.key === "Escape" && ouvert) fermer() }}
      onBlur={e => { if (e.relatedTarget && !zone.current.contains(e.relatedTarget)) setOuvert(false) }}>
      <button ref={bouton} type="button" className="bh-menu-bouton" aria-expanded={ouvert} aria-controls={id} title={titre} onClick={() => setOuvert(o => !o)}>
        {libelle}<span aria-hidden="true" className="bh-fleche"/>
      </button>
      {ouvert && <div className="bh-panneau" id={id} onClick={e => { if (e.target.closest("button")) fermer() }}>{children}</div>}
    </div>
  )
}

function Pastille({ nombre, alerte }) {
  return nombre > 0 ? <span className={alerte ? "bh-pastille alerte" : "bh-pastille"}>{nombre}</span> : null
}

/**
 * Navigation de l'ordinateur : les groupes, puis les pages du groupe choisi. Choisir un groupe ne quitte pas la
 * page ouverte : une saisie en cours n'est pas perdue.
 * pastilles : { idPage: { nombre, alerte } } ; sites : [{ id, label }], vide si le compte n'a pas le choix.
 */
export default function BarreHaut({ groupes, page, onPage, pastilles, siteId, sites, onSite, utilisateur, role, onParametres, onMotDePasse, onDeconnexion }) {
  const groupeDeLaPage = groupes.find(g => g.pages.some(p => p.id === page))?.id ?? groupes[0].id
  const [choisi, setChoisi] = useState(groupeDeLaPage)
  useEffect(() => { setChoisi(groupeDeLaPage) }, [page, groupeDeLaPage])
  const groupe = groupes.find(g => g.id === choisi) ?? groupes[0]
  const { nom, logoUrl } = identiteSite(siteId)
  const nomComplet = `${utilisateur.prenom || ""} ${utilisateur.nom || ""}`.trim()
  return (
    <header className="bh">
      <div className="bh-ligne">
        <button type="button" className="bh-logo" onClick={() => onPage(ACCUEIL)} aria-label={`${nom}, aller à l'accueil`}>
          {logoUrl ? <img src={logoUrl} alt="" width="46" height="46"/> : <span>{nom}</span>}
        </button>
        <nav className="bh-groupes" aria-label="Groupes de pages">
          {groupes.map(g => (
            <button key={g.id} type="button" className={g.id === groupe.id ? "choisi" : ""} aria-expanded={g.id === groupe.id} aria-controls="bh-pages" onClick={() => { setChoisi(g.id); if (g.direct) onPage(g.pages[0].id) }}>{g.label}</button>
          ))}
        </nav>
        <div className="bh-droite">
          {sites.length > 0
            ? <Menu libelle={nom} titre="Changer de site">
                {sites.map(s => <button key={s.id} type="button" aria-pressed={s.id === siteId} onClick={() => onSite(s.id)}>{s.label}</button>)}
              </Menu>
            : <span className="bh-site">{nom}</span>}
          <Menu libelle={nomComplet || "Mon compte"} titre="Mon compte">
            <p>{role}</p>
            <button type="button" onClick={onParametres}>Paramètres d'affichage</button>
            <button type="button" onClick={onMotDePasse}>Changer mot de passe</button>
            <button type="button" className="quitter" onClick={onDeconnexion}>Déconnexion</button>
          </Menu>
        </div>
      </div>
      <nav className="bh-pages" id="bh-pages" aria-label={`Pages du groupe ${groupe.label}`}>
        {groupe.pages.map(p => (
          <button key={p.id} type="button" aria-current={p.id === page ? "page" : undefined} onClick={() => onPage(p.id)}>
            {p.label}<Pastille {...pastilles[p.id]}/>
          </button>
        ))}
      </nav>
    </header>
  )
}
