/** OR ouverts par mois. onMois : un clic choisit le mois, un second le retire. Sans onMois, le graphe se lit seulement. */
export default function GrapheMois({ mois, choisi = "", onMois }) {
  const haut = Math.max(1, ...mois.map(m => m.nombre))
  return (
    <ul className="gm" aria-label="Ordres de réparation ouverts par mois">
      {mois.map((m, i) => {
        const barre = <><em>{m.nombre}</em><i style={{ "--h": m.nombre / haut, "--rang": i }}/><span>{m.court}</span></>
        return <li key={m.cle}>{onMois
          ? <button type="button" aria-pressed={choisi === m.cle} aria-label={`${m.long} : ${m.nombre} OR`} onClick={() => onMois(choisi === m.cle ? "" : m.cle)}>{barre}</button>
          : <div title={`${m.long} : ${m.nombre} OR`}>{barre}</div>}</li>
      })}
    </ul>
  )
}
