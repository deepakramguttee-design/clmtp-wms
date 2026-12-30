import { useCallback, useEffect, useRef, useState } from "react"
import { delaiProlongation, envoyerSaisie, secondesRestantes } from "../../tablette.js"
import { ecrire, prolongerSession } from "../../tabletteDb.js"

/**
 * Session d'une personne : durée, activité, écritures. onFin(motif, jeton) est appelé une seule fois.
 * envoyer(demande) et reverifier() rendent { ok, resultat } ou { ok: false, erreur, enDoute } ; erreur null si rien n'est parti.
 */
export function useSession({ session, saisies, onFin }) {
  const { jeton, personne, ouverteLe } = session
  const [envoi, setEnvoi] = useState(false)
  const [doute, setDoute] = useState(() => saisies.aVerifier(personne.id))
  const [reste, setReste] = useState(() => secondesRestantes(session, ouverteLe, Date.now()))
  const vivante = useRef(true)
  const verrou = useRef(false)
  const derniereAction = useRef(ouverteLe)
  const derniereProlongation = useRef(ouverteLe)
  const minuteur = useRef(null)

  const terminer = useCallback(motif => {
    if (!vivante.current) return
    vivante.current = false
    onFin(saisies.aVerifier(personne.id) ? "doute" : motif, jeton)
  }, [onFin, saisies, personne.id, jeton])

  /** À donner à chaque erreur de lecture : vrai si la session était finie. */
  const surErreur = useCallback((e, motif = "expiree") => {
    if (e?.hint !== "SESSION_INVALIDE") return false
    terminer(motif)
    return true
  }, [terminer])

  const signalerAction = useCallback(() => {
    derniereAction.current = Date.now()
    if (minuteur.current) return
    minuteur.current = setTimeout(() => {
      minuteur.current = null
      derniereProlongation.current = Date.now()
      if (vivante.current) prolongerSession(jeton).catch(e => surErreur(e)) // réseau absent : la prochaine écriture le dira
    }, delaiProlongation(derniereProlongation.current, Date.now()))
  }, [jeton, surErreur])

  useEffect(() => {
    vivante.current = true
    const id = setInterval(() => {
      const secondes = secondesRestantes({ ouverteLe }, derniereAction.current, Date.now())
      setReste(secondes)
      if (secondes === 0) terminer("inactivite") // un envoi en cours reste « à vérifier » pour la même personne
    }, 1000)
    window.addEventListener("pointerdown", signalerAction, true)
    window.addEventListener("keydown", signalerAction, true)
    return () => {
      vivante.current = false
      clearInterval(id); clearTimeout(minuteur.current); minuteur.current = null
      window.removeEventListener("pointerdown", signalerAction, true)
      window.removeEventListener("keydown", signalerAction, true)
    }
  }, [ouverteLe, signalerAction, terminer])

  const lancer = async preparer => {
    if (verrou.current || !vivante.current) return { ok: false, erreur: null }
    const entree = preparer()
    if (!entree) return { ok: false, erreur: null }
    verrou.current = true
    setEnvoi(true)
    try {
      const resultat = await envoyerSaisie(saisies, entree, jeton, ecrire)
      setDoute(null)
      return { ok: true, resultat }
    } catch (erreur) {
      const enDoute = saisies.aVerifier(personne.id)
      if (!surErreur(erreur, "refusee")) setDoute(enDoute)
      return { ok: false, erreur, enDoute: Boolean(enDoute) }
    } finally {
      verrou.current = false
      setEnvoi(false)
    }
  }

  return {
    personne, jeton, envoi, doute, reste, surErreur, signalerAction,
    terminer: () => terminer("terminee"),
    envoyer: demande => lancer(() => saisies.commencer(personne.id, demande)),
    reverifier: () => lancer(() => saisies.reprendre(personne.id)),
    abandonner: () => { saisies.abandonner(personne.id); setDoute(null) },
  }
}
