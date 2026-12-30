const CHOIX = [["entree", "Entrée"], ["sortie", "Sortie"], ["scan", "Réception par scan"]]

/** En haut d'Entrées / Sorties, sur l'ordinateur du magasin : ce qu'on enregistre. */
export default function ChoixSaisie({ choix, onChoix }) {
  return (
    <div className="rec-mode" role="group" aria-label="Que voulez-vous enregistrer ?">
      {CHOIX.map(([cle, nom]) => <button key={cle} type="button" aria-pressed={choix === cle} onClick={() => onChoix(cle)}>{nom}</button>)}
    </div>
  )
}
