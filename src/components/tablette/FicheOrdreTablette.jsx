import { useEffect, useState } from "react"
import { modifsOrdre, rechargerOrdre } from "../../db.js"
import { OR_PRIORITES_CHOIX, OR_STATUTS } from "../../ordreChoix.js"
import { texteEquipeModifiee } from "../../tablette.js"
import TechniciensOrdre from "../TechniciensOrdre.jsx"
import ChronosFiche from "./ChronosFiche.jsx"
import FormOrdre from "./FormOrdre.jsx"
import PiecesFiche from "./PiecesFiche.jsx"

const CLOS = ["termine", "annule"]
const nomPriorite = v => (OR_PRIORITES_CHOIX.find(([id]) => id === v)?.[1] ?? "Normale").toLowerCase()

function Resume({ ordre, envoi, onModifier }) {
  return (
    <section className="tab-resume">
      <p className="tab-machine">{[ordre.machine, ordre.immat].filter(Boolean).join(", ")}</p>
      <p>{[ordre.typePanne, `priorité ${nomPriorite(ordre.priorite)}`].filter(Boolean).join(", ")}</p>
      {ordre.description && <p className="tab-texte">{ordre.description}</p>}
      {ordre.notes && <p className="tab-texte"><b>Notes :</b> {ordre.notes}</p>}
      <button type="button" className="mag-second" disabled={envoi} onClick={onModifier}>Modifier l'ordre</button>
    </section>
  )
}

/** Terminer ou annuler arrête les chronomètres de tout le monde : confirmation demandée. */
function EtatOrdre({ ordre, clos, envoi, onChanger }) {
  const [cloture, setCloture] = useState(null)
  const choisir = id => (CLOS.includes(id) && !clos ? setCloture(id) : onChanger(id))
  return <>
    <div className="tab-statuts" role="group" aria-label="État de l'ordre">
      {Object.entries(OR_STATUTS).map(([id, { label }]) => <button key={id} type="button" className="mag-second" aria-pressed={ordre.statut === id}
        disabled={envoi || ordre.statut === id} onClick={() => choisir(id)}>{label}</button>)}
    </div>
    {cloture && !clos && <div className="tab-avis" role="group" aria-label="Confirmer la clôture">
      <p>Passer l'ordre à « {OR_STATUTS[cloture].label} » arrête tous ses chronomètres, y compris ceux des autres.</p>
      <div className="tab-actions">
        <button type="button" className="mag-fort" disabled={envoi} onClick={() => { setCloture(null); onChanger(cloture) }}>Confirmer</button>
        <button type="button" className="mag-second" disabled={envoi} onClick={() => setCloture(null)}>Annuler</button>
      </div>
    </div>}
  </>
}

export default function FicheOrdreTablette({ s, site, noms, ordre, onRetour }) {
  const [edition, setEdition] = useState(false)
  const [avis, setAvis] = useState(null) // { texte, refus, zone } : affiché à côté de ce qu'on vient de toucher
  const clos = CLOS.includes(ordre.statut)

  const relireApresConflit = async (message, zone) => {
    try {
      const frais = await rechargerOrdre(ordre.id)
      if (!frais) { setAvis({ texte: "Cet ordre a été supprimé sur un autre poste.", refus: true, zone }); return }
      site.poserOrdre(frais)
      setEdition(false)
      setAvis({ texte: `${message} Il a été relu : vérifiez-le, puis refaites votre modification.`, refus: true, zone })
    } catch { setAvis({ texte: `${message} La relecture a échoué : revenez à la liste.`, refus: true, zone }) }
  }

  /** Rend true si la base a accepté, sinon affiche le refus. */
  const modifier = async (apres, libelle, zone) => {
    const modifs = modifsOrdre(ordre, apres)
    if (Object.keys(modifs).length === 0) return true
    setAvis(null)
    const { ok, resultat, erreur } = await s.envoyer({
      fonction: "tablette_modifier_ordre", libelle, parametres: { p_id: ordre.id, p_version_attendue: ordre.version, p_modifs: modifs },
    })
    if (ok) {
      site.poserOrdre(resultat.ordre)
      setAvis({ texte: `${libelle} : enregistré. ${texteEquipeModifiee(resultat.techniciensRetires)}`.trim(), zone })
      return true
    }
    if (erreur?.hint === "CONFLIT_VERSION") await relireApresConflit(erreur.message, zone)
    else if (erreur) setAvis({ texte: erreur.message, refus: true, zone })
    return false
  }

  const changerStatut = statut => modifier(
    { ...ordre, statut, dateCloture: statut === "termine" ? new Date().toISOString() : ordre.dateCloture },
    `${ordre.numero}, état « ${OR_STATUTS[statut].label} »`, "etat")
  const enregistrer = async touches => {
    if (!await modifier({ ...ordre, ...touches }, `Modification de ${ordre.numero}`, "fiche")) return "Modification non enregistrée : voir le message en haut."
    setEdition(false)
    return ""
  }

  useEffect(() => { if (avis?.zone === "fiche") window.scrollTo(0, 0) }, [avis])
  const avisDe = zone => avis?.zone === zone && <p role={avis.refus ? "alert" : "status"} className="tab-avis" data-ton={avis.refus ? "refus" : "ok"}>{avis.texte}</p>

  return (
    <div className="tel tab-fiche">
      <div className="tab-fiche-titre"><button type="button" className="mag-second" onClick={onRetour}>Liste des ordres</button><h2>{ordre.numero}</h2></div>
      {avisDe("fiche")}
      {edition
        ? <FormOrdre ordre={ordre} parc={site.parc} noms={noms} envoi={s.envoi} onEnregistrer={enregistrer} onAnnuler={() => setEdition(false)}/>
        : <Resume ordre={ordre} envoi={s.envoi} onModifier={() => { setAvis(null); setEdition(true) }}/>}
      {clos ? <p className="tab-note">Cet ordre est clos : rouvrez-le pour pointer ou sortir une pièce.</p> : <ChronosFiche s={s} ordre={ordre}/>}
      <EtatOrdre ordre={ordre} clos={clos} envoi={s.envoi} onChanger={changerStatut}/>
      {avisDe("etat")}
      <div className="tab-techniciens"><TechniciensOrdre ordre={ordre} comptes={noms} ordres={[]} role="technicien" listeSeule onUpdate={apres => modifier(apres, `Techniciens de ${ordre.numero}`, "equipe")}/></div>
      {avisDe("equipe")}
      <PiecesFiche s={s} site={site} ordre={ordre} clos={clos} onModifier={(apres, libelle) => modifier(apres, libelle, "pieces")}/>
      {avisDe("pieces")}
    </div>
  )
}
