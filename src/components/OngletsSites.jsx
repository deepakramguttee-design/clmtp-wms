/** Onglets de la page des OR. onglets : ongletsSites(ordres) ; choisi : id de l'onglet affiché. */
export default function OngletsSites({ onglets, choisi, onChoisir }) {
  return (
    <div className="por-sites" role="group" aria-label="Choisir le site">
      {onglets.map(o => <button key={o.id} type="button" aria-pressed={o.id === choisi} onClick={() => onChoisir(o.id)}>{o.label} <b>{o.nombre.toLocaleString("fr-FR")}</b></button>)}
    </div>
  )
}
