import { useEffect, useState } from "react"
import { filtrerOrdres, nomAutreSite, TOUS } from "../../listeOrdres.js"
import { OR_STATUTS } from "../../ordreChoix.js"
import FicheOrdreLecture from "../FicheOrdreLecture.jsx"
import { ordreVerrouille } from "../../techniciensOrdre.js"
import ListeOrdres from "../ListeOrdres.jsx"
import FicheOrdreTablette from "./FicheOrdreTablette.jsx"
import FormOrdre from "./FormOrdre.jsx"

const donneesCreation = f => ({
  machine: f.machine.trim(), immat: f.immat.trim(), type_panne: f.typePanne.trim(), priorite: f.priorite, description: f.description.trim(),
  pieces: [], notes: "", statut: "ouvert", technicien: f.technicien, technicien2: f.technicien2, ...(f.technicien3 && { technicien3: f.technicien3 }),
})

/** Ordres : ceux de tous les sites se lisent, ceux du site se modifient. Liste, fiche, création. ordreId : fiche à ouvrir d'emblée. */
export default function OrdresTablette({ s, site, noms, ordreId }) {
  const [ouvert, setOuvert] = useState(ordreId ?? null)
  const [creation, setCreation] = useState(false)
  const [filtre, setFiltre] = useState(TOUS)
  const [recherche, setRecherche] = useState("")
  const ordre = ouvert != null && site.ordres.find(o => String(o.id) === String(ouvert))

  useEffect(() => { window.scrollTo(0, 0) }, [ouvert, creation])

  const creer = async form => {
    const { ok, resultat, erreur } = await s.envoyer({
      fonction: "tablette_creer_ordre", libelle: `Nouvel ordre pour ${form.machine.trim()}`, parametres: { p_donnees: donneesCreation(form) },
    })
    if (!ok) return erreur?.message ?? ""
    site.poserOrdre(resultat.ordre)
    setCreation(false)
    setOuvert(resultat.ordre.id)
    return ""
  }

  if (creation) return (
    <div className="tel tab-fiche">
      <h2>Nouvel ordre de réparation</h2>
      <FormOrdre technicien={s.personne.nom} parc={site.parc} noms={noms} envoi={s.envoi} onEnregistrer={creer} onAnnuler={() => setCreation(false)}/>
    </div>
  )
  const autre = ordre ? nomAutreSite(ordre, site.siteId) : ""
  const verrouille = ordre && ordreVerrouille(ordre, "lecteur")
  if (ordre && !autre && !verrouille) return <FicheOrdreTablette key={ordre.id} s={s} site={site} noms={noms} ordre={ordre} onRetour={() => setOuvert(null)}/>
  if (!site.pret) return <p role="status" className="tab-note">{site.panne ? "" : "Chargement des ordres…"}</p>
  return <>
    <ListeOrdres ordres={site.ordres} affiches={filtrerOrdres(site.ordres, filtre, recherche)} statuts={OR_STATUTS} filtre={filtre} onFiltre={setFiltre}
      nomAutreSite={o => nomAutreSite(o, site.siteId)} recherche={recherche} onRecherche={setRecherche} chronoOublie={() => false} onOuvrir={o => setOuvert(o.id)} onNouvelOr={() => setCreation(true)}/>
    {(autre || verrouille) && <FicheOrdreLecture key={ordre.id} ordre={ordre} statut={OR_STATUTS[ordre.statut]?.label ?? ordre.statut} nomSite={autre} sansPdf onClose={() => setOuvert(null)}/>}
  </>
}
