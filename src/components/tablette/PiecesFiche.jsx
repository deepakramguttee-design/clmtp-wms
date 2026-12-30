import { useState } from "react"
import { formatQuantite } from "../../quantites.js"
import { piecesASortir } from "../../tablette.js"
import ChercherArticle from "./ChercherArticle.jsx"
import FicheQuantite from "./FicheQuantite.jsx"

const ETATS = { sortie: "Sortie du stock", hors_stock: "À sortir au magasin" }

/** Pièces d'un OR : inscrire une référence et sa quantité, puis la sortir du stock. */
export default function PiecesFiche({ s, site, ordre, clos, onModifier }) {
  const [ajout, setAjout] = useState(null) // null, {} (recherche) ou { article }
  const [avis, setAvis] = useState(null)
  const pieces = piecesASortir(ordre.pieces, site.articles)

  const sortir = async piece => {
    setAvis(null)
    const { ok, resultat, erreur } = await s.envoyer({
      fonction: "tablette_sortir_piece", libelle: `Sortie de ${formatQuantite(piece.qte)} × ${piece.name} pour ${ordre.numero}`,
      parametres: { p_ordre_id: ordre.id, p_article_id: piece.id, p_article_name: piece.name, p_fournisseur: piece.fournisseur || "" },
    })
    if (ok) {
      site.poserOrdre(resultat.ordre)
      site.poserStocks({ [piece.id]: resultat.stock })
      setAvis({ texte: `${piece.name} : sortie enregistrée, stock ${formatQuantite(resultat.stock)}.` })
    } else if (erreur) setAvis({ texte: erreur.message, refus: true })
  }
  const choisir = article => {
    const deja = ordre.pieces.some(p => p?.id === article.id)
    setAvis(deja ? { texte: `${article.name} est déjà sur cet ordre.`, refus: true } : null)
    if (!deja) setAjout({ article })
  }
  const inscrire = async qte => {
    const a = ajout.article
    const piece = { id: a.id, name: a.name, fournisseur: a.fournisseur || "", location: a.location || "", prix: a.prix || null, qte, sortie: false }
    if (await onModifier({ ...ordre, pieces: [...ordre.pieces, piece] }, `Ajout de ${a.name} sur ${ordre.numero}`) !== true) return
    setAjout(null)
    setAvis({ texte: `${a.name} est inscrit sur l'ordre. Touchez « Sortir » pour le retirer du stock.` })
  }

  return (
    <section className="chr" aria-label="Pièces de l'ordre">
      <h2>Pièces</h2>
      {avis && <p role={avis.refus ? "alert" : "status"} className={avis.refus ? "tab-refus" : "chr-ok"}>{avis.texte}</p>}
      {pieces.length === 0 && <p className="chr-vide">Aucune pièce inscrite.</p>}
      <ul>
        {pieces.map((p, i) => <li key={`${p.id} ${i}`}>
          <div><b>{p.name}</b><small>{p.id}, quantité {formatQuantite(p.qte)}</small></div>
          {p.etat === "a_sortir" && !clos
            ? <button type="button" className="mag-fort" disabled={s.envoi} onClick={() => sortir(p)} aria-label={`Sortir ${p.name}`}>Sortir</button>
            : <span className={p.etat === "sortie" ? "chr-ok" : "chr-vide"}>{ETATS[p.etat] ?? "Non sortie"}</span>}
        </li>)}
      </ul>
      {!clos && !ajout && <button type="button" className="mag-second" disabled={s.envoi} onClick={() => { setAvis(null); setAjout({}) }}>Ajouter une pièce</button>}
      {!clos && ajout && <div className="tel scan tab-scan">
        <ChercherArticle equivalents s={s} site={site} reduit bloque={s.envoi} onArticle={choisir}/>
        {ajout.article
          ? <FicheQuantite key={ajout.article.id} article={ajout.article} stock={site.stockDe(ajout.article)} envoi={s.envoi} inscription onConfirmer={inscrire} onAnnuler={() => setAjout(null)}/>
          : <button type="button" className="mag-second" onClick={() => setAjout(null)}>Annuler l'ajout</button>}
      </div>}
    </section>
  )
}
