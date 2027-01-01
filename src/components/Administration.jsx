import { useMemo, useState } from "react"
import { PERIODES, articlesQuiBougent, etiquettes, mesures, siteDe } from "../tendances.js"
import { SITE_LABELS } from "../logoSociete.js"
import { additionnerValeurs, noteValeurStock } from "../valeurStock.js"
import { formatQuantite } from "../quantites.js"
import LogoSite from "./LogoSite.jsx"

const ARTICLES = 5, URGENTS = 5, CONNEXIONS = 6
const JOURS_OR_ANCIEN = 30
const nombre = n => (n == null ? "—" : Math.round(n).toLocaleString("fr-FR"))
const afficher = (m, n = m.total) => (n != null && m.euros ? `${nombre(n)} €` : nombre(n))
const pluriel = (n, mot) => `${nombre(n)} ${mot}${n > 1 ? "s" : ""}`
const enCoursOr = o => !["termine", "annule"].includes(o.statut)

function depuisQuand(date, maintenant) {
  if (!date) return "Jamais connecté"
  const minutes = Math.floor((maintenant - new Date(date)) / 60000)
  if (minutes < 1) return "À l'instant"
  if (minutes < 60) return `Il y a ${minutes} min`
  return minutes < 1440 ? `Il y a ${Math.floor(minutes / 60)} h` : new Date(date).toLocaleDateString("fr-FR")
}

function Tendance({ evolution: { sens, texte } }) {
  const lu = { hausse: "en hausse, ", baisse: "en baisse, " }[sens]
  return <span className={`adm-tend ${sens}`}>{lu && <><i aria-hidden="true"/><span className="mag-lecteur">{lu}</span></>}{texte}</span>
}

function Courbe({ barres }) {
  const haut = Math.max(1, ...barres), x = i => (i / Math.max(1, barres.length - 1)) * 100, y = v => 30 - (v / haut) * 26
  const points = barres.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")
  return <svg className="adm-courbe" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">{barres.length > 1 && <><polygon points={`0,32 ${points} 100,32`}/><polyline points={points}/></>}</svg>
}

function Graphe({ mesure, noms }) {
  const haut = Math.max(1, ...mesure.barres, ...(mesure.comparable ? mesure.barresAvant : []))
  const pasNom = Math.ceil(noms.length / 7)
  return (
    <ul className="adm-graphe" style={{ "--n": noms.length }} aria-label={`${mesure.libelle}, ${noms.length} périodes`}>
      {mesure.barres.map((v, i) => {
        const avant = mesure.comparable ? `, période d'avant ${afficher(mesure, mesure.barresAvant[i])}` : ""
        return <li key={noms[i].long} title={`${noms[i].long} : ${afficher(mesure, v)}${avant}`}>
          <div><i style={{ "--h": v / haut, "--rang": i }}/>{mesure.comparable && <u style={{ "--h": mesure.barresAvant[i] / haut }}/>}{noms.length <= 12 && <em style={{ "--h": v / haut }}>{nombre(v)}</em>}</div>
          <span>{i % pasNom === 0 ? noms[i].court : ""}</span>
        </li>
      })}
    </ul>
  )
}

function Mouvants({ titre, aide, liste, vide, sens }) {
  const haut = Math.max(1, ...liste.flatMap(a => [a.total, a.avant]))
  return (
    <section className="mag-bloc">
      <h2>{titre} <small>{aide}</small></h2>
      {liste.length === 0 && <p className="mag-vide">{vide}</p>}
      <ul className="adm-mouvants">{liste.map(a => <li key={a.cle}>
        <div className="mag-nom"><b>{a.nom}</b><span>{SITE_LABELS[a.site] ?? a.site}</span></div>
        <div className="adm-duel" aria-hidden="true"><i style={{ "--w": a.total / haut }}/>{sens && <i className="avant" style={{ "--w": a.avant / haut }}/>}</div>
        {sens ? <Tendance evolution={{ sens, texte: `${nombre(a.avant)} → ${nombre(a.total)}` }}/> : <strong>{nombre(a.total)}</strong>}
      </li>)}</ul>
    </section>
  )
}

function Sites({ sites, mesuresDe, onSite }) {
  return (
    <section className="mag-bloc">
      <h2>Les 3 sites</h2>
      <div className="adm-sites">{sites.map(s => {
        const [sorties, , , ouverts] = mesuresDe[s.site]
        const part = s.references ? Math.round(s.enStock / s.references * 100) : 0
        return <article key={s.site}>
          <LogoSite siteId={s.site}/>
          <dl>
            <div><dt>Valeur du stock</dt><dd>{s.valeur ? `${nombre(s.valeur.total)} €` : "—"}</dd></div>
            <div><dt>Sorties</dt><dd>{nombre(sorties.total)} <Tendance evolution={sorties.evolution}/></dd></div>
            <div><dt>OR ouverts</dt><dd>{nombre(ouverts.total)} <Tendance evolution={ouverts.evolution}/></dd></div>
          </dl>
          {s.lu ? <div className="adm-part"><div aria-hidden="true"><i style={{ "--w": part / 100 }}/></div><p>{part} % des {pluriel(s.references, "référence")} en stock, <b>{nombre(s.references - s.enStock)} à zéro</b></p></div> : <p className="por-alerte">Stock non lu. Actualisez la page.</p>}
          <button type="button" className="mag-second" disabled={!s.aCommander} onClick={() => onSite(s.site, "a_commander")}>{!s.aCommander ? "Articles à commander non lus" : s.aCommander.length ? `${pluriel(s.aCommander.length, "article")} à commander` : "Rien à commander"}</button>
        </article>
      })}</div>
    </section>
  )
}

function ATraiter({ sites, ordres, prets, maintenant, onPage, onSite }) {
  const urgents = sites.flatMap(s => s.aCommander ?? []).sort((a, b) => a.stock / a.minimum - b.stock / b.minimum)
  const ouverts = ordres?.filter(enCoursOr)
  const anciens = ouverts?.filter(o => maintenant - new Date(o.created_at) > JOURS_OR_ANCIEN * 86400000)
  const dehors = prets?.filter(p => !p.date_retour_effective)
  const retards = dehors?.filter(p => p.date_retour_prevue && new Date(p.date_retour_prevue).setHours(24, 0, 0, 0) <= maintenant)
  return (
    <section className="mag-bloc">
      <h2>À traiter</h2>
      <ul className="adm-taches">
        <li><button type="button" onClick={() => onPage("ordres")}><b>{nombre(anciens?.length)}</b><span>OR ouverts depuis plus de {JOURS_OR_ANCIEN} jours<small>{nombre(ouverts?.length)} en cours au total</small></span></button></li>
        <li><button type="button" disabled={!dehors?.length} onClick={() => onSite(siteDe(retards[0] ?? dehors[0]), "pret")}><b>{nombre(retards?.length)}</b><span>Prêts en retard<small>{nombre(dehors?.length)} en cours au total</small></span></button></li>
      </ul>
      <h3>Articles les plus urgents</h3>
      {urgents.length === 0 && <p className="mag-vide">{sites.every(s => s.aCommander) ? "Aucun article sous son minimum." : "Stock ou seuils non lus sur un site."}</p>}
      {urgents.length > 0 && !sites.every(s => s.aCommander) && <p className="por-alerte">Liste incomplète : un site n'a pas été lu.</p>}
      <ul className="adm-urgents">{urgents.slice(0, URGENTS).map(a => <li key={`${a.site} ${a.id}`}>
        <div className="mag-nom"><b>{a.nom}</b><span>{SITE_LABELS[a.site]}</span></div>
        <p><strong className={a.stock <= 0 ? "vide" : ""}>{formatQuantite(a.stock)}</strong> sur {formatQuantite(a.minimum)}</p>
      </li>)}</ul>
    </section>
  )
}

function Connexions({ utilisateurs, roles, maintenant, onPage }) {
  const recents = [...(utilisateurs ?? [])].sort((a, b) => new Date(b.derniere_connexion || 0) - new Date(a.derniere_connexion || 0)).slice(0, CONNEXIONS)
  return (
    <section className="mag-bloc">
      <h2>Dernières connexions</h2>
      {recents.length === 0 && <p className="mag-vide">Comptes non lus.</p>}
      <ul className="adm-comptes">{recents.map(u => <li key={u.id}>
        <div className="mag-nom"><b>{[u.prenom, u.nom].filter(Boolean).join(" ") || "Sans nom"}</b><span>{roles?.[u.role]?.label ?? u.role}</span></div>
        <time>{depuisQuand(u.derniere_connexion, maintenant)}</time>
      </li>)}</ul>
      <button type="button" className="mag-second mag-tout" onClick={() => onPage("utilisateurs")}>Gérer les comptes</button>
    </section>
  )
}

const premiereDate = dates => dates.filter(Boolean).sort((a, b) => new Date(a) - new Date(b))[0] ?? null

/** Chiffres et tendances d'un site, ou des 3 (site absent). */
function mesurerSite({ mouvements, ordres, premieres }, periode, maintenant, site) {
  const duSite = l => !site || siteDe(l) === site
  const or = ordres?.filter(duSite) ?? null
  return mesures({
    mouvements: mouvements?.filter(duSite) ?? null, ordres: or, periode, maintenant,
    premiers: { mouvements: site ? premieres?.[site] : premiereDate(Object.values(premieres ?? {})), ordres: premiereDate((or ?? []).map(o => o.created_at)) },
  })
}

function Chiffres({ donnees, sites, periode, roles, onPage, onSite }) {
  const [choix, setChoix] = useState("sorties")
  const maintenant = donnees.luLe
  const calculs = useMemo(() => ({
    toutes: mesurerSite(donnees, periode, maintenant),
    mesuresDe: Object.fromEntries(sites.map(s => [s.site, mesurerSite(donnees, periode, maintenant, s.site)])),
    articles: articlesQuiBougent(donnees.mouvements ?? [], periode, maintenant, ARTICLES),
    noms: etiquettes(periode, maintenant),
  }), [donnees, sites, periode, maintenant])
  const { toutes, mesuresDe, articles, noms } = calculs
  const choisie = toutes.find(m => m.id === choix), recul = toutes[0].comparable
  const vide = donnees.mouvements ? "Aucun article sur cette période." : "Mouvements non lus. Actualisez la page."
  return (
    <div className="adm-corps">
      <section className="mag-bloc adm-evolution">
        <div className="adm-mesures" role="group" aria-label="Chiffre à afficher">{toutes.map(m => (
          <button key={m.id} type="button" aria-pressed={m.id === choix} onClick={() => setChoix(m.id)}>
            <span>{m.libelle}</span><b>{afficher(m)}</b><Tendance evolution={m.evolution}/><Courbe barres={m.barres}/>
          </button>))}
        </div>
        <h2>{choisie.libelle} <small>{choisie.comparable ? `${afficher(choisie)}, contre ${afficher(choisie, choisie.avant)} sur les ${periode.libelle} d'avant (trait ambre)` : choisie.total == null ? "" : choisie.sansDate ? "" : "pas encore assez d'historique pour comparer"}</small></h2>
        {choisie.total == null ? !choisie.sansDate && <p className="por-alerte">Chiffres non lus. Actualisez la page.</p> : <Graphe key={`${choix} ${periode.jours}`} mesure={choisie} noms={noms}/>}
        {choisie.sansDate > 0 && <p className="mag-vide">{pluriel(choisie.sansDate, "OR terminé")} sans date de clôture : on ne sait pas dans quelle période les compter.</p>}
        {choisie.sansPrix > 0 && <p className="mag-vide">Hors {pluriel(choisie.sansPrix, "sortie")} sans prix : la vraie valeur est plus haute.</p>}
      </section>
      <div className="adm-duo">
        {recul ? <>
          <Mouvants sens="hausse" titre="Sort de plus en plus" aide="nombre de sorties, avant → maintenant" liste={articles.hausses} vide={vide}/>
          <Mouvants sens="baisse" titre="Sort de moins en moins" aide="nombre de sorties, avant → maintenant" liste={articles.baisses} vide={vide}/>
        </> : <Mouvants titre="Articles les plus sortis" aide="nombre de sorties" liste={articles.plusSortis} vide={vide}/>}
      </div>
      <Sites sites={sites} mesuresDe={mesuresDe} onSite={onSite}/>
      <div className="adm-duo large">
        <ATraiter sites={sites} ordres={donnees.ordres} prets={donnees.prets} maintenant={maintenant} onPage={onPage} onSite={onSite}/>
        <Connexions utilisateurs={donnees.utilisateurs} roles={roles} maintenant={maintenant} onPage={onPage}/>
      </div>
    </div>
  )
}

/** Page Administration. donnees : lignes lues par AdminDashboard.jsx, null avant la première lecture. */
export default function Administration({ donnees, sites, enCours, roles, onActualiser, onPage, onSite }) {
  const [jours, setJours] = useState(PERIODES[1].jours)
  const valeur = sites && additionnerValeurs(sites.map(s => s.valeur))
  return (
    <div className="mag-accueil adm" aria-busy={enCours}>
      <header className="mag-hero">
        <div>
          <h1>Administration</h1>
          <p role="status">{enCours ? "Lecture des 3 sites…" : donnees && `Actualisé à ${donnees.luLe.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`}</p>
          <div className="adm-actions">
            <div className="adm-periodes" role="group" aria-label="Période">{PERIODES.map(p => <button key={p.jours} type="button" aria-pressed={p.jours === jours} onClick={() => setJours(p.jours)}>{p.libelle}</button>)}</div>
            <button type="button" className="tdb-admin" disabled={enCours} onClick={onActualiser}>Actualiser</button>
            <button type="button" className="tdb-admin" onClick={() => onPage("statistiques")}>Statistiques</button>
          </div>
        </div>
        {sites && <div className="adm-valeur">
          <p>Valeur du stock, 3 sites</p>
          <b>{valeur ? `${nombre(valeur.total)} €` : "—"}</b>
          <small>{valeur ? noteValeurStock(valeur) : "un site n'a pas été lu"}</small>
        </div>}
      </header>
      {donnees ? <Chiffres donnees={donnees} sites={sites} periode={PERIODES.find(p => p.jours === jours)} roles={roles} onPage={onPage} onSite={onSite}/>
        : <div className="adm-corps"><div className="mag-bloc adm-attente"/><div className="mag-bloc adm-attente"/></div>}
    </div>
  )
}
