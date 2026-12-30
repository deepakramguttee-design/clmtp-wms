import { formatQuantite } from "../quantites.js"
import { bilanFichier, nomConfirme, resumerApercu, signalerRisques } from "../remplacerStock.js"
import { texteDoublons, texteErreurs } from "../importCatalogue.js"
import { SANS_PRIX, prixLot } from "../valeurStock.js"
import { Avis, Bouton } from "./ReceptionScanVues.jsx"

const LIMITE_LISTE = 50
const euros = v => prixLot(v) === null ? SANS_PRIX : `${Number(v).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`
const entier = v => Number(v || 0).toLocaleString("fr-FR")
export const dateHeure = v => new Date(v).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })

/** Titre d'étape : reçoit le curseur quand l'étape change, pour le clavier et les lecteurs d'écran. */
export const Titre = ({ children, note }) => (
  <h2 tabIndex={-1} ref={e => { if (e && !e.dataset.vu) { e.dataset.vu = "1"; e.focus({ preventScroll: true }); e.closest(".rst")?.scrollIntoView({ block: "start" }) } }}>
    {children}{note && <small>{note}</small>}
  </h2>
)

function ListeErreurs({ titre, lignes }) {
  if (!lignes.length) return null
  return (
    <Avis ton="erreur" titre={`${titre} (${lignes.length})`}>
      <ul className="rst-erreurs">{lignes.slice(0, LIMITE_LISTE).map((l, i) => <li key={i}>{l}</li>)}</ul>
      {lignes.length > LIMITE_LISTE && <p>… et {lignes.length - LIMITE_LISTE} de plus.</p>}
    </Avis>
  )
}

/** Aucun onglet « Stock » : l'utilisateur dit lequel contient le stock, l'application ne devine pas. */
function ChoixOnglet({ analyse, onOnglet }) {
  return (
    <Avis ton="attention" titre="Quel onglet contient le stock ?">
      <p>« {analyse.fichier} » n'a pas d'onglet nommé « Stock ». Choisissez l'onglet à lire :</p>
      <div className="rec-pied">{analyse.choix.map(nom => <Bouton key={nom} onClick={() => onOnglet(nom)}>{nom}</Bouton>)}</div>
    </Avis>
  )
}

/** Choix du fichier, et ses erreurs. Rien n'est envoyé tant qu'il y en a une. */
export function ChoixFichier({ analyse, erreur, lecture, onFichier, onOnglet, onModele, children }) {
  return (
    <section className="mag-bloc rst-pile">
      <Titre>Choisir le fichier</Titre>
      {children}
      <p>Le fichier doit contenir <b>tout</b> le stock du site : un article absent du fichier sera retiré.</p>
      <p className="mag-vide">Colonnes obligatoires : SKU, Nom, Stock. Facultatives : Fournisseur, Catégorie, Stock minimum, Emplacement, Prix HT, Unité.</p>
      <p className="mag-vide">Onglet « Lots » (un arrivage par ligne) : Référence, Date, N° BL, Fournisseur, Quantité, Prix HT, Type de lot. Sans lui, les prix par arrivage ne sont pas repris.</p>
      {erreur && <Avis ton="erreur">{erreur}</Avis>}
      {analyse?.onglet === null && <ChoixOnglet analyse={analyse} onOnglet={onOnglet}/>}
      {analyse && analyse.onglet !== null && !analyse.valide && <>
        <Avis ton="erreur" titre="Fichier refusé, rien n'a été envoyé">
          « {analyse.fichier} », onglet « {analyse.onglet} »{analyse.ongletLots ? ` et onglet « ${analyse.ongletLots} »` : ""}. Corrigez ces lignes dans Excel, puis choisissez le fichier à nouveau.
        </Avis>
        <ListeErreurs titre="Erreurs" lignes={texteErreurs(analyse)}/>
        <ListeErreurs titre="Codes en double" lignes={texteDoublons(analyse)}/>
      </>}
      <div className="rec-pied">
        <label className="mag-fort rst-fichier">
          {lecture ? "Lecture du fichier…" : analyse ? "Choisir un autre fichier" : "Choisir le fichier Excel"}
          <input type="file" accept=".xlsx,.xls,.csv" disabled={lecture} onChange={e => { const f = e.target.files[0]; e.target.value = ""; if (f) onFichier(f) }}/>
        </label>
        <Bouton onClick={onModele}>Télécharger le modèle</Bouton>
      </div>
    </section>
  )
}

function Chiffres({ bilan, libelles }) {
  return (
    <dl className="rst-chiffres">
      {libelles.map(([cle, libelle, ton]) => (
        <div key={cle} data-ton={bilan[cle] > 0 ? ton : undefined}><dt>{libelle}</dt><dd>{entier(bilan[cle])}</dd></div>
      ))}
    </dl>
  )
}

const TotalStock = ({ bilan }) => (
  <p className="rst-total">Stock total : <b>{formatQuantite(bilan.stock_total_avant)}</b> avant, <b>{formatQuantite(bilan.stock_total_apres)}</b> après.</p>
)

// [champ de details, champ du total, titre, valeur à droite]
const avantApres = f => l => <>{f(l.avant)} → <b>{f(l.apres)}</b></>
const RUBRIQUES = [
  ["retires", "retires", "Articles retirés", l => <>stock {formatQuantite(l.stock_avant)}</>],
  ["ajoutes", "ajoutes", "Articles ajoutés", l => <>stock {formatQuantite(l.stock)}</>],
  ["quantites", "quantites_changees", "Quantités modifiées", avantApres(formatQuantite)],
  ["prix_retires", "prix_retires", "Articles qui perdent leur ancien prix", l => <>{euros(l.ancien)} → <b>{SANS_PRIX}</b></>],
  ["prix", "prix_changes", "Prix modifiés", avantApres(euros)],
  ["minimums", "minimums_changes", "Minimums modifiés", avantApres(formatQuantite)],
  ["codes_casse", "codes_casse_repris", "Codes écrits autrement dans le fichier", l => <>gardé : <b>{l.repris}</b></>],
]

function Rubrique({ titre, total, lignes, valeur }) {
  if (!lignes?.length) return null
  return (
    <details className="rst-detail">
      <summary>{titre} ({entier(total)})</summary>
      <ul>{lignes.map((l, i) => <li key={i}><span><code>{l.id ?? l.fichier}</code> {l.nom}</span><span>{valeur(l)}</span></li>)}</ul>
      {total > lignes.length && <p className="mag-vide">Seuls les {lignes.length} premiers sont affichés.</p>}
    </details>
  )
}

/** Lots et prix du fichier. La valeur vient de la base quand elle la donne : elle compte aussi les lots gardés. */
function PrixEtLots({ lignes, apercu }) {
  const bilan = bilanFichier(lignes)
  const cases = [
    ["Lots repris du fichier", bilan.avecLots ? entier(bilan.lots) : "Aucun", !bilan.avecLots],
    ["Valeur totale des lots", euros(apercu.lots?.valeur_totale ?? (bilan.avecLots ? bilan.valeur : null))],
    ["Lots sans prix", entier(bilan.lotsSansPrix), bilan.lotsSansPrix > 0],
    ["Sans prix, avec du stock", entier(bilan.sansPrixAvecStock), bilan.sansPrixAvecStock > 0],
    ["Sans prix, sans stock", entier(bilan.sansPrixSansStock)],
    ["Perdent leur ancien prix", entier(apercu.prix_retires), apercu.prix_retires > 0],
  ]
  return (
    <dl className="rst-chiffres" aria-label="Prix et lots">
      {cases.map(([libelle, valeur, alerte]) => <div key={libelle} data-ton={alerte ? "alerte" : undefined}><dt>{libelle}</dt><dd>{valeur}</dd></div>)}
    </dl>
  )
}

export function Apercu({ apercu, analyse, lignes, restauration }) {
  const risques = signalerRisques(apercu, analyse)
  // La dernière alerte du résumé (« plus d'articles retirés que… ») est déjà dite, chiffrée, par les risques.
  const notes = resumerApercu(apercu).alertes.filter(t => !t.startsWith("Attention"))
  return (
    <>
      {risques.length > 0 && <Avis ton="erreur" titre="À vérifier avant de confirmer"><ul className="rst-erreurs">{risques.map(t => <li key={t}>{t}</li>)}</ul></Avis>}
      <Chiffres bilan={apercu} libelles={[["ajoutes", "Ajoutés"], ["retires", "Retirés", "alerte"], ["reactives", "Réactivés"], ["quantites_changees", "Quantités modifiées"], ["prix_changes", "Prix modifiés"], ["minimums_changes", "Minimums modifiés"]]}/>
      {lignes && <PrixEtLots lignes={lignes} apercu={apercu}/>}
      <TotalStock bilan={apercu}/>
      <div>{RUBRIQUES.map(([cle, total, titre, valeur]) => <Rubrique key={cle} titre={titre} total={apercu[total]} lignes={apercu.details[cle]} valeur={valeur}/>)}</div>
      <ul className="rst-notes">
        {notes.map(t => <li key={t}>{t}</li>)}
        {restauration
          ? <li>Les articles ajoutés depuis cette sauvegarde redeviennent inactifs.</li>
          : <li>Un article retiré n'est plus proposé, mais ses mouvements et ses OR restent lisibles.</li>}
        <li>Une sauvegarde complète du stock actuel est faite juste avant.</li>
      </ul>
    </>
  )
}

/** Confirmation : le nom du site recopié débloque le bouton. */
export function Confirmation({ nomSite, action, saisie, onSaisie, occupe, onConfirmer, onAnnuler }) {
  const pret = nomConfirme(saisie, nomSite)
  return (
    <form className="rst-confirmation" onSubmit={e => { e.preventDefault(); if (pret) onConfirmer() }}>
      <label htmlFor="rst-nom">Pour confirmer, recopiez le nom du site : <b>{nomSite}</b></label>
      <input id="rst-nom" value={saisie} onChange={e => onSaisie(e.target.value)} disabled={occupe} autoComplete="off" autoCapitalize="characters" spellCheck={false}/>
      <div className="rec-pied">
        <button type="submit" className="mag-fort" disabled={!pret || occupe}>{occupe ? "En cours, ne fermez pas la page…" : action}</button>
        <Bouton onClick={onAnnuler} disabled={occupe}>Annuler</Bouton>
      </div>
    </form>
  )
}

export function ResultatInconnu({ demande, message, occupe, onVerifier, onAbandonner }) {
  const quoi = demande.type === "restauration" ? "La restauration" : "Le remplacement"
  return (
    <section className="mag-bloc rst-pile">
      <Titre>Résultat inconnu</Titre>
      <Avis ton="attention" titre={`${quoi} est peut-être fait, peut-être pas`}>
        Demande du {dateHeure(demande.date)}{demande.fichier ? `, fichier « ${demande.fichier} »` : ""} : la réponse de la base n'est pas arrivée. Vérifiez avant toute autre saisie.
      </Avis>
      <p>Si l'opération est déjà faite, son résultat s'affichera. Sinon, elle sera faite maintenant, une seule fois.</p>
      {message && <p className="mag-vide">Dernière réponse : {message}</p>}
      <div className="rec-pied">
        <Bouton ton="fort" onClick={onVerifier} disabled={occupe}>{occupe ? "Vérification…" : "Vérifier et terminer"}</Bouton>
        <Bouton onClick={onAbandonner} disabled={occupe}>Abandonner et voir les sauvegardes</Bouton>
      </div>
    </section>
  )
}

export function Resultat({ resultat, restauration, nomSite, aJour, onTerminer }) {
  return (
    <section className="mag-bloc rst-pile">
      <Titre note={nomSite}>{restauration ? "Stock restauré" : "Stock remplacé"}</Titre>
      <Avis ton="succes" titre="Enregistré par la base">Le stock précédent est gardé dans la sauvegarde n° {resultat.sauvegarde_id}.</Avis>
      <Chiffres bilan={resultat} libelles={[["ajoutes", "Ajoutés"], ["retires", "Retirés"], ["reactives", "Réactivés"], ["quantites_changees", "Quantités modifiées"]]}/>
      <TotalStock bilan={resultat}/>
      {aJour === false && <Avis ton="attention">Cet écran n'a pas pu relire le nouveau stock : rechargez la page avant toute saisie.</Avis>}
      <p className="mag-vide">Sur les autres postes, rechargez la page pour voir le nouveau stock.</p>
      <div className="rec-pied">
        {aJour === false
          ? <Bouton ton="fort" onClick={() => window.location.reload()}>Recharger la page</Bouton>
          : <Bouton ton="fort" onClick={onTerminer} disabled={aJour === null}>{aJour === null ? "Mise à jour de l'écran…" : "Terminer"}</Bouton>}
      </div>
    </section>
  )
}
