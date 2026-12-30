import { formatDecimal, formatMontant } from "./montants.js"
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import Parametres from './theme/Parametres.jsx';
import { applyPrefs, loadPrefs, savePrefs } from './theme/prefs.js';
import { ALL_PRODUCTS } from "./products.js";
import AdminDashboard from "./AdminDashboard.jsx";
import Statistiques from "./Statistiques.jsx";
import VueEclatee from "./VueEclatee.jsx";
import ReferenceFiltres from "./ReferenceFiltres.jsx";
import Chantiers from "./components/Chantiers.jsx";
import InventaireOutillage from "./components/InventaireOutillage.jsx";
import TechniciensOrdre from "./components/TechniciensOrdre.jsx";
import ChampsTechniciens from "./components/ChampsTechniciens.jsx";
import { avancerTechniciens, equipeEnDouble, equipeOrdre, peutModifierOrdre, texteEquipe } from "./techniciensOrdre.js";
import ParcVehicules from "./components/ParcVehicules.jsx";
import BonsCommande from "./components/BonsCommande.jsx";
import GestionFournisseurs from "./components/GestionFournisseurs.jsx";
import SeuilsStock from "./components/SeuilsStock.jsx";
import StockCritique from "./components/StockCritique.jsx";
import EntreesSorties from "./components/mouvements/EntreesSorties.jsx";
import { AVIS_REPRISE, ajouterEnTete } from "./saisieMouvement.js";
import RendrePiece from "./components/RendrePiece.jsx";
import { destinationRendue, estLotRendu, mouvementsNets } from "./retours.js";
import AccueilMagasin from "./components/AccueilMagasin.jsx";
import AccueilAtelier from "./components/AccueilAtelier.jsx";
import ListeOrdres from "./components/ListeOrdres.jsx";
import FicheOrdreLecture from "./components/FicheOrdreLecture.jsx";
import { filtrerOrdres, nomAutreSite as nomSiteSiAutre } from "./listeOrdres.js";
import { derniersOrdres, ordresEnCours } from "./accueilAtelier.js";
import { OR_STATUTS, PANNE_OPTIONS } from "./ordreChoix.js";
import CodesAtelier from "./components/CodesAtelier.jsx";
import { ArticleInconnu, ChoixArticle, DerniersScans, FicheArticle, MouvementFait, SaisieCode, ZoneCamera } from "./components/ScannerVues.jsx";
import BarreHaut from "./components/BarreHaut.jsx";
import BarreBas from "./components/BarreBas.jsx";
import { useMedia } from "./components/useMedia.js";
import { ECRAN_ETROIT, POINTEUR_TACTILE, receptionAffichee } from "./posteReception.js";
import { ACCUEIL, DEFAULT_PERMISSIONS, NAV_ALL, NAV_SECTIONS, groupesDePages, pageOuvrable, pageVisible, pagesBarreBas } from "./navigation.js";
// parc.js supprimé — données migrées vers Supabase (table parc_vehicules)
import { supabase } from "./supabase.js";
import { safeSheetToJson, tooLarge } from "./xlsxSafe.js";
import { ouvrirClasseur } from "./feuilleExcel.js";
import { classeurModele } from "./importCatalogue.js";
import { analyserPrixFournisseurs } from "./importPrixFournisseurs.js";
import { lirePrix } from "./prix.js";
import { SANS_PRIX, dateLot, formatPrix, formatTotal, noteSansPrix, prixArticle, prixLot, valeurPieces, valoriser, valoriserStock } from "./valeurStock.js";
import { useValeurStock } from "./valeurSite.js";
import ImportCatalogue from "./components/ImportCatalogue.jsx";
import RemplacerStock from "./components/RemplacerStock.jsx";
import { SITE_STATIQUE, articlesDuSite, trouverRetire } from "./catalogueSite.js";
import { lireSignal, oublierSignal } from "./signalCatalogue.js";
import { articleAffiche, ecrireEditions, lireEditions, resumeEdition, sansEdition, stockAffiche } from "./editionsLocales.js";
import { clesUniques } from "./clesListe.js";
import SaisieHeures from "./components/SaisieHeures.jsx";
import HistoriqueHeures from "./components/HistoriqueHeures.jsx";
import { estEntreeComptee, estSortieComptee } from "./mouvementsComptes.js";
import { chronoDepasseSeuil } from "./tempsOuvre.js";
import { dateDuTemps, heuresTotales, personneDuPremierDepart, secondesChrono } from "./chronos.js";
import ChronosOrdre, { AvisChrono } from "./components/ChronosOrdre.jsx";
import { useChronosOrdre } from "./components/useChronosOrdre.js";
import { useAuth } from "./AuthContext.jsx";
import Login from "./Login.jsx";
import { SITE_LOGOS, SITE_LABELS, enregistrerExcelAvecLogo, identiteSite } from "./logoSociete.js";
import { chargerJsPdf, largeursColonnes } from "./exportPdf.js";
import { classeurListe, pdfListe } from "./exportListeOrdres.js";
import { classeurFiche, dureeFacturee, pdfFiche } from "./exportFicheOrdre.js";
import { echapperHtml } from "./exportEtiquettes.js";
import ChoixDestination from "./components/ChoixDestination.jsx";
import useDestination from "./components/useDestination.js";
import { phraseSortie } from "./destination.js";
import {
  getUtilisateurs, listerPersonnes, createUtilisateur, createUtilisateurSite, updateUtilisateur, deleteUtilisateur,
  getParcVehicules, createParcVehicule, updateParcVehicule, deleteParcVehicule,
  getCatalogueComplet,
  addCatalogueArticle, updateCatalogueArticle, deleteCatalogueArticle,
  getMouvements, getMouvementsSite,
  getStockOverridesSite,
  definirOperateur, listerDestinations, appliquerMouvement, corrigerStock, listerSortiesRendables, rendrePiece, supprimerStock,
  getOrdres, getOrdresTousSites, deleteOrdre, rechargerOrdre,
  creerOrdreReparation, majOrdreReparation, sortirPieceOrdre, modifsOrdre,
  getEquivalences, addEquivalence, removeEquivalence,
  getPrixFournisseurs, addPrixFournisseur, updatePrixFournisseur, deletePrixFournisseur,
  getHistoriquePrix, addHistoriquePrix,
  getLotsArticle, getAllLots, addLotAchat, deleteLotAchat,
  getLocations, addLocation, updateLocation, deleteLocation,
  getPrets, addPret, updatePret, deletePret,
  getUserPermissions,
  getPermissions, savePermissions, deletePermissions,
  getFiltrationVehicules, getFiltrationEngins,
  getFournisseurs,
  getSeuilsOverridesSite,
  EVENEMENT_ERREUR_BASE, reinitialiserChargementsRates, listerChargementsRates,
} from "./db.js";
import { ajouterQuantite, analyserQuantite, analyserQuantiteOuZero, avisQuantite, formatQuantite, lireQuantite, retirerQuantite, sommeQuantites } from "./quantites.js";
import { rechercherArticle, scansAJour } from "./rechercheArticle.js";
import { ChampQuantite } from "./components/ChampQuantite.jsx";


// ── STATUTS ───────────────────────────────────────────────────────────────────
const STATUS_CONFIG = {
  ok:       { bg: "var(--bg-d1fae5)", text: "var(--bg-065f46)", label: "En stock" },
  warning:  { bg: "var(--bg-fef3c7)", text: "var(--bg-92400e)", label: "Faible" },
  critical: { bg: "var(--bg-fee2e2)", text: "var(--bg-991b1b)", label: "Critique" },
  rupture:  { bg: "var(--bg-f3f4f6)", text: "var(--bg-555555)", label: "Rupture" },
};
const OR_PRIORITES = {
  urgente: { bg: "var(--bg-fee2e2)", text: "var(--bg-991b1b)" },
  haute:   { bg: "var(--bg-fef3c7)", text: "var(--bg-92400e)" },
  normale: { bg: "var(--bg-f3f4f6)", text: "var(--bg-555555)" },
};
const FOURN_TOP = [
  { name:"KRAMP",count:286},{name:"GUILIANI",count:150},{name:"ADPL",count:126},
  {name:"HYDROKIT",count:126},{name:"VISSERIE SERVICE",count:122},{name:"AD SABLE",count:91},
  {name:"MDA",count:66},{name:"CCMB",count:63},
];

// ── UTILS ─────────────────────────────────────────────────────────────────────
function Badge({ status, map }) {
  const c = (map||STATUS_CONFIG)[status]||{bg:"var(--bg-f3f4f6)",text:"var(--bg-555555)",label:status};
  return <span style={{background:c.bg,color:c.text,padding:"3px 10px",borderRadius:20,fontSize:11,fontWeight:700,whiteSpace:"nowrap"}}>{c.label||status}</span>;
}

function Spinner() {
  return <div style={{display:"flex",alignItems:"center",justifyContent:"center",padding:40,gap:12,color:"var(--fg-6b7280)",fontSize:14}}>
    <div style={{width:20,height:20,border:"2px solid var(--bd-e0e0d8)",borderTopColor:"var(--bd-3b82f6)",borderRadius:"50%",animation:"spin 0.8s linear infinite"}}/>
    Chargement…
  </div>;
}

// Chargement critique rate : aucune page n'est affichee, donc aucune saisie possible
// sur un stock qui ne vient pas de la base.
function ChargementEchoue({ echecs, onReessayer }) {
  return <div role="alert" style={{maxWidth:520,margin:"48px auto",padding:28,background:"var(--bg-ffffff)",border:"2px solid var(--bd-dc2626, #dc2626)",borderRadius:16,textAlign:"center"}}>
    <h2 style={{fontSize:18,fontWeight:800,color:"var(--fg-dc2626)",marginBottom:10}}>Données non chargées</h2>
    <p style={{fontSize:14,color:"var(--fg-1a1a1a)",marginBottom:8}}>Impossible de lire {echecs.join(", ")} dans la base.</p>
    <p style={{fontSize:13,color:"var(--fg-6b7280)",marginBottom:20}}>La saisie est bloquée : enregistrer maintenant écraserait le stock réel avec des valeurs fausses.</p>
    <button onClick={onReessayer} style={{padding:"12px 24px",background:"var(--bg-dc2626)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,fontWeight:700,cursor:"pointer"}}>Réessayer</button>
  </div>;
}

function BandeauErreurBase({ erreur, onFermer }) {
  return <div role="alert" style={{position:"fixed",left:12,right:12,bottom:12,zIndex:3000,display:"flex",flexWrap:"wrap",alignItems:"center",gap:12,padding:"12px 16px",background:"#7f1d1d",color:"#ffffff",borderRadius:12,boxShadow:"0 10px 30px rgba(0,0,0,0.35)",fontSize:13}}>
    <div style={{flex:"1 1 260px"}}>
      <strong>La base a refusé une opération{erreur.nombre>1?" ("+erreur.nombre+" erreurs)":""}.</strong> La dernière action n'est peut-être pas enregistrée. Rechargez la page et vérifiez avant de continuer.
      <div style={{opacity:0.8,fontSize:11,marginTop:3,wordBreak:"break-word"}}>{erreur.message}</div>
    </div>
    <button onClick={()=>window.location.reload()} style={{padding:"8px 14px",background:"#ffffff",color:"#7f1d1d",border:"none",borderRadius:8,fontWeight:700,cursor:"pointer"}}>Recharger</button>
    <button onClick={onFermer} style={{padding:"8px 14px",background:"transparent",color:"#ffffff",border:"1px solid rgba(255,255,255,0.5)",borderRadius:8,fontWeight:600,cursor:"pointer"}}>Fermer</button>
  </div>;
}

// Refus ou panne d'une écriture (stock, mouvement, OR) : affiché à côté du bouton concerné.
// flottant : au-dessus des fenêtres modales (fiche OR).
function MessageErreur({ message, onFermer, flottant, style }) {
  if (!message) return null;
  const position = flottant ? {position:"fixed",top:12,left:12,right:12,margin:"0 auto",maxWidth:560,zIndex:2500,boxShadow:"0 10px 30px rgba(0,0,0,0.25)"} : {};
  return <div role="alert" style={{display:"flex",alignItems:"center",gap:10,background:"var(--bg-fee2e2)",color:"var(--fg-991b1b)",border:"1px solid var(--bd-fca5a5)",borderRadius:10,padding:"10px 14px",fontSize:13,fontWeight:600,textAlign:"left",...position,...style}}>
    <span style={{flex:1}}>⚠️ {message}</span>
    {onFermer&&<button onClick={onFermer} style={{padding:"5px 10px",background:"var(--bg-ffffff)",color:"var(--fg-991b1b)",border:"1px solid var(--bd-fca5a5)",borderRadius:7,fontWeight:700,cursor:"pointer",fontSize:12}}>Fermer</button>}
  </div>;
}

// ── DASHBOARD ─────────────────────────────────────────────────────────────────
function Dashboard({ siteId, stockOverrides, mouvements, ordres, products, user, navigateTo, seuilsOverrides, equivalences }) {
  const [time, setTime] = useState(new Date());
  useEffect(()=>{const t=setInterval(()=>setTime(new Date()),1000);return()=>clearInterval(t);},[]);
  const siteProducts   = products || [];
  const getStock        = p => stockOverrides[p.id]!==undefined ? stockOverrides[p.id] : (p.stock??0);
  const getSeuilMin     = p => seuilsOverrides?.[p.id]?.seuil_min ?? p.min ?? 0;
  const getSeuilMinEquiv= p => seuilsOverrides?.[p.id]?.seuil_min_equivalence ?? 0;
  const hasEquiv        = p => !!(equivalences?.[p.id]?.length);
  const isFaible = p => {
    const s=getStock(p),sm=getSeuilMin(p),sme=getSeuilMinEquiv(p);
    if(s===0||sm===0) return false;
    if(s<sm){ if(hasEquiv(p)&&sme>0&&s>=sme) return false; return true; }
    return false;
  };

  const articlesValeur = useMemo(()=>(products||[]).map(p=>({id:p.id,prix:p.prix,stock:stockOverrides[p.id]??p.stock??0})),[products,stockOverrides]);
  const {valeur:valeurSite,note:noteValeur} = useValeurStock({user,siteId,articles:articlesValeur,version:stockOverrides}); // relue après chaque mouvement
  const stats = {
    total: siteProducts.length,
    ok: siteProducts.filter(p=>getStock(p)>0&&getStock(p)>=getSeuilMin(p)).length,
    rupture: siteProducts.filter(p=>getStock(p)===0).length,
    faible: siteProducts.filter(isFaible).length,
  };
  const alertes = siteProducts.filter(isFaible).slice(0,6);
  // OR de tous les sites : chaque site les lit tous.
  const orOuverts = ordresEnCours(ordres), orDerniers = derniersOrdres(ordres,4);
  const voirOrdres = NAV_ALL.find(n=>n.id==="ordres")?.roles.includes(user?.role)?()=>navigateTo("ordres"):undefined;
  const duJour = liste => liste.filter(m=>new Date(m.created_at||m.date).toDateString()===new Date().toDateString());
  const mouvJour = duJour(mouvements), netsJour = duJour(mouvementsNets(mouvements));

  return (
    <div style={{display:"flex",flexDirection:"column",gap:22}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",flexWrap:"wrap",gap:10}}>
        <div>
          <h1 style={{fontSize:26,fontWeight:900,color:"var(--fg-1a1a1a)",margin:0}}>Tableau de bord</h1>
          <p style={{color:"var(--fg-6b7280)",margin:"4px 0 0",fontSize:13}}>{time.toLocaleDateString("fr-FR",{weekday:"long",year:"numeric",month:"long",day:"numeric"})}</p>
        </div>
        <div style={{display:"flex",alignItems:"center",gap:10}}>
          {user?.role==="admin"&&navigateTo&&(
            <button onClick={()=>navigateTo("admin")} style={{padding:"7px 14px",borderRadius:8,border:"1px solid var(--bd-e0e0d8)",background:"var(--bg-ffffff)",color:"var(--fg-555555)",fontWeight:600,cursor:"pointer",fontSize:12,display:"flex",alignItems:"center",gap:6}}>
              🛡️ Administration
            </button>
          )}
          <div style={{background:"var(--bg-1e2330)",color:"var(--fg-ffffff)",borderRadius:10,padding:"8px 16px",fontFamily:"monospace",fontSize:16,fontWeight:700}}>{time.toLocaleTimeString("fr-FR")}</div>
        </div>
      </div>

      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(155px,1fr))",gap:12}}>
        {[
          {label:"Références",value:stats.total.toLocaleString("fr-FR"),icon:"🗂",color:"var(--fg-1a1a1a)"},
          {label:"En stock",value:stats.ok.toLocaleString("fr-FR"),icon:"✅",color:"var(--fg-059669)"},
          {label:"Rupture",value:stats.rupture.toLocaleString("fr-FR"),icon:"🔴",color:"var(--fg-dc2626)",onClick:()=>navigateTo("stock_critique")},
          {label:"Faible",value:stats.faible,icon:"⚠️",color:"var(--fg-d97706)",onClick:()=>navigateTo("stock_critique")},
          {label:noteValeur?`Valeur stock, ${noteValeur}`:"Valeur stock",value:valeurSite?Math.round(valeurSite.total).toLocaleString("fr-FR")+" €":"—",icon:"💶",color:"var(--fg-3b82f6)"},
          {label:`OR des 3 sites, dont ${orOuverts.length} en cours`,value:ordres.length.toLocaleString("fr-FR"),icon:"🔧",color:"var(--fg-7c3aed)",onClick:voirOrdres},
          {label:"Mouvements/jour",value:mouvJour.length,icon:"📥",color:"var(--fg-0891b2)"},
        ].map((k,i)=>(
          <div key={i} onClick={k.onClick} style={{background:"var(--bg-ffffff)",borderRadius:14,padding:"16px 18px",border:k.onClick?"1.5px solid var(--bd-fca5a5)":"1px solid var(--bd-e0e0d8)",boxShadow:"0 1px 3px rgba(0,0,0,0.05)",cursor:k.onClick?"pointer":"default",transition:"transform 0.1s",userSelect:"none"}}
            onMouseEnter={e=>{if(k.onClick)e.currentTarget.style.transform="scale(1.03)"}}
            onMouseLeave={e=>{if(k.onClick)e.currentTarget.style.transform=""}}>
            <div style={{fontSize:22,marginBottom:6}}>{k.icon}</div>
            <div style={{fontSize:22,fontWeight:900,color:k.color,letterSpacing:-0.5}}>{k.value}</div>
            <div style={{fontSize:12,color:"var(--fg-6b7280)",marginTop:4}}>{k.label}{k.onClick&&<span style={{marginLeft:5,fontSize:10,color:"var(--fg-9ca3af)"}}>→ voir</span>}</div>
          </div>
        ))}
      </div>

      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,260px),1fr))",gap:18}}>
        <div style={{background:"var(--bg-ffffff)",borderRadius:16,padding:22,color:"var(--fg-1a1a1a)",border:"1px solid var(--bd-e0e0d8)"}}>
          <h3 style={{margin:"0 0 4px",fontWeight:800,fontSize:15}}>⚠️ Stock faible / critique</h3>
          <p style={{margin:"0 0 14px",fontSize:12,color:"var(--fg-666666)"}}>Articles sous le seuil minimum</p>
          {alertes.length===0
            ? <div style={{color:"var(--fg-666666)",fontSize:13}}>✅ Aucune alerte</div>
            : alertes.map((p,i)=>(
              <div key={`${p.id} ${i}`} style={{padding:"9px 12px",background:"rgba(0,0,0,0.04)",borderRadius:9,marginBottom:7,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <div>
                  <div style={{fontWeight:600,fontSize:12,maxWidth:180,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{p.name}</div>
                  <div style={{fontSize:11,color:"var(--fg-8a9ab8)",marginTop:2}}>{p.fournisseur||"—"}</div>
                </div>
                <div style={{textAlign:"right"}}>
                  <div style={{fontWeight:800,color:"var(--fg-fbbf24)",fontSize:16}}>{formatQuantite(getStock(p))}</div>
                  <div style={{fontSize:10,color:"var(--fg-6b7280)"}}>seuil: {formatQuantite(getSeuilMin(p))}{hasEquiv(p)&&getSeuilMinEquiv(p)>0?` / équiv: ${formatQuantite(getSeuilMinEquiv(p))}`:""}</div>
                </div>
              </div>
            ))
          }
        </div>

        <div style={{display:"flex",flexDirection:"column",gap:14}}>
          <div style={{background:"var(--bg-ffffff)",borderRadius:16,padding:20,border:"1px solid var(--bd-e0e0d8)"}}>
            <h3 style={{margin:"0 0 14px",fontWeight:800,fontSize:15,color:"var(--fg-1a1a1a)"}}>🔧 Derniers OR des 3 sites</h3>
            {orDerniers.length===0
              ? <div style={{color:"var(--fg-8a9ab8)",fontSize:13}}>Aucun ordre de réparation</div>
              : orDerniers.map(o=>(
                <div key={o.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 12px",background:"var(--bg-f9fafb)",borderRadius:9,marginBottom:7}}>
                  <div>
                    <div style={{fontWeight:700,fontSize:13,color:"var(--fg-1a1a1a)"}}>{o.numero}</div>
                    <div style={{fontSize:11,color:"var(--fg-6b7280)"}}>{[o.machine,nomSiteSiAutre(o,siteId)].filter(Boolean).join(" · ")}</div>
                  </div>
                  <Badge status={o.statut} map={OR_STATUTS}/>
                </div>
              ))
            }
          </div>
          <div style={{background:"linear-gradient(135deg,var(--bg-3b82f6),var(--bg-1d4ed8))",borderRadius:16,padding:20,color:"var(--fg-ffffff)"}}>
            <h3 style={{margin:"0 0 14px",fontWeight:800,fontSize:14}}>📥 Mouvements du jour</h3>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
              {[
                {l:"Entrées",v:netsJour.filter(estEntreeComptee).length,c:"#a7f3d0"},
                {l:"Sorties",v:netsJour.filter(estSortieComptee).length,c:"#fca5a5"},
                {l:"Total semaine",v:mouvements.filter(m=>{const d=new Date(m.created_at||m.date);const now=new Date();return(now-d)<7*86400000;}).length,c:"#bfdbfe"},
                {l:"Total mois",v:mouvements.filter(m=>{const d=new Date(m.created_at||m.date);const now=new Date();return d.getMonth()===now.getMonth();}).length,c:"#ddd6fe"},
              ].map(s=>(
                <div key={s.l} style={{background:"rgba(255,255,255,0.12)",borderRadius:10,padding:"10px 12px"}}>
                  <div style={{fontSize:20,fontWeight:900,color:s.c}}>{s.v}</div>
                  <div style={{fontSize:11,opacity:0.8,marginTop:2}}>{s.l}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── STOCK ─────────────────────────────────────────────────────────────────────
const PAGE_SIZE = 50;

function Stock({ stockOverrides, setStockOverrides, setMouvements, products, user, siteId, customArticles=[], setCustomArticles, retires=[], remplace=false, onArticleModifie, autoOpenNewArticle, setAutoOpenNewArticle }) {
  const [search,setSearch]=useState("");
  const [status,setStatus]=useState("tous");
  const [fourn,setFourn]=useState("");
  const [page,setPage]=useState(1);
  const [editArticle,setEditArticle]=useState(null);
  const [editForm,setEditForm]=useState({});
  const baseFaitFoi=siteId!==SITE_STATIQUE||remplace; // les modifications gardées dans ce navigateur masqueraient les valeurs de la base
  const [stockEdits,setStockEdits]=useState(lireEditions);
  const [ancienneReprise,setAncienneReprise]=useState(false); // l'ancienne saisie locale a été recopiée dans le formulaire
  const [saving,setSaving]=useState(false);
  const [confirmDelete,setConfirmDelete]=useState(null);
  const [showNewArticle,setShowNewArticle]=useState(false);
  const [newArticleForm,setNewArticleForm]=useState({id:"",name:"",fournisseur:"",stock:0,min:0,prix:0,location:"",unit:"pcs"});
  const [savingNew,setSavingNew]=useState(false);
  const [erreurSave,setErreurSave]=useState("");
  const [erreurDelete,setErreurDelete]=useState("");
  const [deleting,setDeleting]=useState(false);
  const envoiEnCours=useRef(false); // garde-fou synchrone : un double clic n'envoie qu'une écriture

  // Auto-ouvrir le formulaire si demandé depuis Entrées/Sorties
  useEffect(()=>{
    if(autoOpenNewArticle){
      setNewArticleForm(f=>({...f, id:autoOpenNewArticle.id||"", name:autoOpenNewArticle.name||""}));
      setShowNewArticle(true);
      if(setAutoOpenNewArticle) setAutoOpenNewArticle(null);
    }
  },[autoOpenNewArticle]);

  const canDelete = user && (user.role==="admin" || user.role==="magasinier" || user.role==="magasinier_preparateur");
  const isAdmin = user && ["admin","magasinier","magasinier_preparateur"].includes(user.role);

  // Fusionner produits statiques + articles custom
  const allProducts = [...(products||[]), ...(customArticles||[])];

  const handleAddNewArticle = async () => {
    if(!newArticleForm.id||!newArticleForm.name) return;
    const retire=trouverRetire(newArticleForm.id,retires);
    if(retire){alert(`Le code ${retire.id} (${retire.name}) existe déjà : cet article a été retiré du stock. Un administrateur peut le remettre avec « Remplacer le stock ».`);return;}
    const { valeur: stockNeuf, erreur: refusStock } = analyserQuantiteOuZero(newArticleForm.stock);
    const { valeur: minNeuf, erreur: refusMin } = analyserQuantiteOuZero(newArticleForm.min);
    if(refusStock||refusMin){alert(refusStock?`Stock : ${refusStock}.`:`Minimum : ${refusMin}.`);return;}
    setSavingNew(true);
    const article = {
      ...newArticleForm,
      id: newArticleForm.id.toUpperCase().trim(),
      stock: stockNeuf,
      min: minNeuf,
      prix: prixArticle(newArticleForm.prix),
    };
    const saved = await addCatalogueArticle(siteId, article);
    if(saved) {
      const newCustom = {
        id: article.id, name: article.name, fournisseur: article.fournisseur,
        stock: article.stock, min: article.min, prix: article.prix,
        location: article.location, unit: article.unit, category:'',
        status: article.stock===0?'rupture':'ok',
      };
      setCustomArticles(prev=>[...prev, newCustom]);
      setNewArticleForm({id:"",name:"",fournisseur:"",stock:0,min:0,prix:0,location:"",unit:"pcs"});
      setShowNewArticle(false);
    } else {
      alert("Erreur lors de la création de l'article");
    }
    setSavingNew(false);
  };

  const handleDeleteStock = async (p) => {
    if(envoiEnCours.current) return;
    envoiEnCours.current=true;
    setDeleting(true); setErreurDelete("");
    try{
      await supprimerStock(siteId, p.id);
      oublierEdition(p.id);
      setStockOverrides(prev => { const n={...prev}; delete n[p.id]; return n; });
      // Si c'est un article custom (dans catalogues), le supprimer vraiment
      const isCustom = customArticles && customArticles.some(a=>a.id===p.id);
      if(isCustom && siteId) {
        await deleteCatalogueArticle(siteId, p.id);
        if(setCustomArticles) setCustomArticles(prev=>prev.filter(a=>a.id!==p.id));
      }
      setConfirmDelete(null);
    }catch(e){
      setErreurDelete(e.message);
    }finally{
      envoiEnCours.current=false;
      setDeleting(false);
    }
  };

  // Fusionner les données de base avec les modifications locales
  const getArticle = p => articleAffiche(p, stockEdits, baseFaitFoi);
  const getStock = p => stockAffiche(p, stockOverrides, stockEdits, baseFaitFoi);
  const oublierEdition = id => {
    const reste = sansEdition(lireEditions(), id);
    setStockEdits(reste);
    ecrireEditions(reste);
  };
  // Saisies d'avant, jamais envoyées : signalées et proposées, jamais affichées à la place de la base.
  const ancienneSaisie = p => baseFaitFoi ? resumeEdition(p, stockEdits[p.id]) : "";
  const nbAnciennes = allProducts.filter(ancienneSaisie).length;

  const getStatus = p => {
    const s=getStock(p);
    const art=getArticle(p);
    if(s===0) return "rupture";
    if(art.min>0&&s<art.min*0.3) return "critical";
    if(art.min>0&&s<art.min) return "warning";
    return "ok";
  };

  const uniqueFourns=[...new Set(allProducts.map(p=>getArticle(p).fournisseur||p.fournisseur).filter(f=>f&&f!=="0"&&f!==","))].sort();

  const filtered=allProducts.filter(p=>{
    const art=getArticle(p);
    const s=search.toLowerCase();
    const ok=!s||(art.name||"").toLowerCase().includes(s)||(p.id||"").toLowerCase().includes(s)||(art.fournisseur||"").toLowerCase().includes(s)||(art.location||"").toLowerCase().includes(s);
    const st=getStatus(p);
    const okS=status==="tous"||st===status;
    const okF=!fourn||(art.fournisseur||p.fournisseur)===fourn;
    return ok&&okS&&okF;
  });

  const counts={ok:0,warning:0,critical:0,rupture:0};
  allProducts.forEach(p=>{counts[getStatus(p)]=(counts[getStatus(p)]||0)+1;});

  const totalPages=Math.max(1,Math.ceil(filtered.length/PAGE_SIZE));
  const safe=Math.min(page,totalPages);
  const rows=filtered.slice((safe-1)*PAGE_SIZE,safe*PAGE_SIZE);
  const cles=clesUniques(rows);

  const openEdit = (p) => {
    const art = getArticle(p);
    setErreurSave(""); setAncienneReprise(false);
    setEditArticle(p);
    setEditForm({
      fournisseur: art.fournisseur||p.fournisseur||"",
      location: art.location||p.location||"",
      stock: formatQuantite(getStock(p)),
      min: formatQuantite(art.min||p.min||0),
      prix: art.prix||p.prix||"",
    });
  };

  const reprendreAncienne = () => {
    const { fournisseur, location, min, prix } = stockEdits[editArticle.id];
    setEditForm(f => ({ ...f, fournisseur: fournisseur ?? f.fournisseur, location: location ?? f.location, min: min === undefined ? f.min : formatQuantite(min), prix: prix ?? f.prix }));
    setAncienneReprise(true);
  };

  const handleSave = async () => {
    if (!editArticle) return;
    if (envoiEnCours.current) return;
    envoiEnCours.current = true;
    setSaving(true); setErreurSave("");
    try {
      const { valeur: newStock, erreur: refusStock } = analyserQuantiteOuZero(editForm.stock);
      const { valeur: newMin, erreur: refusMin } = analyserQuantiteOuZero(editForm.min);
      if (refusStock || refusMin) { setErreurSave(refusStock ? `Stock : ${refusStock}.` : `Minimum : ${refusMin}.`); return; }
      let stockFinal = getStock(editArticle);
      // Correction d'inventaire : le serveur calcule l'écart et le trace dans l'historique.
      // Rien n'est enregistré, même localement, tant qu'il n'a pas répondu.
      // Réservée par le serveur à admin / magasinier / magasinier-préparateur : pour les autres rôles le champ
      // stock est désactivé et les champs locaux (emplacement, seuil, prix) s'enregistrent quand même.
      if (isAdmin && newStock !== stockFinal) {
        const r = await corrigerStock(siteId, editArticle.id, newStock, {
          articleName: editArticle.name, stockInitial: editArticle.stock ?? 0,
        });
        stockFinal = r.stock;
        setStockOverrides(prev => ({...prev,[editArticle.id]:r.stock}));
        if (r.mouvement && setMouvements) setMouvements(prev => [r.mouvement, ...prev]);
      }
      const updates = {
        fournisseur: editForm.fournisseur,
        location: editForm.location,
        stock: stockFinal,
        min: newMin,
        prix: prixArticle(editForm.prix),
      };
      if (baseFaitFoi) {
        const article = { ...editArticle, ...updates };
        if (!await updateCatalogueArticle(siteId, editArticle.id, article)) { setErreurSave("Fournisseur, emplacement, minimum et prix non enregistrés : la base a refusé."); return; }
        onArticleModifie(article);
        if (ancienneReprise) oublierEdition(editArticle.id);
      } else {
        // Sauvegarder localement
        const newEdits = { ...lireEditions(), [editArticle.id]: updates };
        setStockEdits(newEdits);
        ecrireEditions(newEdits);
      }
      setEditArticle(null);
    } catch (e) {
      setErreurSave(e.message);
    } finally {
      envoiEnCours.current = false;
      setSaving(false);
    }
  };

  return (
    <div style={{display:"flex",flexDirection:"column",gap:14}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
        <h1 style={{fontSize:22,fontWeight:900,color:"var(--fg-1a1a1a)",margin:0}}>Stocks — <span style={{color:"var(--fg-3b82f6)"}}>{filtered.length.toLocaleString("fr-FR")}</span> références</h1>
        <div style={{display:"flex",gap:8,alignItems:"center"}}>
          {isAdmin&&<button onClick={()=>setShowNewArticle(true)} style={{background:"var(--bg-1e2330)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,padding:"9px 16px",fontWeight:700,cursor:"pointer",fontSize:13}}>+ Nouvelle référence</button>}
          <div style={{fontSize:13,color:"var(--fg-6b7280)",background:"var(--bg-f3f4f6)",padding:"6px 14px",borderRadius:8}}>Page {safe}/{totalPages}</div>
        </div>
      </div>

      {/* Formulaire nouvelle référence */}
      {showNewArticle&&(
        <div style={{background:"var(--bg-f0f9ff)",borderRadius:14,border:"2px solid var(--bd-bae6fd)",padding:20}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
            <h3 style={{margin:0,fontWeight:800,color:"var(--fg-0369a1)",fontSize:15}}>➕ Nouvelle référence</h3>
            <button onClick={()=>setShowNewArticle(false)} style={{background:"none",border:"none",cursor:"pointer",fontSize:16,color:"var(--fg-6b7280)"}}>✕</button>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(180px,1fr))",gap:10,marginBottom:14}}>
            {[
              {l:"Référence (ID) *",k:"id",ph:"EX: AI407"},
              {l:"Désignation *",k:"name",ph:"Filtre à air..."},
              {l:"Fournisseur",k:"fournisseur",ph:"MANN, BOSCH..."},
              {l:"Stock initial",k:"stock",ph:"0",mode:"decimal"},
              {l:"Stock minimum",k:"min",ph:"0",mode:"decimal"},
              {l:"Prix unitaire (€)",k:"prix",ph:"0.00",t:"number"},
              {l:"Emplacement",k:"location",ph:"A1-B2..."},
              {l:"Unité",k:"unit",ph:"pcs"},
            ].map(f=>(
              <div key={f.k}>
                <label style={{fontSize:11,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:4}}>{f.l}</label>
                <input type={f.t||"text"} inputMode={f.mode} value={newArticleForm[f.k]} onChange={e=>setNewArticleForm(p=>({...p,[f.k]:e.target.value}))} placeholder={f.ph} style={{width:"100%",padding:"8px 10px",border:"1px solid var(--bd-e0e0d8)",borderRadius:8,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
              </div>
            ))}
          </div>
          <button onClick={handleAddNewArticle} disabled={savingNew||!newArticleForm.id||!newArticleForm.name} style={{padding:"10px 24px",background:savingNew||!newArticleForm.id||!newArticleForm.name?"var(--bg-e0e0d8)":"var(--bg-0369a1)",color:savingNew||!newArticleForm.id||!newArticleForm.name?"var(--fg-8a9ab8)":"var(--fg-ffffff)",border:"none",borderRadius:10,fontWeight:700,cursor:"pointer",fontSize:13}}>
            {savingNew?"⏳ Création…":"💾 Créer l'article"}
          </button>
        </div>
      )}
      {nbAnciennes>0&&<div className="avis-appareil" role="status"><p>{nbAnciennes} article{nbAnciennes>1?"s ont":" a"} une ancienne saisie gardée sur cet appareil et jamais envoyée (repère ✏️). La liste montre les valeurs de la base. Touchez « Modifier » pour reprendre ou oublier la saisie.</p></div>}
      <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
        <input value={search} onChange={e=>{setSearch(e.target.value);setPage(1);}} placeholder="🔍  Rechercher article, SKU, fournisseur, emplacement…" style={{flex:1,minWidth:260,padding:"10px 16px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:14,outline:"none"}}/>
        <select value={fourn} onChange={e=>{setFourn(e.target.value);setPage(1);}} style={{padding:"10px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",minWidth:160}}>
          <option value="">Tous fournisseurs</option>
          {uniqueFourns.map(f=><option key={f} value={f}>{f}</option>)}
        </select>
      </div>
      <div style={{display:"flex",gap:7,flexWrap:"wrap"}}>
        {[{v:"tous",l:`Tous (${allProducts.length})`},{v:"ok",l:`En stock (${counts.ok})`},{v:"rupture",l:`Rupture (${counts.rupture})`},{v:"critical",l:`Critique (${counts.critical})`},{v:"warning",l:`Faible (${counts.warning})`}].map(btn=>(
          <button key={btn.v} onClick={()=>{setStatus(btn.v);setPage(1);}} style={{padding:"7px 14px",borderRadius:9,border:`2px solid ${status===btn.v?"var(--bd-1e2330)":"var(--bd-e0e0d8)"}`,background:status===btn.v?"var(--bg-1e2330)":"var(--bg-ffffff)",color:status===btn.v?"var(--fg-ffffff)":"var(--fg-555555)",fontWeight:600,cursor:"pointer",fontSize:12}}>{btn.l}</button>
        ))}
      </div>
      <div style={{background:"var(--bg-ffffff)",borderRadius:14,border:"1px solid var(--bd-e0e0d8)",overflow:"hidden"}}>
        <div style={{overflowX:"auto"}}>
          <table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr style={{background:"var(--bg-1e2330)"}}>
              {["SKU","Désignation","Fournisseur","Emplacement","Stock","Min.","Prix HT","Statut",""].map(h=>(
                <th key={h} style={{padding:"11px 14px",textAlign:"left",fontSize:11,fontWeight:700,color:"var(--fg-8a9ab8)",textTransform:"uppercase",letterSpacing:0.5,whiteSpace:"nowrap"}}>{h}</th>
              ))}
            </tr></thead>
            <tbody>
              {rows.map((p,i)=>{
                const art=getArticle(p);
                const s=getStock(p); const st=getStatus(p);
                const isEdited=baseFaitFoi?!!ancienneSaisie(p):!!stockEdits[p.id];
                return (
                  <tr key={cles[i]} style={{borderBottom:"1px solid var(--bd-f3f4f6)",background:i%2===0?"var(--bg-ffffff)":"var(--bg-fafafa)"}}>
                    <td style={{padding:"10px 14px",fontFamily:"monospace",fontSize:11,color:"var(--fg-6b7280)",maxWidth:110,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                      {p.id}
                      {isEdited&&<span style={{marginLeft:4,background:"var(--bg-dbeafe)",color:"var(--fg-1e40af)",fontSize:9,padding:"1px 5px",borderRadius:99,fontWeight:700}}>✏️</span>}
                    </td>
                    <td style={{padding:"10px 14px",maxWidth:230}}><div style={{fontWeight:600,fontSize:13,color:"var(--fg-1a1a1a)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{art.name||p.name}</div></td>
                    <td style={{padding:"10px 14px",fontSize:12,color:"var(--fg-6b7280)",whiteSpace:"nowrap"}}>{art.fournisseur||p.fournisseur||"—"}</td>
                    <td style={{padding:"10px 14px",fontFamily:"monospace",fontSize:12,fontWeight:600,color:"var(--fg-555555)"}}>{art.location||p.location}</td>
                    <td style={{padding:"10px 14px",textAlign:"center"}}><span style={{fontSize:16,fontWeight:900,color:s===0?"var(--fg-dc2626)":s<(art.min||p.min)&&(art.min||p.min)>0?"var(--fg-d97706)":"var(--fg-1e2330)"}}>{formatQuantite(s)}</span></td>
                    <td style={{padding:"10px 14px",textAlign:"center",fontSize:12,color:"var(--fg-8a9ab8)"}}>{formatQuantite(art.min||p.min)}</td>
                    <td style={{padding:"10px 14px",textAlign:"right",fontSize:12,fontWeight:600,color:"var(--fg-555555)",whiteSpace:"nowrap"}}>{(art.prix||p.prix)>0?(art.prix||p.prix).toLocaleString("fr-FR",{minimumFractionDigits:2})+" €":SANS_PRIX}</td>
                    <td style={{padding:"10px 14px"}}><Badge status={st}/></td>
                    <td style={{padding:"10px 14px"}}>
                      <div style={{display:"flex",gap:6}}>
                        <button onClick={()=>openEdit(p)} style={{padding:"5px 12px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,cursor:"pointer",fontSize:12,fontWeight:600,color:"var(--fg-555555)",whiteSpace:"nowrap"}}>✏️ Modifier</button>
                        {canDelete&&(
                          <button onClick={()=>setConfirmDelete(p)} style={{padding:"5px 10px",background:"var(--bg-fee2e2)",border:"1px solid var(--bd-fca5a5)",borderRadius:8,cursor:"pointer",fontSize:12,color:"var(--fg-dc2626)",fontWeight:600}}>🗑</button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div style={{display:"flex",justifyContent:"center",alignItems:"center",gap:6,padding:"12px",borderTop:"1px solid var(--bd-f3f4f6)"}}>
          {[{l:"«",a:()=>setPage(1),d:safe===1},{l:"‹",a:()=>setPage(p=>Math.max(1,p-1)),d:safe===1}].map((b,i)=>(
            <button key={i} onClick={b.a} disabled={b.d} style={{padding:"6px 11px",borderRadius:7,border:"1px solid var(--bd-e0e0d8)",background:"var(--bg-ffffff)",cursor:b.d?"not-allowed":"pointer",color:b.d?"var(--fg-d1d5db)":"var(--fg-555555)",fontWeight:600,fontSize:13}}>{b.l}</button>
          ))}
          {Array.from({length:Math.min(5,totalPages)},(_,i)=>{const pg=Math.max(1,Math.min(safe-2,totalPages-4))+i;return <button key={pg} onClick={()=>setPage(pg)} style={{padding:"6px 11px",borderRadius:7,border:`2px solid ${pg===safe?"var(--bd-1e2330)":"var(--bd-e0e0d8)"}`,background:pg===safe?"var(--bg-1e2330)":"var(--bg-ffffff)",color:pg===safe?"var(--fg-ffffff)":"var(--fg-555555)",fontWeight:700,fontSize:13,cursor:"pointer"}}>{pg}</button>;}).filter((_,i)=>{ const pg=Math.max(1,Math.min(safe-2+i,totalPages-4+i)); return pg>=1&&pg<=totalPages; })}
          {[{l:"›",a:()=>setPage(p=>Math.min(totalPages,p+1)),d:safe===totalPages},{l:"»",a:()=>setPage(totalPages),d:safe===totalPages}].map((b,i)=>(
            <button key={i} onClick={b.a} disabled={b.d} style={{padding:"6px 11px",borderRadius:7,border:"1px solid var(--bd-e0e0d8)",background:"var(--bg-ffffff)",cursor:b.d?"not-allowed":"pointer",color:b.d?"var(--fg-d1d5db)":"var(--fg-555555)",fontWeight:600,fontSize:13}}>{b.l}</button>
          ))}
        </div>
      </div>

      {/* Modal édition article */}
      {editArticle && (
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,backdropFilter:"blur(2px)"}}>
          <div style={{background:"var(--bg-ffffff)",borderRadius:20,padding:30,width:"min(96vw,480px)",boxShadow:"0 20px 60px rgba(0,0,0,0.2)"}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20}}>
              <h2 style={{fontSize:17,fontWeight:800,color:"var(--fg-1a1a1a)",margin:0}}>✏️ Modifier l'article</h2>
              <button onClick={()=>setEditArticle(null)} style={{background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:15}}>✕</button>
            </div>
            <div style={{background:"var(--bg-f9fafb)",borderRadius:10,padding:"10px 14px",marginBottom:18,border:"1px solid var(--bd-e0e0d8)"}}>
              <div style={{fontWeight:700,fontSize:13,color:"var(--fg-1a1a1a)"}}>{editArticle.name}</div>
              <div style={{fontSize:11,color:"var(--fg-8a9ab8)",marginTop:2}}>{editArticle.id}</div>
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:13}}>
              {!ancienneReprise&&ancienneSaisie(editArticle)&&<div className="avis-appareil" role="status">
                <p>Ancienne saisie gardée sur cet appareil, jamais envoyée : {ancienneSaisie(editArticle)}.</p>
                <button type="button" className="mag-second" disabled={saving} onClick={reprendreAncienne}>Reprendre</button>
                <button type="button" className="mag-second" disabled={saving} onClick={()=>oublierEdition(editArticle.id)}>Oublier</button>
              </div>}
              <div>
                <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Fournisseur</label>
                <input value={editForm.fournisseur} onChange={e=>setEditForm(f=>({...f,fournisseur:e.target.value}))}
                  placeholder="Nom du fournisseur"
                  style={{width:"100%",padding:"10px 13px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
              </div>
              <div>
                <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Emplacement</label>
                <input value={editForm.location} onChange={e=>setEditForm(f=>({...f,location:e.target.value}))}
                  placeholder="Ex: A-01-02"
                  style={{width:"100%",padding:"10px 13px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box",fontFamily:"monospace",letterSpacing:1}}/>
              </div>
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
                <div>
                  <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Stock actuel</label>
                  <input type="text" inputMode="decimal" value={editForm.stock} disabled={!isAdmin} title={isAdmin?undefined:"Correction de stock réservée aux magasiniers et administrateurs : passez par une entrée ou une sortie"} onChange={e=>setEditForm(f=>({...f,stock:e.target.value}))}
                    style={{width:"100%",padding:"10px 13px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:16,fontWeight:700,outline:"none",boxSizing:"border-box",color:"var(--fg-059669)"}}/>
                </div>
                <div>
                  <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Stock minimum</label>
                  <input type="text" inputMode="decimal" value={editForm.min} onChange={e=>setEditForm(f=>({...f,min:e.target.value}))}
                    style={{width:"100%",padding:"10px 13px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:16,fontWeight:700,outline:"none",boxSizing:"border-box",color:"var(--fg-d97706)"}}/>
                </div>
              </div>
              <div>
                <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Prix HT (€)</label>
                <input type="number" step="0.01" min="0" value={editForm.prix} onChange={e=>setEditForm(f=>({...f,prix:e.target.value}))}
                  style={{width:"100%",padding:"10px 13px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:14,fontWeight:700,outline:"none",boxSizing:"border-box",color:"var(--fg-3b82f6)"}}/>
              </div>
              <MessageErreur message={erreurSave}/>
              <div style={{display:"flex",gap:10,marginTop:4}}>
                <button onClick={()=>setEditArticle(null)} style={{flex:1,padding:"12px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:10,fontWeight:600,cursor:"pointer"}}>Annuler</button>
                <button onClick={handleSave} disabled={saving} style={{flex:2,padding:"12px",background:saving?"var(--bg-8a9ab8)":"var(--bg-1e2330)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,fontWeight:700,cursor:"pointer",fontSize:14}}>
                  {saving?"⏳ Enregistrement…":"💾 Enregistrer"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Modal confirmation suppression stock */}
      {confirmDelete&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000}}>
          <div style={{background:"var(--bg-ffffff)",borderRadius:20,padding:28,width:"min(96vw,400px)",boxShadow:"0 20px 60px rgba(0,0,0,0.2)",textAlign:"center"}}>
            <div style={{fontSize:44,marginBottom:12}}>🗑️</div>
            <h3 style={{fontSize:17,fontWeight:800,color:"var(--fg-1a1a1a)",marginBottom:8}}>Réinitialiser cet article ?</h3>
            <p style={{fontSize:13,color:"var(--fg-555555)",fontWeight:600,marginBottom:6}}>{confirmDelete.name}</p>
            <p style={{fontSize:12,color:"var(--fg-8a9ab8)",marginBottom:20}}>Les modifications de stock, emplacement et prix seront supprimées. L'article reviendra à ses valeurs d'origine du catalogue.</p>
            <MessageErreur message={erreurDelete} style={{marginBottom:14}}/>
            <div style={{display:"flex",gap:10}}>
              <button onClick={()=>{setConfirmDelete(null);setErreurDelete("");}} style={{flex:1,padding:"12px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:10,fontWeight:600,cursor:"pointer",fontSize:14}}>Annuler</button>
              <button onClick={()=>handleDeleteStock(confirmDelete)} disabled={deleting} style={{flex:1,padding:"12px",background:deleting?"var(--bg-8a9ab8)":"var(--bg-dc2626)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,fontWeight:700,cursor:deleting?"not-allowed":"pointer",fontSize:14}}>{deleting?"⏳ Suppression…":"🗑 Réinitialiser"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── GESTION FIFO ──────────────────────────────────────────────────────────────
function GestionFIFO({ products, siteId, stockOverrides }) {
  const [onglet, setOnglet] = useState("lots");
  const [search, setSearch] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [selectedArticle, setSelectedArticle] = useState(null);
  const [lots, setLots] = useState([]);
  const [allLots, setAllLots] = useState([]);
  const [loadingLots, setLoadingLots] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ dateAchat: new Date().toISOString().split("T")[0], qty: "", prixUnitaire: "", fournisseur: "", referenceBon: "", notes: "" });
  const [filterSearch, setFilterSearch] = useState("");

  useEffect(() => {
    getAllLots(siteId).then(data => setAllLots(data));
  }, []);

  const handleSearch = v => {
    setSearch(v); setSelectedArticle(null); setLots([]);
    if (v.length < 2) { setSuggestions([]); return; }
    const s = v.toLowerCase();
    setSuggestions((products||[]).filter(p => (p.name||"").toLowerCase().includes(s) || (p.id||"").toLowerCase().includes(s)).slice(0, 8));
  };

  const selectArticle = async p => {
    setSelectedArticle(p); setSearch(p.name); setSuggestions([]);
    setLoadingLots(true);
    const data = await getLotsArticle(p.id, siteId);
    setLots(data); setLoadingLots(false);
  };

  const handleAddLot = async () => {
    if (!selectedArticle || !form.qty || !form.prixUnitaire || !form.dateAchat) return;
    const { valeur: qtyLot, erreur: refusQty } = analyserQuantite(form.qty, { positif: true });
    if (refusQty) { alert(`Quantité : ${refusQty}.`); return; }
    setSaving(true);
    const saved = await addLotAchat({
      siteId,
      articleId: selectedArticle.id,
      articleName: selectedArticle.name,
      fournisseur: form.fournisseur || selectedArticle.fournisseur,
      dateAchat: form.dateAchat,
      qty: qtyLot,
      prixUnitaire: parseFloat(form.prixUnitaire),
      devise: "EUR",
      referenceBon: form.referenceBon,
      notes: form.notes,
    });
    setSaving(false);
    if (!saved) { alert("Lot non enregistré. Votre saisie est conservée."); return; }
    setLots(prev => [...prev, saved].sort((a, b) => new Date(a.date_achat) - new Date(b.date_achat)));
    setAllLots(prev => [saved, ...prev]);
    setForm({ dateAchat: new Date().toISOString().split("T")[0], qty: "", prixUnitaire: "", fournisseur: "", referenceBon: "", notes: "" });
    setShowForm(false);
  };

  const handleDelete = async (id) => {
    if (!confirm("Supprimer ce lot ?")) return;
    if (!await deleteLotAchat(id)) { alert("Lot non supprimé : la base a refusé."); return; }
    setLots(prev => prev.filter(l => l.id !== id));
    setAllLots(prev => prev.filter(l => l.id !== id));
  };

  // Stats FIFO de l'article sélectionné
  const lotsOuverts = lots.filter(l => !l.clos && l.qty_restante > 0);
  const lotsClos = lots.filter(l => l.clos || l.qty_restante === 0);
  const qtyDisponible = sommeQuantites(lotsOuverts.map(l => l.qty_restante));
  const valeurLots = valoriser(lotsOuverts.map(l => [l.qty_restante, prixLot(l.prix_unitaire)]));
  const valeurArticle = selectedArticle && valoriserStock([{ ...selectedArticle, stock: stockOverrides[selectedArticle.id] ?? selectedArticle.stock ?? 0 }], lots);
  const noteArticle = !valeurArticle ? "" : valeurArticle.manquants ? "une partie est sans prix" : valeurArticle.auCatalogue ? "en partie ou en entier au prix catalogue" : "";
  const prixMoyen = valeurLots.quantiteConnue > 0 ? valeurLots.total / valeurLots.quantiteConnue : lotsOuverts.length ? null : 0;
  const prochainLot = lotsOuverts[0];

  // Stats globales
  const totalLots = allLots.filter(l => !l.clos).length;
  const filteredAll = allLots.filter(l => {
    if (!filterSearch) return true;
    const s = filterSearch.toLowerCase();
    return l.article_name.toLowerCase().includes(s) || l.article_id.toLowerCase().includes(s) || (l.fournisseur || "").toLowerCase().includes(s);
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 900, color: "var(--fg-1a1a1a)", margin: 0 }}>Lots d'achat — Méthode FIFO</h1>
          <p style={{ color: "var(--fg-6b7280)", fontSize: 13, margin: "4px 0 0" }}>Premier Entré, Premier Sorti · {totalLots} lots ouverts</p>
        </div>
        {selectedArticle && (
          <div style={{ display: "flex", gap: 8 }}>
            {/* « Consommer FIFO » retiré : le reste d'un lot n'est modifié que par une sortie de stock (serveur). */}
            <button onClick={() => setShowForm(true)} style={{ background: "var(--bg-1e2330)", color: "var(--fg-ffffff)", border: "none", borderRadius: 10, padding: "9px 18px", fontWeight: 700, cursor: "pointer", fontSize: 13 }}>+ Nouveau lot d'achat</button>
          </div>
        )}
      </div>

      {/* Tabs */}
      <div style={{ display: "flex", gap: 0, background: "var(--bg-ffffff)", borderRadius: 12, border: "1px solid var(--bd-e0e0d8)", overflow: "hidden" }}>
        {[{ v: "lots", l: "🏷️ Par référence" }, { v: "global", l: "📋 Tous les lots" }].map(t => (
          <button key={t.v} onClick={() => setOnglet(t.v)} style={{ flex: 1, padding: "11px", border: "none", background: onglet === t.v ? "var(--bg-1e2330)" : "transparent", color: onglet === t.v ? "var(--fg-ffffff)" : "var(--fg-6b7280)", fontWeight: onglet === t.v ? 700 : 500, cursor: "pointer", fontSize: 13, fontFamily: "'DM Sans',sans-serif" }}>{t.l}</button>
        ))}
      </div>

      {/* PAR RÉFÉRENCE */}
      {onglet === "lots" && (
        <div style={{ display: "grid", gridTemplateColumns: "340px 1fr", gap: 18, alignItems: "start" }}>
          {/* Sélecteur article */}
          <div style={{ background: "var(--bg-ffffff)", borderRadius: 16, border: "1px solid var(--bd-e0e0d8)", padding: 20 }}>
            <h3 style={{ fontSize: 14, fontWeight: 800, color: "var(--fg-1a1a1a)", marginBottom: 14 }}>🔍 Choisir une référence</h3>
            <div style={{ position: "relative", marginBottom: 14 }}>
              <input value={search} onChange={e => handleSearch(e.target.value)} placeholder="Rechercher SKU, nom…"
                style={{ width: "100%", padding: "10px 13px", border: `1px solid ${selectedArticle ? "var(--bd-10b981)" : "var(--bd-e0e0d8)"}`, borderRadius: 10, fontSize: 13, outline: "none", boxSizing: "border-box" }} />
              {suggestions.length > 0 && (
                <div style={{ position: "absolute", top: "100%", left: 0, right: 0, background: "var(--bg-ffffff)", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, boxShadow: "0 8px 24px rgba(0,0,0,0.1)", zIndex: 100, overflow: "hidden", marginTop: 4 }}>
                  {suggestions.map((p, i) => (
                    <div key={`${p.id} ${i}`} onClick={() => selectArticle(p)} style={{ padding: "9px 14px", cursor: "pointer", borderBottom: "1px solid var(--bd-f3f4f6)" }}
                      onMouseEnter={e => e.currentTarget.style.background = "#f9fafb"} onMouseLeave={e => e.currentTarget.style.background = "#fff"}>
                      <div style={{ fontWeight: 600, fontSize: 13, color: "var(--fg-1a1a1a)" }}>{p.name}</div>
                      <div style={{ fontSize: 11, color: "var(--fg-6b7280)" }}>{p.id} · {p.fournisseur || "—"}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {selectedArticle && (
              <>
                <div style={{ background: "var(--bg-f9fafb)", borderRadius: 10, padding: "12px 14px", marginBottom: 16, border: "1px solid var(--bd-e0e0d8)" }}>
                  <div style={{ fontWeight: 800, fontSize: 13, color: "var(--fg-1a1a1a)", marginBottom: 6 }}>{selectedArticle.name}</div>
                  <div style={{ fontSize: 12, color: "var(--fg-6b7280)" }}>{selectedArticle.id} · {selectedArticle.fournisseur || "—"}</div>
                </div>

                {/* Stats FIFO */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 14 }}>
                  {[
                    { l: "Qté disponible", v: qtyDisponible, c: "#059669" },
                    { l: noteArticle ? `Valeur stock, ${noteArticle}` : "Valeur stock", v: formatPrix(valeurArticle?.total), c: "#3b82f6" },
                    { l: valeurLots.manquants ? "Prix moyen des lots au prix connu" : "Prix moyen FIFO", v: formatPrix(prixMoyen, 4), c: "#7c3aed" },
                    { l: "Lots ouverts", v: lotsOuverts.length, c: "#d97706" },
                  ].map(s => (
                    <div key={s.l} style={{ background: "var(--bg-f9fafb)", borderRadius: 9, padding: "10px 12px", border: "1px solid var(--bd-e0e0d8)" }}>
                      <div style={{ fontSize: 16, fontWeight: 900, color: s.c }}>{s.v}</div>
                      <div style={{ fontSize: 10, color: "var(--fg-8a9ab8)", marginTop: 2 }}>{s.l}</div>
                    </div>
                  ))}
                </div>

                {prochainLot && (
                  <div style={{ background: "var(--bg-fef3c7)", borderRadius: 10, padding: "10px 13px", border: "1px solid var(--bd-fde68a)", fontSize: 12 }}>
                    <div style={{ fontWeight: 700, color: "var(--fg-92400e)", marginBottom: 3 }}>⏭ Prochain lot FIFO à consommer</div>
                    <div style={{ color: "var(--fg-78350f)" }}>📅 {dateLot(prochainLot)} · <strong>{formatQuantite(prochainLot.qty_restante)}</strong> unités, <strong>{formatPrix(prochainLot.prix_unitaire, 4)}</strong></div>
                    <div style={{ color: "var(--fg-92400e)", marginTop: 2 }}>{prochainLot.fournisseur || "—"} {prochainLot.reference_bon && `· ${prochainLot.reference_bon}`}</div>
                  </div>
                )}
              </>
            )}

            {!selectedArticle && (
              <div style={{ textAlign: "center", padding: 30, color: "var(--fg-8a9ab8)", fontSize: 13 }}>
                <div style={{ fontSize: 32, marginBottom: 8 }}>🏷️</div>
                Recherchez une référence pour voir ses lots d'achat
              </div>
            )}
          </div>

          {/* Liste des lots */}
          <div>
            {!selectedArticle ? (
              <div style={{ background: "var(--bg-ffffff)", borderRadius: 16, border: "1px solid var(--bd-e0e0d8)", padding: 40, textAlign: "center", color: "var(--fg-8a9ab8)" }}>
                <div style={{ fontSize: 40, marginBottom: 10 }}>📦</div>
                <div style={{ fontWeight: 700, fontSize: 15, color: "var(--fg-555555)" }}>Sélectionnez une référence</div>
              </div>
            ) : loadingLots ? <Spinner /> : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {lots.length === 0 ? (
                  <div style={{ background: "var(--bg-ffffff)", borderRadius: 14, border: "1px solid var(--bd-e0e0d8)", padding: 40, textAlign: "center" }}>
                    <div style={{ fontSize: 36, marginBottom: 10 }}>🏷️</div>
                    <div style={{ fontWeight: 700, color: "var(--fg-555555)", marginBottom: 8 }}>Aucun lot d'achat</div>
                    <div style={{ color: "var(--fg-8a9ab8)", fontSize: 13, marginBottom: 16 }}>Ajoutez le premier lot d'achat pour cette référence</div>
                    <button onClick={() => setShowForm(true)} style={{ padding: "10px 20px", background: "var(--bg-1e2330)", color: "var(--fg-ffffff)", border: "none", borderRadius: 10, fontWeight: 700, cursor: "pointer", fontSize: 13 }}>+ Ajouter un lot</button>
                  </div>
                ) : lots.map((lot, i) => {
                  const isClos = lot.clos || lot.qty_restante === 0;
                  const pctRestant = Math.round((lot.qty_restante / lot.qty_initiale) * 100);
                  const valeur = prixLot(lot.prix_unitaire) === null ? null : lot.qty_restante * lot.prix_unitaire;
                  const isNext = !isClos && i === lots.findIndex(l => !l.clos && l.qty_restante > 0);
                  return (
                    <div key={lot.id} style={{ background: "var(--bg-ffffff)", borderRadius: 14, border: `2px solid ${isNext ? "var(--bd-f59e0b)" : isClos ? "var(--bd-f3f4f6)" : "var(--bd-e0e0d8)"}`, padding: "16px 20px", opacity: isClos ? 0.65 : 1 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
                        <div>
                          <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 4, flexWrap: "wrap" }}>
                            {isNext && <span style={{ background: "var(--bg-fef3c7)", color: "var(--fg-92400e)", padding: "2px 8px", borderRadius: 99, fontSize: 10, fontWeight: 700 }}>⏭ PROCHAIN FIFO</span>}
                            {isClos && <span style={{ background: "var(--bg-f3f4f6)", color: "var(--fg-8a9ab8)", padding: "2px 8px", borderRadius: 99, fontSize: 10, fontWeight: 700 }}>✅ ÉPUISÉ</span>}
                            <span style={{ fontFamily: "monospace", fontSize: 12, color: "var(--fg-6b7280)" }}>📅 {dateLot(lot)}</span>
                          </div>
                          <div style={{ fontSize: 13, color: "var(--fg-555555)" }}>
                            {lot.fournisseur && <span>🏭 {lot.fournisseur}</span>}
                            {lot.reference_bon && <span style={{ marginLeft: 8 }}>📄 {lot.reference_bon}</span>}
                          </div>
                          {lot.notes && <div style={{ fontSize: 12, color: "var(--fg-8a9ab8)", marginTop: 2, fontStyle: "italic" }}>{lot.notes}</div>}
                        </div>
                        <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
                          <div style={{ textAlign: "center" }}>
                            <div style={{ fontSize: 22, fontWeight: 900, color: isClos ? "var(--fg-8a9ab8)" : "var(--fg-059669)" }}>{formatQuantite(lot.qty_restante)}</div>
                            <div style={{ fontSize: 10, color: "var(--fg-8a9ab8)" }}>/ {formatQuantite(lot.qty_initiale)} restantes</div>
                          </div>
                          <div style={{ textAlign: "center" }}>
                            <div style={{ fontSize: 18, fontWeight: 900, color: "var(--fg-3b82f6)" }}>{formatPrix(lot.prix_unitaire, 4)}</div>
                            <div style={{ fontSize: 10, color: "var(--fg-8a9ab8)" }}>prix unitaire</div>
                          </div>
                          <div style={{ textAlign: "center" }}>
                            <div style={{ fontSize: 14, fontWeight: 700, color: "var(--fg-7c3aed)" }}>{formatPrix(valeur)}</div>
                            <div style={{ fontSize: 10, color: "var(--fg-8a9ab8)" }}>valeur restante</div>
                          </div>
                          {!isClos && <button onClick={() => handleDelete(lot.id)} style={{ padding: "5px 9px", background: "var(--bg-fee2e2)", border: "none", borderRadius: 7, cursor: "pointer", color: "var(--fg-dc2626)", fontSize: 12 }}>🗑</button>}
                        </div>
                      </div>
                      <div style={{ background: "var(--bg-f3f4f6)", borderRadius: 99, height: 8, overflow: "hidden" }}>
                        <div style={{ width: `${pctRestant}%`, height: "100%", borderRadius: 99, background: isClos ? "var(--bg-d1d5db)" : isNext ? "var(--bg-f59e0b)" : "var(--bg-3b82f6)", transition: "width 0.5s" }} />
                      </div>
                      <div style={{ fontSize: 11, color: "var(--fg-8a9ab8)", marginTop: 4 }}>{pctRestant}% restant · {estLotRendu(lot) ? "Rendu" : "Acheté"} {formatQuantite(lot.qty_initiale)} unités</div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TOUS LES LOTS */}
      {onglet === "global" && (
        <div>
          <input value={filterSearch} onChange={e => setFilterSearch(e.target.value)} placeholder="🔍 Rechercher article, fournisseur…"
            style={{ width: "100%", padding: "10px 16px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, fontSize: 13, outline: "none", marginBottom: 14 }} />
          <div style={{ background: "var(--bg-ffffff)", borderRadius: 14, border: "1px solid var(--bd-e0e0d8)", overflow: "hidden" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead><tr style={{ background: "var(--bg-1e2330)" }}>
                {["Date achat", "Article", "Fournisseur", "Qté achetée", "Qté restante", "Prix unitaire", "Valeur restante", "Statut"].map(h => (
                  <th key={h} style={{ padding: "10px 13px", textAlign: "left", fontSize: 10, fontWeight: 700, color: "var(--fg-8a9ab8)", textTransform: "uppercase", letterSpacing: 0.5, whiteSpace: "nowrap" }}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {filteredAll.map((lot, i) => {
                  const isClos = lot.clos || lot.qty_restante === 0;
                  const valeur = prixLot(lot.prix_unitaire) === null ? null : lot.qty_restante * lot.prix_unitaire;
                  return (
                    <tr key={lot.id} style={{ borderBottom: "1px solid var(--bd-f3f4f6)", background: i % 2 === 0 ? "var(--bg-ffffff)" : "var(--bg-fafafa)", opacity: isClos ? 0.6 : 1 }}>
                      <td style={{ padding: "10px 13px", fontSize: 12, color: "var(--fg-555555)", whiteSpace: "nowrap" }}>{dateLot(lot)}</td>
                      <td style={{ padding: "10px 13px", maxWidth: 220 }}>
                        <div style={{ fontWeight: 600, fontSize: 12, color: "var(--fg-1a1a1a)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{lot.article_name}</div>
                        <div style={{ fontSize: 10, color: "var(--fg-8a9ab8)" }}>{lot.article_id}</div>
                      </td>
                      <td style={{ padding: "10px 13px", fontSize: 12, color: "var(--fg-6b7280)" }}>{lot.fournisseur || "—"}</td>
                      <td style={{ padding: "10px 13px", textAlign: "center", fontWeight: 700, color: "var(--fg-555555)" }}>{formatQuantite(lot.qty_initiale)}</td>
                      <td style={{ padding: "10px 13px", textAlign: "center" }}>
                        <span style={{ fontWeight: 900, fontSize: 15, color: isClos ? "var(--fg-8a9ab8)" : "var(--fg-059669)" }}>{formatQuantite(lot.qty_restante)}</span>
                      </td>
                      <td style={{ padding: "10px 13px", textAlign: "right", fontWeight: 700, color: "var(--fg-3b82f6)" }}>{formatPrix(lot.prix_unitaire, 4)}</td>
                      <td style={{ padding: "10px 13px", textAlign: "right", fontWeight: 600, color: "var(--fg-7c3aed)" }}>{formatPrix(valeur)}</td>
                      <td style={{ padding: "10px 13px" }}>
                        <span style={{ background: isClos ? "var(--bg-f3f4f6)" : "var(--bg-d1fae5)", color: isClos ? "var(--fg-8a9ab8)" : "var(--fg-065f46)", padding: "2px 8px", borderRadius: 99, fontSize: 10, fontWeight: 700 }}>
                          {isClos ? "✅ Épuisé" : "🟢 Ouvert"}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {filteredAll.length === 0 && <div style={{ padding: 30, textAlign: "center", color: "var(--fg-8a9ab8)", fontSize: 13 }}>Aucun lot trouvé</div>}
          </div>
        </div>
      )}

      {/* Modal Nouveau lot */}
      {showForm && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, backdropFilter: "blur(2px)" }}>
          <div style={{ background: "var(--bg-ffffff)", borderRadius: 20, padding: 30, width: "min(96vw,480px)", boxShadow: "0 20px 60px rgba(0,0,0,0.2)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
              <h2 style={{ fontSize: 17, fontWeight: 800, color: "var(--fg-1a1a1a)", margin: 0 }}>🏷️ Nouveau lot d'achat</h2>
              <button onClick={() => setShowForm(false)} style={{ background: "var(--bg-f3f4f6)", border: "none", borderRadius: 8, padding: "6px 12px", cursor: "pointer", fontSize: 15 }}>✕</button>
            </div>
            <div style={{ background: "var(--bg-f0fdf4)", borderRadius: 10, padding: "10px 14px", marginBottom: 16, fontSize: 13, color: "var(--fg-065f46)", fontWeight: 600 }}>
              📦 {selectedArticle?.name}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div>
                  <label style={{ fontSize: 12, fontWeight: 600, color: "var(--fg-555555)", display: "block", marginBottom: 5 }}>Date d'achat *</label>
                  <input type="date" value={form.dateAchat} onChange={e => setForm(p => ({ ...p, dateAchat: e.target.value }))}
                    style={{ width: "100%", padding: "10px 13px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, fontSize: 13, outline: "none", boxSizing: "border-box" }} />
                </div>
                <div>
                  <label style={{ fontSize: 12, fontWeight: 600, color: "var(--fg-555555)", display: "block", marginBottom: 5 }}>Quantité achetée *</label>
                  <input type="text" inputMode="decimal" value={form.qty} onChange={e => setForm(p => ({ ...p, qty: e.target.value }))} placeholder="Ex: 5"
                    style={{ width: "100%", padding: "10px 13px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, fontSize: 16, fontWeight: 700, outline: "none", boxSizing: "border-box" }} />
                </div>
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, color: "var(--fg-555555)", display: "block", marginBottom: 5 }}>Prix unitaire HT (€) *</label>
                <input type="number" step="0.0001" min="0" value={form.prixUnitaire} onChange={e => setForm(p => ({ ...p, prixUnitaire: e.target.value }))} placeholder="Ex: 15.00"
                  style={{ width: "100%", padding: "12px 13px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, fontSize: 18, fontWeight: 900, color: "var(--fg-3b82f6)", outline: "none", boxSizing: "border-box" }} />
                {form.qty && form.prixUnitaire && (
                  <div style={{ marginTop: 5, fontSize: 12, color: "var(--fg-059669)", fontWeight: 600 }}>
                    💶 Valeur totale du lot : {formatDecimal(lireQuantite(form.qty) * parseFloat(form.prixUnitaire || 0), 2)} €
                  </div>
                )}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div>
                  <label style={{ fontSize: 12, fontWeight: 600, color: "var(--fg-555555)", display: "block", marginBottom: 5 }}>Fournisseur</label>
                  <input value={form.fournisseur} onChange={e => setForm(p => ({ ...p, fournisseur: e.target.value }))} placeholder={selectedArticle?.fournisseur || "Fournisseur"}
                    style={{ width: "100%", padding: "10px 13px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, fontSize: 13, outline: "none", boxSizing: "border-box" }} />
                </div>
                <div>
                  <label style={{ fontSize: 12, fontWeight: 600, color: "var(--fg-555555)", display: "block", marginBottom: 5 }}>N° bon de commande</label>
                  <input value={form.referenceBon} onChange={e => setForm(p => ({ ...p, referenceBon: e.target.value }))} placeholder="BC-2026-001"
                    style={{ width: "100%", padding: "10px 13px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, fontSize: 13, outline: "none", boxSizing: "border-box" }} />
                </div>
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, color: "var(--fg-555555)", display: "block", marginBottom: 5 }}>Notes</label>
                <input value={form.notes} onChange={e => setForm(p => ({ ...p, notes: e.target.value }))} placeholder="Remarques, conditions…"
                  style={{ width: "100%", padding: "10px 13px", border: "1px solid var(--bd-e0e0d8)", borderRadius: 10, fontSize: 13, outline: "none", boxSizing: "border-box" }} />
              </div>
              <div style={{ display: "flex", gap: 10, marginTop: 4 }}>
                <button onClick={() => setShowForm(false)} style={{ flex: 1, padding: "12px", background: "var(--bg-f3f4f6)", border: "none", borderRadius: 10, fontWeight: 600, cursor: "pointer" }}>Annuler</button>
                <button onClick={handleAddLot} disabled={saving || !form.qty || !form.prixUnitaire || !form.dateAchat}
                  style={{ flex: 2, padding: "12px", background: form.qty && form.prixUnitaire ? "var(--bg-1e2330)" : "var(--bg-e0e0d8)", color: form.qty && form.prixUnitaire ? "var(--fg-ffffff)" : "var(--fg-8a9ab8)", border: "none", borderRadius: 10, fontWeight: 700, cursor: form.qty && form.prixUnitaire ? "pointer" : "not-allowed", fontSize: 14 }}>
                  {saving ? "⏳ Enregistrement…" : "🏷️ Ajouter ce lot"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

// ── ORDRES DE RÉPARATION ──────────────────────────────────────────────────────
// ── ÉQUIVALENCES ──────────────────────────────────────────────────────────────
// ── GESTION DES PRIX ──────────────────────────────────────────────────────────
function GestionPrix({ prixFournisseurs, setPrixFournisseurs, historiquePrix, setHistoriquePrix, products }) {
  const [onglet,setOnglet]=useState("comparaison");
  const [search,setSearch]=useState("");
  const [selectedArticle,setSelectedArticle]=useState(null);
  const [suggestions,setSuggestions]=useState([]);
  const [showForm,setShowForm]=useState(false);
  const [showImport,setShowImport]=useState(false);
  const [saving,setSaving]=useState(false);
  const [filterSearch,setFilterSearch]=useState("");
  const [form,setForm]=useState({fournisseur:"",prixHT:"",devise:"EUR",delaiLivraison:"",quantiteMin:"1",notes:""});

  const handleSearchArticle = v => {
    setSearch(v); setSelectedArticle(null);
    if(v.length<2){setSuggestions([]);return;}
    const s=v.toLowerCase();
    setSuggestions((products||[]).filter(p=>(p.name||"").toLowerCase().includes(s)||(p.id||"").toLowerCase().includes(s)).slice(0,7));
  };

  const handleAddPrix = async () => {
    if(!selectedArticle||!form.fournisseur||!form.prixHT) return;
    const refusMin=avisQuantite(form.quantiteMin,{positif:true});
    if(refusMin){alert(`Quantité minimum : ${refusMin}.`);return;}
    setSaving(true);
    const nouveauPrix=parseFloat(form.prixHT);
    const existing=prixFournisseurs.find(p=>p.article_id===selectedArticle.id&&p.fournisseur===form.fournisseur);
    if(existing) {
      await addHistoriquePrix({articleId:selectedArticle.id,articleName:selectedArticle.name,fournisseur:form.fournisseur,ancienPrix:existing.prix_ht,nouveauPrix,motif:"Mise à jour manuelle"});
      await updatePrixFournisseur(existing.id,{prix_ht:nouveauPrix,devise:form.devise,delai_livraison:parseInt(form.delaiLivraison)||0,quantite_min:(lireQuantite(form.quantiteMin)||1),notes:form.notes});
      setPrixFournisseurs(prev=>prev.map(p=>p.id===existing.id?{...p,prix_ht:nouveauPrix,devise:form.devise,delai_livraison:parseInt(form.delaiLivraison)||0,quantite_min:(lireQuantite(form.quantiteMin)||1),notes:form.notes}:p));
      setHistoriquePrix(prev=>[{id:Date.now(),created_at:new Date().toISOString(),article_id:selectedArticle.id,article_name:selectedArticle.name,fournisseur:form.fournisseur,ancien_prix:existing.prix_ht,nouveau_prix:nouveauPrix,motif:"Mise à jour manuelle"},...prev]);
    } else {
      const saved=await addPrixFournisseur({articleId:selectedArticle.id,articleName:selectedArticle.name,fournisseur:form.fournisseur,prixHT:nouveauPrix,devise:form.devise,delaiLivraison:parseInt(form.delaiLivraison)||0,quantiteMin:(lireQuantite(form.quantiteMin)||1),notes:form.notes});
      setPrixFournisseurs(prev=>[saved||{id:Date.now(),created_at:new Date().toISOString(),article_id:selectedArticle.id,article_name:selectedArticle.name,fournisseur:form.fournisseur,prix_ht:nouveauPrix,devise:form.devise,delai_livraison:parseInt(form.delaiLivraison)||0,quantite_min:(lireQuantite(form.quantiteMin)||1),notes:form.notes,actif:true},...prev]);
      await addHistoriquePrix({articleId:selectedArticle.id,articleName:selectedArticle.name,fournisseur:form.fournisseur,ancienPrix:null,nouveauPrix,motif:"Nouveau prix saisi"});
      setHistoriquePrix(prev=>[{id:Date.now(),created_at:new Date().toISOString(),article_id:selectedArticle.id,article_name:selectedArticle.name,fournisseur:form.fournisseur,ancien_prix:null,nouveau_prix:nouveauPrix,motif:"Nouveau prix saisi"},...prev]);
    }
    setForm({fournisseur:"",prixHT:"",devise:"EUR",delaiLivraison:"",quantiteMin:"1",notes:""});
    setShowForm(false); setSaving(false);
  };

  const handleDelete = async (id) => {
    if(!confirm("Supprimer ce prix ?")) return;
    await deletePrixFournisseur(id);
    setPrixFournisseurs(prev=>prev.filter(p=>p.id!==id));
  };

  const handleExportExcel = async () => {
    const XLSX = await import("xlsx");
    const rows = prixFournisseurs.map(p=>({
      "SKU": p.article_id,
      "Article": p.article_name,
      "Fournisseur": p.fournisseur,
      "Prix HT": p.prix_ht,
      "Devise": p.devise||"EUR",
      "Délai (j)": p.delai_livraison||0,
      "Qté min": p.quantite_min||1,
      "Notes": p.notes||"",
      "Date mise à jour": new Date(p.created_at).toLocaleDateString("fr-FR"),
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = largeursColonnes([Object.keys(rows[0]||{}),...rows.map(r=>Object.values(r))]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Prix fournisseurs");
    XLSX.writeFile(wb, `prix_fournisseurs_${new Date().toISOString().slice(0,10)}.xlsx`);
  };

  const handleImportExcel = async (e) => {
    const champ=e.target, file=champ.files[0];
    if(!file||saving) return;
    if(tooLarge(file)){alert("Fichier trop volumineux (max 8 Mo).");champ.value="";return;}
    setSaving(true);
    try {
      const XLSX=await import("xlsx");
      const wb=ouvrirClasseur(XLSX,await file.arrayBuffer());
      const {prix,erreurs}=analyserPrixFournisseurs(XLSX,wb.Sheets[wb.SheetNames[0]],products||[]);
      if(erreurs.length) throw new Error(`rien n'a été importé.\n${erreurs.slice(0,15).join("\n")}${erreurs.length>15?`\n… et ${erreurs.length-15} autre(s)`:""}`);
      const refusees=[];
      for(const p of prix) {
        const saved=await addPrixFournisseur(p).catch(()=>null);
        if(saved) setPrixFournisseurs(prev=>[saved,...prev]); else refusees.push(p.ligne);
      }
      if(refusees.length) alert(`⚠️ ${prix.length-refusees.length} prix enregistrés, ${refusees.length} non confirmés par la base (lignes ${refusees.join(", ")}). Ne réimportez que ces lignes.`);
      else { alert(`✅ ${prix.length} prix importés`); setShowImport(false); }
    } catch(err) { alert("Import : "+err.message); }
    champ.value=""; setSaving(false);
  };

  // Grouper les prix par article pour comparaison
  const grouped={};
  prixFournisseurs.forEach(p=>{
    if(!grouped[p.article_id]) grouped[p.article_id]={articleId:p.article_id,articleName:p.article_name,prix:[]};
    grouped[p.article_id].prix.push(p);
  });

  const groupesFiltres=Object.values(grouped).filter(g=>{
    if(!filterSearch) return true;
    const s=filterSearch.toLowerCase();
    return g.articleName.toLowerCase().includes(s)||g.articleId.toLowerCase().includes(s)||g.prix.some(p=>p.fournisseur.toLowerCase().includes(s));
  });

  const histFiltre=historiquePrix.filter(h=>{
    if(!filterSearch) return true;
    const s=filterSearch.toLowerCase();
    return h.article_name.toLowerCase().includes(s)||h.fournisseur.toLowerCase().includes(s);
  }).slice(0,100);

  const totalPrix=prixFournisseurs.length;
  const articlesAvecMultiPrix=Object.values(grouped).filter(g=>g.prix.length>1).length;
  const economiesPotentielles=Object.values(grouped).filter(g=>g.prix.length>1).reduce((acc,g)=>{
    const prices=g.prix.map(p=>p.prix_ht);
    return acc+(Math.max(...prices)-Math.min(...prices));
  },0);

  return (
    <div style={{display:"flex",flexDirection:"column",gap:20}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
        <div>
          <h1 style={{fontSize:22,fontWeight:900,color:"var(--fg-1a1a1a)",margin:0}}>Gestion des prix</h1>
          <p style={{color:"var(--fg-6b7280)",fontSize:13,margin:"4px 0 0"}}>{totalPrix} prix enregistrés · {articlesAvecMultiPrix} articles avec plusieurs fournisseurs</p>
        </div>
        <div style={{display:"flex",gap:8}}>
          <button onClick={()=>setShowImport(true)} style={{padding:"9px 16px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:10,fontWeight:600,cursor:"pointer",fontSize:13,color:"var(--fg-555555)"}}>📊 Import Excel</button>
          <button onClick={handleExportExcel} disabled={prixFournisseurs.length===0} style={{padding:"9px 16px",background:"var(--bg-f0fdf4)",border:"1px solid var(--bd-bbf7d0)",borderRadius:10,fontWeight:600,cursor:prixFournisseurs.length===0?"not-allowed":"pointer",fontSize:13,color:"var(--fg-065f46)",opacity:prixFournisseurs.length===0?0.5:1}}>⬇️ Export Excel</button>
          <button onClick={()=>setShowForm(true)} style={{background:"var(--bg-1e2330)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,padding:"9px 18px",fontWeight:700,cursor:"pointer",fontSize:13}}>+ Ajouter un prix</button>
        </div>
      </div>

      {/* KPIs */}
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(160px,1fr))",gap:12}}>
        {[
          {label:"Prix enregistrés",value:totalPrix,icon:"💶",color:"var(--fg-1a1a1a)"},
          {label:"Articles multi-fourn.",value:articlesAvecMultiPrix,icon:"🏭",color:"var(--fg-3b82f6)"},
          {label:"Écart max potentiel",value:formatDecimal(economiesPotentielles, 2)+" €",icon:"📉",color:"var(--fg-059669)"},
          {label:"Variations historiques",value:historiquePrix.length,icon:"📈",color:"var(--fg-7c3aed)"},
        ].map((k,i)=>(
          <div key={i} style={{background:"var(--bg-ffffff)",borderRadius:14,padding:"16px 18px",border:"1px solid var(--bd-e0e0d8)"}}>
            <div style={{fontSize:22,marginBottom:6}}>{k.icon}</div>
            <div style={{fontSize:20,fontWeight:900,color:k.color}}>{k.value}</div>
            <div style={{fontSize:12,color:"var(--fg-6b7280)",marginTop:3}}>{k.label}</div>
          </div>
        ))}
      </div>

      {/* Onglets */}
      <div style={{display:"flex",gap:8,borderBottom:"2px solid var(--bd-e0e0d8)",paddingBottom:0}}>
        {[{v:"comparaison",l:"🏭 Comparaison fournisseurs"},{v:"historique",l:"📈 Historique des prix"}].map(t=>(
          <button key={t.v} onClick={()=>setOnglet(t.v)} style={{padding:"10px 18px",borderRadius:"10px 10px 0 0",border:"none",background:onglet===t.v?"var(--bg-1e2330)":"transparent",color:onglet===t.v?"var(--fg-ffffff)":"var(--fg-6b7280)",fontWeight:onglet===t.v?700:500,cursor:"pointer",fontSize:13,marginBottom:-2,borderBottom:onglet===t.v?"2px solid var(--bd-1e2330)":"none"}}>{t.l}</button>
        ))}
      </div>

      <input value={filterSearch} onChange={e=>setFilterSearch(e.target.value)} placeholder="🔍  Rechercher article, fournisseur…" style={{padding:"10px 16px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none"}}/>

      {/* Comparaison fournisseurs */}
      {onglet==="comparaison"&&(
        <div style={{display:"flex",flexDirection:"column",gap:12}}>
          {groupesFiltres.length===0?(
            <div style={{background:"var(--bg-ffffff)",borderRadius:14,border:"1px solid var(--bd-e0e0d8)",padding:50,textAlign:"center"}}>
              <div style={{fontSize:40,marginBottom:12}}>💶</div>
              <div style={{fontWeight:700,fontSize:16,color:"var(--fg-555555)",marginBottom:8}}>Aucun prix enregistré</div>
              <div style={{color:"var(--fg-8a9ab8)",fontSize:13,marginBottom:20}}>Ajoutez des prix manuellement ou importez un fichier Excel.</div>
              <button onClick={()=>setShowForm(true)} style={{padding:"10px 24px",background:"var(--bg-1e2330)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,fontWeight:700,cursor:"pointer",fontSize:14}}>+ Ajouter un prix</button>
            </div>
          ):groupesFiltres.map(g=>{
            const minPrix=Math.min(...g.prix.map(p=>p.prix_ht));
            const maxPrix=Math.max(...g.prix.map(p=>p.prix_ht));
            const ecart=maxPrix-minPrix;
            const meilleurfournisseur=g.prix.find(p=>p.prix_ht===minPrix);
            return (
              <div key={g.articleId} style={{background:"var(--bg-ffffff)",borderRadius:14,border:"1px solid var(--bd-e0e0d8)",padding:"18px 22px"}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:14,flexWrap:"wrap",gap:10}}>
                  <div>
                    <div style={{fontWeight:800,fontSize:14,color:"var(--fg-1a1a1a)"}}>{g.articleName}</div>
                    <div style={{fontSize:12,color:"var(--fg-6b7280)",marginTop:2}}>{g.articleId} · {g.prix.length} fournisseur{g.prix.length>1?"s":""}</div>
                  </div>
                  {g.prix.length>1&&(
                    <div style={{background:"var(--bg-f0fdf4)",border:"1px solid var(--bd-bbf7d0)",borderRadius:10,padding:"8px 14px",textAlign:"center"}}>
                      <div style={{fontSize:11,color:"var(--fg-6b7280)"}}>Meilleur prix</div>
                      <div style={{fontSize:18,fontWeight:900,color:"var(--fg-059669)"}}>{formatDecimal(minPrix, 2)} €</div>
                      <div style={{fontSize:11,color:"var(--fg-059669)"}}>{meilleurfournisseur?.fournisseur}</div>
                    </div>
                  )}
                </div>
                <div style={{display:"flex",flexDirection:"column",gap:8}}>
                  {g.prix.sort((a,b)=>a.prix_ht-b.prix_ht).map((p,i)=>{
                    const isBest=p.prix_ht===minPrix&&g.prix.length>1;
                    const isWorst=p.prix_ht===maxPrix&&g.prix.length>1;
                    const barPct=maxPrix>0?Math.round((p.prix_ht/maxPrix)*100):100;
                    return (
                      <div key={p.id} style={{padding:"12px 14px",borderRadius:10,background:isBest?"var(--bg-f0fdf4)":isWorst?"var(--bg-fff1f2)":"var(--bg-f9fafb)",border:`1px solid ${isBest?"var(--bd-bbf7d0)":isWorst?"var(--bd-fecaca)":"var(--bd-e0e0d8)"}`}}>
                        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
                          <div style={{display:"flex",alignItems:"center",gap:10}}>
                            <div style={{fontWeight:700,fontSize:13,color:"var(--fg-1a1a1a)"}}>{p.fournisseur}</div>
                            {isBest&&<span style={{background:"var(--bg-d1fae5)",color:"var(--fg-065f46)",padding:"2px 8px",borderRadius:99,fontSize:10,fontWeight:700}}>✅ Meilleur prix</span>}
                            {isWorst&&g.prix.length>1&&<span style={{background:"var(--bg-fee2e2)",color:"var(--fg-991b1b)",padding:"2px 8px",borderRadius:99,fontSize:10,fontWeight:700}}>⚠️ Plus cher</span>}
                          </div>
                          <div style={{display:"flex",alignItems:"center",gap:12}}>
                            <div style={{textAlign:"right"}}>
                              <div style={{fontSize:20,fontWeight:900,color:isBest?"var(--fg-059669)":isWorst?"var(--fg-dc2626)":"var(--fg-1e2330)"}}>{formatDecimal(p.prix_ht, 2)} <span style={{fontSize:12}}>{p.devise}</span></div>
                              {g.prix.length>1&&!isBest&&<div style={{fontSize:11,color:"var(--fg-dc2626)"}}>+{formatDecimal(p.prix_ht-minPrix, 2)} € vs meilleur</div>}
                            </div>
                            <button onClick={()=>handleDelete(p.id)} style={{padding:"5px 8px",background:"var(--bg-fee2e2)",border:"none",borderRadius:7,cursor:"pointer",color:"var(--fg-dc2626)",fontSize:12}}>🗑</button>
                          </div>
                        </div>
                        <div style={{background:"var(--bg-e0e0d8)",borderRadius:99,height:5,overflow:"hidden"}}>
                          <div style={{width:`${barPct}%`,height:"100%",borderRadius:99,background:isBest?"var(--bg-059669)":isWorst?"var(--bg-dc2626)":"var(--bg-3b82f6)",transition:"width 0.5s"}}/>
                        </div>
                        <div style={{display:"flex",gap:16,marginTop:6,fontSize:11,color:"var(--fg-8a9ab8)"}}>
                          {p.delai_livraison>0&&<span>🚚 Délai : {p.delai_livraison} j</span>}
                          {p.quantite_min>1&&<span>📦 Min : {p.quantite_min} unités</span>}
                          {p.notes&&<span>💬 {p.notes}</span>}
                          <span>Mis à jour : {new Date(p.created_at).toLocaleDateString("fr-FR")}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {g.prix.length>1&&ecart>0&&(
                  <div style={{marginTop:10,padding:"8px 12px",background:"var(--bg-eff6ff)",borderRadius:8,fontSize:12,color:"var(--fg-1e40af)"}}>
                    💡 Économie potentielle en choisissant le meilleur fournisseur : <strong>{formatDecimal(ecart, 2)} €</strong> par unité
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Historique des prix */}
      {onglet==="historique"&&(
        <div style={{background:"var(--bg-ffffff)",borderRadius:14,border:"1px solid var(--bd-e0e0d8)",overflow:"hidden"}}>
          {histFiltre.length===0?(
            <div style={{padding:40,textAlign:"center",color:"var(--fg-8a9ab8)"}}>
              <div style={{fontSize:36,marginBottom:10}}>📈</div>
              <div style={{fontWeight:700,color:"var(--fg-555555)",marginBottom:6}}>Aucun historique</div>
              <div style={{fontSize:13}}>Les variations de prix apparaîtront ici automatiquement.</div>
            </div>
          ):(
            <table style={{width:"100%",borderCollapse:"collapse"}}>
              <thead><tr style={{background:"var(--bg-1e2330)"}}>
                {["Date","Article","Fournisseur","Ancien prix","Nouveau prix","Variation","Motif"].map(h=>(
                  <th key={h} style={{padding:"10px 14px",textAlign:"left",fontSize:11,fontWeight:700,color:"var(--fg-8a9ab8)",textTransform:"uppercase",letterSpacing:0.5,whiteSpace:"nowrap"}}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {histFiltre.map((h,i)=>{
                  const variation=h.ancien_prix?((h.nouveau_prix-h.ancien_prix)/h.ancien_prix*100):null;
                  const hausse=variation&&variation>0;
                  return (
                    <tr key={h.id||i} style={{borderBottom:"1px solid var(--bd-f3f4f6)",background:i%2===0?"var(--bg-ffffff)":"var(--bg-fafafa)"}}>
                      <td style={{padding:"10px 14px",fontSize:11,color:"var(--fg-6b7280)",whiteSpace:"nowrap"}}>{new Date(h.created_at).toLocaleDateString("fr-FR")}</td>
                      <td style={{padding:"10px 14px",maxWidth:200}}>
                        <div style={{fontWeight:600,fontSize:12,color:"var(--fg-1a1a1a)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{h.article_name}</div>
                        <div style={{fontSize:10,color:"var(--fg-8a9ab8)"}}>{h.article_id}</div>
                      </td>
                      <td style={{padding:"10px 14px",fontSize:12,color:"var(--fg-555555)"}}>{h.fournisseur}</td>
                      <td style={{padding:"10px 14px",textAlign:"right",fontSize:13,color:"var(--fg-6b7280)"}}>{h.ancien_prix!=null?formatDecimal(h.ancien_prix, 2)+" €":"—"}</td>
                      <td style={{padding:"10px 14px",textAlign:"right"}}><span style={{fontSize:15,fontWeight:800,color:"var(--fg-1a1a1a)"}}>{formatDecimal(h.nouveau_prix, 2)} €</span></td>
                      <td style={{padding:"10px 14px",textAlign:"center"}}>
                        {variation!=null?(
                          <span style={{background:hausse?"var(--bg-fee2e2)":"var(--bg-d1fae5)",color:hausse?"var(--fg-991b1b)":"var(--fg-065f46)",padding:"3px 8px",borderRadius:99,fontSize:11,fontWeight:700}}>
                            {hausse?"↑":"↓"} {Math.abs(variation).toFixed(1)}%
                          </span>
                        ):<span style={{color:"var(--fg-8a9ab8)",fontSize:12}}>Nouveau</span>}
                      </td>
                      <td style={{padding:"10px 14px",fontSize:12,color:"var(--fg-6b7280)"}}>{h.motif||"—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Modal Ajouter prix */}
      {showForm&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,backdropFilter:"blur(2px)"}}>
          <div style={{background:"var(--bg-ffffff)",borderRadius:20,padding:32,width:"min(96vw,520px)",maxHeight:"90vh",overflowY:"auto",boxShadow:"0 20px 60px rgba(0,0,0,0.2)"}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:22}}>
              <h2 style={{fontSize:18,fontWeight:800,color:"var(--fg-1a1a1a)",margin:0}}>💶 Ajouter / modifier un prix</h2>
              <button onClick={()=>setShowForm(false)} style={{background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:16}}>✕</button>
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:14}}>
              {/* Recherche article */}
              <div>
                <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Article *</label>
                <div style={{position:"relative"}}>
                  <input value={search} onChange={e=>handleSearchArticle(e.target.value)} placeholder="Rechercher par nom ou SKU…"
                    style={{width:"100%",padding:"10px 14px",border:`1px solid ${selectedArticle?"var(--bd-10b981)":"var(--bd-e0e0d8)"}`,borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                  {suggestions.length>0&&(
                    <div style={{position:"absolute",top:"100%",left:0,right:0,background:"var(--bg-ffffff)",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,boxShadow:"0 8px 24px rgba(0,0,0,0.1)",zIndex:100,overflow:"hidden",marginTop:4}}>
                      {suggestions.map((p,i)=>(
                        <div key={`${p.id} ${i}`} onClick={()=>{setSelectedArticle(p);setSearch(p.name);setSuggestions([]);setForm(f=>({...f,fournisseur:p.fournisseur||"",prixHT:p.prix>0?String(p.prix):""}));}}
                          style={{padding:"9px 14px",cursor:"pointer",borderBottom:"1px solid var(--bd-f3f4f6)",display:"flex",justifyContent:"space-between"}}
                          onMouseEnter={e=>e.currentTarget.style.background="#f9fafb"} onMouseLeave={e=>e.currentTarget.style.background="#fff"}>
                          <div><div style={{fontWeight:600,fontSize:13}}>{p.name}</div><div style={{fontSize:11,color:"var(--fg-6b7280)"}}>{p.id} · Prix actuel : {p.prix>0?formatDecimal(p.prix, 2)+" €":SANS_PRIX}</div></div>
                          <span style={{color:"var(--fg-3b82f6)",fontSize:12,fontWeight:600,alignSelf:"center"}}>Sélectionner</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                {selectedArticle&&<div style={{marginTop:8,padding:"8px 12px",background:"var(--bg-f0fdf4)",borderRadius:8,fontSize:12,color:"var(--fg-065f46)"}}>✅ {selectedArticle.name} · Prix catalogue : {selectedArticle.prix>0?formatDecimal(selectedArticle.prix, 2)+" €":SANS_PRIX}</div>}
              </div>
              {/* Fournisseur */}
              <div>
                <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Fournisseur *</label>
                <input value={form.fournisseur} onChange={e=>setForm(p=>({...p,fournisseur:e.target.value}))} placeholder="Nom du fournisseur"
                  style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
              </div>
              {/* Prix + devise */}
              <div style={{display:"grid",gridTemplateColumns:"1fr auto",gap:10}}>
                <div>
                  <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Prix HT *</label>
                  <input type="number" step="0.01" min="0" value={form.prixHT} onChange={e=>setForm(p=>({...p,prixHT:e.target.value}))} placeholder="0.00"
                    style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:16,fontWeight:700,outline:"none",boxSizing:"border-box"}}/>
                </div>
                <div>
                  <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Devise</label>
                  <select value={form.devise} onChange={e=>setForm(p=>({...p,devise:e.target.value}))} style={{padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",height:42}}>
                    {["EUR","USD","GBP","CHF","MAD"].map(d=><option key={d}>{d}</option>)}
                  </select>
                </div>
              </div>
              {/* Délai + qté min */}
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
                <div>
                  <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Délai livraison (jours)</label>
                  <input type="number" min="0" value={form.delaiLivraison} onChange={e=>setForm(p=>({...p,delaiLivraison:e.target.value}))} placeholder="0"
                    style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                </div>
                <div>
                  <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Quantité minimum</label>
                  <input type="text" inputMode="decimal" value={form.quantiteMin} onChange={e=>setForm(p=>({...p,quantiteMin:e.target.value}))} placeholder="1"
                    style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                </div>
              </div>
              {/* Notes */}
              <div>
                <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Notes</label>
                <input value={form.notes} onChange={e=>setForm(p=>({...p,notes:e.target.value}))} placeholder="Conditions, remises, validité…"
                  style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
              </div>
              <div style={{display:"flex",gap:10,marginTop:6}}>
                <button onClick={()=>setShowForm(false)} style={{flex:1,padding:"12px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:10,fontWeight:600,cursor:"pointer"}}>Annuler</button>
                <button onClick={handleAddPrix} disabled={!selectedArticle||!form.fournisseur||!form.prixHT||saving}
                  style={{flex:2,padding:"12px",background:selectedArticle&&form.fournisseur&&form.prixHT?"var(--bg-1e2330)":"var(--bg-e0e0d8)",color:selectedArticle&&form.fournisseur&&form.prixHT?"var(--fg-ffffff)":"var(--fg-8a9ab8)",border:"none",borderRadius:10,fontWeight:700,cursor:selectedArticle&&form.fournisseur&&form.prixHT?"pointer":"not-allowed",fontSize:14}}>
                  {saving?"⏳ Enregistrement…":"💾 Enregistrer le prix"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Import Excel */}
      {showImport&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000}}>
          <div style={{background:"var(--bg-ffffff)",borderRadius:20,padding:32,width:"min(96vw,480px)",boxShadow:"0 20px 60px rgba(0,0,0,0.2)"}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:22}}>
              <h2 style={{fontSize:18,fontWeight:800,color:"var(--fg-1a1a1a)",margin:0}}>📊 Import Excel</h2>
              <button onClick={()=>setShowImport(false)} style={{background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:16}}>✕</button>
            </div>
            <div style={{background:"var(--bg-f9fafb)",borderRadius:12,padding:16,marginBottom:20,fontSize:13}}>
              <div style={{fontWeight:700,color:"var(--fg-1a1a1a)",marginBottom:10}}>Format attendu du fichier Excel :</div>
              <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:6}}>
                {["SKU *","Fournisseur *","Prix HT *","Devise","Délai (j)","Qté min","Notes"].map(col=>(
                  <div key={col} style={{background:"var(--bg-ffffff)",border:"1px solid var(--bd-e0e0d8)",borderRadius:6,padding:"6px 10px",fontSize:12,fontWeight:col.includes("*")?"700":"400",color:col.includes("*")?"var(--fg-1e2330)":"var(--fg-6b7280)"}}>{col}</div>
                ))}
              </div>
              <div style={{marginTop:10,fontSize:12,color:"var(--fg-6b7280)"}}>* Colonnes obligatoires. Le SKU doit correspondre à votre catalogue.</div>
            </div>
            <label style={{display:"block",padding:"16px",background:"var(--bg-eff6ff)",border:"2px dashed var(--bd-3b82f6)",borderRadius:12,textAlign:"center",cursor:"pointer",color:"var(--fg-1e40af)",fontWeight:600,fontSize:14}}>
              📁 Cliquez pour sélectionner votre fichier Excel
              <input type="file" accept=".xlsx,.xls,.csv" onChange={handleImportExcel} style={{display:"none"}}/>
            </label>
            <div style={{marginTop:12,textAlign:"center"}}>
              <button onClick={()=>setShowImport(false)} style={{padding:"8px 20px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:9,fontWeight:600,cursor:"pointer",fontSize:13}}>Annuler</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Equivalences({ equivalences, setEquivalences, products }) {
  const [search, setSearch] = useState("");
  const [selectedArticle, setSelectedArticle] = useState(null);
  const [searchEq, setSearchEq] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [suggEq, setSuggEq] = useState([]);

  const handleSearchArticle = v => {
    setSearch(v); setSelectedArticle(null);
    if(v.length<2){setSuggestions([]);return;}
    const s=v.toLowerCase();
    setSuggestions((products||[]).filter(p=>(p.name||"").toLowerCase().includes(s)||(p.id||"").toLowerCase().includes(s)).slice(0,7));
  };

  const handleSearchEq = v => {
    setSearchEq(v);
    if(!selectedArticle||v.length<2){setSuggEq([]);return;}
    const s=v.toLowerCase();
    const eqIds=equivalences[selectedArticle.id]||[];
    setSuggEq((products||[]).filter(p=>p.id!==selectedArticle.id&&!eqIds.includes(p.id)&&((p.name||"").toLowerCase().includes(s)||(p.id||"").toLowerCase().includes(s))).slice(0,7));
  };

  const handleAdd = async (p) => {
    await addEquivalence(selectedArticle.id, p.id);
    const updated={...equivalences};
    updated[selectedArticle.id]=[...(updated[selectedArticle.id]||[]),p.id];
    updated[p.id]=[...(updated[p.id]||[]),selectedArticle.id];
    setEquivalences(updated);
    setSearchEq(""); setSuggEq([]);
  };

  const handleRemove = async (articleId, eqId) => {
    await removeEquivalence(articleId, eqId);
    const updated={...equivalences};
    updated[articleId]=(updated[articleId]||[]).filter(x=>x!==eqId);
    updated[eqId]=(updated[eqId]||[]).filter(x=>x!==articleId);
    setEquivalences(updated);
  };

  const eqIds = selectedArticle ? (equivalences[selectedArticle.id]||[]) : [];
  const eqProducts = eqIds.map(id=>(products||[]).find(p=>p.id===id)).filter(Boolean);
  const totalGroupes = Object.keys(equivalences).filter(id=>equivalences[id].length>0).length;

  return (
    <div style={{display:"flex",flexDirection:"column",gap:20}}>
      <div>
        <h1 style={{fontSize:22,fontWeight:900,color:"var(--fg-1a1a1a)",margin:0}}>Références équivalentes</h1>
        <p style={{color:"var(--fg-6b7280)",fontSize:13,margin:"4px 0 0"}}>{totalGroupes} article{totalGroupes!==1?"s":""} avec équivalences · synchronisé Supabase 🔄</p>
      </div>

      <div style={{background:"var(--bg-dbeafe)",borderRadius:12,padding:"14px 18px",fontSize:13,color:"var(--fg-1e40af)"}}>
        💡 Recherchez un article, puis ajoutez ses équivalents. En cas de rupture, le logiciel suggère automatiquement les équivalents disponibles.
      </div>

      <div style={{display:"grid",gridTemplateColumns:"360px 1fr",gap:20,alignItems:"start"}}>
        {/* Recherche article */}
        <div style={{background:"var(--bg-ffffff)",borderRadius:16,border:"1px solid var(--bd-e0e0d8)",padding:22}}>
          <h3 style={{fontSize:15,fontWeight:800,color:"var(--fg-1a1a1a)",marginBottom:14}}>🔍 Sélectionner un article</h3>
          <div style={{position:"relative",marginBottom:16}}>
            <input value={search} onChange={e=>handleSearchArticle(e.target.value)}
              placeholder="Rechercher par nom, SKU…"
              style={{width:"100%",padding:"10px 14px",border:`1px solid ${selectedArticle?"var(--bd-10b981)":"var(--bd-e0e0d8)"}`,borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
            {suggestions.length>0&&(
              <div style={{position:"absolute",top:"100%",left:0,right:0,background:"var(--bg-ffffff)",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,boxShadow:"0 8px 24px rgba(0,0,0,0.1)",zIndex:100,overflow:"hidden",marginTop:4}}>
                {suggestions.map((p,i)=>(
                  <div key={`${p.id} ${i}`} onClick={()=>{setSelectedArticle(p);setSearch(p.name);setSuggestions([]);setSearchEq("");setSuggEq([]);}}
                    style={{padding:"9px 14px",cursor:"pointer",borderBottom:"1px solid var(--bd-f3f4f6)",display:"flex",justifyContent:"space-between"}}
                    onMouseEnter={e=>e.currentTarget.style.background="#f9fafb"} onMouseLeave={e=>e.currentTarget.style.background="#fff"}>
                    <div><div style={{fontWeight:600,fontSize:13,color:"var(--fg-1a1a1a)"}}>{p.name}</div><div style={{fontSize:11,color:"var(--fg-6b7280)"}}>{p.id}</div></div>
                    <span style={{color:"var(--fg-3b82f6)",fontSize:12,fontWeight:600,alignSelf:"center"}}>Sélectionner</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {selectedArticle&&(
            <>
              <div style={{background:"var(--bg-f9fafb)",borderRadius:10,padding:"12px 14px",marginBottom:16,border:"1px solid var(--bd-e0e0d8)"}}>
                <div style={{fontWeight:700,fontSize:13,color:"var(--fg-1a1a1a)",marginBottom:4}}>{selectedArticle.name}</div>
                <div style={{fontSize:12,color:"var(--fg-6b7280)"}}>
                  {selectedArticle.id} · {selectedArticle.fournisseur||"—"}<br/>
                  Stock : <strong style={{color:selectedArticle.stock===0?"var(--fg-dc2626)":"var(--fg-059669)"}}>{formatQuantite(selectedArticle.stock)}</strong> · {selectedArticle.location}
                </div>
              </div>

              <h3 style={{fontSize:14,fontWeight:700,color:"var(--fg-1a1a1a)",marginBottom:10}}>➕ Ajouter un équivalent</h3>
              <div style={{position:"relative"}}>
                <input value={searchEq} onChange={e=>handleSearchEq(e.target.value)}
                  placeholder="Rechercher l'article équivalent…"
                  style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                {suggEq.length>0&&(
                  <div style={{position:"absolute",top:"100%",left:0,right:0,background:"var(--bg-ffffff)",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,boxShadow:"0 8px 24px rgba(0,0,0,0.1)",zIndex:100,overflow:"hidden",marginTop:4}}>
                    {suggEq.map((p,i)=>(
                      <div key={`${p.id} ${i}`} onClick={()=>handleAdd(p)}
                        style={{padding:"9px 14px",cursor:"pointer",borderBottom:"1px solid var(--bd-f3f4f6)",display:"flex",justifyContent:"space-between"}}
                        onMouseEnter={e=>e.currentTarget.style.background="#f9fafb"} onMouseLeave={e=>e.currentTarget.style.background="#fff"}>
                        <div><div style={{fontWeight:600,fontSize:13}}>{p.name}</div><div style={{fontSize:11,color:"var(--fg-6b7280)"}}>{p.id} · stock : <strong style={{color:p.stock===0?"var(--fg-dc2626)":"var(--fg-059669)"}}>{formatQuantite(p.stock)}</strong></div></div>
                        <span style={{color:"var(--fg-3b82f6)",fontSize:12,fontWeight:600,alignSelf:"center"}}>+ Ajouter</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Équivalences de l'article sélectionné */}
        <div style={{background:"var(--bg-ffffff)",borderRadius:16,border:"1px solid var(--bd-e0e0d8)",padding:22}}>
          {!selectedArticle?(
            <div style={{textAlign:"center",padding:40,color:"var(--fg-8a9ab8)"}}>
              <div style={{fontSize:40,marginBottom:12}}>↔️</div>
              <div style={{fontWeight:700,fontSize:15,color:"var(--fg-555555)",marginBottom:6}}>Sélectionnez un article</div>
              <div style={{fontSize:13}}>Recherchez un article à gauche pour voir et gérer ses équivalences.</div>
            </div>
          ):(
            <>
              <h3 style={{fontSize:15,fontWeight:800,color:"var(--fg-1a1a1a)",marginBottom:4}}>
                Équivalences de : {selectedArticle.name.slice(0,40)}{selectedArticle.name.length>40?"…":""}
              </h3>
              <p style={{fontSize:12,color:"var(--fg-6b7280)",marginBottom:16}}>{eqProducts.length} équivalent{eqProducts.length!==1?"s":""} défini{eqProducts.length!==1?"s":""}</p>
              {eqProducts.length===0?(
                <div style={{padding:24,textAlign:"center",background:"var(--bg-f9fafb)",borderRadius:10,color:"var(--fg-8a9ab8)",fontSize:13}}>
                  Aucune équivalence — utilisez la recherche à gauche pour en ajouter
                </div>
              ):(
                <div style={{display:"flex",flexDirection:"column",gap:8}}>
                  {eqProducts.map((p,i)=>(
                    <div key={`${p.id} ${i}`} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"12px 14px",borderRadius:10,background:p.stock>0?"var(--bg-f0fdf4)":"var(--bg-fff1f2)",border:`1px solid ${p.stock>0?"var(--bd-bbf7d0)":"var(--bd-fecaca)"}`}}>
                      <div style={{flex:1}}>
                        <div style={{fontWeight:700,fontSize:13,color:"var(--fg-1a1a1a)"}}>{p.name}</div>
                        <div style={{fontSize:11,color:"var(--fg-6b7280)",marginTop:2}}>{p.id} · {p.fournisseur||"—"} · {p.location}</div>
                      </div>
                      <div style={{display:"flex",alignItems:"center",gap:10}}>
                        <div style={{textAlign:"right"}}>
                          <div style={{fontWeight:800,fontSize:18,color:p.stock===0?"var(--fg-dc2626)":"var(--fg-059669)"}}>{formatQuantite(p.stock)}</div>
                          <div style={{fontSize:10,color:"var(--fg-8a9ab8)"}}>en stock</div>
                        </div>
                        <button onClick={()=>handleRemove(selectedArticle.id,p.id)} style={{padding:"5px 10px",background:"var(--bg-fee2e2)",border:"none",borderRadius:8,cursor:"pointer",color:"var(--fg-dc2626)",fontSize:12,fontWeight:600}}>✕ Retirer</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const isService = name => (name||'').trim().toLowerCase().startsWith('forfait');


const TYPE_INTERV_OPTIONS = ['Révision','Panne','Remplacement pneu','Remplacement pièce','Entretien préventif','Contrôle technique','Autre'];
const TYPE_INTERV_COLORS = {
  'Révision':            { bg:"var(--bg-d1fae5)", text:"var(--bg-065f46)" },
  'Panne':               { bg:"var(--bg-fee2e2)", text:"var(--bg-991b1b)" },
  'Remplacement pneu':   { bg:"var(--bg-fef3c7)", text:"var(--bg-92400e)" },
  'Remplacement pièce':  { bg:"var(--bg-dbeafe)", text:"var(--bg-1e40af)" },
  'Entretien préventif': { bg:"var(--bg-ede9fe)", text:"var(--bg-5b21b6)" },
  'Contrôle technique':  { bg:"var(--bg-d1fae5)", text:"var(--bg-0f766e)" },
  'Autre':               { bg:"var(--bg-f3f4f6)", text:"var(--bg-555555)" },
};
function TypeIntervBadges({ value }) {
  if(!value) return null;
  const types = value.split(",").map(t=>t.trim()).filter(Boolean);
  return (
    <span style={{display:"inline-flex",gap:4,flexWrap:"wrap"}}>
      {types.map(t=>{
        const c=TYPE_INTERV_COLORS[t]||{bg:"var(--bg-f3f4f6)",text:"var(--bg-555555)"};
        return <span key={t} style={{background:c.bg,color:c.text,padding:"2px 8px",borderRadius:99,fontSize:11,fontWeight:700,whiteSpace:"nowrap"}}>{t}</span>;
      })}
    </span>
  );
}

const FILTRE_VEH_LABELS = [
  { key:'filtre_air',        label:'Filtre air' },
  { key:'filtre_habitacle',  label:'Filtre habitacle' },
  { key:'filtre_gasoil',     label:'Filtre gasoil / carburant' },
  { key:'filtre_huile',      label:'Filtre huile' },
  { key:'plaquette_avant',   label:'Plaquette avant' },
  { key:'plaquette_arriere', label:'Plaquette arrière' },
  { key:'disque_avant',      label:'Disque avant' },
  { key:'disque_arriere',    label:'Disque arrière' },
  { key:'pneu',              label:'Pneu' },
];

const FILTRE_OR_LABELS = [
  { key:'f_hydraulique',  label:'Filtre hydraulique' },
  { key:'f_moteur',       label:'Filtre moteur' },
  { key:'f_air_secu',     label:'Filtre air sécurité' },
  { key:'f_air_princ',    label:'Filtre air principal' },
  { key:'f_go',           label:'Filtre gasoil' },
  { key:'f_adblue',       label:'Filtre AdBlue' },
  { key:'dessiccateur',   label:'Dessiccateur' },
  { key:'f_aeration',     label:'Filtre aération' },
  { key:'f_transmission', label:'Filtre transmission' },
  { key:'courroie',       label:'Courroie' },
];

// ouverture : { nouveau } ouvre le formulaire, { ordre } ouvre cette fiche, dès l'arrivée sur la page.
function OrdresReparation({ ouverture, ordres, setOrdres, mouvements, setMouvements, stockOverrides, setStockOverrides, user, siteId, products, retires=[], equivalences={}, parc=[] }) {
  const [showForm,setShowForm]=useState(Boolean(ouverture?.nouveau));
  const [ficheOrdre,setFicheOrdre]=useState(ouverture?.ordre??null);
  const [filterStatut,setFilterStatut]=useState("tous");
  const [filterSearch,setFilterSearch]=useState("");
  const [saving,setSaving]=useState(false);
  const [confirmDeleteOR,setConfirmDeleteOR]=useState(null);
  const [parcSearch,setParcSearch]=useState("");
  const [parcSugg,setParcSugg]=useState([]);
  const [refFiltreSelectionne, setRefFiltreSelectionne]=useState(null);
  const [refVehicules, setRefVehicules]=useState([]);
  const [refEngins, setRefEngins]=useState([]);
  const [parcDropOpen, setParcDropOpen]=useState(false);
  const parcDropRef=useRef(null);

  const canDelete = user && (user.role==="admin" || user.role==="magasinier");
  // OR d'un autre site : lecture seule. "" pour un OR du site affiché.
  const nomAutreSite=o=>nomSiteSiAutre(o,siteId);
  const ordresDuSite=ordres.filter(o=>!nomAutreSite(o));
  const [selectedVehicle,setSelectedVehicle]=useState(null);
  const [form,setForm]=useState({machine:"",immat:"",typePanne:"",technicien:"",technicien2:"",technicien3:"",priorite:"normale",description:""});
  const [panneSelect,setPanneSelect]=useState("");
  const [siteTechniciens,setSiteTechniciens]=useState([]); // [{id, nom, homonyme}]
  const [erreurNoms,setErreurNoms]=useState("");
  // Chronos ouverts (or_id → started_at) pour le badge « chrono oublié » sur les cartes.
  // Rechargé à chaque ouverture/fermeture de fiche (le statut a pu changer).
  const [chronosOuverts,setChronosOuverts]=useState({});
  useEffect(()=>{
    supabase.from("or_temps_passe").select("or_id,started_at").eq("statut","en_cours")
      .then(({data,error})=>{
        if(error){console.error("[chrono] fetch chronos ouverts:",error);return;}
        const m={};(data||[]).forEach(s=>{if(s.started_at&&!(m[s.or_id]<=s.started_at)) m[s.or_id]=s.started_at;});
        setChronosOuverts(m);
      });
  },[ficheOrdre]);

  useEffect(()=>{
    getFiltrationVehicules().then(setRefVehicules);
    getFiltrationEngins().then(setRefEngins);
    listerPersonnes(siteId).then(setSiteTechniciens).catch(e=>setErreurNoms(`Liste des personnes indisponible. ${e.message}`));
  },[]);

  useEffect(()=>{
    const onKey=e=>{if(e.key==="Escape"){setParcSugg([]);setParcDropOpen(false);}};
    const onClick=e=>{if(parcDropRef.current&&!parcDropRef.current.contains(e.target)){setParcSugg([]);setParcDropOpen(false);}};
    document.addEventListener("keydown",onKey);
    document.addEventListener("mousedown",onClick);
    return()=>{document.removeEventListener("keydown",onKey);document.removeEventListener("mousedown",onClick);};
  },[]);

  const handleParcSearch = v => {
    setParcSearch(v); setSelectedVehicle(null); setRefFiltreSelectionne(null);
    setForm(f=>({...f,machine:v,immat:""}));
    if(v.length<2){setParcSugg([]);setParcDropOpen(false);return;}
    setParcDropOpen(true);
    const s=v.toLowerCase();
    const parcItems=parc.filter(p=>[p.num,p.name,p.marque,p.modele,p.immat].filter(Boolean).join(" ").toLowerCase().includes(s)).map(p=>({...p,_type:"parc",_label:p.name,_code:p.num||""}));
    const veh=refVehicules.filter(p=>(p.designation||"").toLowerCase().includes(s)).map(p=>({...p,_type:"vehicule",_label:p.designation,_code:""}));
    const eng=refEngins.filter(p=>{const full=[(p.code||""),(p.engin||"")].filter(Boolean).join(" ").toLowerCase();return full.includes(s);}).map(p=>({...p,_type:"engin",_label:p.engin,_code:p.code||""}));
    setParcSugg([...parcItems,...veh,...eng].slice(0,8));
  };

  const selectVehicle = v => {
    setSelectedVehicle(v);
    setRefFiltreSelectionne(v);
    const label=v._type==="vehicule"?v.designation:v._type==="parc"?(v._code?`${v._code} — ${v._label}`:v._label):(v._code?`${v._code} — ${v.engin}`:v.engin);
    setParcSearch(label);
    setParcSugg([]);
    setParcDropOpen(false);
    setForm(f=>({...f,machine:label,immat:v._type==="parc"?v.immat||"":v._code||""}));
  };

  // ── Écritures d'OR : toutes passent par les fonctions serveur ──
  // fileOR : une écriture à la fois par poste, sinon deux modifications rapprochées
  // se heurteraient à leur propre verrou de version.
  const fileOR=useRef(Promise.resolve());
  const versionsOR=useRef({});   // dernière version reçue du serveur, par id d'OR
  const dernieresPiecesOR=useRef({}); // dernière liste de pièces reçue du serveur, par id d'OR
  const generationOR=useRef(0);  // augmente à chaque rechargement forcé (conflit)
  const creationEnCours=useRef(false);
  const verrouSorties=useRef(new Set());
  const [sortiesEnCours,setSortiesEnCours]=useState([]); // pièces dont la sortie est en cours (bouton désactivé)
  const [erreurOR,setErreurOR]=useState("");
  const [erreurCreation,setErreurCreation]=useState("");
  const [rechargementsOR,setRechargementsOR]=useState(0);

  const enFileOR = action => {
    const tache=fileOR.current.then(action);
    fileOR.current=tache.catch(()=>{});
    return tache;
  };

  // Remplace l'OR local par la ligne renvoyée par le serveur (jamais par un calcul local).
  const appliquerOrdreServeur = o => {
    versionsOR.current[o.id]=o.version;
    dernieresPiecesOR.current[o.id]=o.pieces;
    setOrdres(prev=>prev.map(x=>x.id===o.id?o:x));
    setFicheOrdre(prev=>prev&&prev.id===o.id?o:prev);
  };

  // Un autre poste a modifié (ou supprimé) l'OR : on relit la base et on prévient.
  const rechargerOrdreApresConflit = async (id, message) => {
    generationOR.current++;
    try{
      const frais=await rechargerOrdre(id);
      if(!frais){
        setOrdres(prev=>prev.filter(o=>o.id!==id));
        setFicheOrdre(prev=>prev&&prev.id===id?null:prev);
        setErreurOR("Cet ordre de réparation a été supprimé depuis un autre poste.");
        return;
      }
      appliquerOrdreServeur(frais);
      setRechargementsOR(n=>n+1);
      setErreurOR(`${message} L'ordre a été rechargé : vérifiez-le, puis refaites votre modification si elle est toujours utile.`);
    }catch(e){
      setErreurOR(`${message} Le rechargement a échoué (${e.message}) : fermez la fiche et rechargez la page.`);
    }
  };

  const handleCreate = async () => {
    if(!form.machine||!form.typePanne) return;
    if(creationEnCours.current) return;
    if(equipeEnDouble(form)){setErreurCreation("La même personne est indiquée deux fois.");return;}
    const demande=avancerTechniciens(form);
    creationEnCours.current=true;
    setSaving(true); setErreurCreation("");
    try{
      // Le numéro est attribué par le serveur ; en cas d'échec aucun OR n'est ajouté localement.
      const cree=await creerOrdreReparation(siteId,{...demande,statut:"ouvert",pieces:[],notes:""});
      versionsOR.current[cree.id]=cree.version;
      setOrdres(prev=>ajouterEnTete([cree],prev));
      setShowForm(false);
      setForm({machine:"",immat:"",typePanne:"",technicien:"",technicien2:"",technicien3:"",priorite:"normale",description:""});
      setPanneSelect("");
      setParcSearch(""); setSelectedVehicle(null); setRefFiltreSelectionne(null);
      setFicheOrdre(cree);
      // Une base sans la colonne technicien3 crée l'OR en ignorant ce nom, sans erreur.
      if(demande.technicien3&&!cree.technicien3) setErreurOR(`L'ordre ${cree.numero} est créé, mais sans le 3e technicien (${demande.technicien3}) : la base n'accepte pas encore ce champ.`);
    }catch(e){
      setErreurCreation(e.message);
    }finally{
      creationEnCours.current=false;
      setSaving(false);
    }
  };

  // Renvoie true seulement si la base a accepté la modification.
  // majPieces (facultatif) : l'opération sur la liste des pièces (ajout, retrait, quantité), rejouable sur un état plus récent.
  const handleUpdate = (updated, majPieces) => {
    const base=ficheOrdre&&ficheOrdre.id===updated.id?ficheOrdre:ordres.find(o=>o.id===updated.id);
    if(!base||nomAutreSite(base)) return Promise.resolve();
    // Seuls les champs réellement modifiés partent au serveur, avec la version connue.
    const modifs=modifsOrdre(base,updated);
    if(Object.keys(modifs).length===0) return Promise.resolve();
    const generation=generationOR.current;
    return enFileOR(async()=>{
      // L'OR a été rechargé après un conflit : cette modification partait d'un état périmé.
      if(generation!==generationOR.current) return;
      const versionConnue=versionsOR.current[updated.id]||0;
      // « pieces » remplace tout le tableau : parti d'un état plus ancien que la dernière réponse
      // du serveur, il effacerait une sortie de pièce ou un ajout enregistré entre-temps.
      // L'opération est donc REJOUÉE sur la dernière liste reçue du serveur (deux gestes partis du même
      // affichage s'appliquent l'un après l'autre) ; sans opération rejouable, la modification est refusée.
      let aEnvoyer=modifs;
      if(modifs.pieces!==undefined&&versionConnue>(base.version||0)){
        const recentes=dernieresPiecesOR.current[updated.id];
        if(typeof majPieces!=="function"||!Array.isArray(recentes)){
          setErreurOR("La liste des pièces de cet ordre vient de changer : votre dernière modification n'a pas été appliquée, refaites-la.");
          return;
        }
        aEnvoyer={...modifs,pieces:majPieces(recentes)};
      }
      const version=Math.max(versionConnue,base.version||0);
      try{
        appliquerOrdreServeur(await majOrdreReparation(updated.id,version,aEnvoyer));
        setErreurOR("");
        return true;
      }catch(e){
        if(e.hint==="CONFLIT_VERSION"||e.hint==="ORDRE_INTROUVABLE") await rechargerOrdreApresConflit(updated.id,e.message);
        else setErreurOR(e.message);
      }
    });
  };

  const handleDelete = async (id) => {
    if(!confirm("Supprimer cet OR ?")) return;
    await deleteOrdre(id);
    setOrdres(prev=>prev.filter(o=>o.id!==id));
  };

  const handleSortirPiece = async (ordre, piece) => {
    const prod=(products||[]).find(p=>p.id===piece.id);
    if(!prod){setErreurOR(`« ${piece.name} » ${trouverRetire(piece.id,retires)?"a été retiré du stock":"n'est pas un article du stock"} : aucune sortie à enregistrer.`);return;}
    const cle=`${ordre.id}:${piece.id}`;
    if(verrouSorties.current.has(cle)) return; // double clic : une seule sortie
    verrouSorties.current.add(cle);
    setSortiesEnCours(prev=>[...prev,cle]);
    try{
      // Stock, mouvement et marquage de la pièce dans la même transaction serveur ;
      // la quantité est lue dans l'OR en base (après les modifications encore en file).
      const r=await enFileOR(async()=>{
        const reponse=await sortirPieceOrdre(ordre.id,prod.id,{stockInitial:prod.stock??0,articleName:prod.name,fournisseur:prod.fournisseur||""});
        versionsOR.current[reponse.ordre.id]=reponse.ordre.version; // avant l'écriture suivante de la file
        return reponse;
      });
      setMouvements(prev=>ajouterEnTete([r.mouvement],prev));
      setStockOverrides(prev=>({...prev,[prod.id]:r.stock}));
      appliquerOrdreServeur(r.ordre);
      setErreurOR("");
    }catch(e){
      if(e&&e.hint==="STOCK_INSUFFISANT"&&e.details&&e.details.article_id&&e.details.disponible!=null&&typeof setStockOverrides==="function") setStockOverrides(prev=>({...prev,[e.details.article_id]:e.details.disponible})); // le refus porte le stock réel : l'écran le reprend
      if(e.hint==="PIECE_DEJA_SORTIE"||e.hint==="PIECE_INTROUVABLE"||e.hint==="ORDRE_INTROUVABLE") await rechargerOrdreApresConflit(ordre.id,e.message);
      else setErreurOR(e.message);
    }finally{
      verrouSorties.current.delete(cle);
      setSortiesEnCours(prev=>prev.filter(c=>c!==cle));
    }
  };

  const etroit=useMedia(ECRAN_ETROIT);
  const filtered=filtrerOrdres(ordres,filterStatut,filterSearch);

  const stats={total:ordres.length,ouvert:ordres.filter(o=>o.statut==="ouvert").length,en_cours:ordres.filter(o=>o.statut==="en_cours").length,en_attente:ordres.filter(o=>o.statut==="en_attente").length,termine:ordres.filter(o=>o.statut==="termine").length};

  const nomExport=()=>`OR_${identiteSite(siteId).nom.replace(/\s+/g,"_")}_${new Date().toLocaleDateString("fr-FR").replace(/\//g,"-")}`;
  const exportPDF=async()=>{
    const doc=await pdfListe(await chargerJsPdf(),{ordres:filtered,siteId,filtre:filterStatut,recherche:filterSearch});
    doc.save(`${nomExport()}.pdf`);
  };
  const exportExcel=async()=>{
    const XLSX=await import("xlsx");
    await enregistrerExcelAvecLogo(XLSX,classeurListe(XLSX,filtered,siteId),`${nomExport()}.xlsx`,siteId);
  };

  return (
    <div style={{display:"flex",flexDirection:"column",gap:20}}>
      {etroit&&<ListeOrdres ordres={ordres} affiches={filtered} statuts={OR_STATUTS} filtre={filterStatut} onFiltre={setFilterStatut} recherche={filterSearch} onRecherche={setFilterSearch}
        chronoOublie={o=>{const st=chronosOuverts[String(o.id||o.numero)];return Boolean(st&&chronoDepasseSeuil(st));}}
        onOuvrir={setFicheOrdre} onNouvelOr={()=>setShowForm(true)} onPdf={exportPDF} onExcel={exportExcel} onSupprimer={canDelete?setConfirmDeleteOR:null} nomAutreSite={nomAutreSite}/>}
      {!etroit&&<>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
        <div><h1 style={{fontSize:22,fontWeight:900,color:"var(--fg-1a1a1a)",margin:0}}>Ordres de réparation</h1>
          <p style={{color:"var(--fg-6b7280)",fontSize:13,margin:"4px 0 0"}}>{ordres.length} OR · synchronisé en temps réel 🔄</p></div>
        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
          <button onClick={exportPDF} title="Exporter en PDF" style={{background:"var(--bg-ffffff)",color:"var(--fg-555555)",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,padding:"10px 16px",fontWeight:600,cursor:"pointer",fontSize:13,display:"flex",alignItems:"center",gap:6}}>📄 PDF</button>
          <button onClick={exportExcel} title="Exporter en Excel" style={{background:"var(--bg-ffffff)",color:"var(--fg-555555)",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,padding:"10px 16px",fontWeight:600,cursor:"pointer",fontSize:13,display:"flex",alignItems:"center",gap:6}}>📊 Excel</button>
          <button onClick={()=>setShowForm(true)} style={{background:"var(--bg-1e2330)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,padding:"11px 20px",fontWeight:700,cursor:"pointer",fontSize:14}}>+ Nouvel OR</button>
        </div>
      </div>

      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(140px,1fr))",gap:12}}>
        {[{label:"Total",value:stats.total,icon:"🔧",color:"var(--fg-1a1a1a)"},{label:"Ouverts",value:stats.ouvert,icon:"📂",color:"var(--fg-1e40af)"},{label:"En cours",value:stats.en_cours,icon:"⚙️",color:"var(--fg-d97706)"},{label:"En attente",value:stats.en_attente,icon:"⏳",color:"var(--fg-7c3aed)"},{label:"Terminés",value:stats.termine,icon:"✅",color:"var(--fg-059669)"}].map((k,i)=>(
          <div key={i} style={{background:"var(--bg-ffffff)",borderRadius:14,padding:"16px 18px",border:"1px solid var(--bd-e0e0d8)"}}>
            <div style={{fontSize:22,marginBottom:6}}>{k.icon}</div>
            <div style={{fontSize:24,fontWeight:900,color:k.color}}>{k.value}</div>
            <div style={{fontSize:12,color:"var(--fg-6b7280)",marginTop:3}}>{k.label}</div>
          </div>
        ))}
      </div>

      <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
        <input value={filterSearch} onChange={e=>setFilterSearch(e.target.value)} placeholder="🔍  Rechercher numéro, machine, immat, technicien…" style={{flex:1,minWidth:250,padding:"10px 16px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none"}}/>
        <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
          {[{v:"tous",l:"Tous"},...Object.entries(OR_STATUTS).map(([k,v])=>({v:k,l:v.label}))].map(f=>(
            <button key={f.v} onClick={()=>setFilterStatut(f.v)} style={{padding:"8px 14px",borderRadius:9,border:`2px solid ${filterStatut===f.v?"var(--bd-1e2330)":"var(--bd-e0e0d8)"}`,background:filterStatut===f.v?"var(--bg-1e2330)":"var(--bg-ffffff)",color:filterStatut===f.v?"var(--fg-ffffff)":"var(--fg-555555)",fontWeight:600,cursor:"pointer",fontSize:12}}>{f.l}</button>
          ))}
        </div>
      </div>

      {filtered.length===0?(
        <div style={{background:"var(--bg-ffffff)",borderRadius:14,border:"1px solid var(--bd-e0e0d8)",padding:50,textAlign:"center"}}>
          <div style={{fontSize:44,marginBottom:12}}>🔧</div>
          <div style={{fontWeight:700,fontSize:16,color:"var(--fg-555555)",marginBottom:8}}>Aucun ordre de réparation</div>
          <div style={{color:"var(--fg-8a9ab8)",fontSize:13,marginBottom:20}}>Créez votre premier OR</div>
          <button onClick={()=>setShowForm(true)} style={{padding:"10px 24px",background:"var(--bg-1e2330)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,fontWeight:700,cursor:"pointer",fontSize:14}}>+ Créer un OR</button>
        </div>
      ):(
        <div style={{display:"flex",flexDirection:"column",gap:10}}>
          {filtered.map(o=>{
            const nbPieces=o.pieces.length;
            const nbSorties=(Array.isArray(o.pieces)?o.pieces:[]).filter(p=>p&&p.sortie).length;
            const {total:totalCout,manquants:piecesSansPrix}=valeurPieces(o.pieces);
            return (
              <div key={o.id} style={{background:"var(--bg-ffffff)",borderRadius:14,border:`1px solid ${o.priorite==="urgente"?"var(--bd-fca5a5)":"var(--bd-e0e0d8)"}`,padding:"18px 22px",cursor:"pointer"}}
                onClick={()=>setFicheOrdre(o)} onMouseEnter={e=>e.currentTarget.style.background="#f9fafb"} onMouseLeave={e=>e.currentTarget.style.background="#fff"}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",flexWrap:"wrap",gap:10}}>
                  <div style={{flex:1}}>
                    <div style={{display:"flex",gap:8,alignItems:"center",marginBottom:5,flexWrap:"wrap"}}>
                      <span style={{fontFamily:"monospace",fontWeight:800,fontSize:15,color:"var(--fg-1a1a1a)"}}>{o.numero}</span>
                      <Badge status={o.statut} map={OR_STATUTS}/><Badge status={o.priorite} map={OR_PRIORITES}/>
                      {nomAutreSite(o)&&<span className="or-site">{nomAutreSite(o)}</span>}
                      {(()=>{const st=chronosOuverts[String(o.id||o.numero)];return st&&chronoDepasseSeuil(st)?<span style={{background:"var(--bg-fee2e2)",color:"var(--fg-dc2626)",padding:"2px 10px",borderRadius:99,fontSize:11,fontWeight:800}}>⏱️ Chrono oublié ?</span>:null;})()}
                    </div>
                    <div style={{fontWeight:700,fontSize:15,color:"var(--fg-1a1a1a)",marginBottom:3}}>🚗 {o.machine}{o.immat?` — ${o.immat}`:""}</div>
                    <div style={{fontSize:13,color:"var(--fg-6b7280)"}}>🔧 {o.typePanne}{equipeOrdre(o).length>0?` · 👤 ${texteEquipe(o)}`:""}{(o.kilometrage||o.heures_moteur)&&<span style={{marginLeft:8,fontSize:12,color:"var(--fg-8a9ab8)"}}>{o.type_compteur==="h"?`⏱ ${o.heures_moteur} h`:`📏 ${(o.kilometrage||0).toLocaleString("fr-FR")} km`}</span>}</div>
                    {o.description&&<div style={{fontSize:12,color:"var(--fg-8a9ab8)",marginTop:3,fontStyle:"italic"}}>{o.description.slice(0,80)}{o.description.length>80?"…":""}</div>}
                  </div>
                  <div style={{display:"flex",gap:14,alignItems:"center",flexWrap:"wrap"}}>
                    {nbPieces>0&&<><div style={{textAlign:"center"}}><div style={{fontSize:18,fontWeight:900,color:"var(--fg-3b82f6)"}}>{nbPieces}</div><div style={{fontSize:11,color:"var(--fg-8a9ab8)"}}>pièces</div></div>
                    <div style={{textAlign:"center"}}><div style={{fontSize:18,fontWeight:900,color:nbSorties===nbPieces?"var(--fg-059669)":"var(--fg-d97706)"}}>{nbSorties}/{nbPieces}</div><div style={{fontSize:11,color:"var(--fg-8a9ab8)"}}>sorties</div></div></>}
                    {totalCout>0&&<div style={{textAlign:"center"}}><div style={{fontSize:14,fontWeight:800,color:"var(--fg-1a1a1a)"}}>{formatDecimal(totalCout, 0)} €</div><div style={{fontSize:11,color:"var(--fg-8a9ab8)"}}>{piecesSansPrix?`coût, ${piecesSansPrix} sans prix`:"coût"}</div></div>}
                    <div style={{textAlign:"right"}}><div style={{fontSize:11,color:"var(--fg-8a9ab8)"}}>Ouvert le</div><div style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)"}}>{new Date(o.dateOuverture).toLocaleDateString("fr-FR")}</div></div>
                    {canDelete&&!nomAutreSite(o)&&<button onClick={e=>{e.stopPropagation();setConfirmDeleteOR(o);}} style={{padding:"6px 10px",background:"var(--bg-fee2e2)",border:"none",borderRadius:8,cursor:"pointer",color:"var(--fg-dc2626)",fontSize:13}}>🗑</button>}
                  </div>
                </div>
                {nbPieces>0&&<div style={{marginTop:10,height:5,background:"var(--bg-f3f4f6)",borderRadius:99,overflow:"hidden"}}><div style={{width:`${Math.round((nbSorties/nbPieces)*100)}%`,height:"100%",background:nbSorties===nbPieces?"var(--bg-059669)":"var(--bg-3b82f6)",borderRadius:99,transition:"width 0.4s"}}/></div>}
              </div>
            );
          })}
        </div>
      )}
      </>}

      <MessageErreur message={erreurOR} onFermer={()=>setErreurOR("")} flottant/>

      {/* Fiche OR détaillée */}
      {ficheOrdre&&nomAutreSite(ficheOrdre)&&<FicheOrdreLecture key={ficheOrdre.id} ordre={ficheOrdre} statut={OR_STATUTS[ficheOrdre.statut]?.label??ficheOrdre.statut} nomSite={nomAutreSite(ficheOrdre)} onClose={()=>setFicheOrdre(null)}/>}
      {ficheOrdre&&!nomAutreSite(ficheOrdre)&&(
        <FicheOR key={`${ficheOrdre.id}-${rechargementsOR}`} siteId={ficheOrdre.site_id||siteId} ordre={ficheOrdre} ordres={ordresDuSite} comptes={siteTechniciens} erreurNoms={erreurNoms} role={user?.role} compte={user} onClose={()=>setFicheOrdre(null)} products={products} onUpdate={handleUpdate} onSortir={handleSortirPiece} sortiesEnCours={sortiesEnCours} stockOverrides={stockOverrides} getStock={p=>stockOverrides[p.id]!==undefined?stockOverrides[p.id]:p.stock} refEngins={refEngins} refVehicules={refVehicules} equivalences={equivalences}/>
      )}

      {/* Modal confirmation suppression OR */}
      {confirmDeleteOR&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000}}>
          <div style={{background:"var(--bg-ffffff)",borderRadius:20,padding:28,width:"min(96vw,400px)",boxShadow:"0 20px 60px rgba(0,0,0,0.2)",textAlign:"center"}}>
            <div style={{fontSize:44,marginBottom:12}}>🗑️</div>
            <h3 style={{fontSize:17,fontWeight:800,color:"var(--fg-1a1a1a)",marginBottom:8}}>Supprimer cet OR ?</h3>
            <div style={{background:"var(--bg-f9fafb)",borderRadius:10,padding:"10px 14px",marginBottom:16,fontSize:13}}>
              <div style={{fontWeight:700,color:"var(--fg-1a1a1a)",fontFamily:"monospace"}}>{confirmDeleteOR.numero}</div>
              <div style={{color:"var(--fg-6b7280)",marginTop:3}}>🚗 {confirmDeleteOR.machine}</div>
              <div style={{color:"var(--fg-8a9ab8)",fontSize:11,marginTop:2}}>{confirmDeleteOR.typePanne}</div>
            </div>
            <p style={{fontSize:12,color:"var(--fg-8a9ab8)",marginBottom:20}}>⚠️ Cette action est irréversible.</p>
            <div style={{display:"flex",gap:10}}>
              <button onClick={()=>setConfirmDeleteOR(null)} style={{flex:1,padding:"12px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:10,fontWeight:600,cursor:"pointer"}}>Annuler</button>
              <button onClick={async()=>{await handleDelete(confirmDeleteOR.id);setConfirmDeleteOR(null);}} style={{flex:1,padding:"12px",background:"var(--bg-dc2626)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,fontWeight:700,cursor:"pointer"}}>🗑 Supprimer</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Nouvel OR */}
      {showForm&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000}}>
          <div style={{background:"var(--bg-ffffff)",borderRadius:20,padding:32,width:"min(96vw,500px)",maxHeight:"90vh",overflowY:"auto",boxShadow:"0 20px 60px rgba(0,0,0,0.2)"}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:22}}>
              <h2 style={{fontSize:18,fontWeight:800,color:"var(--fg-1a1a1a)",margin:0}}>🔧 Nouvel OR</h2>
              <button onClick={()=>{setShowForm(false);setErreurCreation("");}} style={{background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:16}}>✕</button>
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:12}}>
              {/* Sélecteur véhicule / engin (Références filtres) */}
              <div>
                <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Véhicule / Engin *</label>
                <div ref={parcDropRef} style={{position:"relative"}}>
                  <input value={parcSearch} onChange={e=>handleParcSearch(e.target.value)}
                    placeholder="🔍 Désignation, code véhicule ou engin…"
                    style={{width:"100%",padding:"10px 13px",border:`1px solid ${selectedVehicle?"var(--bd-10b981)":"var(--bd-e0e0d8)"}`,borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                  {parcDropOpen&&(
                    <div style={{position:"absolute",top:"100%",left:0,right:0,background:"var(--bg-ffffff)",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,boxShadow:"0 8px 24px rgba(0,0,0,0.15)",zIndex:500,marginTop:4,maxHeight:280,overflowY:"auto"}}>
                      {parcSugg.length===0?(
                        <div style={{padding:"14px 16px",color:"var(--fg-8a9ab8)",fontSize:13,textAlign:"center"}}>Aucun véhicule/engin trouvé</div>
                      ):parcSugg.map((v,i)=>(
                        <div key={i} onClick={()=>selectVehicle(v)}
                          style={{padding:"10px 14px",cursor:"pointer",borderBottom:"1px solid var(--bd-f3f4f6)",display:"flex",justifyContent:"space-between",alignItems:"center"}}
                          onMouseEnter={e=>e.currentTarget.style.background="#f9fafb"} onMouseLeave={e=>e.currentTarget.style.background=""}>
                          <div style={{minWidth:0}}>
                            {v._code&&<span style={{fontFamily:"monospace",fontSize:11,color:"var(--fg-6b7280)",marginRight:6}}>{v._code}</span>}
                            <span style={{fontWeight:700,fontSize:13,color:"var(--fg-1a1a1a)"}}>{v._label}</span>
                          </div>
                          <span style={{background:v._type==="vehicule"?"var(--bg-dbeafe)":v._type==="parc"?"var(--bg-fef3c7)":"var(--bg-d1fae5)",color:v._type==="vehicule"?"var(--fg-1e40af)":v._type==="parc"?"var(--fg-92400e)":"var(--fg-065f46)",padding:"2px 8px",borderRadius:99,fontSize:10,fontWeight:700,flexShrink:0,marginLeft:8}}>
                            {v._type==="vehicule"?"Véhicule":v._type==="parc"?"Parc":"Engin"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                {selectedVehicle&&(
                  <div style={{marginTop:6,padding:"8px 12px",background:"var(--bg-f0fdf4)",borderRadius:8,fontSize:12,color:"var(--fg-065f46)",border:"1px solid var(--bd-bbf7d0)"}}>
                    ✅{" "}
                    {selectedVehicle._type==="vehicule"
                      ?<strong>{selectedVehicle.designation}</strong>
                      :selectedVehicle._type==="parc"
                        ?<strong>{selectedVehicle._code?`${selectedVehicle._code} — `:""}{selectedVehicle._label}</strong>
                        :<>{selectedVehicle._code&&<strong>{selectedVehicle._code} — </strong>}{selectedVehicle.engin}</>}
                    {selectedVehicle.categorie&&<span> · <em>{selectedVehicle.categorie}</em></span>}
                  </div>
                )}
              </div>

              <div>
                <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Immatriculation</label>
                <input value={form.immat} onChange={e=>setForm(p=>({...p,immat:e.target.value}))} placeholder="AB-123-CD"
                  style={{width:"100%",padding:"10px 13px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box",fontFamily:"monospace",letterSpacing:1}}/>
              </div>
              <div><label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Type de panne *</label>
                <select value={panneSelect} onChange={e=>{const val=e.target.value;setPanneSelect(val);setForm(p=>({...p,typePanne:val==="Autre"?"":val}));}} style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box",background:"var(--bg-ffffff)"}}>
                  <option value="">— Sélectionner le type de panne —</option>
                  {PANNE_OPTIONS.map(o=><option key={o}>{o}</option>)}
                  <option>Autre</option>
                </select>
                {panneSelect==="Autre"&&<input value={form.typePanne} onChange={e=>setForm(p=>({...p,typePanne:e.target.value}))} placeholder="Préciser le type de panne…" style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box",marginTop:8}}/>}
              </div>
              <ChampsTechniciens form={form} setForm={setForm} comptes={siteTechniciens} ordres={ordresDuSite} erreurNoms={erreurNoms}/>
              <div><label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Priorité</label>
                <div style={{display:"flex",gap:8}}>
                  {[{v:"urgente",l:"🔴 Urgente"},{v:"haute",l:"🟡 Haute"},{v:"normale",l:"⚪ Normale"}].map(p=>(
                    <button key={p.v} onClick={()=>setForm(f=>({...f,priorite:p.v}))} style={{flex:1,padding:"9px",borderRadius:9,border:`2px solid ${form.priorite===p.v?"var(--bd-1e2330)":"var(--bd-e0e0d8)"}`,background:form.priorite===p.v?"var(--bg-1e2330)":"var(--bg-ffffff)",color:form.priorite===p.v?"var(--fg-ffffff)":"var(--fg-555555)",fontWeight:600,cursor:"pointer",fontSize:12}}>{p.l}</button>
                  ))}
                </div>
              </div>
              <div><label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Description</label>
                <textarea value={form.description} onChange={e=>setForm(p=>({...p,description:e.target.value}))} placeholder="Décrivez le problème…" rows={3} style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",resize:"vertical",boxSizing:"border-box",fontFamily:"inherit"}}/></div>
              <MessageErreur message={erreurCreation}/>
              <div style={{display:"flex",gap:10,marginTop:6}}>
                <button onClick={()=>{setShowForm(false);setErreurCreation("");}} style={{flex:1,padding:"12px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:10,fontWeight:600,cursor:"pointer"}}>Annuler</button>
                <button onClick={handleCreate} disabled={!form.machine||!form.typePanne||saving} style={{flex:2,padding:"12px",background:form.machine&&form.typePanne?"var(--bg-1e2330)":"var(--bg-e0e0d8)",color:form.machine&&form.typePanne?"var(--fg-ffffff)":"var(--fg-8a9ab8)",border:"none",borderRadius:10,fontWeight:700,cursor:form.machine&&form.typePanne?"pointer":"not-allowed",fontSize:14}}>
                  {saving?"⏳ Création…":"🔧 Créer l'OR"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Arrondi au quart d'heure supérieur : chaque tranche de 15 min commencée = 15 min facturées
const bill15 = dureeFacturee;

function FicheOR({ ordre, ordres=[], comptes=[], erreurNoms="", role, compte, siteId, onClose, onUpdate, onSortir, sortiesEnCours=[], getStock, products, refEngins=[], refVehicules=[], equivalences={} }) {
  const [searchPiece,setSearchPiece]=useState("");
  const [suggPieces,setSuggPieces]=useState([]);
  const [note,setNote]=useState(ordre.notes||"");
  const [editDesc,setEditDesc]=useState(ordre.description||"");
  const [editMachine,setEditMachine]=useState(ordre.machine||"");
  const [editImmat,setEditImmat]=useState(ordre.immat||"");
  const [editCompteurType,setEditCompteurType]=useState(ordre.type_compteur||(/^v[puc]\b/i.test((ordre.machine||'').trim())?"km":"h"));
  const [editKm,setEditKm]=useState(ordre.kilometrage!=null?String(ordre.kilometrage):"");
  const [editHm,setEditHm]=useState(ordre.heures_moteur!=null?String(ordre.heures_moteur):"");
  const [editPanneSelect,setEditPanneSelect]=useState(PANNE_OPTIONS.includes(ordre.typePanne)?ordre.typePanne:ordre.typePanne?"Autre":"");
  const [editTypePanne,setEditTypePanne]=useState(ordre.typePanne||"");
  const [showFiltresMenu,setShowFiltresMenu]=useState(false);
  const [filtresChecked,setFiltresChecked]=useState({});
  const [nbreRoues,setNbreRoues]=useState(4);

  const [tabFiche,setTabFiche]=useState("fiche");
  const orClos=ordre.statut==="termine"||ordre.statut==="annule";
  const temps=useChronosOrdre(ordre.id,orClos);
  const {chronos,sessions}=temps;
  const [maintenant,setMaintenant]=useState(()=>new Date());
  const secondesActives=chronos.map(c=>secondesChrono(c,maintenant));
  const [tarifsMap,setTarifsMap]=useState({});
  const [showManualForm,setShowManualForm]=useState(false);

  useEffect(()=>{
    supabase.from("tarifs_techniciens").select("technicien,taux_horaire").then(({data,error})=>{
      if(error) console.error("[chrono] tarifs:",error);
      setTarifsMap(Object.fromEntries((data||[]).map(t=>[t.technicien,Number(t.taux_horaire)])));
    });
  },[]);

  useEffect(()=>{
    if(chronos.length===0) return;
    setMaintenant(new Date());
    const id=setInterval(()=>setMaintenant(new Date()),1000);
    return ()=>clearInterval(id);
  },[chronos.length]);

  // Le statut d'abord : la base refuse un départ sur un OR clos, et arrête elle-même les chronomètres à la clôture.
  const handleChangeStatut=async newStatut=>{
    if(newStatut===ordre.statut) return;
    const accepte=await onUpdate({...ordre,statut:newStatut,dateCloture:newStatut==="termine"?new Date().toISOString():ordre.dateCloture});
    if(accepte!==true) return;
    if(newStatut==="en_attente") await temps.mettreEnPause();
    if(newStatut==="en_cours"){
      const depart=personneDuPremierDepart(role,ordre,comptes);
      if(depart?.refus) temps.setMessage({texte:depart.refus,erreur:true});
      else if(depart) await temps.demarrer(depart.id);
    }
  };

  const coutSession=s=>{
    const actif=chronos.findIndex(c=>c.id===s.id);
    const dur=s.statut==="en_cours"?(secondesActives[actif]??0)/3600:Number(s.duree_heures)||0;
    return bill15(dur)*(tarifsMap[s.technicien]||0);
  };

  const filtresEngin=(()=>{
    const m=(ordre.machine||"").toLowerCase();
    // split on em-dash U+2014, en-dash U+2013, hyphen, slash, whitespace
    const SEP=/[\s–—\-\/]+/;
    const codePart=m.split(SEP)[0].trim();
    const dashIdx=m.search(/[–—]/);
    const enginPart=dashIdx>0?m.slice(dashIdx+1).trim():m;
    const direct=refEngins.find(e=>(e.code&&e.code.toLowerCase()===codePart)||e.engin.toLowerCase()===m||e.engin.toLowerCase()===enginPart||(enginPart&&e.engin.toLowerCase().includes(enginPart))||m.includes(e.engin.toLowerCase()));
    if(direct){console.log('[filtresEngin] direct →',direct.engin);return direct;}
    const BRANDS=['renault','peugeot','citroen','fiat','ford','opel','volkswagen','mercedes','iveco','dacia','toyota','nissan'];
    const raw=m.split(SEP);
    const keywords=raw.filter(w=>w.length>=3&&!BRANDS.includes(w)&&!/^v[uplc]/i.test(w)&&!/^\d{1,2}$/.test(w)).map(w=>/[a-z]/i.test(w)?w.replace(/\d+$/,''):w).filter(w=>w.length>=3);
    console.log('[filtresEngin] machine:',JSON.stringify(m),'raw:',raw,'keywords:',keywords,'refEngins:',refEngins.length);
    if(!keywords.length){console.log('[filtresEngin] → null (no keywords)');return null;}
    const found=refEngins.find(e=>keywords.some(kw=>e.engin.toLowerCase().includes(kw)));
    console.log('[filtresEngin] keyword match →',found?.engin||null);
    return found||null;
  })();

  const isVehLeger=/^v[puc]\b/i.test((ordre.machine||'').trim());

  const filtresVehicule=(()=>{
    if(!isVehLeger||!refVehicules.length) return null;
    const m=(ordre.machine||'').toLowerCase();
    const dashIdx=m.search(/[–—]/);
    const namePart=dashIdx>0?m.slice(dashIdx+1).trim():m;
    let found=refVehicules.find(v=>{const d=(v.designation||'').toLowerCase();return d&&namePart.includes(d);});
    if(found) return found;
    const words=namePart.split(/[\s\-]+/).filter(w=>w.length>=3);
    found=refVehicules.find(v=>{const d=(v.designation||'').toLowerCase();return d&&words.some(w=>d.includes(w)||w.includes(d));});
    return found||null;
  })();

  const filtresActive=isVehLeger?filtresVehicule:filtresEngin;
  const filtresActiveLabels=isVehLeger?FILTRE_VEH_LABELS:FILTRE_OR_LABELS;

  const isPneuRemplacement=ordre.typePanne==="Pneumatique — Remplacement de pneu";
  const isPneuReparation=ordre.typePanne==="Pneumatique — Réparation de pneu";
  const isPneu=isPneuRemplacement||isPneuReparation;
  const _allProds=products||[];
  const pneuRef=filtresVehicule?.pneu||null;
  const pneuProduit=isPneuRemplacement&&pneuRef?_allProds.find(p=>{const n=(p.name||'').toLowerCase();const id=(p.id||'').toLowerCase();const ref=pneuRef.toLowerCase();return n.includes(ref)||ref.includes(id);;}):null;
  const svcMontage={id:'forfait-montage-equilibrage',name:'Forfait montage et équilibrage',prix:25,fournisseur:'',location:''};
  const svcReparation={id:'forfait-reparation-pneu',name:'Forfait réparation pneu',prix:25,fournisseur:'',location:''};

  const filtresDisponibles=(()=>{
    if(ordre.typePanne!=="Révision / Entretien"||!filtresActive) return [];
    const allProds=products||[];
    const result=[];
    filtresActiveLabels.forEach(f=>{
      const ref=filtresActive[f.key];
      if(!ref) return;
      const refs=ref.split('/').map(r=>r.trim().replace(/\s*x\d+$/i,'').trim()).filter(Boolean);
      let found=null;
      for(const r of refs){const rL=r.toLowerCase();found=allProds.find(p=>(p.id||'').toLowerCase()===rL||(p.id||'').toLowerCase().includes(rL)||(p.name||'').toLowerCase().includes(rL));if(found)break;}
      if(!found) return;
      const stock=getStock(found);
      if(stock>0){result.push({fLabel:f.label,ref,product:found,stock,isEquivalent:false,noSplit:!!f.noSplit});return;}
      const eqIds=equivalences[found.id]||[];
      for(const eqId of eqIds){
        const eqProd=allProds.find(p=>p.id===eqId);
        if(eqProd){const s=getStock(eqProd);if(s>0){result.push({fLabel:f.label,ref,product:eqProd,stock:s,isEquivalent:true,originalRef:ref});break;}}
      }
    });
    return result;
  })();

  useEffect(()=>{
    if(filtresActive){
      const checked={};
      filtresActiveLabels.forEach(f=>{ if(filtresActive[f.key]) checked[f.key]=true; });
      setFiltresChecked(checked);
    }
  },[filtresActive?.id]);

  const handleAddFiltresOR = () => {
    const allProds=products||[];
    const usedIds=new Set(ordre.pieces.map(p=>p.id));
    const newPieces=[];
    filtresActiveLabels.forEach(f=>{
      if(!filtresChecked[f.key]||!filtresActive?.[f.key]) return;
      const ref=filtresActive[f.key];
      const refs=ref.split('/').map(r=>r.trim().replace(/\s*x\d+$/i,'').trim()).filter(Boolean);
      let found=null;
      for(const r of refs){
        const rL=r.toLowerCase();
        found=allProds.find(p=>(p.id||'').toLowerCase()===rL||(p.id||'').toLowerCase().includes(rL)||(p.name||'').toLowerCase().includes(rL));
        if(found) break;
      }
      const pieceId=found?found.id:`ref-${f.key}-${ordre.id}`;
      if(usedIds.has(pieceId)) return;
      usedIds.add(pieceId);
      newPieces.push({id:pieceId,name:found?found.name:`${f.label} — ${ref}`,fournisseur:found?found.fournisseur||'':'',location:found?found.location||'':'',prix:found?.prix||null,qte:1,sortie:false});
    });
    if(newPieces.length>0) onUpdate({...ordre,pieces:[...ordre.pieces,...newPieces]});
    setShowFiltresMenu(false);
  };

  const handleSearchPiece = v => {
    setSearchPiece(v);
    if(v.length<2){setSuggPieces([]);return;}
    const s=v.toLowerCase();
    const allProds=products||[];
    const usedIds=new Set(ordre.pieces.map(p=>p.id));
    const filtreItems=[];
    if(filtresActive){
      filtresActiveLabels.forEach(f=>{
        const ref=filtresActive[f.key];
        if(!ref) return;
        if(!f.label.toLowerCase().includes(s)&&!ref.toLowerCase().includes(s)) return;
        const refs=ref.split('/').map(r=>r.trim().replace(/\s*x\d+$/i,'').trim()).filter(Boolean);
        let found=null;
        for(const r of refs){const rL=r.toLowerCase();found=allProds.find(p=>(p.id||'').toLowerCase()===rL||(p.id||'').toLowerCase().includes(rL)||(p.name||'').toLowerCase().includes(rL));if(found)break;}
        const pieceId=found?found.id:`ref-${f.key}-${ordre.id}`;
        if(usedIds.has(pieceId)) return;
        filtreItems.push({_type:'filtre',_label:f.label,_ref:ref,id:pieceId,name:found?found.name:`${f.label} — ${ref}`,fournisseur:found?found.fournisseur||'':'',location:found?found.location||'':'',prix:found?.prix||null,qte:1,sortie:false});
      });
    }
    const catalogItems=allProds.filter(p=>!usedIds.has(p.id)&&((p.name||"").toLowerCase().includes(s)||(p.id||"").toLowerCase().includes(s)));
    setSuggPieces([...filtreItems,...catalogItems].slice(0,8));
  };
  const addPiece = p => {
    onUpdate({...ordre,pieces:[...ordre.pieces,{id:p.id,name:p.name,fournisseur:p.fournisseur,location:p.location,prix:p.prix,qte:1,sortie:false}]});
    setSearchPiece(""); setSuggPieces([]);
  };
  // Chaque geste est transmis avec son opération (2e argument) : la file la rejoue sur la dernière liste du serveur.
  const majPiecesOR=maj=>onUpdate({...ordre,pieces:maj(ordre.pieces)},maj);
  const addPieceQte=(p,qte)=>{const piece={id:p.id||`virt-${Date.now()}`,name:p.name,fournisseur:p.fournisseur||'',location:p.location||'',prix:p.prix||null,qte,sortie:false};return majPiecesOR(pieces=>[...pieces,piece]);};
  const removePiece = id => majPiecesOR(pieces=>pieces.filter(p=>p.id!==id||p.sortie));
  const updateQte = (id,qte) => majPiecesOR(pieces=>pieces.map(p=>p.id===id&&!p.sortie?{...p,qte}:p));
  const allSorties=ordre.pieces.length>0&&ordre.pieces.every(p=>p.sortie);
  const coutPieces=valeurPieces(ordre.pieces);
  const totalCout=coutPieces.total;
  const noteCout=coutPieces.manquants?` (${noteSansPrix(coutPieces.manquants,"pièce")})`:"";

  const _fileName=(ext)=>{
    const d=new Date().toLocaleDateString("fr-FR").replace(/\//g,"-");
    const im=(ordre.immat||"").replace(/[^a-zA-Z0-9]/g,"_")||"SANSIMMAT";
    return `OR_${ordre.numero}_${im}_${d}.${ext}`;
  };

  const exportFichePDF=async()=>{
    const doc=await pdfFiche(await chargerJsPdf(),{ordre,temps:sessions,tarifs:tarifsMap,siteId});
    doc.save(_fileName("pdf"));
  };
  const exportFicheExcel=async()=>{
    const XLSX=await import("xlsx");
    await enregistrerExcelAvecLogo(XLSX,classeurFiche(XLSX,{ordre,temps:sessions,tarifs:tarifsMap,siteId}),_fileName("xlsx"),siteId);
  };

  return (
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,backdropFilter:"blur(2px)"}}>
      <div className="fiche-or" style={{background:"var(--bg-ffffff)",borderRadius:20,width:"min(98vw,760px)",maxHeight:"92vh",overflowY:"auto",boxShadow:"0 24px 64px rgba(0,0,0,0.25)"}}>
        <div style={{padding:"20px 26px",borderBottom:"1px solid var(--bd-e0e0d8)",display:"flex",flexWrap:"wrap",gap:12,justifyContent:"space-between",alignItems:"center",background:"var(--bg-1e2330)",borderRadius:"20px 20px 0 0"}}>
          <div style={{flex:"1 1 200px",minWidth:0}}>
            <div style={{color:"var(--fg-8a9ab8)",fontSize:11,fontWeight:600,marginBottom:4,letterSpacing:"0.08em"}}>ORDRE DE RÉPARATION</div>
            <div style={{color:"var(--fg-ffffff)",fontWeight:900,fontSize:28,fontFamily:"monospace",letterSpacing:"0.04em"}}>{ordre.numero}</div>
            <div style={{marginTop:6}}>
              <div style={{color:"var(--fg-f3f4f6)",fontSize:14,fontWeight:700}}>🚗 {ordre.machine}{ordre.immat?` — ${ordre.immat}`:""}</div>
              {ordre.typePanne&&<div style={{color:"var(--fg-8a9ab8)",fontSize:12,marginTop:2}}>🔧 {ordre.typePanne}</div>}
            </div>
            <div style={{display:"flex",gap:12,marginTop:6,flexWrap:"wrap"}}>
              {equipeOrdre(ordre).length>0&&<span style={{color:"var(--fg-d1d5db)",fontSize:12}}>👤 {texteEquipe(ordre)}</span>}
              {ordre.priorite&&(()=>{const p=OR_PRIORITES[ordre.priorite];return <span style={{background:p?.bg,color:p?.text,padding:"1px 8px",borderRadius:99,fontSize:11,fontWeight:700}}>{ordre.priorite.charAt(0).toUpperCase()+ordre.priorite.slice(1)}</span>;})()}
            </div>
          </div>
          <div style={{display:"flex",gap:8,alignItems:"center",flexShrink:0}}>
            <Badge status={ordre.statut} map={OR_STATUTS}/>
            <button onClick={exportFichePDF} title="Exporter en PDF" style={{background:"rgba(255,255,255,0.12)",border:"1px solid rgba(255,255,255,0.2)",borderRadius:8,padding:"5px 11px",cursor:"pointer",fontSize:12,fontWeight:600,color:"var(--fg-ffffff)"}}>💾 PDF</button>
            <button onClick={exportFicheExcel} title="Exporter en Excel" style={{background:"rgba(255,255,255,0.12)",border:"1px solid rgba(255,255,255,0.2)",borderRadius:8,padding:"5px 11px",cursor:"pointer",fontSize:12,fontWeight:600,color:"var(--fg-ffffff)"}}>📊 Excel</button>
            <button onClick={onClose} style={{background:"rgba(255,255,255,0.1)",border:"none",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:16,color:"var(--fg-ffffff)"}}>✕</button>
          </div>
        </div>

        <TechniciensOrdre ordre={ordre} ordres={ordres} comptes={comptes} role={role} onUpdate={onUpdate} erreurNoms={erreurNoms}/>

        {/* Onglets */}
        <AvisChrono message={temps.message} panne={temps.panneLecture} onFermer={()=>temps.setMessage(null)}/>
        <div style={{display:"flex",borderBottom:"2px solid var(--bd-e0e0d8)",background:"var(--bg-f9fafb)"}}>
          {[{v:"fiche",l:"📋 Fiche OR"},{v:"temps",l:"⏱️ Temps passé"}].map(t=>(
            <button key={t.v} onClick={()=>setTabFiche(t.v)}
              style={{padding:"13px 22px",background:"none",border:"none",borderBottom:`3px solid ${tabFiche===t.v?"var(--bd-1e2330)":"transparent"}`,marginBottom:-2,cursor:"pointer",fontWeight:tabFiche===t.v?700:500,fontSize:13,color:tabFiche===t.v?"var(--fg-1e2330)":"var(--fg-6b7280)",whiteSpace:"nowrap"}}>
              {t.l}
            </button>
          ))}
        </div>
        <div style={{padding:"22px 26px",display:tabFiche==="fiche"?"flex":"none",flexDirection:"column",gap:20}}>
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(170px,1fr))",gap:10}}>
            {[{l:"Machine",v:ordre.machine},{l:"Immat.",v:ordre.immat||"—"},...(ordre.type_compteur==="h"?[{l:"Heures moteur",v:ordre.heures_moteur!=null?`${ordre.heures_moteur} h`:"—"}]:[{l:"Kilométrage",v:ordre.kilometrage!=null?`${ordre.kilometrage.toLocaleString("fr-FR")} km`:"—"}]),{l:"Panne",v:ordre.typePanne},{l:"Technicien(s)",v:texteEquipe(ordre)||"—"},{l:"Ouvert le",v:new Date(ordre.dateOuverture).toLocaleDateString("fr-FR")},{l:"Priorité",v:<Badge status={ordre.priorite} map={OR_PRIORITES}/>},...(ordre.statut==="termine"&&ordre.dateCloture?[{l:"Clôturé le",v:new Date(ordre.dateCloture).toLocaleDateString("fr-FR")}]:[])].map(r=>(
              <div key={r.l} style={{background:"var(--bg-f9fafb)",borderRadius:10,padding:"10px 14px"}}>
                <div style={{fontSize:11,color:"var(--fg-8a9ab8)",marginBottom:3}}>{r.l}</div>
                <div style={{fontWeight:700,fontSize:13,color:"var(--fg-1a1a1a)"}}>{r.v}</div>
              </div>
            ))}
          </div>
          <div>
            <h3 style={{fontWeight:800,fontSize:15,color:"var(--fg-1a1a1a)",margin:"0 0 8px"}}>🚗 Machine / Immatriculation</h3>
            <div style={{display:"grid",gridTemplateColumns:"1fr auto",gap:8,marginBottom:8}}>
              <input value={editMachine} onChange={e=>setEditMachine(e.target.value)} placeholder="Désignation de la machine" style={{padding:"9px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none"}}/>
              <input value={editImmat} onChange={e=>setEditImmat(e.target.value)} placeholder="Immat." style={{padding:"9px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none",width:120,fontFamily:"monospace"}}/>
            </div>
            <div style={{display:"flex",gap:8,alignItems:"center"}}>
              <div style={{display:"flex",borderRadius:8,overflow:"hidden",border:"1px solid var(--bd-e0e0d8)",flexShrink:0}}>
                {[{v:"km",l:"📏 km"},{v:"h",l:"⏱ h moteur"}].map(opt=>(
                  <button key={opt.v} onClick={()=>setEditCompteurType(opt.v)}
                    style={{padding:"8px 12px",border:"none",background:editCompteurType===opt.v?"var(--bg-1e2330)":"var(--bg-ffffff)",color:editCompteurType===opt.v?"var(--fg-ffffff)":"var(--fg-555555)",fontWeight:600,cursor:"pointer",fontSize:12}}>
                    {opt.l}
                  </button>
                ))}
              </div>
              {editCompteurType==="km"
                ?<input type="number" min="0" value={editKm} onChange={e=>setEditKm(e.target.value)} placeholder="Ex : 45000"
                    style={{flex:1,padding:"9px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none"}}/>
                :<input type="number" min="0" step="0.1" value={editHm} onChange={e=>setEditHm(e.target.value)} placeholder="Ex : 1234.5"
                    style={{flex:1,padding:"9px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none"}}/>
              }
            </div>
            <button onClick={()=>onUpdate({...ordre,machine:editMachine,immat:editImmat,type_compteur:editCompteurType,kilometrage:editKm?parseInt(editKm):null,heures_moteur:editHm?parseFloat(editHm):null})}
              style={{marginTop:7,padding:"7px 16px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,cursor:"pointer",fontWeight:600,fontSize:13}}>💾 Sauvegarder</button>
          </div>

          <div>
            <h3 style={{fontWeight:800,fontSize:15,color:"var(--fg-1a1a1a)",margin:"0 0 8px"}}>🔧 Type de panne</h3>
            <select value={editPanneSelect} onChange={e=>{const v=e.target.value;setEditPanneSelect(v);if(v!=="Autre")setEditTypePanne(v);else setEditTypePanne("");}} style={{width:"100%",padding:"9px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none",background:"var(--bg-ffffff)"}}>
              <option value="">— Sélectionner —</option>
              {PANNE_OPTIONS.map(o=><option key={o}>{o}</option>)}
              <option>Autre</option>
            </select>
            {editPanneSelect==="Autre"&&<input value={editTypePanne} onChange={e=>setEditTypePanne(e.target.value)} placeholder="Préciser…" style={{width:"100%",padding:"9px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none",marginTop:6,boxSizing:"border-box"}}/>}
            <button onClick={()=>onUpdate({...ordre,typePanne:editTypePanne||editPanneSelect})} disabled={!editTypePanne&&!editPanneSelect} style={{marginTop:7,padding:"7px 16px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,cursor:"pointer",fontWeight:600,fontSize:13}}>💾 Sauvegarder</button>
          </div>

          <div>
            <h3 style={{fontWeight:800,fontSize:15,color:"var(--fg-1a1a1a)",margin:"0 0 8px"}}>📋 Description</h3>
            <textarea value={editDesc} onChange={e=>setEditDesc(e.target.value)} rows={2} placeholder="Décrivez le problème…" style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",resize:"vertical",boxSizing:"border-box",fontFamily:"inherit"}}/>
            <button onClick={()=>onUpdate({...ordre,description:editDesc})} style={{marginTop:7,padding:"7px 16px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,cursor:"pointer",fontWeight:600,fontSize:13}}>💾 Sauvegarder</button>
          </div>

          <div>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:filtresActive&&showFiltresMenu?6:10}}>
              <h3 style={{fontWeight:800,fontSize:15,color:"var(--fg-1a1a1a)",margin:0}}>🔧 Pièces nécessaires</h3>
              <div style={{display:"flex",gap:8,alignItems:"center"}}>
                {(totalCout>0||noteCout)&&<div style={{fontSize:13,fontWeight:700,color:"var(--fg-3b82f6)"}}>Total : {formatTotal(coutPieces,"pièce")}</div>}
                {filtresActive&&(
                  <button onClick={()=>setShowFiltresMenu(v=>!v)}
                    style={{padding:"5px 12px",background:showFiltresMenu?"var(--bg-1e2330)":"var(--bg-f1f5f9)",color:showFiltresMenu?"var(--fg-ffffff)":"var(--fg-555555)",border:"none",borderRadius:8,fontWeight:600,cursor:"pointer",fontSize:12}}>
                    🔩 Filtres {isVehLeger?"véhicule":"engin"} {showFiltresMenu?"▲":"▼"}
                  </button>
                )}
              </div>
            </div>
            {filtresActive&&showFiltresMenu&&(
              <div style={{background:"var(--bg-f8fafc)",border:"1px solid var(--bd-e2e8f0)",borderRadius:12,padding:"12px 14px",marginBottom:12}}>
                <div style={{fontSize:12,fontWeight:700,color:"var(--fg-555555)",marginBottom:8}}>
                  Filtres pour <strong>{filtresActive.engin||filtresActive.designation}</strong>{filtresActive.categorie&&<span style={{background:"var(--bg-e0e7ff)",color:"var(--fg-3730a3)",padding:"1px 7px",borderRadius:99,fontSize:10,fontWeight:700,marginLeft:6}}>{filtresActive.categorie}</span>}
                </div>
                <div style={{display:"flex",flexDirection:"column",gap:4}}>
                  {filtresActiveLabels.filter(f=>filtresActive[f.key]).map(f=>(
                    <label key={f.key} style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer",padding:"5px 8px",borderRadius:7,background:filtresChecked[f.key]?"var(--bg-eff6ff)":"var(--bg-ffffff)",border:`1px solid ${filtresChecked[f.key]?"var(--bd-bfdbfe)":"var(--bd-e0e0d8)"}`}}>
                      <input type="checkbox" checked={!!filtresChecked[f.key]} onChange={e=>setFiltresChecked(p=>({...p,[f.key]:e.target.checked}))}
                        style={{width:14,height:14,cursor:"pointer",accentColor:"var(--bg-1e40af)"}}/>
                      <span style={{fontSize:11,fontWeight:600,color:"var(--fg-555555)",minWidth:120}}>{f.label}</span>
                      <span style={{fontSize:10,color:"var(--fg-6b7280)",fontFamily:"monospace"}}>{filtresActive[f.key]}</span>
                    </label>
                  ))}
                </div>
                <div style={{display:"flex",gap:8,marginTop:10}}>
                  <button onClick={handleAddFiltresOR}
                    disabled={!Object.values(filtresChecked).some(Boolean)}
                    style={{flex:1,padding:"8px",background:Object.values(filtresChecked).some(Boolean)?"var(--bg-1e2330)":"var(--bg-e0e0d8)",color:Object.values(filtresChecked).some(Boolean)?"var(--fg-ffffff)":"var(--fg-8a9ab8)",border:"none",borderRadius:8,fontWeight:700,cursor:"pointer",fontSize:12}}>
                    ➕ Ajouter à l'OR
                  </button>
                  <button onClick={()=>setShowFiltresMenu(false)} style={{padding:"8px 14px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,fontWeight:600,cursor:"pointer",fontSize:12}}>Fermer</button>
                </div>
              </div>
            )}
            {ordre.pieces.length===0?(
              <div style={{padding:16,textAlign:"center",background:"var(--bg-f9fafb)",borderRadius:10,color:"var(--fg-8a9ab8)",fontSize:13,marginBottom:12}}>Aucune pièce — recherchez ci-dessous</div>
            ):(
              <div style={{display:"flex",flexDirection:"column",gap:7,marginBottom:12}}>
                {ordre.pieces.map(p=>{
                  const prod=(products||[]).find(x=>x.id===p.id);
                  const stock=prod?getStock(prod):0;
                  const svc=isService(p.name);
                  const stockOk=svc||stock>=p.qte;
                  const sortieEnCours=sortiesEnCours.includes(`${ordre.id}:${p.id}`);
                  return (
                    <div key={p.id} style={{display:"flex",alignItems:"center",gap:10,padding:"11px 14px",borderRadius:10,background:p.sortie?"var(--bg-f0fdf4)":!stockOk?"var(--bg-fff1f2)":"var(--bg-ffffff)",border:`1px solid ${p.sortie?"var(--bd-bbf7d0)":!stockOk?"var(--bd-fecaca)":"var(--bd-e0e0d8)"}`}}>
                      <div style={{flex:1}}>
                        <div style={{fontWeight:700,fontSize:13,color:"var(--fg-1a1a1a)"}}>{p.name}</div>
                        <div style={{fontSize:11,color:"var(--fg-6b7280)",marginTop:2}}>
                          {!svc&&<>{p.id}{p.location?` · ${p.location}`:""} · Dispo : <strong style={{color:stock===0?"var(--fg-dc2626)":"var(--fg-059669)"}}>{formatQuantite(stock)}</strong></>}
                          {svc&&<><span style={{background:"var(--bg-dbeafe)",color:"var(--fg-1e40af)",padding:"1px 7px",borderRadius:99,fontSize:10,fontWeight:700}}>Service</span>{p.id&&p.id!==`virt-${Date.now()}`?` · ${p.id}`:""}</>}
                        </div>
                        {p.prix>0&&<div style={{fontSize:12,color:"var(--fg-555555)",marginTop:2}}><span style={{fontWeight:600}}>{formatDecimal(p.prix, 2)} €/u</span>{p.qte>1&&<span style={{color:"var(--fg-1a1a1a)",fontWeight:700,marginLeft:8}}>= {formatDecimal(p.prix*p.qte, 2)} €</span>}</div>}
                        {!(p.prix>0)&&<div style={{fontSize:12,color:"var(--fg-8a9ab8)",marginTop:2}}>{SANS_PRIX}</div>}
                      </div>
                      <div style={{display:"flex",alignItems:"center",gap:8}}>
                        <ChampQuantite valeur={p.qte} onValeur={qte=>updateQte(p.id,qte)} disabled={p.sortie} style={{width:55,padding:"5px 7px",border:"1px solid var(--bd-e0e0d8)",borderRadius:7,fontSize:13,fontWeight:700,textAlign:"center",outline:"none"}}/>
                        {p.sortie
                          ? <span style={{background:"var(--bg-d1fae5)",color:"var(--fg-065f46)",padding:"5px 10px",borderRadius:8,fontSize:11,fontWeight:700}}>✅ Sorti</span>
                          : <button onClick={()=>onSortir(ordre,p)} disabled={sortieEnCours||(!svc&&stock<p.qte)} style={{padding:"6px 12px",background:!stockOk?"var(--bg-f3f4f6)":"var(--bg-1e2330)",color:!stockOk?"var(--fg-8a9ab8)":"var(--fg-ffffff)",border:"none",borderRadius:8,cursor:!stockOk?"not-allowed":"pointer",fontSize:12,fontWeight:600}}>{sortieEnCours?"⏳ Sortie…":!stockOk?"Stock insuf.":"📤 Sortir"}</button>
                        }
                        {!p.sortie&&<button onClick={()=>removePiece(p.id)} style={{padding:"5px 8px",background:"var(--bg-fee2e2)",border:"none",borderRadius:7,cursor:"pointer",color:"var(--fg-dc2626)",fontSize:12}}>✕</button>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {isPneu&&(()=>{
              const montageAdded=ordre.pieces.some(p=>p.id===svcMontage.id||(p.name||'').toLowerCase().includes('montage'));
              const pneuAdded=pneuProduit&&ordre.pieces.some(p=>p.id===pneuProduit.id);
              const repAdded=ordre.pieces.some(p=>p.id===svcReparation.id);
              const rowStyle={display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 12px",borderRadius:9,border:"1px solid var(--bd-e0f2fe)",background:"var(--bg-ffffff)",marginBottom:5};
              const badgeGreen={background:"var(--bg-dcfce7)",color:"var(--fg-15803d)",padding:"2px 8px",borderRadius:99,fontSize:10,fontWeight:700};
              const badgeRed={background:"var(--bg-fee2e2)",color:"var(--fg-dc2626)",padding:"2px 8px",borderRadius:99,fontSize:10,fontWeight:700};
              const btnAdd={color:"var(--fg-3b82f6)",fontSize:12,fontWeight:600,cursor:"pointer",userSelect:"none"};
              const btnAdded={fontSize:11,color:"var(--fg-10b981)",fontWeight:600};
              return(
                <div style={{marginBottom:12,background:"var(--bg-f0f9ff)",border:"1px solid var(--bd-bae6fd)",borderRadius:12,padding:"12px 14px"}}>
                  <div style={{fontSize:12,fontWeight:700,color:"var(--fg-0c4a6e)",marginBottom:8,display:"flex",alignItems:"center",gap:6}}>
                    🛞 {isPneuRemplacement?"Pneu recommandé":"Réparation pneu"}
                    <span style={{marginLeft:"auto",display:"flex",alignItems:"center",gap:5,fontSize:11,fontWeight:500,color:"var(--fg-555555)"}}>
                      Nb roues :
                      <button onClick={()=>setNbreRoues(n=>Math.max(1,n-1))} style={{width:20,height:20,border:"1px solid var(--bd-d1d5db)",borderRadius:4,background:"var(--bg-ffffff)",cursor:"pointer",fontWeight:700,display:"flex",alignItems:"center",justifyContent:"center",fontSize:13,padding:0}}>−</button>
                      <strong>{nbreRoues}</strong>
                      <button onClick={()=>setNbreRoues(n=>n+1)} style={{width:20,height:20,border:"1px solid var(--bd-d1d5db)",borderRadius:4,background:"var(--bg-ffffff)",cursor:"pointer",fontWeight:700,display:"flex",alignItems:"center",justifyContent:"center",fontSize:13,padding:0}}>+</button>
                    </span>
                  </div>

                  {isPneuRemplacement&&(pneuRef?(
                    <div style={rowStyle}>
                      <div>
                        <div style={{fontWeight:700,fontSize:13}}>{pneuProduit?pneuProduit.name:"Pneu"}</div>
                        <div style={{fontSize:11,color:"var(--fg-6b7280)",fontFamily:"monospace"}}>{pneuRef}</div>
                      </div>
                      <div style={{display:"flex",gap:6,alignItems:"center"}}>
                        {pneuProduit?(
                          getStock(pneuProduit)>0
                            ?<><span style={badgeGreen}>En stock : {formatQuantite(getStock(pneuProduit))}</span>{!pneuAdded&&<span style={btnAdd} onClick={()=>addPieceQte(pneuProduit,nbreRoues)}>+ Ajouter ×{nbreRoues}</span>}{pneuAdded&&<span style={btnAdded}>✅ Ajouté</span>}</>
                            :<span style={badgeRed}>Non en stock</span>
                        ):<span style={{fontSize:11,color:"var(--fg-6b7280)",fontStyle:"italic"}}>Non référencé dans le catalogue</span>}
                      </div>
                    </div>
                  ):<div style={{fontSize:12,color:"var(--fg-6b7280)",fontStyle:"italic",marginBottom:6}}>Pneu non référencé pour ce véhicule</div>)}

                  {isPneuReparation&&(
                    <div style={rowStyle}>
                      <div>
                        <div style={{fontWeight:700,fontSize:13}}>Forfait réparation pneu</div>
                        <div style={{fontSize:11,color:"var(--fg-6b7280)"}}>25,00 € — service</div>
                      </div>
                      <div style={{display:"flex",gap:6,alignItems:"center"}}>
                        {!repAdded&&<span style={btnAdd} onClick={()=>addPiece(svcReparation)}>+ Ajouter</span>}
                        {repAdded&&<span style={btnAdded}>✅ Ajouté</span>}
                      </div>
                    </div>
                  )}

                  <div style={{...rowStyle,marginBottom:0,background:"var(--bg-f0fdf4)",borderColor:"var(--bd-bbf7d0)"}}>
                    <div>
                      <div style={{fontWeight:700,fontSize:13}}>Forfait montage et équilibrage</div>
                      <div style={{fontSize:11,color:"var(--fg-6b7280)"}}>25,00 € × {nbreRoues} = {formatDecimal(25*nbreRoues, 2)} € — service</div>
                    </div>
                    <div style={{display:"flex",gap:6,alignItems:"center"}}>
                      {!montageAdded&&<span style={btnAdd} onClick={()=>addPieceQte(svcMontage,nbreRoues)}>+ Ajouter</span>}
                      {montageAdded&&<span style={btnAdded}>✅ Ajouté</span>}
                    </div>
                  </div>
                </div>
              );
            })()}
            {filtresDisponibles.length>0&&(
              <div style={{marginBottom:12}}>
                <div style={{fontSize:12,fontWeight:700,color:"var(--fg-065f46)",marginBottom:6,display:"flex",alignItems:"center",gap:5}}>🔧 Filtres disponibles en stock</div>
                <div style={{display:"flex",flexDirection:"column",gap:5}}>
                  {filtresDisponibles.map((item,i)=>{
                    const alreadyAdded=ordre.pieces.some(p=>p.id===item.product.id);
                    return(
                      <div key={i} onClick={()=>{if(!alreadyAdded)addPiece({...item.product,qte:1,sortie:false});}}
                        style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"9px 14px",background:alreadyAdded?"var(--bg-f0fdf4)":"var(--bg-ffffff)",border:`1px solid ${alreadyAdded?"var(--bd-bbf7d0)":"var(--bd-d1fae5)"}`,borderRadius:10,cursor:alreadyAdded?"default":"pointer"}}
                        onMouseEnter={e=>{if(!alreadyAdded)e.currentTarget.style.background="#f0fdf4";}} onMouseLeave={e=>{if(!alreadyAdded)e.currentTarget.style.background="#fff";}}>
                        <div>
                          <div style={{fontWeight:700,fontSize:13,color:"var(--fg-1a1a1a)"}}>{item.fLabel}</div>
                          <div style={{fontSize:11,color:"var(--fg-6b7280)",fontFamily:"monospace"}}>
                            {item.product.id}
                            {item.isEquivalent&&<span style={{color:"var(--fg-92400e)",marginLeft:6}}>(éq. de {item.originalRef})</span>}
                          </div>
                        </div>
                        <div style={{display:"flex",gap:6,alignItems:"center"}}>
                          {item.isEquivalent&&<span style={{background:"var(--bg-fef3c7)",color:"var(--fg-92400e)",padding:"2px 7px",borderRadius:99,fontSize:10,fontWeight:700}}>Équivalent</span>}
                          <span style={{background:"var(--bg-dcfce7)",color:"var(--fg-15803d)",padding:"2px 8px",borderRadius:99,fontSize:10,fontWeight:700}}>En stock : {formatQuantite(item.stock)}</span>
                          {alreadyAdded?<span style={{fontSize:11,color:"var(--fg-10b981)",fontWeight:600}}>✅ Ajouté</span>:<span style={{color:"var(--fg-3b82f6)",fontSize:12,fontWeight:600}}>+ Ajouter</span>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            <div style={{position:"relative"}}>
              <input value={searchPiece} onChange={e=>handleSearchPiece(e.target.value)} placeholder="🔍  Ajouter une pièce…" style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
              {suggPieces.length>0&&(
                <div style={{position:"absolute",top:"100%",left:0,right:0,background:"var(--bg-ffffff)",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,boxShadow:"0 8px 24px rgba(0,0,0,0.1)",zIndex:100,overflow:"hidden",marginTop:4}}>
                  {suggPieces.map((p,i)=>{
                    if(p._type==="filtre") return(
                      <div key={`${p.id} ${i}`} onClick={()=>addPiece(p)} style={{padding:"9px 14px",cursor:"pointer",borderBottom:"1px solid var(--bd-f3f4f6)",display:"flex",justifyContent:"space-between",alignItems:"center"}}
                        onMouseEnter={e=>e.currentTarget.style.background="#fff7ed"} onMouseLeave={e=>e.currentTarget.style.background="#fff"}>
                        <div><div style={{fontWeight:600,fontSize:13}}>{p._label}</div><div style={{fontSize:11,color:"var(--fg-6b7280)",fontFamily:"monospace"}}>{p._ref}</div></div>
                        <div style={{display:"flex",gap:8,alignItems:"center"}}>
                          <span style={{background:"var(--bg-fed7aa)",color:"var(--fg-9a3412)",padding:"2px 8px",borderRadius:99,fontSize:10,fontWeight:700}}>Filtre</span>
                          <span style={{color:"var(--fg-3b82f6)",fontSize:12,fontWeight:600}}>+ Ajouter</span>
                        </div>
                      </div>
                    );
                    const svc=isService(p.name);const s=svc?null:getStock(p);return(
                      <div key={`${p.id} ${i}`} onClick={()=>addPiece(p)} style={{padding:"9px 14px",cursor:"pointer",borderBottom:"1px solid var(--bd-f3f4f6)",display:"flex",justifyContent:"space-between"}}
                        onMouseEnter={e=>e.currentTarget.style.background="#f9fafb"} onMouseLeave={e=>e.currentTarget.style.background="#fff"}>
                        <div><div style={{fontWeight:600,fontSize:13}}>{p.name}</div><div style={{fontSize:11,color:"var(--fg-6b7280)"}}>{p.id} · {p.fournisseur||"—"}</div></div>
                        <div style={{display:"flex",gap:8,alignItems:"center"}}>
                          {svc?<span style={{background:"var(--bg-dbeafe)",color:"var(--fg-1e40af)",padding:"2px 7px",borderRadius:99,fontSize:10,fontWeight:700}}>Service</span>:<span style={{fontWeight:700,color:s===0?"var(--fg-dc2626)":"var(--fg-059669)",fontSize:14}}>{s}</span>}
                          {p.prix>0&&<span style={{fontSize:11,color:"var(--fg-8a9ab8)"}}>{formatDecimal(p.prix, 2)} €</span>}
                          <span style={{color:"var(--fg-3b82f6)",fontSize:12,fontWeight:600}}>+ Ajouter</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {(()=>{
            const sessTerminees=sessions.filter(s=>s.statut!=="en_cours"&&Number(s.duree_heures)>0);
            if(sessTerminees.length===0) return null;
            const totalMO=sessTerminees.reduce((a,s)=>a+Number(s.duree_heures)*(tarifsMap[s.technicien]||0),0);
            return(
              <div>
                <h3 style={{fontWeight:800,fontSize:15,color:"var(--fg-1a1a1a)",margin:"0 0 10px"}}>👷 Main d'œuvre</h3>
                <div style={{display:"flex",flexDirection:"column",gap:6}}>
                  {sessTerminees.map(s=>{
                    const dur=Number(s.duree_heures)||0;
                    const durB=bill15(dur);
                    const taux=tarifsMap[s.technicien];
                    const cout=taux!=null?durB*taux:null;
                    return(
                      <div key={s.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 12px",background:"var(--bg-f9fafb)",borderRadius:9,border:"1px solid var(--bd-e0e0d8)",fontSize:13}}>
                        <div>
                          <strong style={{color:"var(--fg-1a1a1a)"}}>{s.technicien||"—"}</strong>
                          <span style={{color:"var(--fg-6b7280)",marginLeft:6}}>{formatDecimal(dur, 2)} h</span>
                          {durB!==dur&&<span style={{color:"var(--fg-d97706)",marginLeft:4,fontSize:11}}>→ {formatDecimal(durB, 2)} h fact.</span>}
                          {taux!=null&&<span style={{color:"var(--fg-6b7280)",marginLeft:4}}>× {formatDecimal(Number(taux), 2)} €/h</span>}
                        </div>
                        {cout!=null
                          ?<span style={{fontWeight:700,color:"var(--fg-1a1a1a)"}}>{formatDecimal(cout, 2)} €</span>
                          :<span style={{color:"var(--fg-8a9ab8)",fontSize:11}}>tarif non défini</span>}
                      </div>
                    );
                  })}
                </div>
                {totalMO>0&&(
                  <div style={{display:"flex",justifyContent:"space-between",fontSize:13,fontWeight:700,color:"var(--fg-555555)",marginTop:8,padding:"6px 12px",background:"var(--bg-f1f5f9)",borderRadius:8}}>
                    <span>Total MO</span><span>{formatDecimal(totalMO, 2)} €</span>
                  </div>
                )}
              </div>
            );
          })()}

          <div>
            <h3 style={{fontWeight:800,fontSize:15,color:"var(--fg-1a1a1a)",margin:"0 0 8px"}}>📝 Notes technicien</h3>
            <textarea value={note} onChange={e=>setNote(e.target.value)} rows={3} placeholder="Observations, travaux effectués…" style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",resize:"vertical",boxSizing:"border-box",fontFamily:"inherit"}}/>
            <button onClick={()=>onUpdate({...ordre,notes:note})} style={{marginTop:7,padding:"7px 16px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,cursor:"pointer",fontWeight:600,fontSize:13}}>💾 Sauvegarder</button>
          </div>

          {(()=>{
            const sessTerminees=sessions.filter(s=>s.statut!=="en_cours"&&Number(s.duree_heures)>0);
            const totalMO=sessTerminees.reduce((a,s)=>a+bill15(s.duree_heures)*(tarifsMap[s.technicien]||0),0);
            const totalOR=totalCout+totalMO;
            if(totalOR<=0&&!noteCout) return null;
            return(
              <div style={{background:"var(--bg-f8fafc)",borderRadius:12,border:"1px solid var(--bd-e2e8f0)",padding:"12px 16px",display:"flex",flexDirection:"column",gap:6}}>
                {(totalCout>0||noteCout)&&(
                  <div style={{display:"flex",justifyContent:"space-between",fontSize:13,color:"var(--fg-6b7280)"}}>
                    <span>🔩 Total Pièces</span><span>{formatTotal(coutPieces,"pièce")}</span>
                  </div>
                )}
                {totalMO>0&&(
                  <div style={{display:"flex",justifyContent:"space-between",fontSize:13,color:"var(--fg-6b7280)"}}>
                    <span>👷 Total MO</span><span>{formatDecimal(totalMO, 2)} €</span>
                  </div>
                )}
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",paddingTop:6,borderTop:"1px solid var(--bd-e2e8f0)",marginTop:2}}>
                  <div style={{fontSize:14,color:"var(--fg-555555)",fontWeight:700}}>💶 TOTAL OR{noteCout}</div>
                  <div style={{fontSize:22,fontWeight:900,color:"var(--fg-1a1a1a)"}}>{formatDecimal(totalOR, 2)} €</div>
                </div>
              </div>
            );
          })()}

          <div style={{display:"flex",gap:8,flexWrap:"wrap",paddingTop:8,borderTop:"1px solid var(--bd-e0e0d8)"}}>
            <div style={{fontSize:13,fontWeight:600,color:"var(--fg-555555)",alignSelf:"center"}}>Statut :</div>
            {Object.entries(OR_STATUTS).map(([k,v])=>(
              <button key={k} onClick={()=>handleChangeStatut(k)} style={{padding:"7px 14px",borderRadius:9,border:`2px solid ${ordre.statut===k?"var(--bd-1e2330)":"var(--bd-e0e0d8)"}`,background:ordre.statut===k?v.bg:"var(--bg-ffffff)",color:ordre.statut===k?v.text:"var(--fg-6b7280)",fontWeight:600,cursor:"pointer",fontSize:12}}>{v.label}</button>
            ))}
          </div>

          <div style={{display:"flex",gap:8,flexWrap:"wrap",paddingTop:8,borderTop:"1px solid var(--bd-e0e0d8)"}}>
            <div style={{fontSize:13,fontWeight:600,color:"var(--fg-555555)",alignSelf:"center"}}>Priorité :</div>
            {[{k:"urgente",l:"🔴 Urgente"},{k:"haute",l:"🟡 Haute"},{k:"normale",l:"⚪ Normale"}].map(({k,l})=>{
              const v=OR_PRIORITES[k];
              return <button key={k} onClick={()=>onUpdate({...ordre,priorite:k})} style={{padding:"7px 14px",borderRadius:9,border:`2px solid ${ordre.priorite===k?"var(--bd-1e2330)":"var(--bd-e0e0d8)"}`,background:ordre.priorite===k?v.bg:"var(--bg-ffffff)",color:ordre.priorite===k?v.text:"var(--fg-6b7280)",fontWeight:600,cursor:"pointer",fontSize:12}}>{l}</button>;
            })}
          </div>

          {allSorties&&ordre.statut!=="termine"&&(
            <div style={{background:"var(--bg-d1fae5)",borderRadius:10,padding:"12px 16px",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
              <div style={{fontSize:13,color:"var(--fg-065f46)",fontWeight:600}}>✅ Toutes les pièces ont été sorties du stock !</div>
              <button onClick={()=>handleChangeStatut("termine")} style={{padding:"8px 16px",background:"var(--bg-059669)",color:"var(--fg-ffffff)",border:"none",borderRadius:9,fontWeight:700,cursor:"pointer",fontSize:13}}>Clôturer l'OR</button>
            </div>
          )}
        </div>

        <div style={{padding:"22px 26px",display:tabFiche==="temps"?"flex":"none",flexDirection:"column",gap:20}}>

          {/* ── Chronomètre ── */}
          {(()=>{
            const totalH=heuresTotales(sessions,[]);
            const totalCout=sessions.reduce((a,s)=>a+bill15(s.duree_heures)*(tarifsMap[s.technicien]||0),0);
            if(orClos) return(
              <div style={{textAlign:"center",padding:"28px 0",background:"var(--bg-f0fdf4)",borderRadius:16,border:"2px solid var(--bd-bbf7d0)"}}>
                <div style={{fontSize:11,color:"var(--fg-065f46)",fontWeight:600,marginBottom:8,letterSpacing:"0.08em"}}>OR CLÔTURÉ</div>
                <div style={{fontFamily:"monospace",fontSize:40,fontWeight:900,color:"var(--fg-059669)",letterSpacing:"0.04em",lineHeight:1}}>
                  {formatDecimal(totalH, 2)} h
                </div>
                {totalCout>0&&<div style={{marginTop:8,fontSize:16,fontWeight:800,color:"var(--fg-065f46)"}}>{formatDecimal(totalCout, 2)} €</div>}
                <div style={{marginTop:10,fontSize:12,color:"var(--fg-6b7280)"}}>{sessions.length} session{sessions.length>1?"s":""} · {ordre.statut==="annule"?"Annulé":"Terminé"}</div>
              </div>
            );
            return <ChronosOrdre chronos={chronos} secondes={secondesActives} chargement={temps.chargement} panne={temps.panneLecture} envoi={temps.envoi} role={role} personnes={comptes}
              onDemarrer={temps.demarrer} onArreter={c=>temps.arreter([c])}/>;
          })()}

          {/* ── Ajout manuel ── */}
          {peutModifierOrdre(role)&&<div className="heu-ajout">
            {orClos&&<p>Ordre clos : rouvrez-le (onglet « Fiche OR ») pour ajouter ou corriger des heures.</p>}
            {!orClos&&<button type="button" className="mag-second" disabled={temps.envoi} aria-expanded={showManualForm} onClick={()=>setShowManualForm(v=>!v)}>{showManualForm?"Annuler l'ajout":"Ajouter des heures"}</button>}
            {!orClos&&showManualForm&&<SaisieHeures role={role} compte={compte} ordre={ordre} personnes={comptes} erreurNoms={erreurNoms} envoi={temps.envoi} onEnregistrer={temps.saisirTemps} onFermer={()=>setShowManualForm(false)}/>}
          </div>}

          <HistoriqueHeures temps={temps} role={role} compte={compte} clos={orClos} coutDe={coutSession}
            total={heuresTotales(sessions,secondesActives)} coutTotal={sessions.reduce((a,s)=>a+coutSession(s),0)}/>
        </div>
      </div>
    </div>
  );
}

// ── MAIN ──────────────────────────────────────────────────────────────────────
// ── GÉNÉRATEUR DE CODES-BARRES ────────────────────────────────────────────────

// Encodage CODE128B pur JS — pas de dépendance externe
function encodeCode128(text) {
  const START_B = 104;
  const STOP = 106;
  const CODE128_CHARS = ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~';

  let checksum = START_B;
  const codes = [START_B];
  for (let i = 0; i < text.length; i++) {
    const idx = CODE128_CHARS.indexOf(text[i]);
    if (idx === -1) continue;
    codes.push(idx + 32);
    checksum += (idx + 32) * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(STOP);

  // Patterns CODE128
  const PATTERNS = [
    "11011001100","11001101100","11001100110","10010011000","10010001100","10001001100","10011001000","10011000100","10001100100","11001001000",
    "11001000100","11000100100","10110011100","10011011100","10011001110","10111001100","10011101100","10011100110","11001110010","11001011100",
    "11001001110","11011100100","11001110100","11101101110","11101001100","11100101100","11100100110","11101100100","11100110100","11100110010",
    "11011011000","11011000110","11000110110","10100011000","10001011000","10001000110","10110001000","10001101000","10001100010","11010001000",
    "11000101000","11000100010","10110111000","10110001110","10001101110","10111011000","10111000110","10001110110","11101110110","11010001110",
    "11000101110","11011101000","11011100010","11011101110","11101011000","11101000110","11100010110","11101101000","11101100010","11100011010",
    "11101111010","11001000010","11110001010","10100110000","10100001100","10010110000","10010000110","10000101100","10000100110","10110010000",
    "10110000100","10011010000","10011000010","10000110100","10000110010","11000010010","11001010000","11110111010","11000010100","10001111010",
    "10100111100","10010111100","10010011110","10111100100","10011110100","10011110010","11110100100","11110010100","11110010010","11011011110",
    "11011110110","11110110110","10101111000","10100011110","10001011110","10111101000","10111100010","11110101000","11110100010","10111011110",
    "10111101110","11101011110","11110101110","11010000100","11010010000","11010011100","1100011101011",
  ];

  let bars = "";
  codes.forEach(c => { if (PATTERNS[c]) bars += PATTERNS[c]; });
  return bars;
}

function BarcodeDisplay({ value, width = 200, height = 60, showValue = true, fontSize = 11 }) {
  const ref = useCallback(node => {
    if (!node || !value) return;
    try {
      const bars = encodeCode128(value.toUpperCase());
      if (!bars) return;

      const barW = Math.max(1, Math.floor(width / bars.length));
      const totalW = barW * bars.length;
      const svgH = showValue ? height + fontSize + 6 : height;

      // Build the SVG via DOM APIs — never innerHTML with the user-controlled
      // `value`, which would be an XSS sink (e.g. an article ref containing
      // "<img src=x onerror=...>"). textContent escapes it safely.
      const SVG_NS = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("width", totalW);
      svg.setAttribute("height", svgH);
      svg.setAttribute("viewBox", `0 0 ${totalW} ${svgH}`);
      svg.setAttribute("style", "max-width:100%;height:auto;");

      const bg = document.createElementNS(SVG_NS, "rect");
      bg.setAttribute("width", totalW);
      bg.setAttribute("height", svgH);
      bg.setAttribute("fill", "#fff");
      svg.appendChild(bg);

      let x = 0;
      for (let i = 0; i < bars.length; i++) {
        if (bars[i] === "1") {
          const bar = document.createElementNS(SVG_NS, "rect");
          bar.setAttribute("x", x);
          bar.setAttribute("y", "0");
          bar.setAttribute("width", barW);
          bar.setAttribute("height", height);
          bar.setAttribute("fill", "#000");
          svg.appendChild(bar);
        }
        x += barW;
      }

      if (showValue) {
        const text = document.createElementNS(SVG_NS, "text");
        text.setAttribute("x", totalW / 2);
        text.setAttribute("y", height + fontSize + 2);
        text.setAttribute("text-anchor", "middle");
        text.setAttribute("font-family", "monospace");
        text.setAttribute("font-size", fontSize);
        text.setAttribute("fill", "#000");
        text.textContent = value;
        svg.appendChild(text);
      }

      node.replaceChildren(svg);
    } catch(e) {
      const fallback = document.createElement("div");
      fallback.setAttribute("style", "border:1px dashed #ccc;padding:10px;font-size:11px;color:#999;text-align:center");
      fallback.textContent = value;
      node.replaceChildren(fallback);
    }
  }, [value, width, height, showValue, fontSize]);

  return <div ref={ref} style={{display:"inline-block"}}/>;
}

function GenerateurCodebarres({ products, stockOverrides }) {
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState([]);
  const [qtyParEtiquette, setQtyParEtiquette] = useState(1);
  const [showName, setShowName] = useState(true);
  const [showPrice, setShowPrice] = useState(false);
  const [showLocation, setShowLocation] = useState(true);
  const [taille, setTaille] = useState("medium");

  const tailles = {
    small:  { w: 160, h: 45, fs: 10 },
    medium: { w: 200, h: 60, fs: 12 },
    large:  { w: 260, h: 80, fs: 14 },
  };
  const t = tailles[taille];

  const filtered = products.filter(p => {
    if (search.length < 2) return false;
    const s = search.toLowerCase();
    return p.name.toLowerCase().includes(s) || p.id.toLowerCase().includes(s) || (p.fournisseur||"").toLowerCase().includes(s);
  }).slice(0, 30);

  const toggleSelect = p => setSelected(prev =>
    prev.find(x => x.id === p.id) ? prev.filter(x => x.id !== p.id) : [...prev, p]
  );
  const isSelected = p => selected.some(x => x.id === p.id);

  const handlePrint = () => {
    const printW = window.open("", "_blank");
    const etiquettes = selected.flatMap(p => {
      const bars = encodeCode128(p.id.toUpperCase());
      const barW = Math.max(1, Math.floor(t.w / bars.length));
      const totalW = barW * bars.length;
      let rects = "";
      let x = 0;
      for (let i = 0; i < bars.length; i++) {
        if (bars[i] === "1") rects += `<rect x="${x}" y="0" width="${barW}" height="${t.h}" fill="#000"/>`;
        x += barW;
      }
      const svgH = t.h + (showName || showPrice || showLocation ? t.fs + 8 : 0);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${svgH}" viewBox="0 0 ${totalW} ${svgH}"><rect width="${totalW}" height="${svgH}" fill="#fff"/>${rects}<text x="${totalW/2}" y="${t.h+t.fs+2}" text-anchor="middle" font-family="monospace" font-size="${t.fs}" fill="#000">${echapperHtml(p.id)}</text></svg>`;
      return Array(parseInt(qtyParEtiquette)||1).fill(null).map(() => `
        <div class="etiquette">
          ${svg}
          ${showName ? `<div class="nom">${echapperHtml(p.name)}</div>` : ""}
          ${showLocation&&p.location ? `<div class="loc">📍 ${echapperHtml(p.location)}</div>` : ""}
          ${showPrice&&p.prix>0 ? `<div class="prix">${formatDecimal(p.prix, 2)} €</div>` : ""}
        </div>`);
    }).join("");

    printW.document.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Codes-barres</title>
      <style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:Arial,sans-serif}
      .grid{display:flex;flex-wrap:wrap;gap:8px;padding:10px}
      .etiquette{border:1px solid #ddd;border-radius:4px;padding:8px;text-align:center;page-break-inside:avoid;width:${t.w+20}px}
      .etiquette svg{max-width:100%;height:auto}
      .nom{font-size:${t.fs-1}px;font-weight:600;margin-top:3px;line-height:1.2}
      .loc{font-size:${t.fs-2}px;color:#666;margin-top:2px}
      .prix{font-size:${t.fs}px;font-weight:700;color:#1e40af;margin-top:2px}
      @media print{@page{margin:6mm}}</style></head>
      <body><div class="grid">${etiquettes}</div>
      <script>window.onload=()=>{window.print()}<\/script></body></html>`);
    printW.document.close();
  };

  return (
    <div style={{display:"flex",flexDirection:"column",gap:20}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
        <div>
          <h1 style={{fontSize:22,fontWeight:900,color:"#1a1a1a",margin:0}}>🔲 Codes-barres</h1>
          <p style={{color:"#6b7280",fontSize:13,margin:"4px 0 0"}}>{selected.length} article{selected.length>1?"s":""} sélectionné{selected.length>1?"s":""}</p>
        </div>
        {selected.length>0&&(
          <button onClick={handlePrint} style={{background:"#1e2330",color:"#fff",border:"none",borderRadius:10,padding:"11px 22px",fontWeight:700,cursor:"pointer",fontSize:14}}>
            🖨️ Imprimer {selected.length*(parseInt(qtyParEtiquette)||1)} étiquette{selected.length*(parseInt(qtyParEtiquette)||1)>1?"s":""}
          </button>
        )}
      </div>

      <div style={{display:"grid",gridTemplateColumns:"320px 1fr",gap:18,alignItems:"start"}}>

        {/* Panneau gauche */}
        <div style={{display:"flex",flexDirection:"column",gap:12}}>

          {/* Recherche */}
          <div style={{background:"#fff",borderRadius:14,border:"1px solid #e0e0d8",padding:18}}>
            <h3 style={{fontSize:14,fontWeight:800,color:"#1a1a1a",marginBottom:12}}>🔍 Sélectionner des articles</h3>
            <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Rechercher SKU, nom…"
              style={{width:"100%",padding:"10px 14px",border:"1px solid #e0e0d8",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box",marginBottom:10}}/>
            {search.length>=2&&filtered.length===0&&<div style={{fontSize:12,color:"#8a9ab8",textAlign:"center",padding:"10px 0"}}>Aucun article trouvé</div>}
            {filtered.map((p,i)=>(
              <div key={`${p.id} ${i}`} onClick={()=>toggleSelect(p)} style={{padding:"9px 12px",borderRadius:9,marginBottom:5,cursor:"pointer",display:"flex",justifyContent:"space-between",alignItems:"center",background:isSelected(p)?"#dbeafe":"#f9fafb",border:`1px solid ${isSelected(p)?"#3b82f6":"#e0e0d8"}`}}>
                <div>
                  <div style={{fontWeight:600,fontSize:12,color:"#1a1a1a"}}>{p.name.slice(0,32)}{p.name.length>32?"…":""}</div>
                  <div style={{fontSize:10,color:"#8a9ab8",fontFamily:"monospace",marginTop:2}}>{p.id}</div>
                </div>
                <div style={{width:20,height:20,borderRadius:5,border:`2px solid ${isSelected(p)?"#3b82f6":"#d1d5db"}`,background:isSelected(p)?"#3b82f6":"#fff",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
                  {isSelected(p)&&<span style={{color:"#fff",fontSize:12,fontWeight:900}}>✓</span>}
                </div>
              </div>
            ))}
            {selected.length>0&&<button onClick={()=>setSelected([])} style={{width:"100%",marginTop:8,padding:"7px",background:"#fee2e2",border:"none",borderRadius:8,cursor:"pointer",fontSize:12,fontWeight:600,color:"#dc2626"}}>✕ Tout désélectionner</button>}
          </div>

          {/* Options */}
          <div style={{background:"#fff",borderRadius:14,border:"1px solid #e0e0d8",padding:18}}>
            <h3 style={{fontSize:14,fontWeight:800,color:"#1a1a1a",marginBottom:14}}>⚙️ Options</h3>

            <div style={{marginBottom:14}}>
              <label style={{fontSize:12,fontWeight:600,color:"#555",display:"block",marginBottom:6}}>Quantité par article</label>
              <div style={{display:"flex",gap:8,alignItems:"center"}}>
                <button onClick={()=>setQtyParEtiquette(q=>Math.max(1,q-1))} style={{width:36,height:36,background:"#f3f4f6",border:"1px solid #e0e0d8",borderRadius:8,fontSize:18,cursor:"pointer",fontWeight:700}}>−</button>
                <input type="number" min="1" max="100" value={qtyParEtiquette} onChange={e=>setQtyParEtiquette(parseInt(e.target.value)||1)}
                  style={{flex:1,padding:"8px",border:"1px solid #e0e0d8",borderRadius:8,fontSize:16,fontWeight:700,textAlign:"center",outline:"none"}}/>
                <button onClick={()=>setQtyParEtiquette(q=>Math.min(100,q+1))} style={{width:36,height:36,background:"#f3f4f6",border:"1px solid #e0e0d8",borderRadius:8,fontSize:18,cursor:"pointer",fontWeight:700}}>+</button>
              </div>
            </div>

            <div style={{marginBottom:14}}>
              <label style={{fontSize:12,fontWeight:600,color:"#555",display:"block",marginBottom:6}}>Taille étiquette</label>
              <div style={{display:"flex",gap:6}}>
                {[{v:"small",l:"Petite"},{v:"medium",l:"Moyenne"},{v:"large",l:"Grande"}].map(s=>(
                  <button key={s.v} onClick={()=>setTaille(s.v)} style={{flex:1,padding:"7px",borderRadius:8,border:`2px solid ${taille===s.v?"#1e2330":"#e0e0d8"}`,background:taille===s.v?"#1e2330":"#fff",color:taille===s.v?"#fff":"#555",fontWeight:600,cursor:"pointer",fontSize:11}}>{s.l}</button>
                ))}
              </div>
            </div>

            <div>
              <label style={{fontSize:12,fontWeight:600,color:"#555",display:"block",marginBottom:8}}>Informations à afficher</label>
              {[{label:"Nom de l'article",val:showName,set:setShowName},{label:"Emplacement",val:showLocation,set:setShowLocation},{label:"Prix HT",val:showPrice,set:setShowPrice}].map(opt=>(
                <div key={opt.label} onClick={()=>opt.set(v=>!v)} style={{display:"flex",alignItems:"center",gap:10,padding:"8px 0",cursor:"pointer",borderBottom:"1px solid #f3f4f6"}}>
                  <div style={{width:20,height:20,borderRadius:5,border:`2px solid ${opt.val?"#1e2330":"#d1d5db"}`,background:opt.val?"#1e2330":"#fff",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
                    {opt.val&&<span style={{color:"#fff",fontSize:12,fontWeight:900}}>✓</span>}
                  </div>
                  <span style={{fontSize:13,color:"#555"}}>{opt.label}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Aperçu */}
        <div style={{background:"#fff",borderRadius:14,border:"1px solid #e0e0d8",padding:20,minHeight:300}}>
          {selected.length===0?(
            <div style={{textAlign:"center",padding:60,color:"#8a9ab8"}}>
              <div style={{fontSize:48,marginBottom:14}}>🔲</div>
              <div style={{fontWeight:700,fontSize:16,color:"#555",marginBottom:8}}>Aucun article sélectionné</div>
              <div style={{fontSize:13}}>Recherchez et sélectionnez des articles à gauche</div>
            </div>
          ):(
            <>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16}}>
                <h3 style={{fontSize:14,fontWeight:800,color:"#1a1a1a"}}>Aperçu des étiquettes</h3>
                <div style={{fontSize:12,color:"#6b7280"}}>{selected.length*(parseInt(qtyParEtiquette)||1)} étiquette{selected.length*(parseInt(qtyParEtiquette)||1)>1?"s":""} au total</div>
              </div>
              <div style={{display:"flex",flexWrap:"wrap",gap:12}}>
                {selected.map(p=>(
                  <div key={p.id} style={{border:"1px solid #e0e0d8",borderRadius:10,padding:12,textAlign:"center",background:"#fafafa",position:"relative",maxWidth:t.w+24}}>
                    <button onClick={()=>toggleSelect(p)} style={{position:"absolute",top:4,right:4,width:18,height:18,background:"#fee2e2",border:"none",borderRadius:4,cursor:"pointer",fontSize:10,color:"#dc2626",lineHeight:"18px",fontWeight:700}}>✕</button>
                    <BarcodeDisplay value={p.id} width={t.w} height={t.h} fontSize={t.fs}/>
                    {showName&&<div style={{fontSize:t.fs-1,fontWeight:600,color:"#1a1a1a",marginTop:4,maxWidth:t.w,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{p.name}</div>}
                    {showLocation&&p.location&&<div style={{fontSize:t.fs-2,color:"#6b7280",marginTop:2}}>📍 {p.location}</div>}
                    {showPrice&&p.prix>0&&<div style={{fontSize:t.fs-1,fontWeight:700,color:"#1e40af",marginTop:2}}>{formatDecimal(p.prix, 2)} €</div>}
                    {qtyParEtiquette>1&&<div style={{fontSize:10,color:"#8a9ab8",marginTop:4,fontStyle:"italic"}}>×{qtyParEtiquette} exemplaires</div>}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}


// ── SCANNER ARTICLES ──────────────────────────────────────────────────────────
function ScannerArticles({ products, retires, stockOverrides, setStockOverrides, mouvements, setMouvements, siteId, setOrdres }) {
  const pour = useDestination(useCallback(() => listerDestinations(siteId), [siteId]), () => setErreurAction(""));
  const sortiesRendables = useCallback(() => listerSortiesRendables(siteId), [siteId]);
  const [retour, setRetour] = useState(null); // « Rendre une pièce » ouvert : { article } (null = toutes les sorties)
  const tactile = useMedia(POINTEUR_TACTILE), etroit = useMedia(ECRAN_ETROIT);
  const [scanning, setScanning] = useState(false);
  const [manualCode, setManualCode] = useState("");
  const [foundArticle, setFoundArticle] = useState(null);
  const [notFound, setNotFound] = useState(false);
  const [aChoisir, setAChoisir] = useState(null); // plusieurs exacts, ou propositions partielles : l'utilisateur tranche
  const [scanHistory, setScanHistory] = useState([]);
  const [actionMode, setActionMode] = useState(null);
  const [quantite, setQuantite] = useState("1");
  const [saving, setSaving] = useState(false);
  const [showSuccess, setShowSuccess] = useState(null);
  const [scanError, setScanError] = useState("");
  const [erreurAction, setErreurAction] = useState("");
  const envoiEnCours = useRef(false); // garde-fou synchrone : un double clic n'envoie qu'un mouvement
  const streamRef = useRef(null);
  const animFrameRef = useRef(null);
  const searchRef = useRef(null); // la boucle caméra appelle toujours la recherche du dernier rendu

  const getStock = p => stockOverrides[p.id] !== undefined ? stockOverrides[p.id] : p.stock;

  const afficherArticle = found => {
    setFoundArticle(found);
    setNotFound(false);
    setAChoisir(null);
    setActionMode(null);
    setErreurAction("");
    setQuantite("1");
    setRetour(r => r && { article: found });
    setScanHistory(prev => [{
      id: found.id, name: found.name,
      stock: getStock(found), time: new Date().toLocaleTimeString("fr-FR")
    }, ...prev.filter(h => h.id !== found.id).slice(0, 9)]);
  };

  const searchByCode = (code) => {
    const r = rechercherArticle(code, products);
    if (r.statut === "vide") return;
    // Changer d'article pendant l'envoi fermerait la mauvaise fiche au retour du serveur
    if (envoiEnCours.current) { setScanError("Enregistrement en cours : scannez à nouveau dans un instant."); return; }
    setScanError("");
    if (r.article) afficherArticle(r.article);
    else {
      setFoundArticle(null);
      setNotFound(r.statut === "inconnu" && { retire: trouverRetire(code, retires) });
      setAChoisir(r.statut === "inconnu" ? null : r);
    }
    setManualCode("");
  };
  searchRef.current = searchByCode;

  const handleManualSearch = () => searchByCode(manualCode);

  // Démarrer le scanner caméra
  const startScanner = async () => {
    setScanError("");
    try {
      // Vérifier support BarcodeDetector
      const hasBarcodeDetector = "BarcodeDetector" in window;

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }
      });
      stopScanner(); // double appui : ne garde qu'une caméra
      streamRef.current = stream;
      setScanning(true);

      // Attendre que le DOM soit prêt
      setTimeout(async () => {
        const video = document.getElementById("scanner-video");
        if (!video) return;
        video.srcObject = stream;
        video.setAttribute("playsinline", true);
        await video.play();

        if (hasBarcodeDetector) {
          // Méthode native BarcodeDetector (Chrome Android, Edge)
          try {
            const detector = new BarcodeDetector({
              formats: ["code_128","code_39","ean_13","ean_8","qr_code","upc_a","upc_e","itf","codabar","data_matrix","aztec","pdf417"]
            });
            const scanLoop = async () => {
              if (streamRef.current !== stream) return;
              try {
                const barcodes = await detector.detect(video);
                if (streamRef.current !== stream) return; // arrêté pendant la lecture
                if (barcodes.length > 0) {
                  const code = barcodes[0].rawValue;
                  stopScanner();
                  searchRef.current(code);
                  return;
                }
              } catch(e) {}
              animFrameRef.current = requestAnimationFrame(scanLoop);
            };
            animFrameRef.current = requestAnimationFrame(scanLoop);
          } catch(e) {
            setScanError("BarcodeDetector non disponible. Utilisez la saisie manuelle.");
          }
        } else {
          // Fallback: charger ZXing depuis CDN
          setScanError("⚠️ Scan caméra non supporté sur ce navigateur. Utilisez Chrome sur Android ou saisissez le code manuellement.");
        }
      }, 300);

    } catch(e) {
      setScanError("Impossible d'accéder à la caméra : " + (e.message || "Permission refusée"));
      setScanning(false);
    }
  };

  const stopScanner = () => {
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    setScanning(false);
  };

  // Cleanup on unmount
  useEffect(() => { return () => stopScanner(); }, []);

  const handleAction = async () => {
    if (!foundArticle || !quantite || !actionMode) return;
    if (envoiEnCours.current) return;
    const refusQty = avisQuantite(quantite, { positif: true });
    if (refusQty) { setErreurAction(`Quantité : ${refusQty}.`); return; }
    envoiEnCours.current = true;
    setSaving(true); setErreurAction(""); setShowSuccess(null);
    try {
      const qty = lireQuantite(quantite);
      // Le serveur vérifie le stock réel et applique stock + mouvement en une transaction.
      const r = await appliquerMouvement(siteId, {
        type: actionMode,
        articleId: foundArticle.id,
        articleName: foundArticle.name,
        fournisseur: foundArticle.fournisseur || "",
        quantite: qty,
        stockInitial: foundArticle.stock ?? 0,
        motif: actionMode === "entree" ? "Réception via scanner" : "Sortie via scanner",
        destination: pour.destination,
      });
      setMouvements(prev => ajouterEnTete([r.mouvement], prev));
      setStockOverrides(prev => ({ ...prev, [foundArticle.id]: r.stock }));
      setShowSuccess({ type: actionMode, qty, newStock: r.stock, avis: r.reprise ? AVIS_REPRISE : "", pour: phraseSortie(r.mouvement) });
      if (r.ordre) setOrdres(prev => prev.map(o => (o.id === r.ordre.id ? r.ordre : o)));
      if (actionMode === "sortie") pour.reussie();
      setActionMode(null);
      setQuantite("1");
      setTimeout(() => setShowSuccess(null), r.reprise ? 12000 : 6000);
    } catch (e) {
      if(e&&e.hint==="STOCK_INSUFFISANT"&&e.details&&e.details.article_id&&e.details.disponible!=null&&typeof setStockOverrides==="function") setStockOverrides(prev=>({...prev,[e.details.article_id]:e.details.disponible})); // le refus porte le stock réel : l'écran le reprend
      pour.refusee(e);
      setErreurAction(e.message);
    } finally {
      envoiEnCours.current = false;
      setSaving(false);
    }
  };

  const ouvrirRetour = article => { setErreurAction(""); setShowSuccess(null); setActionMode(null); setRetour({ article }); };
  // Renvoie l'erreur, ou null si la base a enregistré le retour.
  const rendre = async (sortie, qty) => {
    if (envoiEnCours.current) return null;
    envoiEnCours.current = true;
    setSaving(true); setShowSuccess(null);
    try {
      const r = await rendrePiece(siteId, { mouvementId: sortie.mouvement_id, articleId: sortie.article_id, quantite: qty });
      setMouvements(prev => ajouterEnTete([r.mouvement], prev));
      setStockOverrides(prev => ({ ...prev, [sortie.article_id]: r.stock }));
      if (r.ordre) setOrdres(prev => prev.map(o => (o.id === r.ordre.id ? r.ordre : o)));
      setRetour(null); setFoundArticle(null);
      setShowSuccess({ type: "retour", qty, newStock: r.stock, nom: sortie.article_nom, avis: r.reprise ? AVIS_REPRISE : "", pour: `Sortie d'origine : ${destinationRendue(sortie)}` });
      return null;
    } catch (e) {
      return e;
    } finally {
      envoiEnCours.current = false;
      setSaving(false);
    }
  };

  const s = foundArticle ? getStock(foundArticle) : 0;
  const st = foundArticle ? (s === 0 ? "rupture" : foundArticle.min > 0 && s < foundArticle.min ? "warning" : "ok") : null;

  return (
    <div className="tel scan">
      <ZoneCamera actif={scanning} reduit={Boolean(foundArticle || retour)} erreur={scanError} onDemarrer={startScanner} onArreter={stopScanner}/>
      <SaisieCode code={manualCode} onCode={setManualCode} onChercher={handleManualSearch}/>
      {notFound && <ArticleInconnu retire={notFound.retire}/>}
      {aChoisir && <ChoixArticle resultat={aChoisir} onChoisir={afficherArticle}/>}
      {showSuccess && <MouvementFait fait={showSuccess}/>}
      {retour && <RendrePiece lister={sortiesRendables} article={retour.article} envoi={saving} onRendre={rendre} onToutVoir={() => setRetour({ article: null })} onFermer={() => setRetour(null)}/>}
      {!retour && !foundArticle && <button type="button" className="mag-second ret-ouvrir" onClick={() => ouvrirRetour(null)}>Rendre une pièce</button>}
      {!retour && foundArticle && <FicheArticle article={foundArticle} stock={s} etat={st} onRendre={() => ouvrirRetour(foundArticle)}
        reception={receptionAffichee({ tactile, etroit, commencee: false })} onMode={mode => { pour.vider(); setActionMode(mode); }} saisie={{
        choix: <ChoixDestination {...pour.props} bloque={saving}/>, manque: pour.avis, mode: actionMode, quantite, onQuantite: setQuantite, envoi: saving,
        onMoins: () => setQuantite(q => formatQuantite(Math.max(1, retirerQuantite(lireQuantite(q), 1)))),
        onPlus: () => setQuantite(q => formatQuantite(ajouterQuantite(lireQuantite(q), 1))),
        refus: erreurAction, erreur: <MessageErreur message={erreurAction} style={{ marginBottom: 12 }}/>,
        onAnnuler: () => { setActionMode(null); setErreurAction(""); }, onConfirmer: handleAction,
      }}/>}
      {!retour && scanHistory.length > 0 && <DerniersScans scans={scansAJour(scanHistory, products, getStock)} onOuvrir={searchByCode} onEffacer={() => setScanHistory([])}/>}
    </div>
  );
}

// ── LOCATION MATÉRIEL ─────────────────────────────────────────────────────────
const STATUTS_LOC = {
  en_cours:  { label:"En cours",  color:"var(--fg-1e40af)", bg:"var(--bg-dbeafe)", icon:"🔑" },
  termine:   { label:"Terminé",   color:"var(--fg-065f46)", bg:"var(--bg-d1fae5)", icon:"✅" },
  en_retard: { label:"En retard", color:"var(--fg-dc2626)", bg:"var(--bg-fee2e2)", icon:"⚠️" },
  annule:    { label:"Annulé",    color:"var(--fg-6b7280)", bg:"var(--bg-f3f4f6)", icon:"❌" },
};

function LocationMateriel({ locations, setLocations, siteId, products, parc=[] }) {
  const [showForm, setShowForm] = useState(false);
  const [editLoc, setEditLoc] = useState(null);
  const [filterStatut, setFilterStatut] = useState("tous");
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [parcSearch, setParcSearch] = useState("");
  const [parcSugg, setParcSugg] = useState([]);
  const [articleSearch, setArticleSearch] = useState("");
  const [articleSugg, setArticleSugg] = useState([]);
  const [equipSearch, setEquipSearch] = useState("");
  const [equipSugg, setEquipSugg] = useState([]);
  const [equipements, setEquipements] = useState([]);
  const [form, setForm] = useState({
    type:"vehicule", materiel_id:"", materiel_nom:"",
    locataire_nom:"", locataire_entreprise:"", locataire_tel:"", locataire_email:"",
    date_debut: new Date().toISOString().split("T")[0],
    date_fin_prevue: new Date(Date.now()+7*86400000).toISOString().split("T")[0],
    prix_jour:0, caution:0, statut:"en_cours", notes:""
  });

  useEffect(() => {
    supabase.from("equipements").select("id,code,fabricant,nom,assigne_a,statut")
      .eq("statut","Disponible").order("nom")
      .then(({data})=>setEquipements(data||[]));
  }, []);

  const updateEquipStatut = async (equipId, statut, assigne_a) => {
    if (!equipId) return;
    await supabase.from("equipements").update({ statut, assigne_a: assigne_a||null }).eq("id", equipId);
  };

  const filtered = filterStatut==="tous" ? locations : locations.filter(l=>l.statut===filterStatut);

  const counts = { tous: locations.length };
  Object.keys(STATUTS_LOC).forEach(s => { counts[s] = locations.filter(l=>l.statut===s).length; });

  // Mise à jour auto statut retard
  const getStatutEffectif = (loc) => {
    if(loc.statut==="en_cours" && new Date(loc.date_fin_prevue) < new Date()) return "en_retard";
    return loc.statut;
  };

  const handleImportExcelLoc = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setImporting(true); setImportResult(null);
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const XLSX = await import("xlsx");
        if (tooLarge(file)) { alert("Fichier trop volumineux (max 8 Mo)."); setImporting(false); return; }
        const wb = XLSX.read(ev.target.result, { type:"array" });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const rows = safeSheetToJson(XLSX, ws);
        const parseDate = (v) => {
          if (!v) return null;
          if (typeof v === "number") return new Date(Math.round((v-25569)*86400*1000)).toISOString().split("T")[0];
          const s = String(v).trim();
          if (s.includes("/")) { const [a,b,c]=s.split("/"); return `${c?.length===2?"20"+c:c||new Date().getFullYear()}-${b?.padStart(2,"0")}-${a?.padStart(2,"0")}`; }
          return s||null;
        };
        const prixLoc = row => [row["Prix/jour"]??row["prix_jour"], row["Caution"], row["Prix total"]].map(lirePrix);
        const fautive = rows.find(row => prixLoc(row).some(p => p.erreur));
        if (fautive) throw new Error(`« ${fautive["Matériel"]||fautive["Désignation"]||fautive["materiel_nom"]||fautive["Nom matériel"]||"ligne sans matériel"} » : ${prixLoc(fautive).find(p => p.erreur).erreur}. Rien n'a été importé.`);
        let ok=0, err=0;
        for (const row of rows) {
          const [prixJour, caution, prixTotal] = prixLoc(row).map(p => p.valeur ?? 0);
          const mat = String(row["Matériel"]||row["Désignation"]||row["materiel_nom"]||row["Nom matériel"]||"").trim();
          const loc = String(row["Locataire"]||row["Client"]||row["locataire_nom"]||row["Nom"]||"").trim();
          if (!mat||!loc){err++;continue;}
          const record = {
            type: String(row["Type"]||"vehicule").toLowerCase().includes("art")?"article":"vehicule",
            materiel_id: String(row["Immatriculation"]||row["ID"]||row["materiel_id"]||"").trim(),
            materiel_nom: mat, locataire_nom: loc,
            locataire_entreprise: String(row["Entreprise"]||"").trim(),
            locataire_tel: String(row["Téléphone"]||row["Tel"]||"").trim(),
            locataire_email: String(row["Email"]||"").trim(),
            date_debut: parseDate(row["Date début"]||row["Début"]||row["date_debut"])||new Date().toISOString().split("T")[0],
            date_fin_prevue: parseDate(row["Date fin"]||row["Fin prévue"]||row["date_fin_prevue"])||new Date(Date.now()+7*86400000).toISOString().split("T")[0],
            date_fin_reelle: parseDate(row["Date retour"]||row["Fin réelle"]||null),
            prix_jour: prixJour,
            caution,
            prix_total: prixTotal,
            statut: (() => { const s=String(row["Statut"]||"en_cours").toLowerCase(); if(s.includes("termin")||s.includes("rendu"))return"termine"; if(s.includes("retard"))return"en_retard"; if(s.includes("annul"))return"annule"; return"en_cours"; })(),
            notes: String(row["Notes"]||"").trim(),
          };
          const saved = await addLocation(record, siteId);
          if(saved){setLocations(prev=>[saved,...prev]);ok++;}else err++;
        }
        setImportResult({ok,err,total:rows.length});
      } catch(ex){alert("Erreur import: "+ex.message);}
      setImporting(false); e.target.value="";
    };
    reader.readAsArrayBuffer(file);
  };

  const openAdd = () => {
    setEditLoc(null);
    setForm({ type:"vehicule", materiel_id:"", materiel_nom:"", locataire_nom:"", locataire_entreprise:"", locataire_tel:"", locataire_email:"", date_debut:new Date().toISOString().split("T")[0], date_fin_prevue:new Date(Date.now()+7*86400000).toISOString().split("T")[0], prix_jour:0, caution:0, statut:"en_cours", notes:"" });
    setParcSearch(""); setArticleSearch(""); setEquipSearch(""); setEquipSugg([]);
    setShowForm(true);
  };

  const openEdit = (loc) => {
    setEditLoc(loc);
    setForm({ type:loc.type, materiel_id:loc.materiel_id, materiel_nom:loc.materiel_nom, locataire_nom:loc.locataire_nom, locataire_entreprise:loc.locataire_entreprise||"", locataire_tel:loc.locataire_tel||"", locataire_email:loc.locataire_email||"", date_debut:loc.date_debut, date_fin_prevue:loc.date_fin_prevue, prix_jour:loc.prix_jour||0, caution:loc.caution||0, statut:loc.statut, notes:loc.notes||"" });
    setEquipSearch(""); setEquipSugg([]);
    setShowForm(true);
  };

  const handleSave = async () => {
    if(!form.materiel_nom||!form.locataire_nom||!form.date_debut||!form.date_fin_prevue){return;}
    setSaving(true);
    const days = Math.max(1, Math.ceil((new Date(form.date_fin_prevue)-new Date(form.date_debut))/(86400000)));
    const prix_total = (parseFloat(form.prix_jour)||0) * days;
    const data = { ...form, prix_jour:parseFloat(form.prix_jour)||0, caution:parseFloat(form.caution)||0, prix_total };
    if(editLoc) {
      await updateLocation(editLoc.id, data);
      setLocations(prev=>prev.map(l=>l.id===editLoc.id?{...l,...data}:l));
    } else {
      const saved = await addLocation(data, siteId);
      if(saved) {
        setLocations(prev=>[saved,...prev]);
        if(form.type==="equipement" && form.materiel_id) {
          await updateEquipStatut(form.materiel_id, "En cours d'utilisation", form.locataire_nom);
          setEquipements(prev=>prev.filter(e=>e.id!==form.materiel_id));
        }
      }
    }
    setSaving(false); setShowForm(false);
  };

  const handleDelete = async (id) => {
    if(!window.confirm("Supprimer cette location ?")) return;
    await deleteLocation(id);
    setLocations(prev=>prev.filter(l=>l.id!==id));
  };

  const handleRetour = async (loc) => {
    const today = new Date().toISOString().split("T")[0];
    await updateLocation(loc.id, { statut:"termine", date_fin_reelle:today });
    setLocations(prev=>prev.map(l=>l.id===loc.id?{...l,statut:"termine",date_fin_reelle:today}:l));
    if(loc.type==="equipement" && loc.materiel_id) {
      await updateEquipStatut(loc.materiel_id, "Disponible", null);
      const {data} = await supabase.from("equipements").select("id,code,fabricant,nom,assigne_a,statut").eq("id",loc.materiel_id);
      if(data?.[0]) setEquipements(prev=>[...prev, data[0]].sort((a,b)=>a.nom.localeCompare(b.nom)));
    }
  };

  const jours = (loc) => Math.max(0, Math.ceil((new Date(loc.date_fin_prevue)-new Date(loc.date_debut))/(86400000)));
  const totalCA = locations.filter(l=>l.statut!=="annule").reduce((s,l)=>s+(l.prix_total||0),0);

  return (
    <div style={{display:"flex",flexDirection:"column",gap:20}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
        <div>
          <h1 style={{fontSize:22,fontWeight:900,color:"var(--fg-1a1a1a)",margin:0}}>🔑 Location de matériel</h1>
          <p style={{color:"var(--fg-6b7280)",fontSize:13,margin:"4px 0 0"}}>{locations.length} location{locations.length!==1?"s":""} · CA total : <strong style={{color:"var(--fg-059669)"}}>{totalCA.toLocaleString("fr-FR",{minimumFractionDigits:2})} €</strong></p>
        </div>
        <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
          <label style={{background:"var(--bg-f0fdf4)",border:"1px solid var(--bd-bbf7d0)",color:"var(--fg-065f46)",borderRadius:10,padding:"10px 16px",fontWeight:700,cursor:"pointer",fontSize:13,display:"flex",alignItems:"center",gap:6}}>
            {importing?"⏳ Import…":"📊 Importer Excel"}
            <input type="file" accept=".xlsx,.xls" onChange={handleImportExcelLoc} style={{display:"none"}} disabled={importing}/>
          </label>
          <button onClick={openAdd} style={{background:"var(--bg-1e2330)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,padding:"10px 20px",fontWeight:700,cursor:"pointer",fontSize:13}}>+ Nouvelle location</button>
        </div>
      </div>


      {importResult&&(
        <div style={{background:importResult.err===0?"var(--bg-d1fae5)":"var(--bg-fef3c7)",border:`1px solid ${importResult.err===0?"var(--bd-6ee7b7)":"var(--bd-fde68a)"}`,borderRadius:12,padding:"12px 18px",fontSize:13,color:importResult.err===0?"var(--fg-065f46)":"var(--fg-92400e)",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
          <span>✅ <strong>{importResult.ok}</strong> location{importResult.ok>1?"s":""} importée{importResult.ok>1?"s":""}{importResult.err>0?` · ⚠️ ${importResult.err} ligne${importResult.err>1?"s":""} ignorée${importResult.err>1?"s":""} (données manquantes)`:""}</span>
          <button onClick={()=>setImportResult(null)} style={{background:"none",border:"none",cursor:"pointer",fontSize:16,color:"var(--fg-6b7280)"}}>✕</button>
        </div>
      )}
      {/* KPIs */}
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(130px,1fr))",gap:12}}>
        {Object.entries(STATUTS_LOC).map(([s,c])=>(
          <div key={s} onClick={()=>setFilterStatut(s===filterStatut?"tous":s)} style={{background:filterStatut===s?c.bg:"var(--bg-ffffff)",borderRadius:14,padding:"14px 16px",border:`2px solid ${filterStatut===s?c.color:"var(--fg-e0e0d8)"}`,cursor:"pointer",transition:"all 0.15s"}}>
            <div style={{fontSize:20,marginBottom:4}}>{c.icon}</div>
            <div style={{fontSize:24,fontWeight:900,color:c.color}}>{counts[s]||0}</div>
            <div style={{fontSize:11,color:"var(--fg-6b7280)",marginTop:2}}>{c.label}</div>
          </div>
        ))}
      </div>

      {/* Liste */}
      <div style={{display:"flex",flexDirection:"column",gap:10}}>
        {filtered.length===0 ? (
          <div style={{background:"var(--bg-ffffff)",borderRadius:14,border:"1px solid var(--bd-e0e0d8)",padding:50,textAlign:"center"}}>
            <div style={{fontSize:44,marginBottom:12}}>🔑</div>
            <div style={{fontWeight:700,color:"var(--fg-555555)",fontSize:16}}>Aucune location</div>
            <div style={{color:"var(--fg-8a9ab8)",fontSize:13,marginTop:6}}>Cliquez sur "+ Nouvelle location" pour commencer</div>
          </div>
        ) : filtered.map(loc => {
          const st = getStatutEffectif(loc);
          const conf = STATUTS_LOC[st]||STATUTS_LOC.en_cours;
          const nbJours = jours(loc);
          return (
            <div key={loc.id} style={{background:"var(--bg-ffffff)",borderRadius:14,border:`2px solid ${st==="en_retard"?"var(--bd-fca5a5)":st==="en_cours"?"var(--bd-93c5fd)":"var(--bd-e0e0d8)"}`,padding:18,display:"flex",gap:16,flexWrap:"wrap",alignItems:"flex-start"}}>
              <div style={{flex:1,minWidth:240}}>
                <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:8}}>
                  <span style={{background:conf.bg,color:conf.color,padding:"3px 10px",borderRadius:99,fontSize:11,fontWeight:700}}>{conf.icon} {conf.label}</span>
                  <span style={{background:loc.type==="vehicule"?"var(--bg-f3e8ff)":"var(--bg-dbeafe)",color:loc.type==="vehicule"?"var(--fg-7c3aed)":"var(--fg-1e40af)",padding:"3px 10px",borderRadius:99,fontSize:11,fontWeight:700}}>{loc.type==="vehicule"?"🚗 Véhicule":"📦 Article"}</span>
                </div>
                <div style={{fontWeight:800,fontSize:16,color:"var(--fg-1a1a1a)",marginBottom:4}}>{loc.materiel_nom}</div>
                {loc.materiel_id&&<div style={{fontSize:11,color:"var(--fg-8a9ab8)",fontFamily:"monospace",marginBottom:8}}>ID: {loc.materiel_id}</div>}
                <div style={{fontSize:13,color:"var(--fg-555555)"}}><strong>👤 {loc.locataire_nom}</strong>{loc.locataire_entreprise?` — ${loc.locataire_entreprise}`:""}</div>
                {loc.locataire_tel&&<div style={{fontSize:12,color:"var(--fg-6b7280)",marginTop:2}}>📞 {loc.locataire_tel}</div>}
              </div>
              <div style={{display:"flex",flexDirection:"column",gap:6,minWidth:160}}>
                <div style={{fontSize:12,color:"var(--fg-6b7280)"}}>📅 Du <strong>{new Date(loc.date_debut).toLocaleDateString("fr-FR")}</strong></div>
                <div style={{fontSize:12,color:"var(--fg-6b7280)"}}>📅 Au <strong>{new Date(loc.date_fin_prevue).toLocaleDateString("fr-FR")}</strong></div>
                <div style={{fontSize:12,color:"var(--fg-6b7280)"}}>⏱️ <strong>{nbJours}</strong> jour{nbJours>1?"s":""}</div>
                {loc.prix_jour>0&&<div style={{fontSize:13,fontWeight:700,color:"var(--fg-059669)"}}>💶 {formatMontant(loc.prix_jour)}/j · Total : {formatMontant(loc.prix_total||0)}</div>}
                {loc.caution>0&&<div style={{fontSize:12,color:"var(--fg-d97706)"}}>🔒 Caution : {formatMontant(loc.caution)}</div>}
              </div>
              <div style={{display:"flex",flexDirection:"column",gap:6}}>
                {loc.statut==="en_cours"&&<button onClick={()=>handleRetour(loc)} style={{padding:"7px 14px",background:"var(--bg-d1fae5)",border:"1px solid var(--bd-6ee7b7)",borderRadius:9,cursor:"pointer",fontSize:12,fontWeight:700,color:"var(--fg-065f46)"}}>✅ Retour</button>}
                <button onClick={()=>openEdit(loc)} style={{padding:"7px 14px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:9,cursor:"pointer",fontSize:12,fontWeight:600}}>✏️ Modifier</button>
                <button onClick={()=>handleDelete(loc.id)} style={{padding:"7px 14px",background:"var(--bg-fee2e2)",border:"none",borderRadius:9,cursor:"pointer",fontSize:12,color:"var(--fg-dc2626)",fontWeight:600}}>🗑 Supprimer</button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Modal formulaire */}
      {showForm&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,padding:16}}>
          <div style={{background:"var(--bg-ffffff)",borderRadius:20,padding:28,width:"min(96vw,560px)",maxHeight:"90vh",overflowY:"auto",boxShadow:"0 20px 60px rgba(0,0,0,0.2)"}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20}}>
              <h2 style={{fontSize:17,fontWeight:800,color:"var(--fg-1a1a1a)",margin:0}}>{editLoc?"✏️ Modifier":"🔑 Nouvelle location"}</h2>
              <button onClick={()=>setShowForm(false)} style={{background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:15}}>✕</button>
            </div>

            {/* Type matériel */}
            <div style={{marginBottom:14}}>
              <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:6}}>Type de matériel</label>
              <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
                {[{v:"vehicule",l:"🚗 Véhicule/Engin"},{v:"article",l:"📦 Article stock"},{v:"equipement",l:"🔧 Équipement ONE-KEY"}].map(t=>(
                  <button key={t.v} onClick={()=>{setForm(f=>({...f,type:t.v,materiel_id:"",materiel_nom:""}));setParcSearch("");setArticleSearch("");setEquipSearch("");setEquipSugg([]);}} style={{flex:1,minWidth:120,padding:"10px",borderRadius:10,border:`2px solid ${form.type===t.v?"var(--bd-1e2330)":"var(--bd-e0e0d8)"}`,background:form.type===t.v?"var(--bg-1e2330)":"var(--bg-ffffff)",color:form.type===t.v?"var(--fg-ffffff)":"var(--fg-555555)",fontWeight:600,cursor:"pointer",fontSize:12}}>{t.l}</button>
                ))}
              </div>
            </div>

            {/* Recherche matériel */}
            <div style={{marginBottom:14}}>
              <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:6}}>
                {form.type==="vehicule"?"Véhicule / Engin":form.type==="equipement"?"Équipement ONE-KEY (Disponible)":"Article du stock"} *
              </label>
              {form.type==="vehicule" ? (
                <>
                  <input value={parcSearch||form.materiel_nom} onChange={e=>{setParcSearch(e.target.value);setParcSugg(parc.filter(v=>(v.immat||v.name||v.designation||"").toLowerCase().includes(e.target.value.toLowerCase())&&e.target.value).slice(0,6));}} placeholder="Rechercher immatriculation, désignation…" style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                  {parcSugg.length>0&&<div style={{border:"1px solid var(--bd-e0e0d8)",borderRadius:10,overflow:"hidden",marginTop:4}}>
                    {parcSugg.map((v,i)=><div key={i} onClick={()=>{setForm(f=>({...f,materiel_id:v.immat||v.id||"",materiel_nom:(v.designation||v.immat||"")}));setParcSearch("");setParcSugg([]);}} style={{padding:"10px 14px",cursor:"pointer",fontSize:13,borderBottom:"1px solid var(--bd-f3f4f6)",background:"var(--bg-ffffff)"}} onMouseEnter={e=>e.target.style.background="#f9fafb"} onMouseLeave={e=>e.target.style.background="#fff"}>
                      <div style={{fontWeight:600}}>{v.designation||v.immat}</div>
                      <div style={{fontSize:11,color:"var(--fg-8a9ab8)"}}>{v.immat} {v.type?" · "+v.type:""}</div>
                    </div>)}
                  </div>}
                </>
              ) : form.type==="equipement" ? (
                <>
                  <input value={equipSearch||form.materiel_nom} onChange={e=>{const q=e.target.value;setEquipSearch(q);setEquipSugg(equipements.filter(eq=>(`${eq.code||""} ${eq.fabricant||""} ${eq.nom||""}`).toLowerCase().includes(q.toLowerCase())&&q).slice(0,8));}} placeholder="Rechercher code, fabricant, désignation…" style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                  {equipSugg.length>0&&<div style={{border:"1px solid var(--bd-e0e0d8)",borderRadius:10,overflow:"hidden",marginTop:4,maxHeight:240,overflowY:"auto"}}>
                    {equipSugg.map(eq=><div key={eq.id} onClick={()=>{setForm(f=>({...f,materiel_id:eq.id,materiel_nom:`${eq.code||""} — ${eq.fabricant||""} — ${eq.nom}`}));setEquipSearch("");setEquipSugg([]);}} style={{padding:"10px 14px",cursor:"pointer",fontSize:13,borderBottom:"1px solid var(--bd-f3f4f6)",background:"var(--bg-ffffff)"}} onMouseEnter={e=>e.currentTarget.style.background="#f9fafb"} onMouseLeave={e=>e.currentTarget.style.background="#fff"}>
                      <div style={{fontWeight:700,color:"var(--fg-7c3aed)",fontFamily:"monospace"}}>{eq.code||"—"}</div>
                      <div style={{fontWeight:600,fontSize:13}}>{eq.nom}</div>
                      <div style={{fontSize:11,color:"var(--fg-8a9ab8)"}}>{eq.fabricant}</div>
                    </div>)}
                  </div>}
                  {equipements.length===0&&<div style={{marginTop:6,padding:"8px 12px",background:"var(--bg-fef3c7)",borderRadius:8,fontSize:12,color:"var(--fg-92400e)"}}>⚠️ Aucun équipement disponible</div>}
                </>
              ) : (
                <>
                  <input value={articleSearch||form.materiel_nom} onChange={e=>{setArticleSearch(e.target.value);setArticleSugg((products||[]).filter(p=>(p.name||"").toLowerCase().includes(e.target.value.toLowerCase())&&e.target.value).slice(0,6));}} placeholder="Rechercher article…" style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                  {articleSugg.length>0&&<div style={{border:"1px solid var(--bd-e0e0d8)",borderRadius:10,overflow:"hidden",marginTop:4}}>
                    {articleSugg.map((p,i)=><div key={i} onClick={()=>{setForm(f=>({...f,materiel_id:p.id,materiel_nom:p.name}));setArticleSearch("");setArticleSugg([]);}} style={{padding:"10px 14px",cursor:"pointer",fontSize:13,borderBottom:"1px solid var(--bd-f3f4f6)",background:"var(--bg-ffffff)"}} onMouseEnter={e=>e.target.style.background="#f9fafb"} onMouseLeave={e=>e.target.style.background="#fff"}>
                      <div style={{fontWeight:600}}>{p.name}</div>
                      <div style={{fontSize:11,color:"var(--fg-8a9ab8)"}}>{p.id}</div>
                    </div>)}
                  </div>}
                </>
              )}
              {form.materiel_nom&&<div style={{marginTop:6,padding:"8px 12px",background:"var(--bg-dbeafe)",borderRadius:8,fontSize:12,color:"var(--fg-1e40af)",fontWeight:600}}>✓ {form.materiel_nom}</div>}
            </div>

            {/* Locataire */}
            <div style={{background:"var(--bg-f9fafb)",borderRadius:12,padding:14,marginBottom:14}}>
              <div style={{fontSize:12,fontWeight:700,color:"var(--fg-555555)",marginBottom:10}}>👤 Informations locataire</div>
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
                {[{l:"Nom *",k:"locataire_nom",ph:"Dupont Jean"},{l:"Entreprise",k:"locataire_entreprise",ph:"SARL..."},{l:"Téléphone",k:"locataire_tel",ph:"06 00 00 00 00"},{l:"Email",k:"locataire_email",ph:"contact@..."}].map(f=>(
                  <div key={f.k}>
                    <label style={{fontSize:11,fontWeight:600,color:"var(--fg-6b7280)",display:"block",marginBottom:4}}>{f.l}</label>
                    <input value={form[f.k]} onChange={e=>setForm(p=>({...p,[f.k]:e.target.value}))} placeholder={f.ph} style={{width:"100%",padding:"9px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                  </div>
                ))}
              </div>
            </div>

            {/* Dates et prix */}
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:14}}>
              {[{l:"Date début *",k:"date_debut",t:"date"},{l:"Date fin prévue *",k:"date_fin_prevue",t:"date"},{l:"Prix/jour (€)",k:"prix_jour",t:"number"},{l:"Caution (€)",k:"caution",t:"number"}].map(f=>(
                <div key={f.k}>
                  <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>{f.l}</label>
                  <input type={f.t} value={form[f.k]} onChange={e=>setForm(p=>({...p,[f.k]:e.target.value}))} step={f.t==="number"?"0.01":undefined} style={{width:"100%",padding:"10px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                </div>
              ))}
            </div>

            {editLoc&&<div style={{marginBottom:14}}>
              <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:6}}>Statut</label>
              <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                {Object.entries(STATUTS_LOC).map(([s,c])=>(
                  <button key={s} onClick={()=>setForm(f=>({...f,statut:s}))} style={{padding:"7px 14px",borderRadius:9,border:`2px solid ${form.statut===s?c.color:"var(--fg-e0e0d8)"}`,background:form.statut===s?c.bg:"var(--bg-ffffff)",color:form.statut===s?c.color:"var(--fg-555555)",fontWeight:600,cursor:"pointer",fontSize:12}}>{c.icon} {c.label}</button>
                ))}
              </div>
            </div>}

            <div style={{marginBottom:18}}>
              <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Notes</label>
              <textarea value={form.notes} onChange={e=>setForm(f=>({...f,notes:e.target.value}))} placeholder="Observations, conditions particulières…" rows={2} style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",resize:"vertical",boxSizing:"border-box"}}/>
            </div>

            <div style={{display:"flex",gap:10}}>
              <button onClick={()=>setShowForm(false)} style={{flex:1,padding:"12px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:10,fontWeight:600,cursor:"pointer"}}>Annuler</button>
              <button onClick={handleSave} disabled={saving||!form.materiel_nom||!form.locataire_nom} style={{flex:2,padding:"12px",background:saving||!form.materiel_nom||!form.locataire_nom?"var(--bg-e0e0d8)":"var(--bg-1e2330)",color:saving||!form.materiel_nom||!form.locataire_nom?"var(--fg-8a9ab8)":"var(--fg-ffffff)",border:"none",borderRadius:10,fontWeight:700,cursor:"pointer",fontSize:14}}>
                {saving?"⏳ Enregistrement…":"💾 Enregistrer"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── PRÊT MATÉRIELS ─────────────────────────────────────────────────────────────
const STATUTS_PRET = {
  en_cours:  { label:"En cours",  color:"var(--fg-1e40af)", bg:"var(--bg-dbeafe)", icon:"🤝" },
  rendu:     { label:"Rendu",     color:"var(--fg-065f46)", bg:"var(--bg-d1fae5)", icon:"✅" },
  en_retard: { label:"En retard", color:"var(--fg-dc2626)", bg:"var(--bg-fee2e2)", icon:"⚠️" },
};

function PretMateriel({ prets, setPrets, siteId, products, parc=[] }) {
  const [showForm, setShowForm] = useState(false);
  const [editPret, setEditPret] = useState(null);
  const [filterStatut, setFilterStatut] = useState("tous");
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [parcSearch, setParcSearch] = useState("");
  const [parcSugg, setParcSugg] = useState([]);
  const [articleSearch, setArticleSearch] = useState("");
  const [articleSugg, setArticleSugg] = useState([]);
  const [equipSearch, setEquipSearch] = useState("");
  const [equipSugg, setEquipSugg] = useState([]);
  const [equipements, setEquipements] = useState([]);
  const [form, setForm] = useState({
    type:"vehicule", materiel_id:"", materiel_nom:"",
    emprunteur_nom:"", emprunteur_service:"", emprunteur_tel:"",
    date_pret: new Date().toISOString().split("T")[0],
    date_retour_prevue: new Date(Date.now()+7*86400000).toISOString().split("T")[0],
    statut:"en_cours", notes:""
  });

  useEffect(() => {
    supabase.from("equipements").select("id,code,fabricant,nom,assigne_a,statut")
      .order("nom")
      .then(({data})=>setEquipements(data||[]));
  }, []);

  const updateEquipStatut = async (equipId, statut, assigne_a) => {
    if (!equipId) return;
    await supabase.from("equipements").update({ statut, assigne_a: assigne_a||null }).eq("id", equipId);
  };

  const filtered = filterStatut==="tous" ? prets : prets.filter(p=>p.statut===filterStatut);
  const counts = { tous: prets.length };
  Object.keys(STATUTS_PRET).forEach(s => { counts[s] = prets.filter(p=>p.statut===s).length; });

  const getStatutEffectif = (p) => {
    if(p.statut==="en_cours" && new Date(p.date_retour_prevue) < new Date()) return "en_retard";
    return p.statut;
  };

  const handleImportExcelPret = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setImporting(true); setImportResult(null);
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const XLSX = await import("xlsx");
        if (tooLarge(file)) { alert("Fichier trop volumineux (max 8 Mo)."); setImporting(false); return; }
        const wb = XLSX.read(ev.target.result, { type:"array" });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const rows = safeSheetToJson(XLSX, ws);
        const parseDate = (v) => {
          if (!v) return null;
          if (typeof v === "number") return new Date(Math.round((v-25569)*86400*1000)).toISOString().split("T")[0];
          const s = String(v).trim();
          if (s.includes("/")) { const [a,b,c]=s.split("/"); return `${c?.length===2?"20"+c:c||new Date().getFullYear()}-${b?.padStart(2,"0")}-${a?.padStart(2,"0")}`; }
          return s||null;
        };
        let ok=0, err=0;
        for (const row of rows) {
          const mat = String(row["Matériel"]||row["Désignation"]||row["materiel_nom"]||row["Nom matériel"]||"").trim();
          const emp = String(row["Emprunteur"]||row["Nom"]||row["emprunteur_nom"]||"").trim();
          if (!mat||!emp){err++;continue;}
          const record = {
            type: String(row["Type"]||"vehicule").toLowerCase().includes("art")?"article":"vehicule",
            materiel_id: String(row["Immatriculation"]||row["ID"]||row["materiel_id"]||"").trim(),
            materiel_nom: mat, emprunteur_nom: emp,
            emprunteur_service: String(row["Service"]||row["Entreprise"]||row["emprunteur_service"]||"").trim(),
            emprunteur_tel: String(row["Téléphone"]||row["Tel"]||"").trim(),
            date_pret: parseDate(row["Date prêt"]||row["Date"]||row["date_pret"])||new Date().toISOString().split("T")[0],
            date_retour_prevue: parseDate(row["Retour prévu"]||row["Date retour"]||row["date_retour_prevue"])||new Date(Date.now()+7*86400000).toISOString().split("T")[0],
            date_retour_reelle: parseDate(row["Retour réel"]||row["date_retour_reelle"]||null),
            statut: (() => { const s=String(row["Statut"]||"en_cours").toLowerCase(); if(s.includes("rendu")||s.includes("retour"))return"rendu"; if(s.includes("retard"))return"en_retard"; return"en_cours"; })(),
            notes: String(row["Notes"]||"").trim(),
          };
          const saved = await addPret(record, siteId);
          if(saved){setPrets(prev=>[saved,...prev]);ok++;}else err++;
        }
        setImportResult({ok,err,total:rows.length});
      } catch(ex){alert("Erreur import: "+ex.message);}
      setImporting(false); e.target.value="";
    };
    reader.readAsArrayBuffer(file);
  };

  const openAdd = () => {
    setEditPret(null);
    setForm({ type:"vehicule", materiel_id:"", materiel_nom:"", emprunteur_nom:"", emprunteur_service:"", emprunteur_tel:"", date_pret:new Date().toISOString().split("T")[0], date_retour_prevue:new Date(Date.now()+7*86400000).toISOString().split("T")[0], statut:"en_cours", notes:"" });
    setParcSearch(""); setArticleSearch(""); setEquipSearch(""); setEquipSugg([]);
    setShowForm(true);
  };

  const openEdit = (p) => {
    setEditPret(p);
    setForm({ type:p.type, materiel_id:p.materiel_id, materiel_nom:p.materiel_nom, emprunteur_nom:p.emprunteur_nom, emprunteur_service:p.emprunteur_service||"", emprunteur_tel:p.emprunteur_tel||"", date_pret:p.date_pret, date_retour_prevue:p.date_retour_prevue, statut:p.statut, notes:p.notes||"" });
    setEquipSearch(""); setEquipSugg([]);
    setShowForm(true);
  };

  const handleSave = async () => {
    if(!form.materiel_nom||!form.emprunteur_nom){return;}
    setSaving(true);
    const data = { ...form };
    if(editPret) {
      await updatePret(editPret.id, data);
      setPrets(prev=>prev.map(p=>p.id===editPret.id?{...p,...data}:p));
    } else {
      const saved = await addPret(data, siteId);
      if(saved) {
        setPrets(prev=>[saved,...prev]);
        if(form.type==="equipement" && form.materiel_id) {
          await updateEquipStatut(form.materiel_id, "En cours d'utilisation", form.emprunteur_nom);
          setEquipements(prev=>prev.filter(e=>e.id!==form.materiel_id));
        }
      }
    }
    setSaving(false); setShowForm(false);
  };

  const handleDelete = async (id) => {
    if(!window.confirm("Supprimer ce prêt ?")) return;
    await deletePret(id);
    setPrets(prev=>prev.filter(p=>p.id!==id));
  };

  const handleRetour = async (p) => {
    const today = new Date().toISOString().split("T")[0];
    await updatePret(p.id, { statut:"rendu", date_retour_reelle:today });
    setPrets(prev=>prev.map(x=>x.id===p.id?{...x,statut:"rendu",date_retour_reelle:today}:x));
    if(p.type==="equipement" && p.materiel_id) {
      await updateEquipStatut(p.materiel_id, "Disponible", null);
      const {data} = await supabase.from("equipements").select("id,code,fabricant,nom,assigne_a,statut").eq("id",p.materiel_id);
      if(data?.[0]) setEquipements(prev=>[...prev, data[0]].sort((a,b)=>a.nom.localeCompare(b.nom)));
    }
  };

  const jours = (p) => Math.max(0, Math.ceil((new Date(p.date_retour_prevue)-new Date(p.date_pret))/(86400000)));

  return (
    <div style={{display:"flex",flexDirection:"column",gap:20}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
        <div>
          <h1 style={{fontSize:22,fontWeight:900,color:"var(--fg-1a1a1a)",margin:0}}>🤝 Prêt de matériels</h1>
          <p style={{color:"var(--fg-6b7280)",fontSize:13,margin:"4px 0 0"}}>{prets.length} prêt{prets.length!==1?"s":""} enregistré{prets.length!==1?"s":""}</p>
        </div>
        <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
          <label style={{background:"var(--bg-f0fdf4)",border:"1px solid var(--bd-bbf7d0)",color:"var(--fg-065f46)",borderRadius:10,padding:"10px 16px",fontWeight:700,cursor:"pointer",fontSize:13,display:"flex",alignItems:"center",gap:6}}>
            {importing?"⏳ Import…":"📊 Importer Excel"}
            <input type="file" accept=".xlsx,.xls" onChange={handleImportExcelPret} style={{display:"none"}} disabled={importing}/>
          </label>
          <button onClick={openAdd} style={{background:"var(--bg-1e2330)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,padding:"10px 20px",fontWeight:700,cursor:"pointer",fontSize:13}}>+ Nouveau prêt</button>
        </div>
      </div>

      {/* KPIs */}
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(130px,1fr))",gap:12}}>
        {Object.entries(STATUTS_PRET).map(([s,c])=>(
          <div key={s} onClick={()=>setFilterStatut(s===filterStatut?"tous":s)} style={{background:filterStatut===s?c.bg:"var(--bg-ffffff)",borderRadius:14,padding:"14px 16px",border:`2px solid ${filterStatut===s?c.color:"var(--fg-e0e0d8)"}`,cursor:"pointer"}}>
            <div style={{fontSize:20,marginBottom:4}}>{c.icon}</div>
            <div style={{fontSize:24,fontWeight:900,color:c.color}}>{counts[s]||0}</div>
            <div style={{fontSize:11,color:"var(--fg-6b7280)",marginTop:2}}>{c.label}</div>
          </div>
        ))}
      </div>

      {/* Liste */}
      <div style={{display:"flex",flexDirection:"column",gap:10}}>
        {filtered.length===0 ? (
          <div style={{background:"var(--bg-ffffff)",borderRadius:14,border:"1px solid var(--bd-e0e0d8)",padding:50,textAlign:"center"}}>
            <div style={{fontSize:44,marginBottom:12}}>🤝</div>
            <div style={{fontWeight:700,color:"var(--fg-555555)",fontSize:16}}>Aucun prêt enregistré</div>
            <div style={{color:"var(--fg-8a9ab8)",fontSize:13,marginTop:6}}>Cliquez sur "+ Nouveau prêt" pour commencer</div>
          </div>
        ) : filtered.map(p => {
          const st = getStatutEffectif(p);
          const conf = STATUTS_PRET[st]||STATUTS_PRET.en_cours;
          const nbJours = jours(p);
          return (
            <div key={p.id} style={{background:"var(--bg-ffffff)",borderRadius:14,border:`2px solid ${st==="en_retard"?"var(--bd-fca5a5)":st==="en_cours"?"var(--bd-93c5fd)":"var(--bd-e0e0d8)"}`,padding:18,display:"flex",gap:16,flexWrap:"wrap",alignItems:"flex-start"}}>
              <div style={{flex:1,minWidth:240}}>
                <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:8}}>
                  <span style={{background:conf.bg,color:conf.color,padding:"3px 10px",borderRadius:99,fontSize:11,fontWeight:700}}>{conf.icon} {conf.label}</span>
                  <span style={{background:p.type==="vehicule"?"var(--bg-f3e8ff)":"var(--bg-dbeafe)",color:p.type==="vehicule"?"var(--fg-7c3aed)":"var(--fg-1e40af)",padding:"3px 10px",borderRadius:99,fontSize:11,fontWeight:700}}>{p.type==="vehicule"?"🚗 Véhicule":"📦 Article"}</span>
                </div>
                <div style={{fontWeight:800,fontSize:16,color:"var(--fg-1a1a1a)",marginBottom:4}}>{p.materiel_nom}</div>
                {p.materiel_id&&<div style={{fontSize:11,color:"var(--fg-8a9ab8)",fontFamily:"monospace",marginBottom:8}}>{p.materiel_id}</div>}
                <div style={{fontSize:13,color:"var(--fg-555555)"}}><strong>👤 {p.emprunteur_nom}</strong>{p.emprunteur_service?` — ${p.emprunteur_service}`:""}</div>
                {p.emprunteur_tel&&<div style={{fontSize:12,color:"var(--fg-6b7280)",marginTop:2}}>📞 {p.emprunteur_tel}</div>}
              </div>
              <div style={{display:"flex",flexDirection:"column",gap:6,minWidth:160}}>
                <div style={{fontSize:12,color:"var(--fg-6b7280)"}}>📅 Prêté le <strong>{new Date(p.date_pret).toLocaleDateString("fr-FR")}</strong></div>
                <div style={{fontSize:12,color:st==="en_retard"?"var(--fg-dc2626)":"var(--fg-6b7280)"}}>📅 Retour prévu <strong>{new Date(p.date_retour_prevue).toLocaleDateString("fr-FR")}</strong></div>
                {p.date_retour_reelle&&<div style={{fontSize:12,color:"var(--fg-059669)"}}>✅ Rendu le <strong>{new Date(p.date_retour_reelle).toLocaleDateString("fr-FR")}</strong></div>}
                <div style={{fontSize:12,color:"var(--fg-6b7280)"}}>⏱️ <strong>{nbJours}</strong> jour{nbJours>1?"s":""}</div>
                {p.notes&&<div style={{fontSize:11,color:"var(--fg-6b7280)",fontStyle:"italic"}}>💬 {p.notes}</div>}
              </div>
              <div style={{display:"flex",flexDirection:"column",gap:6}}>
                {p.statut==="en_cours"&&<button onClick={()=>handleRetour(p)} style={{padding:"7px 14px",background:"var(--bg-d1fae5)",border:"1px solid var(--bd-6ee7b7)",borderRadius:9,cursor:"pointer",fontSize:12,fontWeight:700,color:"var(--fg-065f46)"}}>✅ Retour</button>}
                <button onClick={()=>openEdit(p)} style={{padding:"7px 14px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:9,cursor:"pointer",fontSize:12,fontWeight:600}}>✏️ Modifier</button>
                <button onClick={()=>handleDelete(p.id)} style={{padding:"7px 14px",background:"var(--bg-fee2e2)",border:"none",borderRadius:9,cursor:"pointer",fontSize:12,color:"var(--fg-dc2626)",fontWeight:600}}>🗑 Supprimer</button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Modal formulaire */}
      {showForm&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,padding:16}}>
          <div style={{background:"var(--bg-ffffff)",borderRadius:20,padding:28,width:"min(96vw,520px)",maxHeight:"90vh",overflowY:"auto",boxShadow:"0 20px 60px rgba(0,0,0,0.2)"}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20}}>
              <h2 style={{fontSize:17,fontWeight:800,color:"var(--fg-1a1a1a)",margin:0}}>{editPret?"✏️ Modifier":"🤝 Nouveau prêt"}</h2>
              <button onClick={()=>setShowForm(false)} style={{background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:15}}>✕</button>
            </div>

            <div style={{marginBottom:14}}>
              <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:6}}>Type de matériel</label>
              <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
                {[{v:"vehicule",l:"🚗 Véhicule/Engin"},{v:"article",l:"📦 Article stock"},{v:"equipement",l:"🔧 Équipement ONE-KEY"}].map(t=>(
                  <button key={t.v} onClick={()=>{setForm(f=>({...f,type:t.v,materiel_id:"",materiel_nom:""}));setParcSearch("");setArticleSearch("");setEquipSearch("");setEquipSugg([]);}} style={{flex:1,minWidth:120,padding:"10px",borderRadius:10,border:`2px solid ${form.type===t.v?"var(--bd-1e2330)":"var(--bd-e0e0d8)"}`,background:form.type===t.v?"var(--bg-1e2330)":"var(--bg-ffffff)",color:form.type===t.v?"var(--fg-ffffff)":"var(--fg-555555)",fontWeight:600,cursor:"pointer",fontSize:12}}>{t.l}</button>
                ))}
              </div>
            </div>

            <div style={{marginBottom:14}}>
              <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:6}}>
                {form.type==="vehicule"?"Véhicule / Engin":form.type==="equipement"?"Équipement ONE-KEY (Disponible)":"Article du stock"} *
              </label>
              {form.type==="vehicule" ? (
                <>
                  <input value={parcSearch||form.materiel_nom} onChange={e=>{setParcSearch(e.target.value);setParcSugg(parc.filter(v=>(v.immat||v.name||v.designation||"").toLowerCase().includes(e.target.value.toLowerCase())&&e.target.value).slice(0,6));}} placeholder="Rechercher…" style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                  {parcSugg.length>0&&<div style={{border:"1px solid var(--bd-e0e0d8)",borderRadius:10,overflow:"hidden",marginTop:4}}>
                    {parcSugg.map((v,i)=><div key={i} onClick={()=>{setForm(f=>({...f,materiel_id:v.immat||v.id||"",materiel_nom:(v.designation||v.immat||"")}));setParcSearch("");setParcSugg([]);}} style={{padding:"10px 14px",cursor:"pointer",fontSize:13,borderBottom:"1px solid var(--bd-f3f4f6)",background:"var(--bg-ffffff)"}}><div style={{fontWeight:600}}>{v.designation||v.immat}</div><div style={{fontSize:11,color:"var(--fg-8a9ab8)"}}>{v.immat}</div></div>)}
                  </div>}
                </>
              ) : form.type==="equipement" ? (
                <>
                  <input value={equipSearch||form.materiel_nom} onChange={e=>{const q=e.target.value;setEquipSearch(q);setEquipSugg(equipements.filter(eq=>(`${eq.code||""} ${eq.fabricant||""} ${eq.nom||""}`).toLowerCase().includes(q.toLowerCase())&&q).slice(0,8));}} placeholder="Rechercher code, fabricant, désignation…" style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                  {equipSugg.length>0&&<div style={{border:"1px solid var(--bd-e0e0d8)",borderRadius:10,overflow:"hidden",marginTop:4,maxHeight:240,overflowY:"auto"}}>
                    {equipSugg.map(eq=>{const nonDispo=eq.statut!=="Disponible";return(<div key={eq.id} onClick={()=>{setForm(f=>({...f,materiel_id:eq.id,materiel_nom:`${eq.code||""} — ${eq.fabricant||""} — ${eq.nom}`}));setEquipSearch("");setEquipSugg([]);}} style={{padding:"10px 14px",cursor:"pointer",fontSize:13,borderBottom:"1px solid var(--bd-f3f4f6)",background:nonDispo?"var(--bg-fffbeb)":"var(--bg-ffffff)"}} onMouseEnter={e=>e.currentTarget.style.background=nonDispo?"var(--bg-fef3c7)":"var(--bg-f9fafb)"} onMouseLeave={e=>e.currentTarget.style.background=nonDispo?"var(--bg-fffbeb)":"var(--bg-ffffff)"}>
                      <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:2}}>
                        <span style={{fontWeight:700,color:"var(--fg-7c3aed)",fontFamily:"monospace"}}>{eq.code||"—"}</span>
                        {nonDispo&&<span style={{background:"var(--bg-f59e0b)",color:"var(--fg-ffffff)",fontSize:10,fontWeight:700,padding:"1px 7px",borderRadius:99}}>⚠️ Déjà assigné</span>}
                      </div>
                      <div style={{fontWeight:600,fontSize:13}}>{eq.nom}</div>
                      <div style={{fontSize:11,color:"var(--fg-6b7280)"}}>{eq.fabricant}{eq.assigne_a&&nonDispo?<span style={{color:"var(--fg-d97706)"}}> · {eq.assigne_a}</span>:""}</div>
                    </div>);})}
                  </div>}
                  {equipements.length===0&&<div style={{marginTop:6,padding:"8px 12px",background:"var(--bg-fef3c7)",borderRadius:8,fontSize:12,color:"var(--fg-92400e)"}}>⚠️ Aucun équipement trouvé</div>}
                </>
              ) : (
                <>
                  <input value={articleSearch||form.materiel_nom} onChange={e=>{setArticleSearch(e.target.value);setArticleSugg((products||[]).filter(p=>(p.name||"").toLowerCase().includes(e.target.value.toLowerCase())&&e.target.value).slice(0,6));}} placeholder="Rechercher article…" style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                  {articleSugg.length>0&&<div style={{border:"1px solid var(--bd-e0e0d8)",borderRadius:10,overflow:"hidden",marginTop:4}}>
                    {articleSugg.map((p,i)=><div key={i} onClick={()=>{setForm(f=>({...f,materiel_id:p.id,materiel_nom:p.name}));setArticleSearch("");setArticleSugg([]);}} style={{padding:"10px 14px",cursor:"pointer",fontSize:13,borderBottom:"1px solid var(--bd-f3f4f6)",background:"var(--bg-ffffff)"}}><div style={{fontWeight:600}}>{p.name}</div><div style={{fontSize:11,color:"var(--fg-8a9ab8)"}}>{p.id}</div></div>)}
                  </div>}
                </>
              )}
              {form.materiel_nom&&<div style={{marginTop:6,padding:"8px 12px",background:"var(--bg-dbeafe)",borderRadius:8,fontSize:12,color:"var(--fg-1e40af)",fontWeight:600}}>✓ {form.materiel_nom}</div>}
            </div>

            <div style={{background:"var(--bg-f9fafb)",borderRadius:12,padding:14,marginBottom:14}}>
              <div style={{fontSize:12,fontWeight:700,color:"var(--fg-555555)",marginBottom:10}}>👤 Emprunteur</div>
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
                {[{l:"Nom *",k:"emprunteur_nom",ph:"Dupont Jean"},{l:"Service / Entreprise",k:"emprunteur_service",ph:"Atelier..."},{l:"Téléphone",k:"emprunteur_tel",ph:"06 00 00 00 00"}].map(f=>(
                  <div key={f.k}>
                    <label style={{fontSize:11,fontWeight:600,color:"var(--fg-6b7280)",display:"block",marginBottom:4}}>{f.l}</label>
                    <input value={form[f.k]} onChange={e=>setForm(p=>({...p,[f.k]:e.target.value}))} placeholder={f.ph} style={{width:"100%",padding:"9px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                  </div>
                ))}
              </div>
            </div>

            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:14}}>
              {[{l:"Date de prêt *",k:"date_pret",t:"date"},{l:"Date retour prévue *",k:"date_retour_prevue",t:"date"}].map(f=>(
                <div key={f.k}>
                  <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>{f.l}</label>
                  <input type={f.t} value={form[f.k]} onChange={e=>setForm(p=>({...p,[f.k]:e.target.value}))} style={{width:"100%",padding:"10px 12px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                </div>
              ))}
            </div>

            {editPret&&<div style={{marginBottom:14}}>
              <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:6}}>Statut</label>
              <div style={{display:"flex",gap:6}}>
                {Object.entries(STATUTS_PRET).map(([s,c])=>(
                  <button key={s} onClick={()=>setForm(f=>({...f,statut:s}))} style={{flex:1,padding:"8px",borderRadius:9,border:`2px solid ${form.statut===s?c.color:"var(--fg-e0e0d8)"}`,background:form.statut===s?c.bg:"var(--bg-ffffff)",color:form.statut===s?c.color:"var(--fg-555555)",fontWeight:600,cursor:"pointer",fontSize:12}}>{c.icon} {c.label}</button>
                ))}
              </div>
            </div>}

            <div style={{marginBottom:18}}>
              <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Notes</label>
              <textarea value={form.notes} onChange={e=>setForm(f=>({...f,notes:e.target.value}))} placeholder="État du matériel, conditions…" rows={2} style={{width:"100%",padding:"10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",resize:"vertical",boxSizing:"border-box"}}/>
            </div>

            <div style={{display:"flex",gap:10}}>
              <button onClick={()=>setShowForm(false)} style={{flex:1,padding:"12px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:10,fontWeight:600,cursor:"pointer"}}>Annuler</button>
              <button onClick={handleSave} disabled={saving||!form.materiel_nom||!form.emprunteur_nom} style={{flex:2,padding:"12px",background:saving||!form.materiel_nom||!form.emprunteur_nom?"var(--bg-e0e0d8)":"var(--bg-1e2330)",color:saving||!form.materiel_nom||!form.emprunteur_nom?"var(--fg-8a9ab8)":"var(--fg-ffffff)",border:"none",borderRadius:10,fontWeight:700,cursor:"pointer",fontSize:14}}>
                {saving?"⏳ Enregistrement…":"💾 Enregistrer"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── GESTION CATALOGUE ─────────────────────────────────────────────────────────
// remplace : clmtp_sable dont le stock a été remplacé, donc lu en base comme les autres sites.
function GestionCatalogue({ siteId, catalogue, setCatalogue, stockOverrides, user, remplace, etatSignal, onReessayer, onRemplace }) {
  const [remplacement,setRemplacement]=useState(false);
  const [showImport,setShowImport]=useState(false);
  const [search,setSearch]=useState("");
  const site=SITES[siteId];

  const telechargerModele=async()=>{
    const XLSX = await import("xlsx");
    XLSX.writeFile(classeurModele(XLSX), `modele_catalogue_${siteId}.xlsx`);
  };
  // Sans réponse de la base, l'app ne sait pas quelle liste est la bonne : aucun remplacement ne part.
  const remplacementPermis=etatSignal==="confirme";
  const boutonRemplacer=user?.role==="admin"&&<button type="button" className="mag-second" style={{minHeight:48,opacity:remplacementPermis?1:.55}} disabled={!remplacementPermis} onClick={()=>setRemplacement(true)}>Remplacer le stock</button>;
  const avisRemplacement=user?.role==="admin"&&!remplacementPermis&&<div className="avis-appareil" role="status">
    <p>{etatSignal==="absente"?"« Remplacer le stock » sera disponible après la mise à jour de la base.":"« Remplacer le stock » est bloqué : la base n'a pas dit quelle liste d'articles est la bonne."}</p>
    {etatSignal!=="absente"&&<button type="button" className="mag-second" onClick={onReessayer}>Réessayer</button>}
  </div>;
  if(remplacement&&user?.role==="admin") return <RemplacerStock site={{id:siteId,label:site.label}} utilisateur={user.id} onRemplace={onRemplace} onModele={telechargerModele} onFermer={()=>setRemplacement(false)}/>;

  if(siteId==="clmtp_sable"&&!remplace) return (
    <div style={{display:"flex",flexDirection:"column",gap:20}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
        <h1 style={{fontSize:22,fontWeight:900,color:"var(--fg-1a1a1a)",margin:0}}>Catalogue articles</h1>
        {boutonRemplacer}
      </div>
      {avisRemplacement}
      <div style={{background:"var(--bg-dbeafe)",borderRadius:12,padding:"16px 20px",fontSize:14,color:"var(--fg-1e40af)"}}>
        ℹ️ Le site <strong>CLMTP SABLÉ</strong> utilise un catalogue statique de <strong>{ALL_PRODUCTS.length.toLocaleString("fr-FR")} références</strong> importé depuis votre fichier Excel d'origine.
      </div>
    </div>
  );

  // L'import ajoute ou met à jour : les articles absents du fichier restent en base, donc à l'écran.
  const surImport = articles => {
    const codes=new Set(articles.map(a=>a.id));
    const importes=articles.map(a=>({...a,prix:prixArticle(a.prix),status:a.stock===0?'rupture':a.min>0&&a.stock<a.min?'warning':'ok'}));
    setCatalogue(prev=>[...importes,...prev.filter(a=>!codes.has(a.id))]);
    setShowImport(false);
    alert(`✅ ${articles.length} articles importés dans le catalogue ${site.label}`);
  };

  const filtered=catalogue.filter(a=>{
    if(!search) return true;
    const s=search.toLowerCase();
    return a.name.toLowerCase().includes(s)||a.id.toLowerCase().includes(s)||(a.fournisseur||"").toLowerCase().includes(s);
  });

  return (
    <div style={{display:"flex",flexDirection:"column",gap:20}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
        <div>
          <h1 style={{fontSize:22,fontWeight:900,color:"var(--fg-1a1a1a)",margin:0}}>Catalogue — {site.label}</h1>
          <p style={{color:"var(--fg-6b7280)",fontSize:13,margin:"4px 0 0"}}>{catalogue.length} article{catalogue.length!==1?"s":""} dans le catalogue</p>
        </div>
        <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
          {boutonRemplacer}
          <button onClick={telechargerModele} style={{background:"var(--bg-f0fdf4)",border:"1px solid var(--bd-bbf7d0)",color:"var(--fg-065f46)",borderRadius:10,padding:"10px 16px",fontWeight:700,cursor:"pointer",fontSize:13}}>
            📥 Modèle Excel
          </button>
          <button onClick={()=>setShowImport(true)} style={{background:site.color,color:"var(--fg-ffffff)",border:"none",borderRadius:10,padding:"10px 18px",fontWeight:700,cursor:"pointer",fontSize:13}}>📊 Importer Excel</button>
        </div>
      </div>
      {avisRemplacement}

      <div style={{background:site.bg,border:`1px solid ${site.color}33`,borderRadius:12,padding:"14px 18px",fontSize:13,color:site.color}}>
        {site.icon} <strong>{site.label}</strong> — Importez votre catalogue depuis un fichier Excel. Colonnes recommandées : <strong>SKU, Nom, Fournisseur, Stock, Min, Emplacement, Prix HT, Catégorie</strong>
      </div>

      {catalogue.length > 0 && (
        <>
          <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="🔍 Rechercher…"
            style={{padding:"10px 16px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none"}}/>
          <div style={{background:"var(--bg-ffffff)",borderRadius:14,border:"1px solid var(--bd-e0e0d8)",overflow:"hidden"}}>
            <table style={{width:"100%",borderCollapse:"collapse"}}>
              <thead><tr style={{background:site.color}}>
                {["SKU","Désignation","Fournisseur","Emplacement","Stock","Min.","Prix HT","Statut"].map(h=>(
                  <th key={h} style={{padding:"10px 13px",textAlign:"left",fontSize:10,fontWeight:700,color:"rgba(255,255,255,0.8)",textTransform:"uppercase",letterSpacing:0.5,whiteSpace:"nowrap"}}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {filtered.slice(0,100).map((a,i)=>(
                  <tr key={`${a.id} ${i}`} style={{borderBottom:"1px solid var(--bd-f3f4f6)",background:i%2===0?"var(--bg-ffffff)":"var(--bg-fafafa)"}}>
                    <td style={{padding:"9px 13px",fontFamily:"monospace",fontSize:11,color:"var(--fg-6b7280)"}}>{a.id}</td>
                    <td style={{padding:"9px 13px",fontWeight:600,fontSize:13,color:"var(--fg-1a1a1a)",maxWidth:200,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{a.name}</td>
                    <td style={{padding:"9px 13px",fontSize:12,color:"var(--fg-6b7280)"}}>{a.fournisseur||"—"}</td>
                    <td style={{padding:"9px 13px",fontFamily:"monospace",fontSize:12,color:"var(--fg-555555)"}}>{a.location||"—"}</td>
                    <td style={{padding:"9px 13px",textAlign:"center",fontWeight:900,fontSize:16,color:a.stock===0?"var(--fg-dc2626)":"var(--fg-059669)"}}>{formatQuantite(a.stock)}</td>
                    <td style={{padding:"9px 13px",textAlign:"center",fontSize:12,color:"var(--fg-8a9ab8)"}}>{formatQuantite(a.min)}</td>
                    <td style={{padding:"9px 13px",textAlign:"right",fontSize:12,fontWeight:600,color:"var(--fg-555555)"}}>{a.prix>0?formatDecimal(a.prix, 2)+" €":SANS_PRIX}</td>
                    <td style={{padding:"9px 13px"}}><Badge status={a.status}/></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filtered.length>100&&<div style={{padding:"10px",textAlign:"center",fontSize:12,color:"var(--fg-8a9ab8)"}}>Affichage limité à 100 résultats — affinez la recherche</div>}
          </div>
        </>
      )}

      {catalogue.length===0&&(
        <div style={{background:"var(--bg-ffffff)",borderRadius:14,border:"1px solid var(--bd-e0e0d8)",padding:60,textAlign:"center"}}>
          <div style={{fontSize:48,marginBottom:14}}>{site.icon}</div>
          <div style={{fontWeight:700,fontSize:17,color:"var(--fg-555555)",marginBottom:8}}>Aucun article dans le catalogue</div>
          <div style={{color:"var(--fg-8a9ab8)",fontSize:13,marginBottom:24}}>Importez votre fichier Excel pour créer le catalogue de {site.label}</div>
          <button onClick={()=>setShowImport(true)} style={{padding:"12px 24px",background:site.color,color:"var(--fg-ffffff)",border:"none",borderRadius:10,fontWeight:700,cursor:"pointer",fontSize:14}}>📊 Importer mon catalogue Excel</button>
        </div>
      )}

      {showImport&&<ImportCatalogue site={site} siteId={siteId} catalogue={catalogue} stockOverrides={stockOverrides} onImporte={surImport} onFermer={()=>setShowImport(false)}/>}
    </div>
  );
}

// ── SITES ─────────────────────────────────────────────────────────────────────
const SITES = {
  clmtp_sable:  { label: "CLMTP SABLÉ",   color: "#1e40af", bg: "#dbeafe", icon: "🏗️",  logo: "CS", hasStaticCatalog: true },
  claisse_rail: { label: "CLAISSE RAIL",   color: "#065f46", bg: "#d1fae5", icon: "🚂",  logo: "CR", hasStaticCatalog: false },
  stmf:         { label: "STMF",           color: "#7c3aed", bg: "#f3e8ff", icon: "⚙️",  logo: "ST", hasStaticCatalog: false },
};

const ROLES = {
  admin:                  { label: "Administrateur",          color: "#7c3aed", bg: "#f3e8ff", icon: "👑" },
  technicien:             { label: "Technicien",              color: "#1e40af", bg: "#dbeafe", icon: "🔧" },
  magasinier:             { label: "Magasinier",              color: "#0891b2", bg: "#e0f2fe", icon: "📦" },
  preparateur:            { label: "Préparateur chantier",    color: "#b45309", bg: "#fef3c7", icon: "🏗️" },
  magasinier_preparateur: { label: "Magasinier / Préparateur",color: "#0f766e", bg: "#ccfbf1", icon: "📦🏗️" },
  lecteur:                { label: "Lecteur",                 color: "#065f46", bg: "#d1fae5", icon: "👁" },
};




// ── GESTION UTILISATEURS ──────────────────────────────────────────────────────
// Modules disponibles pour les permissions.
// ⚠️ SÉCURITÉ (F-008) : ces « modules » ne servent qu'à MASQUER des écrans côté
// client (ergonomie). Ils ne constituent PAS une frontière de sécurité : le RLS
// Supabase (rôle + site) reste le seul véritable contrôle d'accès aux données.
// Décocher un module n'empêche pas l'accès aux données correspondantes via l'API.
const MODULES_PERMISSIONS = [
  { id:"dashboard",    label:"Tableau de bord",      icon:"🏠", desc:"KPIs, alertes, statistiques" },
  { id:"stock",        label:"Stocks",               icon:"📦", desc:"Consulter les références" },
  { id:"scanner",      label:"Scanner articles",     icon:"📷", desc:"Scanner codes-barres" },
  { id:"mouvements",   label:"Entrées / Sorties",    icon:"📥", desc:"Mouvements de stock" },
  { id:"ordres",       label:"Ordres de réparation", icon:"🔧", desc:"Créer et gérer les OR" },
  { id:"prix",         label:"Gestion des prix",     icon:"💶", desc:"Prix fournisseurs, historique" },
  { id:"equivalences", label:"Équivalences",         icon:"↔️", desc:"Substituts en rupture" },
  { id:"catalogue",    label:"Catalogue articles",   icon:"📋", desc:"Import catalogue Excel" },
  { id:"vue_eclatee",  label:"Vue éclatée",          icon:"🔍", desc:"Schémas éclatés des équipements" },
  { id:"ref_filtres",  label:"Références filtres",   icon:"🔩", desc:"Références filtres véhicules et engins" },
  { id:"statistiques", label:"Statistiques",         icon:"📊", desc:"Tableaux de bord analytiques (admin)" },
];


// ── BOUTON VOIR MOT DE PASSE (super admin uniquement) ────────────────────────

function GestionUtilisateurs({ currentUser, siteId }) {
  const { refreshModules } = useAuth();
  const [users,setUsers]=useState([]);
  const [tarifs,setTarifs]=useState({});
  const [loading,setLoading]=useState(true);
  const [showForm,setShowForm]=useState(false);
  const [showPerms,setShowPerms]=useState(null);
  const [editUser,setEditUser]=useState(null);
  const [saving,setSaving]=useState(false);
  const [form,setForm]=useState({nom:"",prenom:"",email:"",role:"technicien",site:siteId,tauxHoraire:""});
  const [customPerms,setCustomPerms]=useState([]);
  const [showCreatePwd,setShowCreatePwd]=useState(false);
  const [resetPwdUser,setResetPwdUser]=useState(null);
  const [resetPwdInput,setResetPwdInput]=useState('');
  const [resetPwdSaving,setResetPwdSaving]=useState(false);

  const site = SITES[siteId] || SITES.clmtp_sable;

  useEffect(()=>{
    Promise.all([
      getUtilisateurs(),
      supabase.from('user_permissions').select('user_id, modules'),
      supabase.from('tarifs_techniciens').select('technicien, taux_horaire'),
    ]).then(([data, {data:permsData}, {data:tarifsData}])=>{
      const permsMap={};
      (permsData||[]).forEach(p=>{permsMap[p.user_id]=p.modules;});
      const usersWithPerms=data.map(u=>({...u,permissions:permsMap[u.id]||u.permissions||null}));
      setUsers(usersWithPerms);
      const tm={};
      (tarifsData||[]).forEach(t=>{tm[t.technicien]=t.taux_horaire;});
      setTarifs(tm);
      setLoading(false);
    });
  },[]);

  const openAdd = () => {
    setEditUser(null);
    setForm({nom:"",prenom:"",email:"",password:"",role:"technicien",site:siteId,tauxHoraire:""});
    setShowCreatePwd(false);
    setShowForm(true);
  };

  const openEdit = u => {
    setEditUser(u);
    const fullName=`${u.prenom} ${u.nom}`;
    setForm({nom:u.nom,prenom:u.prenom,email:u.email,role:u.role,site:u.site_id||siteId,
      tauxHoraire:tarifs[fullName]!==undefined?String(tarifs[fullName]):""});
    setShowForm(true);
  };

  const openPerms = u => {
    setShowPerms(u);
    // Charger les permissions actuelles ou les permissions par défaut du rôle
    const perms = u.permissions || DEFAULT_PERMISSIONS[u.role] || MODULES_PERMISSIONS.map(m=>m.id);
    setCustomPerms(perms || MODULES_PERMISSIONS.map(m=>m.id));
  };

  const togglePerm = async (moduleId) => {
    const newPerms = customPerms.includes(moduleId)
      ? customPerms.filter(p => p !== moduleId)
      : [...customPerms, moduleId];
    setCustomPerms(newPerms);
    const ok = await savePermissions(showPerms.id, newPerms);
    if (ok) {
      setUsers(prev => prev.map(u =>
        u.id === showPerms.id ? {...u, permissions: newPerms} : u
      ));
      if(String(currentUser.id) === String(showPerms.id)) refreshModules?.();
    } else {
      alert('Erreur sauvegarde permissions');
    }
  };

  const handleSavePerms = async () => {
    setSaving(true);
    const ok = await savePermissions(showPerms.id, customPerms);
    if (ok) {
      setUsers(prev => prev.map(u => u.id === showPerms.id ? {...u, permissions: customPerms} : u));
      if(String(currentUser.id) === String(showPerms.id)) refreshModules?.();
      setShowPerms(null);
    } else {
      alert('Erreur lors de la sauvegarde');
    }
    setSaving(false);
  };

  const handleResetPerms = async () => {
    const defaultPerms = DEFAULT_PERMISSIONS[showPerms.role];
    setCustomPerms(defaultPerms || MODULES_PERMISSIONS.map(m=>m.id));
    setSaving(true);
    if (defaultPerms === null) {
      await deletePermissions(showPerms.id);
      setUsers(prev=>prev.map(u=>u.id===showPerms.id?{...u,permissions:null}:u));
    } else {
      await savePermissions(showPerms.id, defaultPerms);
      setUsers(prev=>prev.map(u=>u.id===showPerms.id?{...u,permissions:defaultPerms}:u));
    }
    setSaving(false);
  };

  const handleSave = async () => {
    if(!form.nom||!form.prenom||!form.email) return;
    if(!editUser && !form.password) return;
    setSaving(true);
    if(editUser) {
      const upd = {nom:form.nom,prenom:form.prenom,email:form.email,role:form.role,site_id:form.site};
      await updateUtilisateur(editUser.id, upd);
      setUsers(prev=>prev.map(u=>u.id===editUser.id?{...u,...upd}:u));
    } else {
      const { data, error } = await supabase.functions.invoke('create-auth-user', {
        body: { email: form.email, password: form.password, nom: form.nom, prenom: form.prenom, role: form.role, site_id: form.site },
      });
      if(error || data?.error) {
        alert(`Erreur : ${data?.error || error?.message}`);
        setSaving(false); return;
      }
      if(data?.user) setUsers(prev=>[data.user,...prev]);
    }
    const fullName=`${form.prenom} ${form.nom}`;
    if(form.tauxHoraire!==""&&!isNaN(parseFloat(form.tauxHoraire))){
      const taux=parseFloat(form.tauxHoraire);
      await supabase.from('tarifs_techniciens')
        .upsert([{technicien:fullName,taux_horaire:taux,updated_at:new Date().toISOString()}],{onConflict:'technicien'});
      setTarifs(prev=>({...prev,[fullName]:taux}));
    }
    setShowForm(false); setSaving(false);
  };

  const handleToggle = async (u) => {
    if(u.id===currentUser.id){alert("Impossible de désactiver votre propre compte.");return;}
    await updateUtilisateur(u.id,{actif:!u.actif});
    setUsers(prev=>prev.map(x=>x.id===u.id?{...x,actif:!x.actif}:x));
  };

  const handleDelete = async (u) => {
    if(u.id===currentUser.id){alert("Impossible de supprimer votre propre compte.");return;}
    if(!confirm(`Supprimer ${u.prenom} ${u.nom} ?`)) return;
    await deleteUtilisateur(u.id);
    setUsers(prev=>prev.filter(x=>x.id!==u.id));
  };

  const handleAdminResetPassword = async (u, password) => {
    if (password.length < 8) { alert("Le mot de passe doit faire au moins 8 caractères."); return; }
    setResetPwdSaving(true);
    const { data, error } = await supabase.functions.invoke('reset-user-password', {
      body: { auth_id: u.auth_id, password },
    });
    setResetPwdSaving(false);
    if (error || data?.error) {
      alert(`Erreur : ${data?.error || error?.message}`);
      return;
    }
    setResetPwdUser(null);
    setResetPwdInput('');
    alert(`✅ Mot de passe de ${u.prenom} ${u.nom} réinitialisé.`);
  };

  return (
    <div style={{display:"flex",flexDirection:"column",gap:20}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
        <div>
          <h1 style={{fontSize:22,fontWeight:900,color:"var(--fg-1a1a1a)",margin:0}}>Gestion des utilisateurs</h1>
          <p style={{color:"var(--fg-6b7280)",fontSize:13,margin:"4px 0 0"}}>{site.icon} <span style={{color:site.color,fontWeight:700}}>{site.label}</span> · {users.length} compte{users.length!==1?"s":""}</p>
        </div>
        <button onClick={openAdd} style={{background:"var(--bg-1e2330)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,padding:"10px 18px",fontWeight:700,cursor:"pointer",fontSize:13}}>+ Nouvel utilisateur</button>
      </div>

      {/* KPIs */}
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(140px,1fr))",gap:12}}>
        {Object.entries(ROLES).map(([role,conf])=>(
          <div key={role} style={{background:"var(--bg-ffffff)",borderRadius:14,padding:"16px 18px",border:"1px solid var(--bd-e0e0d8)"}}>
            <div style={{fontSize:22,marginBottom:6}}>{conf.icon}</div>
            <div style={{fontSize:22,fontWeight:900,color:conf.color}}>{users.filter(u=>u.role===role&&u.actif).length}</div>
            <div style={{fontSize:12,color:"var(--fg-6b7280)",marginTop:3}}>{conf.label}s</div>
          </div>
        ))}
        <div style={{background:"var(--bg-ffffff)",borderRadius:14,padding:"16px 18px",border:"1px solid var(--bd-e0e0d8)"}}>
          <div style={{fontSize:22,marginBottom:6}}>🔴</div>
          <div style={{fontSize:22,fontWeight:900,color:"var(--fg-dc2626)"}}>{users.filter(u=>!u.actif).length}</div>
          <div style={{fontSize:12,color:"var(--fg-6b7280)",marginTop:3}}>Inactifs</div>
        </div>
      </div>

      {/* Table */}
      <div style={{background:"var(--bg-ffffff)",borderRadius:16,border:"1px solid var(--bd-e0e0d8)",overflow:"hidden"}}>
        {loading ? <Spinner/> : users.length===0 ? (
          <div style={{padding:40,textAlign:"center",color:"var(--fg-8a9ab8)"}}>
            <div style={{fontSize:36,marginBottom:10}}>👥</div>
            <div style={{fontWeight:700,color:"var(--fg-555555)"}}>Aucun utilisateur sur ce site</div>
          </div>
        ) : (
          <table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr style={{background:"var(--bg-1e2330)"}}>
              {["Utilisateur","Email","Site","Rôle","Accès","Taux horaire","Statut","Dernière connexion","Actions"].map(h=>(
                <th key={h} style={{padding:"11px 14px",textAlign:"left",fontSize:11,fontWeight:700,color:"var(--fg-8a9ab8)",textTransform:"uppercase",letterSpacing:0.5,whiteSpace:"nowrap"}}>{h}</th>
              ))}
            </tr></thead>
            <tbody>
              {users.map((u,i)=>{
                const role=ROLES[u.role]||ROLES.lecteur;
                const isMe=u.id===currentUser.id;
                const hasCustomPerms=u.permissions&&Array.isArray(u.permissions);
                const nbAcces=hasCustomPerms?u.permissions.length:(DEFAULT_PERMISSIONS[u.role]||[]).length;
                return (
                  <tr key={u.id} style={{borderBottom:"1px solid var(--bd-f3f4f6)",background:i%2===0?"var(--bg-ffffff)":"var(--bg-fafafa)"}}>
                    <td style={{padding:"12px 14px"}}>
                      <div style={{display:"flex",alignItems:"center",gap:10}}>
                        <div style={{width:36,height:36,background:`linear-gradient(135deg,${role.color}cc,${role.color})`,borderRadius:10,display:"flex",alignItems:"center",justifyContent:"center",color:"var(--fg-ffffff)",fontWeight:800,fontSize:14,flexShrink:0}}>
                          {u.prenom?.[0]?.toUpperCase()}{u.nom?.[0]?.toUpperCase()}
                        </div>
                        <div>
                          <div style={{fontWeight:700,fontSize:13,color:"var(--fg-1a1a1a)"}}>{u.prenom} {u.nom} {isMe&&<span style={{fontSize:10,background:"var(--bg-dbeafe)",color:"var(--fg-1e40af)",padding:"1px 6px",borderRadius:99,fontWeight:700}}>vous</span>}</div>
                          <div style={{fontSize:11,color:"var(--fg-8a9ab8)",marginTop:1}}>ID #{u.id}</div>
                        </div>
                      </div>
                    </td>
                    <td style={{padding:"12px 14px",fontSize:13,color:"var(--fg-555555)"}}>{u.email}</td>
                    <td style={{padding:"12px 14px"}}>
                      {SITES[u.site_id]&&<span style={{background:SITES[u.site_id].bg,color:SITES[u.site_id].color,padding:"3px 10px",borderRadius:99,fontSize:11,fontWeight:700,whiteSpace:"nowrap"}}>{SITES[u.site_id].icon} {SITES[u.site_id].label}</span>}
                    </td>
                    <td style={{padding:"12px 14px"}}>
                      <span style={{background:role.bg,color:role.color,padding:"3px 10px",borderRadius:99,fontSize:11,fontWeight:700}}>{role.icon} {role.label}</span>
                    </td>
                    <td style={{padding:"12px 14px"}}>
                      <button onClick={()=>openPerms(u)} style={{display:"flex",alignItems:"center",gap:6,padding:"5px 10px",background:hasCustomPerms?"var(--bg-f3e8ff)":"var(--bg-f3f4f6)",border:`1px solid ${hasCustomPerms?"var(--bd-7c3aed)":"var(--bd-e0e0d8)"}`,borderRadius:8,cursor:"pointer",fontSize:11,fontWeight:600,color:hasCustomPerms?"var(--fg-7c3aed)":"var(--fg-555555)"}}>
                        🔑 {u.role==="admin"?"Tous":`${nbAcces} module${nbAcces>1?"s":""}`}
                        {hasCustomPerms&&<span style={{background:"var(--bg-7c3aed)",color:"var(--fg-ffffff)",fontSize:9,padding:"1px 5px",borderRadius:99}}>Perso</span>}
                      </button>
                    </td>
                    <td style={{padding:"12px 14px"}}>
                      {(()=>{const fn=`${u.prenom} ${u.nom}`;const t=tarifs[fn];
                        return t!==undefined
                          ?<span style={{background:"var(--bg-dbeafe)",color:"var(--fg-1e40af)",padding:"3px 10px",borderRadius:99,fontSize:11,fontWeight:700,whiteSpace:"nowrap"}}>{formatDecimal(Number(t), 2)} €/h</span>
                          :<span style={{background:"var(--bg-fff7ed)",color:"var(--fg-d97706)",padding:"3px 10px",borderRadius:99,fontSize:11,fontWeight:600,whiteSpace:"nowrap"}}>Tarif non défini</span>;
                      })()}
                    </td>
                    <td style={{padding:"12px 14px"}}>
                      <span style={{background:u.actif?"var(--bg-d1fae5)":"var(--bg-f3f4f6)",color:u.actif?"var(--fg-065f46)":"var(--fg-8a9ab8)",padding:"3px 10px",borderRadius:99,fontSize:11,fontWeight:700}}>
                        {u.actif?"🟢 Actif":"⚫ Inactif"}
                      </span>
                    </td>
                    <td style={{padding:"12px 14px",fontSize:12,color:"var(--fg-6b7280)"}}>
                      {u.derniere_connexion ? new Date(u.derniere_connexion).toLocaleDateString("fr-FR",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"}) : "Jamais"}
                    </td>
                    <td style={{padding:"12px 14px"}}>
                      <div style={{display:"flex",gap:6,alignItems:"center"}}>
                        <button onClick={()=>openEdit(u)} style={{padding:"5px 11px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:7,cursor:"pointer",fontSize:12,fontWeight:600}}>✏️</button>

                        <button onClick={()=>handleToggle(u)} disabled={isMe} style={{padding:"5px 11px",background:u.actif?"var(--bg-fef3c7)":"var(--bg-d1fae5)",border:"none",borderRadius:7,cursor:isMe?"not-allowed":"pointer",fontSize:12,fontWeight:600,color:u.actif?"var(--fg-92400e)":"var(--fg-065f46)"}}>
                          {u.actif?"🔒":"🔓"}
                        </button>
                        <button onClick={()=>handleDelete(u)} disabled={isMe} style={{padding:"5px 10px",background:isMe?"var(--bg-f3f4f6)":"var(--bg-fee2e2)",border:"none",borderRadius:7,cursor:isMe?"not-allowed":"pointer",fontSize:12,color:isMe?"var(--fg-8a9ab8)":"var(--fg-dc2626)"}}>🗑</button>
                        {currentUser.role==='admin'&&u.auth_id&&!isMe&&(
                          <button onClick={()=>{setResetPwdUser(u);setResetPwdInput('');}} title="Réinitialiser le mot de passe" style={{padding:"5px 10px",background:"var(--bg-fff7ed)",border:"none",borderRadius:7,cursor:"pointer",fontSize:12,color:"var(--fg-d97706)"}}>🔑</button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Panneau Permissions INLINE */}
      {showPerms&&(
        <div style={{background:"var(--bg-ffffff)",borderRadius:16,border:"2px solid var(--bd-7c3aed)",padding:24,marginTop:8}}>
          <div style={{background:"var(--bg-ffffff)",borderRadius:16}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:18}}>
              <div>
                <h2 style={{fontSize:17,fontWeight:800,color:"var(--fg-1a1a1a)",margin:0}}>🔑 Accès personnalisés</h2>
                <div style={{fontSize:13,color:"var(--fg-6b7280)",marginTop:3}}>{showPerms.prenom} {showPerms.nom} · <span style={{color:ROLES[showPerms.role]?.color}}>{ROLES[showPerms.role]?.icon} {ROLES[showPerms.role]?.label}</span></div>
              </div>
              <button onClick={()=>setShowPerms(null)} style={{background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:15}}>✕</button>
            </div>

            <div style={{background:"var(--bg-f0f9ff)",borderRadius:10,padding:"10px 14px",marginBottom:16,fontSize:12,color:"var(--fg-0369a1)"}}>
              💡 Cochez les modules auxquels cet utilisateur aura accès. Les modifications s'appliquent immédiatement à sa prochaine connexion.
            </div>

            <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:18}}>
              {MODULES_PERMISSIONS.map(mod=>{
                const isChecked = customPerms.includes(mod.id);
                return (
                  <label key={mod.id} style={{display:"flex",alignItems:"center",gap:12,padding:"10px 14px",borderRadius:10,border:`2px solid ${isChecked?"var(--bd-7c3aed)":"var(--bd-e0e0d8)"}`,background:isChecked?"var(--bg-f3e8ff)":"var(--bg-f9fafb)",cursor:"pointer",userSelect:"none"}}>
                    <input type="checkbox" checked={isChecked} onChange={()=>togglePerm(mod.id)} style={{width:18,height:18,accentColor:"var(--bg-7c3aed)",cursor:"pointer",flexShrink:0}}/>
                    <span style={{fontSize:18}}>{mod.icon}</span>
                    <div style={{flex:1}}>
                      <div style={{fontWeight:600,fontSize:13,color:isChecked?"var(--fg-6b21a8)":"var(--fg-555555)"}}>{mod.label}</div>
                      <div style={{fontSize:10,color:"var(--fg-8a9ab8)"}}>{mod.desc}</div>
                    </div>
                  </label>
                );
              })}
            </div>

            <div style={{display:"flex",gap:8,marginBottom:8}}>
              <button onClick={()=>setCustomPerms(MODULES_PERMISSIONS.map(m=>m.id))} style={{flex:1,padding:"9px",background:"var(--bg-f0fdf4)",border:"1px solid var(--bd-bbf7d0)",borderRadius:9,cursor:"pointer",fontWeight:600,fontSize:12,color:"var(--fg-065f46)"}}>✅ Tout cocher</button>
              <button onClick={()=>setCustomPerms([])} style={{flex:1,padding:"9px",background:"var(--bg-fff1f2)",border:"1px solid var(--bd-fecaca)",borderRadius:9,cursor:"pointer",fontWeight:600,fontSize:12,color:"var(--fg-dc2626)"}}>❌ Tout décocher</button>
              <button onClick={handleResetPerms} style={{flex:1,padding:"9px",background:"var(--bg-f9fafb)",border:"1px solid var(--bd-e0e0d8)",borderRadius:9,cursor:"pointer",fontWeight:600,fontSize:12,color:"var(--fg-555555)"}}>🔄 Par défaut</button>
            </div>
            <div style={{display:"flex",gap:10,marginTop:4,alignItems:"center"}}>
              <button onClick={()=>setShowPerms(null)} style={{flex:1,padding:"12px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:10,fontWeight:600,cursor:"pointer",fontSize:13}}>✕ Fermer</button>
              <div style={{flex:2,padding:"12px",background:"var(--bg-d1fae5)",color:"var(--fg-065f46)",borderRadius:10,fontWeight:700,fontSize:12,textAlign:"center"}}>
                ✅ Auto-sauvegarde active · {customPerms.length} module{customPerms.length!==1?"s":""}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Créer/Modifier utilisateur */}
      {showForm&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,backdropFilter:"blur(2px)"}}>
          <div style={{background:"var(--bg-ffffff)",borderRadius:20,padding:30,width:"min(96vw,460px)",boxShadow:"0 20px 60px rgba(0,0,0,0.2)"}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:22}}>
              <h2 style={{fontSize:17,fontWeight:800,color:"var(--fg-1a1a1a)",margin:0}}>{editUser?"✏️ Modifier":"➕ Nouvel"} utilisateur</h2>
              <button onClick={()=>setShowForm(false)} style={{background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:15}}>✕</button>
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:13}}>
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
                {[{l:"Prénom *",k:"prenom",ph:"Jean"},{l:"Nom *",k:"nom",ph:"DUPONT"}].map(f=>(
                  <div key={f.k}>
                    <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>{f.l}</label>
                    <input value={form[f.k]} onChange={e=>setForm(p=>({...p,[f.k]:e.target.value}))} placeholder={f.ph}
                      style={{width:"100%",padding:"10px 13px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                  </div>
                ))}
              </div>
              <div>
                <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Email *</label>
                <input type="email" value={form.email} onChange={e=>setForm(p=>({...p,email:e.target.value}))} placeholder="jean.dupont@email.fr"
                  style={{width:"100%",padding:"10px 13px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
              </div>
              {!editUser&&(
                <div>
                  <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Mot de passe initial *</label>
                  <div style={{position:"relative"}}>
                    <input type={showCreatePwd?"text":"password"} value={form.password||""} onChange={e=>setForm(p=>({...p,password:e.target.value}))}
                      placeholder="Min. 6 caractères" autoComplete="new-password"
                      style={{width:"100%",padding:"10px 40px 10px 13px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                    <button type="button" onClick={()=>setShowCreatePwd(s=>!s)} style={{position:"absolute",right:10,top:"50%",transform:"translateY(-50%)",background:"none",border:"none",cursor:"pointer",fontSize:15,color:"var(--fg-6b7280)"}}>
                      {showCreatePwd?"🙈":"👁"}
                    </button>
                  </div>
                  <div style={{fontSize:11,color:"var(--fg-8a9ab8)",marginTop:3}}>L'utilisateur pourra le changer via son profil.</div>
                </div>
              )}
              <div>
                <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:8}}>Site *</label>
                <div style={{display:"flex",flexDirection:"column",gap:8}}>
                  {Object.entries(SITES).map(([id,s])=>(
                    <button key={id} onClick={()=>setForm(p=>({...p,site:id}))} style={{padding:"12px 16px",borderRadius:12,border:`2px solid ${form.site===id?s.color:"var(--fg-e0e0d8)"}`,background:form.site===id?s.bg:"var(--bg-ffffff)",cursor:"pointer",display:"flex",alignItems:"center",gap:12,textAlign:"left",fontFamily:"'DM Sans',sans-serif"}}>
                      <span style={{fontSize:22}}>{s.icon}</span>
                      <div>
                        <div style={{fontWeight:700,fontSize:14,color:form.site===id?s.color:"var(--fg-1a1a1a)"}}>{s.label}</div>
                      </div>
                      {form.site===id&&<div style={{marginLeft:"auto",color:s.color,fontSize:16}}>✓</div>}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:8}}>Rôle</label>
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
                  {Object.entries(ROLES).map(([role,conf])=>(
                    <button key={role} onClick={()=>setForm(p=>({...p,role}))} style={{padding:"10px 8px",borderRadius:10,border:`2px solid ${form.role===role?conf.color:"var(--fg-e0e0d8)"}`,background:form.role===role?conf.bg:"var(--bg-ffffff)",color:form.role===role?conf.color:"var(--fg-6b7280)",fontWeight:600,cursor:"pointer",fontSize:12,textAlign:"center"}}>
                      <div style={{fontSize:18,marginBottom:3}}>{conf.icon}</div>
                      <div>{conf.label}</div>
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Taux horaire (€/h)</label>
                <input type="number" min="0" step="0.5" value={form.tauxHoraire}
                  onChange={e=>setForm(p=>({...p,tauxHoraire:e.target.value}))}
                  placeholder="Ex : 35.00"
                  style={{width:"100%",padding:"10px 13px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
                <div style={{fontSize:11,color:"var(--fg-8a9ab8)",marginTop:4}}>Utilisé pour calculer le coût des sessions de travail dans les ORs</div>
              </div>
              <div style={{padding:"10px 14px",background:"var(--bg-f9fafb)",borderRadius:10,fontSize:12,color:"var(--fg-6b7280)"}}>
                <strong>Accès par défaut :</strong> {form.role==="admin"?"Tous les modules":
                 form.role==="technicien"?"Stocks, Scanner, OR, Équivalences":
                 form.role==="magasinier"?"Stocks, Scanner, Entrées/Sorties, OR, Équivalences":
                 form.role==="preparateur"?"Stocks, Scanner, OR, Location, Prêt, Équivalences":
                 form.role==="magasinier_preparateur"?"Stocks, Scanner, Entrées/Sorties, OR, Location, Prêt, Équivalences":
                 "Tableau de bord, Stocks, Scanner"}
                 <br/><span style={{color:"var(--fg-3b82f6)"}}>💡 Vous pourrez personnaliser les accès après création.</span>
              </div>
              <div style={{display:"flex",gap:10,marginTop:4}}>
                <button onClick={()=>setShowForm(false)} style={{flex:1,padding:"12px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:10,fontWeight:600,cursor:"pointer"}}>Annuler</button>
                <button onClick={handleSave} disabled={saving||!form.nom||!form.prenom||!form.email||(!editUser&&!form.password)} style={{flex:2,padding:"12px",background:(form.nom&&form.prenom&&form.email&&(editUser||form.password))?"var(--bg-1e2330)":"var(--bg-e0e0d8)",color:(form.nom&&form.prenom&&form.email&&(editUser||form.password))?"var(--fg-ffffff)":"var(--fg-8a9ab8)",border:"none",borderRadius:10,fontWeight:700,cursor:"pointer",fontSize:14}}>
                  {saving?"⏳…":editUser?"💾 Modifier":"➕ Créer"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Réinitialiser mot de passe (admin) */}
      {resetPwdUser&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,backdropFilter:"blur(2px)"}}>
          <div style={{background:"var(--bg-ffffff)",borderRadius:20,padding:30,width:"min(96vw,420px)",boxShadow:"0 20px 60px rgba(0,0,0,0.2)"}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20}}>
              <h2 style={{fontSize:16,fontWeight:800,color:"var(--fg-1a1a1a)",margin:0}}>🔑 Réinitialiser le mot de passe</h2>
              <button onClick={()=>{setResetPwdUser(null);setResetPwdInput('');}} style={{background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:15}}>✕</button>
            </div>
            <div style={{background:"var(--bg-fff7ed)",borderRadius:10,padding:"10px 14px",marginBottom:16,fontSize:13,color:"var(--fg-92400e)",fontWeight:600}}>
              {resetPwdUser.prenom} {resetPwdUser.nom} · <span style={{fontWeight:400}}>{resetPwdUser.email}</span>
            </div>
            <div style={{marginBottom:16}}>
              <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>Nouveau mot de passe *</label>
              <input
                type="password"
                value={resetPwdInput}
                onChange={e=>setResetPwdInput(e.target.value)}
                placeholder="Min. 6 caractères"
                autoComplete="new-password"
                style={{width:"100%",padding:"10px 13px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}
              />
              <div style={{fontSize:11,color:"var(--fg-8a9ab8)",marginTop:4}}>Ne sera pas stocké ici. Communiquer à l'utilisateur en main propre.</div>
            </div>
            <div style={{display:"flex",gap:10}}>
              <button onClick={()=>{setResetPwdUser(null);setResetPwdInput('');}} style={{flex:1,padding:"12px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:10,fontWeight:600,cursor:"pointer"}}>Annuler</button>
              <button
                onClick={()=>handleAdminResetPassword(resetPwdUser,resetPwdInput)}
                disabled={resetPwdSaving||resetPwdInput.length<6}
                style={{flex:2,padding:"12px",background:resetPwdSaving||resetPwdInput.length<6?"var(--bg-e0e0d8)":"var(--bg-d97706)",color:resetPwdSaving||resetPwdInput.length<6?"var(--fg-8a9ab8)":"var(--fg-ffffff)",border:"none",borderRadius:10,fontWeight:700,cursor:resetPwdSaving||resetPwdInput.length<6?"not-allowed":"pointer",fontSize:14}}
              >
                {resetPwdSaving?"⏳ En cours…":"🔑 Réinitialiser"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── PARC VÉHICULES — composant externalisé dans ParcVehicules.jsx ─────────────
function GestionParc({ parc, setParc, user }) {
  return <ParcVehicules parc={parc} setParc={setParc} user={user}/>;
}

// ── CHANGER MOT DE PASSE ──────────────────────────────────────────────────────
function ChangerMotDePasse({ onClose, onSuccess }) {
  const { authUser } = useAuth();
  const [actuel, setActuel] = useState("");
  const [nouveau, setNouveau] = useState("");
  const [confirmer, setConfirmer] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [showActuel, setShowActuel] = useState(false);
  const [showNew, setShowNew] = useState(false);

  const handleSave = async () => {
    setError("");
    if (nouveau.length < 8) { setError("Le nouveau mot de passe doit faire au moins 8 caractères."); return; }
    if (nouveau !== confirmer) { setError("Les mots de passe ne correspondent pas."); return; }
    setSaving(true);
    const { error: authErr } = await supabase.auth.signInWithPassword({ email: authUser.email, password: actuel });
    if (authErr) { setSaving(false); setError("Mot de passe actuel incorrect."); return; }
    const { error: updErr } = await supabase.auth.updateUser({ password: nouveau });
    setSaving(false);
    if (updErr) { setError("Erreur lors de la mise à jour."); return; }
    onSuccess();
  };

  return (
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.6)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:2000,padding:16}}>
      <div style={{background:"var(--bg-ffffff)",borderRadius:20,padding:28,width:"min(96vw,420px)",boxShadow:"0 20px 60px rgba(0,0,0,0.3)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20}}>
          <h2 style={{fontSize:16,fontWeight:800,color:"var(--fg-1a1a1a)",margin:0}}>🔒 Changer mon mot de passe</h2>
          <button onClick={onClose} style={{background:"var(--bg-f3f4f6)",border:"none",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:15}}>✕</button>
        </div>

        {[
          {l:"Mot de passe actuel",v:actuel,set:setActuel,show:showActuel,toggleShow:()=>setShowActuel(s=>!s)},
          {l:"Nouveau mot de passe",v:nouveau,set:setNouveau,show:showNew,toggleShow:()=>setShowNew(s=>!s)},
          {l:"Confirmer le nouveau",v:confirmer,set:setConfirmer,show:showNew,toggleShow:()=>setShowNew(s=>!s)},
        ].map((f,i)=>(
          <div key={i} style={{marginBottom:14}}>
            <label style={{fontSize:12,fontWeight:600,color:"var(--fg-555555)",display:"block",marginBottom:5}}>{f.l}</label>
            <div style={{position:"relative"}}>
              <input type={f.show?"text":"password"} value={f.v} onChange={e=>f.set(e.target.value)}
                style={{width:"100%",padding:"10px 40px 10px 14px",border:"1px solid var(--bd-e0e0d8)",borderRadius:10,fontSize:13,outline:"none",boxSizing:"border-box"}}/>
              <button onClick={f.toggleShow} style={{position:"absolute",right:10,top:"50%",transform:"translateY(-50%)",background:"none",border:"none",cursor:"pointer",fontSize:15,color:"var(--fg-6b7280)"}}>{f.show?"🙈":"👁"}</button>
            </div>
          </div>
        ))}

        {error&&<div style={{background:"var(--bg-fee2e2)",color:"var(--fg-dc2626)",padding:"10px 14px",borderRadius:9,fontSize:13,marginBottom:14,fontWeight:600}}>⚠️ {error}</div>}

        <div style={{display:"flex",gap:10}}>
          <button onClick={onClose} style={{flex:1,padding:"12px",background:"var(--bg-f3f4f6)",border:"none",borderRadius:10,fontWeight:600,cursor:"pointer"}}>Annuler</button>
          <button onClick={handleSave} disabled={saving||!actuel||!nouveau||!confirmer} style={{flex:2,padding:"12px",background:saving||!actuel||!nouveau||!confirmer?"var(--bg-e0e0d8)":"var(--bg-1e2330)",color:saving||!actuel||!nouveau||!confirmer?"var(--fg-8a9ab8)":"var(--fg-ffffff)",border:"none",borderRadius:10,fontWeight:700,cursor:"pointer",fontSize:14}}>
            {saving?"⏳ Sauvegarde…":"💾 Changer le mot de passe"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const { profil: user, modules, signOut, refreshModules, authUser, loading: authLoading } = useAuth();
  const [siteId, setSiteId] = useState(() => localStorage.getItem("wms_site") || "clmtp_sable");
  // Ordinateur : barre du haut et accueil Magasin. Petit écran : accueil de l'atelier si le compte a accès aux OR.
  // Tablette, et petit écran sans accès aux OR : tableau de bord.
  const tactile=useMedia(POINTEUR_TACTILE), etroit=useMedia(ECRAN_ETROIT);
  const ordinateur=!tactile&&!etroit;
  const barreHaut=!etroit; // tablette comprise ; son accueil reste le tableau de bord
  const [pageChoisie,setPage]=useState(ACCUEIL);
  const accueilAtelier=etroit&&Boolean(user)&&pageOuvrable("ordres",{role:user.role,siteId,modules});
  const page=pageChoisie===ACCUEIL&&!ordinateur&&!accueilAtelier?"dashboard":pageChoisie;
  const [ouvertureOrdres,setOuvertureOrdres]=useState(null); // ce que l'accueil du téléphone demande d'ouvrir dans les OR
  const ouvrirOrdres=ouverture=>{setOuvertureOrdres(ouverture);setPage("ordres");};
  const [articleACommander,setArticleACommander]=useState(null); // coché d'avance dans « À commander »
  const [sidebar,setSidebar]=useState(!etroit); // sur téléphone, le menu ouvert cacherait l'accueil
  const [openSections,setOpenSections]=useState({magasin:true,atelier:true,"chantiers-section":false,gestion:false});
  const [loading,setLoading]=useState(true);
  const [echecsChargement,setEchecsChargement]=useState([]);
  const [relance,setRelance]=useState(0);
  const [erreurBase,setErreurBase]=useState(null);
  const [showChangePwd,setShowChangePwd]=useState(false);
  const [showParametres,setShowParametres]=useState(false);
  const [prefs,setPrefs]=useState(loadPrefs);
  const changePrefs=p=>{setPrefs(p);savePrefs(p);applyPrefs(p);};
  const [mouvements,setMouvements]=useState([]);
  const [stockOverrides,setStockOverrides]=useState({});
  const [ordres,setOrdres]=useState([]);
  const [equivalences,setEquivalences]=useState({});
  const [prixFournisseurs,setPrixFournisseurs]=useState([]);
  const [historiquePrix,setHistoriquePrix]=useState([]);
  const [catalogue,setCatalogue]=useState([]);
  const [customArticles,setCustomArticles]=useState([]);
  const [retires,setRetires]=useState([]); // articles inactifs : jamais proposés, seulement reconnus
  const [remplace,setRemplace]=useState(false); // clmtp_sable : stock remplacé, la base fait foi (catalogueSite.js)
  const [etatSignal,setEtatSignal]=useState("inconnu"); // réponse de la base sur ce point (signalCatalogue.js)
  const siteAffiche=useRef(siteId); siteAffiche.current=siteId;
  const [autoOpenNewArticle,setAutoOpenNewArticle]=useState(null); // pré-remplir form Stock
  const [locations,setLocations]=useState([]);
  const [prets,setPrets]=useState([]);
  const [parcVehicules,setParcVehicules]=useState([]);
  const [fournisseurs,setFournisseurs]=useState([]);
  const [seuilsOverrides,setSeuilsOverrides]=useState({});
  const [showInstall, setShowInstall] = useState(false);

  useEffect(() => { definirOperateur(user?.id); }, [user]);

  // Non-admin users are locked to their own site regardless of what was picked at login
  useEffect(() => {
    if (user && user.role !== 'admin' && user.site_id) {
      setSiteId(user.site_id);
      localStorage.setItem('wms_site', user.site_id);
    }
  }, [user]);

  // PWA Install prompt
  useEffect(() => {
    const check = () => {
      if (window.__pwaInstallPrompt) setShowInstall(true);
    };
    check();
    const t = setInterval(check, 2000);
    return () => clearInterval(t);
  }, []);

  const handleInstall = async () => {
    if (!window.__pwaInstallPrompt) return;
    window.__pwaInstallPrompt.prompt();
    const { outcome } = await window.__pwaInstallPrompt.userChoice;
    if (outcome === 'accepted') { window.__pwaInstallPrompt = null; setShowInstall(false); }
  };

  const site = SITES[siteId] || SITES.clmtp_sable;
  const { logoUrl } = identiteSite(siteId);
  // CLMTP SABLÉ avant tout remplacement du stock : catalogue statique. Sinon : catalogue de la base.
  // (pour Stock — customArticles ajoutés séparément)
  const PRODUCTS = siteId === "clmtp_sable" && !remplace ? ALL_PRODUCTS : catalogue;
  // Tous les produits du site (pour recherche dans Entrées/Sorties, Scanner, etc.)
  const ALL_SITE_PRODUCTS = siteId === "clmtp_sable"
    ? [...PRODUCTS, ...(customArticles||[])]
    : catalogue;

  const stockCritiqueCount = (() => {
    const getS = p => stockOverrides[p.id] !== undefined ? stockOverrides[p.id] : (p.stock ?? 0)
    return ALL_SITE_PRODUCTS.filter(p => {
      const s=getS(p), sm=seuilsOverrides[p.id]?.seuil_min ?? p.min ?? 0
      if (sm === 0 || s >= sm) return false
      const sme = seuilsOverrides[p.id]?.seuil_min_equivalence ?? 0
      return !(equivalences[p.id]?.length && sme > 0 && s >= sme)
    }).length
  })();

  const handleLogout = () => {
    localStorage.removeItem("wms_site");
    setSiteId("clmtp_sable");
    setMouvements([]); setOrdres([]); setStockOverrides({});
    setLocations([]); setPrets([]); setCustomArticles([]);
    signOut();
  };

  const poserArticles=(lignes,signal)=>{
    const a=articlesDuSite(siteId,lignes,ALL_PRODUCTS,signal.enBase);
    setEtatSignal(signal.etat);
    setCatalogue(a.produits); setCustomArticles(a.perso); setRetires(a.retires); setRemplace(a.remplace);
  };
  // Après un remplacement : relit ce qu'il a changé sans fermer l'écran du résultat. false si une lecture a échoué.
  const relireStock=async()=>{
    reinitialiserChargementsRates();
    oublierSignal(siteId);
    const [signal,lignes,stock,seuils,movs]=await Promise.all([lireSignal(siteId),getCatalogueComplet(siteId),getStockOverridesSite(siteId),getSeuilsOverridesSite(siteId),getMouvementsSite(siteId)]);
    if(listerChargementsRates().length>0||signal.etat!=="confirme") return false;
    if(siteAffiche.current!==siteId) return true; // site changé pendant l'envoi : ses données sont déjà relues à part
    poserArticles(lignes,signal); setStockOverrides(stock); setSeuilsOverrides(seuils); setMouvements(movs);
    return true;
  };

  // Ouvrir automatiquement la section contenant la page active
  useEffect(()=>{
    NAV_SECTIONS.forEach(sec=>{
      if(!sec.standalone&&sec.items.some(item=>item.id===page)){
        setOpenSections(prev=>prev[sec.id]?prev:{...prev,[sec.id]:true});
      }
    });
  },[page]);


  useEffect(()=>{
    if(page!=="a_commander") setArticleACommander(null);
    if(page!=="ordres") setOuvertureOrdres(null);
  },[page]);

  useEffect(()=>{
    const surErreur=e=>setErreurBase(prev=>({message:e.detail.message,nombre:(prev?prev.nombre:0)+1}));
    window.addEventListener(EVENEMENT_ERREUR_BASE,surErreur);
    return ()=>window.removeEventListener(EVENEMENT_ERREUR_BASE,surErreur);
  },[]);

  useEffect(()=>{
    if(!user) return;
    let annule=false;
    async function loadAll(){
      setLoading(true);
      reinitialiserChargementsRates();
      try{
        const [movs,stock,ords,eqs,prix,histPrix,parc,fourns,seuils]=await Promise.all([
          getMouvementsSite(siteId),
          getStockOverridesSite(siteId),
          getOrdresTousSites(),
          getEquivalences(),
          getPrixFournisseurs(),
          getHistoriquePrix(),
          getParcVehicules(),
          getFournisseurs(),
          getSeuilsOverridesSite(siteId),
        ]);
        setMouvements(movs);
        setStockOverrides(stock);
        setOrdres(ords);
        setEquivalences(eqs);
        setPrixFournisseurs(prix);
        setHistoriquePrix(histPrix);
        setParcVehicules(parc);
        setFournisseurs(fourns);
        setSeuilsOverrides(seuils);
        // Lecture en échec : [] ici, et les pages restent bloquées par echecsChargement (l'ancien catalogue ne revient pas).
        const [lignes,signal]=await Promise.all([getCatalogueComplet(siteId),lireSignal(siteId)]);
        poserArticles(lignes||[],signal);
        // Charger locations et prêts si site autorisé
        if(["clmtp_sable","stmf"].includes(siteId)) {
          const [locs, ps] = await Promise.all([getLocations(siteId), getPrets(siteId)]);
          setLocations(locs);
          setPrets(ps);
        }
      }catch(e){
        console.error('loadAll',e);
        if(!annule) setEchecsChargement(['les données (connexion interrompue)']);
        if(!annule) setLoading(false);
        return;
      }
      if(annule) return;
      setEchecsChargement(listerChargementsRates());
      setLoading(false);
    }
    loadAll();
    return ()=>{annule=true;};
  },[user, siteId, relance]);

  if (authLoading) return <Spinner />;
  if (!user) return <Login siteId={siteId} setSiteId={setSiteId} />;

  const droits = { role: user.role, siteId, modules };
  const filterNavItem = n => pageVisible(n, droits);
  const NAV_FILTERED_SECTIONS = NAV_SECTIONS.map(sec=>({...sec,items:sec.items.filter(filterNavItem)})).filter(sec=>sec.items.length>0);
  const NAV = NAV_FILTERED_SECTIONS.flatMap(sec=>sec.items);
  const orEnCours=ordresEnCours(ordres).length;
  const mouvJour=mouvements.filter(m=>new Date(m.created_at||m.date).toDateString()===new Date().toDateString()).length;

  const renderPage=()=>{
    if(loading) return <Spinner/>;
    if(echecsChargement.length>0) return <ChargementEchoue echecs={echecsChargement} onReessayer={()=>setRelance(n=>n+1)}/>;

    // Role guard — blocks direct ?page= URL access for pages not allowed by this role
    const navItem = NAV_ALL.find(n => n.id === page);
    if (navItem && !navItem.roles.includes(user.role)) {
      return (
        <div style={{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",padding:80,gap:16,textAlign:"center"}}>
          <div style={{fontSize:52}}>🚫</div>
          <div style={{fontWeight:800,fontSize:18,color:"var(--fg-1a1a1a)"}}>Accès non autorisé</div>
          <div style={{color:"var(--fg-6b7280)",fontSize:14,maxWidth:320}}>Votre rôle <strong>{user.role}</strong> ne permet pas d'accéder à cette page.</div>
          <button onClick={()=>setPage("dashboard")} style={{marginTop:8,padding:"10px 22px",background:"var(--bg-1e2330)",color:"var(--fg-ffffff)",border:"none",borderRadius:10,fontWeight:700,cursor:"pointer",fontSize:14}}>← Tableau de bord</button>
        </div>
      );
    }

    if(page===ACCUEIL&&!ordinateur) return <AccueilAtelier prenom={user.prenom} ordres={ordres} siteId={siteId} statuts={OR_STATUTS}
      onScanner={pageOuvrable("scanner",droits)?()=>setPage("scanner"):null} onListe={()=>ouvrirOrdres(null)}
      onNouvelOr={()=>ouvrirOrdres({nouveau:true})} onOrdre={ordre=>ouvrirOrdres({ordre})}/>;
    if(page===ACCUEIL) return <AccueilMagasin products={ALL_SITE_PRODUCTS} stockOverrides={stockOverrides} seuilsOverrides={seuilsOverrides} equivalences={equivalences}
      mouvements={mouvements.filter(m=>!m.site_id||m.site_id===siteId)} utilisateur={user.id} siteId={siteId}
      droits={{reception:pageOuvrable("mouvements",droits),commander:pageOuvrable("a_commander",droits),mouvements:pageOuvrable("mouvements",droits)}}
      onReception={()=>setPage("mouvements")} onCommander={id=>{setArticleACommander(id);setPage("a_commander");}}/>;
    if(page==="dashboard") return <Dashboard siteId={siteId} stockOverrides={stockOverrides} mouvements={mouvements} ordres={ordres} products={ALL_SITE_PRODUCTS} user={user} navigateTo={setPage} seuilsOverrides={seuilsOverrides} equivalences={equivalences}/>;
    if(page==="stock")     return <Stock stockOverrides={stockOverrides} setStockOverrides={setStockOverrides} setMouvements={setMouvements} products={PRODUCTS} siteId={siteId} user={user} customArticles={customArticles} setCustomArticles={setCustomArticles} retires={retires} remplace={remplace} onArticleModifie={a=>{const maj=l=>l.map(x=>x.id===a.id?{...x,...a}:x);setCatalogue(maj);setCustomArticles(maj);}} autoOpenNewArticle={autoOpenNewArticle} setAutoOpenNewArticle={setAutoOpenNewArticle}/>;
    if(page==="mouvements") return <EntreesSorties key={siteId} setOrdres={setOrdres} mouvements={mouvements.filter(m=>!m.site_id||m.site_id===siteId)} setMouvements={setMouvements} stockOverrides={stockOverrides} setStockOverrides={setStockOverrides} siteId={siteId} products={ALL_SITE_PRODUCTS} user={user} navigateTo={setPage} setAutoOpenNewArticle={setAutoOpenNewArticle}/>;
    if(page==="chantiers") return <Chantiers user={user} siteId={siteId} mouvements={mouvements}/>;
    if(page==="outillage") return <InventaireOutillage user={user} siteId={siteId}/>;
    if(page==="ordres")    return <OrdresReparation ouverture={ouvertureOrdres} ordres={ordres} setOrdres={setOrdres} mouvements={mouvements} setMouvements={setMouvements} stockOverrides={stockOverrides} setStockOverrides={setStockOverrides} siteId={siteId} products={ALL_SITE_PRODUCTS} retires={retires} user={user} equivalences={equivalences} parc={parcVehicules}/>;
    if(page==="parc")      return <GestionParc parc={parcVehicules} setParc={setParcVehicules} user={user}/>;
    if(page==="prix")      return <GestionPrix prixFournisseurs={prixFournisseurs} setPrixFournisseurs={setPrixFournisseurs} historiquePrix={historiquePrix} setHistoriquePrix={setHistoriquePrix} products={ALL_SITE_PRODUCTS}/>;
    if(page==="vue_eclatee") return <VueEclatee user={user} siteId={siteId}/>;
    if(page==="ref_filtres") return <ReferenceFiltres user={user}/>;
    if(page==="fifo")      return <GestionFIFO products={ALL_SITE_PRODUCTS} siteId={siteId} stockOverrides={stockOverrides}/>;
    if(page==="equivalences") return <Equivalences equivalences={equivalences} setEquivalences={setEquivalences} products={ALL_SITE_PRODUCTS}/>;
    if(page==="utilisateurs") return <><GestionUtilisateurs currentUser={user} siteId={siteId}/>{user.role==="admin"&&<CodesAtelier key={siteId} siteId={siteId}/>}</>;
    if(page==="scanner")   return <ScannerArticles key={siteId} setOrdres={setOrdres} products={ALL_SITE_PRODUCTS} retires={retires} stockOverrides={stockOverrides} setStockOverrides={setStockOverrides} mouvements={mouvements} setMouvements={setMouvements} siteId={siteId}/>;
    if(page==="barcodes")  return <GenerateurCodebarres products={PRODUCTS} stockOverrides={stockOverrides}/>;
    if(page==="location")  return <LocationMateriel locations={locations} setLocations={setLocations} siteId={siteId} products={ALL_SITE_PRODUCTS} parc={parcVehicules}/>;
    if(page==="pret")      return <PretMateriel prets={prets} setPrets={setPrets} siteId={siteId} products={ALL_SITE_PRODUCTS} parc={parcVehicules}/>;
    if(page==="catalogue") return <GestionCatalogue key={siteId} siteId={siteId} catalogue={catalogue} setCatalogue={setCatalogue} stockOverrides={stockOverrides} user={user} remplace={remplace} etatSignal={etatSignal} onReessayer={()=>setRelance(n=>n+1)} onRemplace={relireStock}/>;
    if(page==="admin")        return <AdminDashboard user={user} navigateTo={setPage}/>;
    if(page==="statistiques") return <Statistiques user={user} navigateTo={setPage}/>;
    if(page==="fournisseurs")  return <GestionFournisseurs onRefresh={()=>getFournisseurs().then(setFournisseurs)}/>;
    if(page==="bons_commande") return <BonsCommande siteId={siteId} user={user} products={ALL_SITE_PRODUCTS} fournisseurs={fournisseurs}/>;
    if(page==="seuils")        return <SeuilsStock products={ALL_SITE_PRODUCTS} stockOverrides={stockOverrides} equivalences={equivalences} seuilsOverrides={seuilsOverrides} setSeuilsOverrides={setSeuilsOverrides} siteId={siteId}/>;
    if(page==="stock_critique") return <StockCritique products={ALL_SITE_PRODUCTS} stockOverrides={stockOverrides} equivalences={equivalences} seuilsOverrides={seuilsOverrides} fournisseurs={fournisseurs} siteId={siteId} user={user} navigateTo={setPage}/>;
    if(page==="a_commander")    return <StockCritique products={ALL_SITE_PRODUCTS} stockOverrides={stockOverrides} equivalences={equivalences} seuilsOverrides={seuilsOverrides} fournisseurs={fournisseurs} siteId={siteId} user={user} navigateTo={setPage} articleChoisi={articleACommander} pageTitle="Articles à commander" pageSubtitle={`Stock critique · ${{"clmtp_sable":"CLMTP Sablé","claisse_rail":"Claisse Rail","stmf":"STMF"}[siteId]||siteId}`}/>;
  };

  return (
    <>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700;800;900&display=swap');
        *{box-sizing:border-box;margin:0;padding:0;}
        body{font-family:'DM Sans',sans-serif;background:#f5f5f0;}
        @keyframes spin{to{transform:rotate(360deg)}}
        @keyframes scanline{0%,100%{top:10%}50%{top:90%}}
        @keyframes slideIn{from{transform:translateX(-100%)}to{transform:translateX(0)}}
        @keyframes pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.2)}}
        ::-webkit-scrollbar{width:4px;}::-webkit-scrollbar-thumb{background:#cbd5e1;border-radius:99px;}

        /* MOBILE RESPONSIVE */
        @media(max-width:768px){
          .desktop-sidebar{display:none!important;}
          .mobile-header{display:flex!important;}
          .mobile-bottom-nav{display:flex!important;}
          .main-content{padding:12px!important;padding-bottom:80px!important;}
          .sidebar-overlay{display:block!important;}
        }
        @media(min-width:769px){
          .mobile-header{display:none!important;}
          .mobile-bottom-nav{display:none!important;}
          .sidebar-overlay{display:none!important;}
        }
        .mobile-header{display:none;}
        .mobile-bottom-nav{display:none;}
        .sidebar-overlay{display:none;}

        /* Touch targets */
        button{-webkit-tap-highlight-color:transparent;}
        input,select,textarea{font-size:16px!important;}
        @media(max-width:768px){
          input,select,textarea{font-size:16px!important;}
        }
      `}</style>

      {/* MOBILE HEADER */}
      <div className="mobile-header" style={{position:"fixed",top:0,left:0,right:0,zIndex:200,background:"var(--bg-ffffff)",borderBottom:"1px solid var(--bd-e0e0d8)",padding:"12px 16px",alignItems:"center",justifyContent:"space-between",height:56}}>
        <button onClick={()=>setSidebar(s=>!s)} style={{background:"none",border:"none",color:"var(--fg-1a1a1a)",cursor:"pointer",fontSize:22,padding:"4px",display:"flex",alignItems:"center"}}>☰</button>
        <button type="button" className="tel-societe" onClick={()=>setPage(ACCUEIL)} aria-label={`${site.label}, aller à l'accueil`}>
          {logoUrl&&<img src={logoUrl} alt="" width="40" height="40"/>}
          {site.label}
        </button>
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          {showInstall&&<button onClick={handleInstall} style={{background:"var(--bg-3b82f6)",border:"none",borderRadius:7,color:"var(--fg-ffffff)",padding:"5px 10px",fontSize:11,fontWeight:700,cursor:"pointer"}}>⬇️ Installer</button>}
          <div style={{width:28,height:28,background:`linear-gradient(135deg,${ROLES[user.role]?.color||"var(--bg-f59e0b)"},${ROLES[user.role]?.color||"var(--bg-d97706)"})`,borderRadius:7,display:"flex",alignItems:"center",justifyContent:"center",fontWeight:800,color:"var(--fg-ffffff)",fontSize:12}}>
            {user.prenom?.[0]}{user.nom?.[0]}
          </div>
        </div>
      </div>

      {/* SIDEBAR OVERLAY (mobile) */}
      {sidebar && (
        <div className="sidebar-overlay" onClick={()=>setSidebar(false)} style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:300}}/>
      )}

      <div className={barreHaut?"app-ordinateur":undefined} style={{display:"flex",height:"100vh",overflow:"hidden"}}>
        {/* MENU LATERAL : tablette en paysage */}
        {!barreHaut&&<div className="desktop-sidebar" style={{width:sidebar?230:60,flexShrink:0,background:"var(--bg-1e2330)",display:"flex",flexDirection:"column",transition:"width 0.25s ease",overflow:"hidden"}}>
          <div style={{padding:sidebar?"14px 18px":"10px",borderBottom:"1px solid rgba(255,255,255,.08)",display:"flex",alignItems:"center",justifyContent:sidebar?"flex-start":"center",gap:10}}>
            {SITE_LOGOS[siteId]
              ? <img src={SITE_LOGOS[siteId]} alt={SITE_LABELS[siteId]||"CLMTP"} style={{height:40,maxWidth:sidebar?120:40,objectFit:"contain",flexShrink:0,transition:"max-width 0.25s ease"}}/>
              : <div style={{color:"var(--fg-ffffff)",fontWeight:900,fontSize:13,flexShrink:0}}>{SITE_LABELS[siteId]||"CLMTP"}</div>
            }
            {sidebar&&SITE_LOGOS[siteId]&&<div style={{color:"var(--fg-ffffff)",fontWeight:700,fontSize:13,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{SITE_LABELS[siteId]||"CLMTP"}</div>}
          </div>
          <nav style={{flex:1,padding:"8px 8px",display:"flex",flexDirection:"column",gap:1,overflowY:"auto"}}>
            {NAV_FILTERED_SECTIONS.map(section=>{
              if(section.standalone){
                return section.items.map(item=>{
                  const active=page===item.id;
                  const badge=item.id==="ordres"&&orEnCours>0?orEnCours:item.id==="mouvements"&&mouvJour>0?mouvJour:0;
                  return(
                    <button key={item.id} onClick={()=>setPage(item.id)} title={!sidebar?item.label:""}
                      style={{display:"flex",alignItems:"center",gap:10,padding:sidebar?"10px 12px":"10px",borderRadius:9,border:"none",cursor:"pointer",background:active?"var(--bg-2d3d5c)":"transparent",color:active?"var(--fg-90b4f0)":"var(--fg-8a9ab8)",fontWeight:active?700:500,fontSize:13,textAlign:"left",width:"100%",borderLeft:active?"3px solid var(--bd-90b4f0)":"3px solid transparent"}}>
                      <span style={{fontSize:17,flexShrink:0}}>{item.icon}</span>
                      {sidebar&&item.label}
                      {sidebar&&badge>0&&<span style={{marginLeft:"auto",background:"var(--bg-f59e0b)",color:"var(--fg-ffffff)",borderRadius:99,padding:"1px 7px",fontSize:10,fontWeight:700}}>{badge}</span>}
                    </button>
                  );
                });
              }
              const isOpen=openSections[section.id]||section.items.some(i=>i.id===page);
              return(
                <div key={section.id} style={{marginTop:4}}>
                  <button onClick={()=>sidebar&&setOpenSections(prev=>({...prev,[section.id]:!isOpen}))}
                    title={!sidebar?section.label:""}
                    style={{display:"flex",alignItems:"center",gap:10,padding:sidebar?"7px 12px":"7px 10px",borderRadius:8,border:"none",cursor:"pointer",background:"transparent",color:"var(--fg-6a7a9a)",fontWeight:700,fontSize:10,textAlign:"left",width:"100%",letterSpacing:0.8,textTransform:"uppercase",userSelect:"none"}}>
                    <span style={{fontSize:14,flexShrink:0,opacity:.8}}>{section.icon}</span>
                    {sidebar&&<><span style={{flex:1}}>{section.label}</span><span style={{fontSize:9,opacity:.6,transition:"transform 0.2s",display:"inline-block",transform:isOpen?"rotate(90deg)":"rotate(0deg)"}}>▶</span></>}
                  </button>
                  <div style={{overflow:"hidden",maxHeight:isOpen?"1000px":"0",transition:"max-height 0.28s ease"}}>
                    {section.items.map(item=>{
                      const active=page===item.id;
                      const badge=item.id==="ordres"&&orEnCours>0?orEnCours:item.id==="mouvements"&&mouvJour>0?mouvJour:(item.id==="stock"||item.id==="a_commander"||item.id==="stock_critique")&&stockCritiqueCount>0?stockCritiqueCount:0;
                      const badgeBg=item.id==="ordres"?"#7c3aed":(item.id==="stock"||item.id==="a_commander"||item.id==="stock_critique")?"#dc2626":"#f59e0b";
                      return(
                        <button key={item.id} onClick={()=>setPage(item.id)} title={!sidebar?item.label:""}
                          style={{display:"flex",alignItems:"center",gap:10,padding:sidebar?"8px 12px 8px 22px":"8px 10px",borderRadius:9,border:"none",cursor:"pointer",background:active?"var(--bg-2d3d5c)":"transparent",color:active?"var(--fg-90b4f0)":"var(--fg-8a9ab8)",fontWeight:active?700:500,fontSize:12,textAlign:"left",width:"100%",borderLeft:active?"3px solid var(--bd-90b4f0)":"3px solid transparent"}}>
                          <span style={{fontSize:15,flexShrink:0}}>{item.icon}</span>
                          {sidebar&&<span style={{flex:1}}>{item.label}</span>}
                          {sidebar&&badge>0&&<span style={{background:badgeBg,color:"var(--fg-ffffff)",borderRadius:99,padding:"1px 7px",fontSize:10,fontWeight:700,animation:(item.id==="stock"||item.id==="a_commander")?"pulse 1.5s infinite":undefined}}>{badge}</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </nav>
          <div style={{borderTop:"1px solid rgba(255,255,255,.08)",padding:"10px 8px"}}>
            <button onClick={()=>setSidebar(s=>!s)} style={{width:"100%",padding:"9px",background:"rgba(255,255,255,.05)",border:"none",borderRadius:9,color:"var(--fg-8a9ab8)",cursor:"pointer",fontSize:13,display:"flex",alignItems:"center",justifyContent:sidebar?"flex-end":"center",gap:6}}>
              {sidebar&&<span style={{fontSize:11}}>Réduire</span>}<span>{sidebar?"◀":"▶"}</span>
            </button>
            {sidebar&&(
              <div style={{marginTop:8,padding:"10px 12px",background:"rgba(255,255,255,.05)",borderRadius:9}}>
                <div style={{display:"flex",alignItems:"center",gap:9,marginBottom:8}}>
                  <div style={{width:32,height:32,background:`linear-gradient(135deg,${ROLES[user.role]?.color||"var(--bg-f59e0b)"},${ROLES[user.role]?.color||"var(--bg-d97706)"})`,borderRadius:8,display:"flex",alignItems:"center",justifyContent:"center",fontWeight:800,color:"var(--fg-ffffff)",fontSize:13,flexShrink:0}}>
                    {user.prenom?.[0]}{user.nom?.[0]}
                  </div>
                  <div style={{overflow:"hidden"}}>
                    <div style={{color:"var(--fg-d0def5)",fontSize:12,fontWeight:700,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{user.prenom} {user.nom}</div>
                    <div style={{fontSize:10,marginTop:1}}>
                      <span style={{background:ROLES[user.role]?.bg,color:ROLES[user.role]?.color,padding:"1px 6px",borderRadius:99,fontWeight:700}}>{ROLES[user.role]?.icon} {ROLES[user.role]?.label}</span>
                    </div>
                  </div>
                </div>
                {user.role === 'admin' && (
                  <div style={{marginBottom:8}}>
                    <div style={{fontSize:10,color:"var(--fg-6a7a9a)",fontWeight:700,letterSpacing:0.8,textTransform:"uppercase",marginBottom:4}}>Site actif</div>
                    <div style={{display:"flex",flexDirection:"column",gap:2}}>
                      {Object.entries(SITES).map(([id,s])=>(
                        <button key={id} onClick={()=>{setSiteId(id);localStorage.setItem('wms_site',id);}}
                          style={{padding:"5px 8px",borderRadius:7,border:`1px solid ${siteId===id?s.color:"transparent"}`,background:siteId===id?`${s.color}22`:"transparent",color:siteId===id?s.color:"var(--fg-8a9ab8)",cursor:"pointer",fontSize:11,fontWeight:siteId===id?700:500,textAlign:"left",display:"flex",alignItems:"center",gap:6,fontFamily:"'DM Sans',sans-serif"}}>
                          <span style={{fontSize:13}}>{s.icon}</span>
                          <span style={{flex:1}}>{s.label}</span>
                          {siteId===id&&<span style={{fontSize:9}}>✓</span>}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <button onClick={()=>setShowParametres(true)} style={{width:"100%",padding:"7px",background:"rgba(255,255,255,0.05)",border:"1px solid rgba(255,255,255,0.1)",borderRadius:8,color:"var(--fg-8a9ab8)",cursor:"pointer",fontSize:12,fontWeight:600,marginBottom:6}}>
                  🎛️ Paramètres d'affichage
                </button>
                <button onClick={()=>setShowChangePwd(true)} style={{width:"100%",padding:"7px",background:"rgba(255,255,255,0.05)",border:"1px solid rgba(255,255,255,0.1)",borderRadius:8,color:"var(--fg-8a9ab8)",cursor:"pointer",fontSize:12,fontWeight:600,fontFamily:"'DM Sans',sans-serif",marginBottom:6}}>
                  🔒 Changer mot de passe
                </button>
                <button onClick={handleLogout} style={{width:"100%",padding:"7px",background:"rgba(239,68,68,0.15)",border:"1px solid rgba(239,68,68,0.3)",borderRadius:8,color:"var(--fg-fca5a5)",cursor:"pointer",fontSize:12,fontWeight:600,fontFamily:"'DM Sans',sans-serif"}}>
                  🚪 Déconnexion
                </button>
              </div>
            )}
          </div>
        </div>}

        {/* MOBILE DRAWER */}
        {sidebar && (
          <div className="sidebar-overlay" style={{position:"fixed",top:0,left:0,bottom:0,width:280,background:"var(--bg-1e2330)",zIndex:400,display:"flex",flexDirection:"column",animation:"slideIn 0.25s ease",overflowY:"auto"}}>
            <div style={{padding:"16px 18px",borderBottom:"1px solid rgba(255,255,255,.08)",display:"flex",alignItems:"center",justifyContent:"space-between"}}>
              <div style={{display:"flex",alignItems:"center",gap:10}}>
                {SITE_LOGOS[siteId]
                  ? <><img src={SITE_LOGOS[siteId]} alt={SITE_LABELS[siteId]||"CLMTP"} style={{height:40,maxWidth:120,objectFit:"contain"}}/>
                      <div style={{color:"var(--fg-ffffff)",fontWeight:700,fontSize:13}}>{SITE_LABELS[siteId]||"CLMTP"}</div></>
                  : <div style={{color:"var(--fg-ffffff)",fontWeight:900,fontSize:14}}>{SITE_LABELS[siteId]||"CLMTP"}</div>
                }
              </div>
              <button onClick={()=>setSidebar(false)} style={{background:"rgba(255,255,255,.1)",border:"none",borderRadius:8,color:"var(--fg-ffffff)",cursor:"pointer",fontSize:18,padding:"4px 10px"}}>✕</button>
            </div>
            <nav style={{flex:1,padding:"10px 10px",display:"flex",flexDirection:"column",gap:1}}>
              {NAV_FILTERED_SECTIONS.map(section=>{
                // Sans accueil de l'atelier, « Accueil » (barre du bas) ouvre déjà le tableau de bord.
                if(section.standalone){
                  return section.items.filter(i=>i.id!=="dashboard"||accueilAtelier).map(item=>{
                    const active=page===item.id;
                    const badge=item.id==="ordres"&&orEnCours>0?orEnCours:item.id==="mouvements"&&mouvJour>0?mouvJour:0;
                    return(
                      <button key={item.id} onClick={()=>{setPage(item.id);setSidebar(false);}}
                        style={{display:"flex",alignItems:"center",gap:12,padding:"12px 16px",borderRadius:12,border:"none",cursor:"pointer",background:active?"var(--bg-2d3d5c)":"transparent",color:active?"var(--fg-90b4f0)":"var(--fg-8a9ab8)",fontWeight:active?700:500,fontSize:15,textAlign:"left",width:"100%"}}>
                        <span style={{fontSize:20}}>{item.icon}</span>
                        <span style={{flex:1}}>{item.label}</span>
                        {badge>0&&<span style={{background:"var(--bg-f59e0b)",color:"var(--fg-ffffff)",borderRadius:99,padding:"2px 8px",fontSize:11,fontWeight:700}}>{badge}</span>}
                      </button>
                    );
                  });
                }
                const isOpen=openSections[section.id]||section.items.some(i=>i.id===page);
                return(
                  <div key={section.id} style={{marginTop:6}}>
                    <button onClick={()=>setOpenSections(prev=>({...prev,[section.id]:!isOpen}))}
                      style={{display:"flex",alignItems:"center",gap:10,padding:"8px 16px",borderRadius:10,border:"none",cursor:"pointer",background:"transparent",color:"var(--fg-6a7a9a)",fontWeight:700,fontSize:10,textAlign:"left",width:"100%",letterSpacing:0.8,textTransform:"uppercase",userSelect:"none"}}>
                      <span style={{fontSize:15}}>{section.icon}</span>
                      <span style={{flex:1}}>{section.label}</span>
                      <span style={{fontSize:10,opacity:.6,transition:"transform 0.2s",display:"inline-block",transform:isOpen?"rotate(90deg)":"rotate(0deg)"}}>▶</span>
                    </button>
                    <div style={{overflow:"hidden",maxHeight:isOpen?"1000px":"0",transition:"max-height 0.28s ease"}}>
                      {section.items.map(item=>{
                        const active=page===item.id;
                        const badge=item.id==="ordres"&&orEnCours>0?orEnCours:item.id==="mouvements"&&mouvJour>0?mouvJour:0;
                        return(
                          <button key={item.id} onClick={()=>{setPage(item.id);setSidebar(false);}}
                            style={{display:"flex",alignItems:"center",gap:12,padding:"11px 16px 11px 28px",borderRadius:12,border:"none",cursor:"pointer",background:active?"var(--bg-2d3d5c)":"transparent",color:active?"var(--fg-90b4f0)":"var(--fg-8a9ab8)",fontWeight:active?700:500,fontSize:14,textAlign:"left",width:"100%"}}>
                            <span style={{fontSize:18}}>{item.icon}</span>
                            <span style={{flex:1}}>{item.label}</span>
                            {badge>0&&<span style={{background:item.id==="ordres"?"var(--bg-7c3aed)":"var(--bg-f59e0b)",color:"var(--fg-ffffff)",borderRadius:99,padding:"2px 8px",fontSize:11,fontWeight:700}}>{badge}</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </nav>
            <div style={{padding:"12px 10px",borderTop:"1px solid rgba(255,255,255,.08)"}}>
              <div style={{display:"flex",alignItems:"center",gap:10,padding:"12px",background:"rgba(255,255,255,.05)",borderRadius:12,marginBottom:8}}>
                <div style={{width:38,height:38,background:`linear-gradient(135deg,${ROLES[user.role]?.color||"var(--bg-f59e0b)"},${ROLES[user.role]?.color||"var(--bg-d97706)"})`,borderRadius:10,display:"flex",alignItems:"center",justifyContent:"center",fontWeight:800,color:"var(--fg-ffffff)",fontSize:14,flexShrink:0}}>
                  {user.prenom?.[0]}{user.nom?.[0]}
                </div>
                <div>
                  <div style={{color:"var(--fg-d0def5)",fontSize:13,fontWeight:700}}>{user.prenom} {user.nom}</div>
                  <span style={{background:ROLES[user.role]?.bg,color:ROLES[user.role]?.color,padding:"2px 8px",borderRadius:99,fontWeight:700,fontSize:11}}>{ROLES[user.role]?.icon} {ROLES[user.role]?.label}</span>
                </div>
              </div>
              <button onClick={()=>{setSidebar(false);setShowParametres(true);}} style={{width:"100%",padding:"12px",background:"rgba(255,255,255,0.05)",border:"1px solid rgba(255,255,255,0.1)",borderRadius:10,color:"var(--fg-d0def5)",cursor:"pointer",fontSize:14,fontWeight:600,marginBottom:8}}>
                🎛️ Paramètres d'affichage
              </button>
              <button onClick={handleLogout} style={{width:"100%",padding:"12px",background:"rgba(239,68,68,0.15)",border:"1px solid rgba(239,68,68,0.3)",borderRadius:10,color:"var(--fg-fca5a5)",cursor:"pointer",fontSize:14,fontWeight:600,fontFamily:"'DM Sans',sans-serif"}}>
                🚪 Déconnexion
              </button>
            </div>
          </div>
        )}

        {/* MAIN CONTENT */}
        <div style={{flex:1,display:"flex",flexDirection:"column",overflow:"hidden"}}>
          {barreHaut&&<BarreHaut groupes={groupesDePages(droits)} page={page} onPage={setPage} siteId={siteId}
            pastilles={{ordres:{nombre:orEnCours},mouvements:{nombre:mouvJour},stock:{nombre:stockCritiqueCount,alerte:true},a_commander:{nombre:stockCritiqueCount,alerte:true},stock_critique:{nombre:stockCritiqueCount,alerte:true}}}
            sites={user.role==="admin"?Object.entries(SITES).map(([id,s])=>({id,label:s.label})):[]} onSite={id=>{setSiteId(id);localStorage.setItem("wms_site",id);}}
            utilisateur={user} role={ROLES[user.role]?.label||user.role} onParametres={()=>setShowParametres(true)} onMotDePasse={()=>setShowChangePwd(true)} onDeconnexion={handleLogout}/>}
          <div className={(page===ACCUEIL&&!ordinateur)||(etroit&&(page==="ordres"||page==="scanner"))?"main-content tel-fond":"main-content"} style={{flex:1,overflowY:"auto",padding:page===ACCUEIL?0:"24px",marginTop:0}} id="main-scroll">
            {/* Spacer pour mobile header */}
            <div className="mobile-header" style={{height:56,display:"block"}}/>
            {!loading&&etatSignal==="inconnu"&&echecsChargement.length===0&&<div className="avis-appareil" role="alert" style={{marginBottom:16}}>
              <p>La base n'a pas répondu : cette liste d'articles est peut-être l'ancienne. Vérifiez un stock avant de vous y fier.</p>
              <button type="button" className="mag-second" onClick={()=>setRelance(n=>n+1)}>Réessayer</button>
            </div>}
            {renderPage()}
          </div>
        </div>
      </div>

      {/* BOTTOM NAV (mobile uniquement) */}
      <BarreBas pages={pagesBarreBas(NAV)} page={page==="dashboard"&&!accueilAtelier?ACCUEIL:page} onPage={setPage} pastilles={{ordres:orEnCours,mouvements:mouvJour}} menuOuvert={sidebar} onPlus={()=>setSidebar(s=>!s)}/>

      {/* Modal Changer mot de passe */}
      {erreurBase&&<BandeauErreurBase erreur={erreurBase} onFermer={()=>setErreurBase(null)}/>}
      {showParametres&&<Parametres prefs={prefs} onChange={changePrefs} onClose={()=>setShowParametres(false)}/>}
      {showChangePwd&&<ChangerMotDePasse onClose={()=>setShowChangePwd(false)} onSuccess={()=>{
        setShowChangePwd(false);
        alert("✅ Mot de passe modifié avec succès !");
      }}/>}
    </>
  );
}
