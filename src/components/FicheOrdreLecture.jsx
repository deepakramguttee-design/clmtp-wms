import { useEffect, useState } from "react"
import { supabase } from "../supabase.js"
import { chargerJsPdf } from "../exportPdf.js"
import { pdfFiche } from "../exportFicheOrdre.js"
import { formatDecimal } from "../montants.js"
import { texteEquipe } from "../techniciensOrdre.js"

const jour = d => (d ? new Date(d).toLocaleDateString("fr-FR") : "—")

/** Fiche d'un OR d'un autre site, ou verrouillé (sans nomSite) : lecture et export seulement, aucune écriture possible. */
export default function FicheOrdreLecture({ ordre, statut, nomSite, sansPdf = false, onClose }) {
  const [temps, setTemps] = useState(null)
  const [erreur, setErreur] = useState("")
  useEffect(() => {
    let annule = false
    supabase.from("or_temps_passe").select("*").eq("or_id", String(ordre.id)).order("date").order("id").then(({ data, error }) => {
      if (annule) return
      if (error) setErreur("Les heures n'ont pas pu être chargées. Fermez la fiche et rouvrez-la.")
      else setTemps(data ?? [])
    })
    return () => { annule = true }
  }, [ordre.id])
  const exporter = async () => {
    try { (await pdfFiche(await chargerJsPdf(), { ordre, temps: temps ?? [], tarifs: {}, siteId: ordre.site_id })).save(`${ordre.numero}.pdf`) }
    catch (e) { console.error("[OR lecture] PDF :", e); setErreur("Le PDF n'a pas pu être créé.") }
  }
  const compteur = ordre.type_compteur === "h" ? ordre.heures_moteur != null && `${ordre.heures_moteur} h` : ordre.kilometrage != null && `${ordre.kilometrage.toLocaleString("fr-FR")} km`
  const total = (temps ?? []).reduce((n, t) => n + (Number(t.duree_heures) || 0), 0)
  const infos = [["Site", nomSite || null], ["État", statut], ["Ouvert le", jour(ordre.dateOuverture)], ["Immatriculation", ordre.immat], ["Panne", ordre.typePanne], ["Techniciens", texteEquipe(ordre)], ["Compteur", compteur]].filter(([, v]) => v)
  return (
    <div className="orl-fond" role="dialog" aria-modal="true" aria-labelledby="orl-titre" onKeyDown={e => { if (e.key === "Escape") onClose() }}>
      <article className="orl-fiche">
        <header>
          <div><h2 id="orl-titre">{ordre.numero}</h2><p>{ordre.machine}</p></div>
          <div className="orl-actions">
            {!sansPdf && <button type="button" className="mag-second" disabled={!temps} onClick={exporter}>PDF</button>}
            <button type="button" className="mag-second" autoFocus onClick={onClose}>Fermer</button>
          </div>
        </header>
        <p className="orl-avis">{nomSite ? `Cet OR appartient à ${nomSite}. Il se consulte ici, mais se modifie seulement depuis ce site.`
          : "Cet OR est terminé depuis plus de 24 heures : il ne se modifie plus. Pour une correction, demandez à un responsable ou à un administrateur."}</p>
        {erreur && <p role="alert" className="orl-erreur">{erreur}</p>}
        <dl>{infos.map(([l, v]) => <div key={l}><dt>{l}</dt><dd>{v}</dd></div>)}</dl>
        {ordre.description && <section><h3>Travaux</h3><p className="orl-texte">{ordre.description}</p></section>}
        {ordre.pieces.length > 0 && <section><h3>Pièces</h3><ul>{ordre.pieces.map((p, i) => <li key={i}>{p.qte ?? p.quantite} × {p.name || p.id}</li>)}</ul></section>}
        {ordre.notes && <section><h3>Notes</h3><p className="orl-texte">{ordre.notes}</p></section>}
        <section><h3>Heures{temps ? ` : ${formatDecimal(total, 2)} h` : ""}</h3>
          {!temps && !erreur && <p>Chargement…</p>}
          {temps && <ul>{temps.map(t => <li key={t.id}>{[`${formatDecimal(Number(t.duree_heures) || 0, 2)} h`, t.technicien, t.type, t.description].filter(Boolean).join(" · ")}</li>)}</ul>}
        </section>
      </article>
    </div>
  )
}
