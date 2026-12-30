import { useCallback, useState } from "react"
import { secondesChrono } from "../../chronos.js"
import { chronosDeLOrdre } from "../../tabletteDb.js"
import ChronosOrdre from "../ChronosOrdre.jsx"
import { useLecture, useMaintenant } from "./useLecture.js"

/** Chronomètres d'un OR : on ne lance et n'arrête que le sien. */
export default function ChronosFiche({ s, ordre }) {
  // La version de l'ordre change avec les techniciens et l'état : on relit.
  const lire = useCallback(() => chronosDeLOrdre(s.jeton, ordre.id), [s.jeton, ordre.id, ordre.version]) // eslint-disable-line react-hooks/exhaustive-deps
  const { donnees, panne, relire } = useLecture(lire, s.surErreur)
  const [avis, setAvis] = useState(null)
  const chronos = (donnees ?? []).filter(c => c.statut === "en_cours").map(c => ({ ...c, arretable: c.a_moi }))
  const maintenant = useMaintenant(chronos.length > 0)

  const agir = async (fonction, parametres, verbe) => {
    setAvis(null)
    const { ok, resultat, erreur } = await s.envoyer({ fonction, parametres, libelle: `${verbe} de votre chronomètre sur ${ordre.numero}` })
    if (!ok && !erreur) return
    const fait = resultat?.deja_en_cours ? "Votre chronomètre tournait déjà." : `${verbe} enregistré.`
    setAvis({ texte: ok ? fait : erreur.message, refus: !ok })
    relire()
  }

  return <>
    {avis && <p role={avis.refus ? "alert" : "status"} className="tab-avis" data-ton={avis.refus ? "refus" : "ok"}>{avis.texte}</p>}
    {panne && <p role="alert" className="tab-refus">{panne} <button type="button" className="mag-second" onClick={relire}>Réessayer</button></p>}
    <ChronosOrdre chronos={chronos} secondes={chronos.map(c => secondesChrono(c, maintenant))} chargement={!donnees} panne={panne} envoi={s.envoi} role="technicien" personnes={[]}
      onDemarrer={() => agir("tablette_demarrer_chrono", { p_ordre_id: ordre.id }, "Départ")}
      onArreter={c => agir("tablette_arreter_chrono", { p_chrono_id: c.id }, "Arrêt")}/>
  </>
}
