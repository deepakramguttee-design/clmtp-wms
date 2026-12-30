import { useCallback, useState } from "react"
import { dureeAffichee, secondesChrono } from "../../chronos.js"
import { mesChronos } from "../../tabletteDb.js"
import { useLecture, useMaintenant } from "./useLecture.js"

const nomOrdre = c => [c.numero, c.machine].filter(Boolean).join(", ")

/** Chronomètres en marche de la personne connectée, tous ordres confondus. */
export default function MesChronos({ s, onOrdre, onLancer }) {
  const lire = useCallback(() => mesChronos(s.jeton), [s.jeton])
  const { donnees: chronos, panne, relire } = useLecture(lire, s.surErreur)
  const [avis, setAvis] = useState(null)
  const maintenant = useMaintenant(Boolean(chronos?.length))

  const arreter = async c => {
    setAvis(null)
    const { ok, resultat, erreur } = await s.envoyer({ fonction: "tablette_arreter_chrono", parametres: { p_chrono_id: c.id }, libelle: `Arrêt de votre chronomètre sur ${nomOrdre(c)}` })
    if (!ok && !erreur) return
    setAvis(ok ? { texte: `Chronomètre arrêté : ${(Number(resultat.chrono.duree_heures) || 0).toFixed(2).replace(".", ",")} h sur ${nomOrdre(c)}.` } : { texte: erreur.message, refus: true })
    relire()
  }

  return (
    <section className="chr" aria-label="Mes chronomètres">
      <h2>Mes chronomètres en marche</h2>
      {panne && <p role="alert" className="tab-refus">{panne} <button type="button" className="mag-second" onClick={relire}>Réessayer</button></p>}
      {avis && <p role={avis.refus ? "alert" : "status"} className={avis.refus ? "tab-refus" : "chr-ok"}>{avis.texte}</p>}
      {!chronos && !panne && <p className="chr-vide">Chargement…</p>}
      {chronos?.length === 0 && <p className="chr-vide">Aucun chronomètre en marche.</p>}
      <ul>
        {(chronos ?? []).map(c => (
          <li key={c.id} className="chr-moi">
            <div><b>{c.numero}</b><small>{[c.machine, c.immat].filter(Boolean).join(", ")}</small></div>
            <span className="chr-duree">{dureeAffichee(secondesChrono(c, maintenant))}</span>
            <button type="button" className="mag-second" onClick={() => onOrdre(c.ordre_id)}>Voir l'ordre</button>
            <button type="button" className="mag-fort" disabled={s.envoi} onClick={() => arreter(c)} aria-label={`Arrêter le chronomètre de ${c.numero}`}>Arrêter</button>
            {c.oublie && <p className="chr-oubli">En marche depuis longtemps : oubli probable.</p>}
          </li>
        ))}
      </ul>
      <button type="button" className="mag-second" onClick={onLancer}>Choisir un ordre pour lancer un chronomètre</button>
    </section>
  )
}
