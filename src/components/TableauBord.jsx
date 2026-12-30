import { useMemo } from "react"
import { formatQuantite } from "../quantites.js"
import { ordresParMois } from "../statsOrdres.js"
import GrapheMois from "./GrapheMois.jsx"

const PART_MINIMUM = 66 // le trait du minimum est aux deux tiers de la jauge

/**
 * Tableau de bord. stock : { total, ok, faible, rupture } ; valeur : euros ou null ; alertes : [{ id, nom, detail, stock, minimum }].
 * derniers : [{ id, numero, machine, site, statut, etat }] ; flux : [{ libelle, nombre }]. Les actions valent null sans le droit.
 */
export default function TableauBord({ stock, valeurCachee, valeur, noteValeur, alertes, ordres, enCours, derniers, flux, onAdmin, onStock, onCritique, onOrdres }) {
  const mois = useMemo(() => ordresParMois(ordres), [ordres])
  const autres = Math.max(0, stock.total - stock.ok - stock.faible - stock.rupture)
  const parts = [["ok", "En stock", stock.ok, onStock], ["faible", "Sous le minimum", stock.faible, onCritique], ["autres", "Sans alerte", autres, onStock], ["rupture", "À zéro", stock.rupture, onCritique]].filter(p => p[2] > 0)
  return (
    <div className="mag-accueil tdb">
      <header className="mag-hero">
        <div>
          <h1>Tableau de bord</h1>
          <p>{new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p>
          {onAdmin && <button type="button" className="tdb-admin" onClick={onAdmin}>Administration</button>}
        </div>
        <div className="tdb-stock">
          <p>{!valeurCachee && <><b>{valeur == null ? "Valeur non calculée" : `${Math.round(valeur).toLocaleString("fr-FR")} €`}</b> de stock, </>}{stock.total.toLocaleString("fr-FR")} références</p>
          <div className="tdb-bande" aria-hidden="true">{parts.map(([id, , n]) => <i key={id} className={id} style={{ "--n": n }}/>)}</div>
          <ul>{parts.map(([id, libelle, n, action]) => <li key={id}><button type="button" className={id} onClick={action}>{libelle} <b>{n.toLocaleString("fr-FR")}</b></button></li>)}</ul>
          {noteValeur && !valeurCachee && <small>{noteValeur}</small>}
        </div>
      </header>
      <div className="mag-corps">
        <div className="mag-colonne">
          <section className="mag-bloc">
            <h2>Ordres de réparation <small>{ordres.length.toLocaleString("fr-FR")} OR des 3 sites, dont {enCours} en cours</small></h2>
            <GrapheMois mois={mois}/>
          </section>
          <section className="mag-bloc">
            <h2>Derniers OR</h2>
            {derniers.length === 0 && <p className="mag-vide">Aucun ordre de réparation.</p>}
            <ul>{derniers.map(o => <li key={o.id} className="tdb-or"><b>{o.numero}</b><span>{[o.machine, o.site].filter(Boolean).join(", ")}</span><span className={`por-statut ${o.statut}`}>{o.etat}</span></li>)}</ul>
            {onOrdres && <button type="button" className="mag-second mag-tout" onClick={onOrdres}>Voir tous les OR</button>}
          </section>
        </div>
        <div className="mag-colonne">
          <section className="mag-bloc sans-bouton">
            <h2>Sous le minimum <small>le trait marque le minimum</small></h2>
            {alertes.length === 0 && <p className="mag-vide">Aucun article sous son minimum.</p>}
            <ul>{alertes.map((a, i) => <li key={`${a.id} ${i}`} className="mag-article bas">
              <div className="mag-nom"><b>{a.nom}</b><span>{a.detail}</span></div>
              <div className="mag-jauge" style={{ "--w": `${Math.min(100, (a.stock / a.minimum) * PART_MINIMUM)}%`, "--rang": i }}><i/></div>
              <strong className="mag-qte" title={`Minimum ${formatQuantite(a.minimum)}`}>{formatQuantite(a.stock)}</strong>
            </li>)}</ul>
            {stock.faible > alertes.length && <button type="button" className="mag-second mag-tout" onClick={onCritique}>Voir les {stock.faible} articles</button>}
          </section>
          <section className="mag-bloc">
            <h2>Mouvements</h2>
            <dl className="tdb-flux">{flux.map(f => <div key={f.libelle}><dt>{f.libelle}</dt><dd>{f.nombre.toLocaleString("fr-FR")}</dd></div>)}</dl>
          </section>
        </div>
      </div>
    </div>
  )
}
