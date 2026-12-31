// ── NAVIGATION ──────────────────────────────────────────────────────────────
// Pages, menus et droits d'affichage. Masquer un écran n'est pas une sécurité : les droits réels sont en base.

// Droit d'ouvrir une page, contrôlé au moment de l'afficher.
export const NAV_ALL = [
  { id:"dashboard",    label:"Tableau de bord",      icon:"🏠", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur","lecteur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"stock",        label:"Stocks",               icon:"📦", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur","lecteur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"scanner",      label:"Scanner articles",     icon:"📷", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur","lecteur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"barcodes",     label:"Codes-barres",         icon:"🔲", roles:["admin","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"mouvements",   label:"Entrées / Sorties",    icon:"📥", roles:["admin","responsable_atelier","responsable_materiel","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"ordres",       label:"Ordres de réparation", icon:"🔧", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"chantiers",   label:"Chantiers",             icon:"🏗️", roles:["admin","technicien","magasinier","preparateur","magasinier_preparateur","lecteur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"location",     label:"Location matériel",    icon:"🔑", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur"], sites:["clmtp_sable","stmf"] },
  { id:"pret",         label:"Prêt matériels",       icon:"🤝", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur"], sites:["clmtp_sable","stmf"] },
  // Écran masqué pour tous : roles vide = accès direct refusé. Les lots restent calculés par la base.
  { id:"fifo",         label:"Lots FIFO",            icon:"🏷️", roles:[], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"prix",         label:"Gestion des prix",     icon:"💶", roles:["admin"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"equivalences", label:"Équivalences",         icon:"↔️", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"vue_eclatee",  label:"Vue éclatée",           icon:"🔍", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur","lecteur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"ref_filtres",  label:"Références filtres",    icon:"🔩", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur","lecteur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"catalogue",    label:"Catalogue articles",   icon:"📋", roles:["admin"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"parc",          label:"Parc engins",           icon:"🚜", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"utilisateurs",  label:"Utilisateurs",          icon:"👥", roles:["admin"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"taux", label:"Taux horaires", icon:"💶", roles:["admin","responsable_atelier","responsable_materiel"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"seuils",        label:"Seuils critiques",      icon:"⚠️", roles:["admin","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"stock_critique",label:"Stock critique",        icon:"🚨", roles:["admin","responsable_atelier","responsable_materiel","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"a_commander",  label:"À commander",            icon:"🚨", roles:["admin","responsable_atelier","responsable_materiel","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"admin",         label:"Administration",        icon:"🛡️", roles:["admin"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"statistiques",  label:"Statistiques",          icon:"📊", roles:["admin"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"fournisseurs",  label:"Fournisseurs",          icon:"🏭", roles:["admin","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
  { id:"bons_commande", label:"Demandes de devis",     icon:"📄", roles:["admin","responsable_atelier","responsable_materiel","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
];

// Menu latéral et tiroir (téléphone, tablette).
export const NAV_SECTIONS = [
  {
    id:"top", standalone:true,
    items:[
      { id:"dashboard",    label:"Tableau de bord", icon:"🏠", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur","lecteur"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"admin",        label:"Administration",  icon:"🛡️", roles:["admin"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"statistiques", label:"Statistiques",    icon:"📊", roles:["admin"], sites:["clmtp_sable","claisse_rail","stmf"] },
    ]
  },
  {
    id:"magasin", label:"Magasin", icon:"📦", defaultOpen:true,
    items:[
      { id:"stock",         label:"Stocks",               icon:"📦", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur","lecteur"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"stock_critique",label:"Stock critique",       icon:"🚨", roles:["admin","responsable_atelier","responsable_materiel","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"mouvements",   label:"Entrées / Sorties",    icon:"📥", roles:["admin","responsable_atelier","responsable_materiel","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"prix",         label:"Gestion des prix",     icon:"💶", roles:["admin"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"barcodes",     label:"Codes-barres",         icon:"🔲", roles:["admin","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
    ]
  },
  {
    id:"atelier", label:"Atelier", icon:"🏭", defaultOpen:true,
    items:[
      { id:"scanner",      label:"Scanner articles",     icon:"📷", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur","lecteur"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"ordres",       label:"Ordres de réparation", icon:"🔧", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"equivalences", label:"Équivalences",         icon:"↔️", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"vue_eclatee",  label:"Vue éclatée",          icon:"🔍", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur","lecteur"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"ref_filtres",  label:"Références filtres",   icon:"🔩", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur","lecteur"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"catalogue",    label:"Catalogue articles",   icon:"📋", roles:["admin"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"outillage",    label:"Inventaire outillage", icon:"🔨", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur","lecteur"], sites:["clmtp_sable","claisse_rail","stmf"] },
    ]
  },
  {
    id:"chantiers-section", label:"Chantiers", icon:"🏗️", defaultOpen:false,
    items:[
      { id:"chantiers",  label:"Chantiers",          icon:"🏗️", roles:["admin","technicien","magasinier","preparateur","magasinier_preparateur","lecteur"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"location",   label:"Location matériel",  icon:"🔑", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur"], sites:["clmtp_sable","stmf"] },
      { id:"pret",       label:"Prêt matériels",     icon:"🤝", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","preparateur","magasinier_preparateur"], sites:["clmtp_sable","stmf"] },
    ]
  },
  {
    id:"parc-section", label:"Parc & Engins", icon:"🚛", defaultOpen:false,
    items:[
      { id:"parc", label:"Parc véhicules & engins", icon:"🚛", roles:["admin","responsable_atelier","responsable_materiel","technicien","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
    ]
  },
  {
    id:"gestion", label:"Gestion", icon:"👥", defaultOpen:false,
    items:[
      { id:"utilisateurs", label:"Utilisateurs",     icon:"👥", roles:["admin"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"taux", label:"Taux horaires", icon:"💶", roles:["admin","responsable_atelier","responsable_materiel"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"seuils",       label:"Seuils critiques", icon:"⚠️", roles:["admin","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
    ]
  },
  {
    id:"achats", label:"Achats", icon:"🛒", defaultOpen:false,
    items:[
      { id:"fournisseurs",  label:"Fournisseurs",      icon:"🏭", roles:["admin","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"a_commander",   label:"À commander",       icon:"🚨", roles:["admin","responsable_atelier","responsable_materiel","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
      { id:"bons_commande", label:"Demandes de devis", icon:"📄", roles:["admin","responsable_atelier","responsable_materiel","magasinier","magasinier_preparateur"], sites:["clmtp_sable","claisse_rail","stmf"] },
    ]
  },
];

/** Responsable d'atelier, responsable matériel et des ateliers : mêmes droits, sur les 3 sites. */
export const estResponsable = role => role === "responsable_atelier" || role === "responsable_materiel";
const PAGES_RESPONSABLE = ["dashboard","stock","stock_critique","a_commander","scanner","mouvements","ordres","location","pret","equivalences","vue_eclatee","ref_filtres","outillage","parc","bons_commande","taux"];

// Pages ajoutées aux modules choisis pour un compte.
export const DEFAULT_PERMISSIONS = {
  admin:                  null,
  technicien:             ["dashboard","stock","scanner","ordres","equivalences","vue_eclatee","ref_filtres","parc"],
  magasinier:             ["dashboard","stock","stock_critique","a_commander","scanner","mouvements","ordres","equivalences","vue_eclatee","ref_filtres","fournisseurs","bons_commande","seuils"],
  preparateur:            ["dashboard","stock","scanner","ordres","location","pret","equivalences","vue_eclatee","ref_filtres"],
  magasinier_preparateur: ["dashboard","stock","stock_critique","a_commander","scanner","mouvements","ordres","location","pret","equivalences","vue_eclatee","ref_filtres","fournisseurs","bons_commande","seuils"],
  responsable_atelier:    PAGES_RESPONSABLE,
  responsable_materiel:   PAGES_RESPONSABLE,
  lecteur:                ["dashboard","stock","scanner","vue_eclatee","ref_filtres"],
};

/** Comptes qui choisissent leur site ; les autres restent sur le leur. Même règle que la base (agit_tous_sites). */
export const choisitSonSite = role => role === "admin" || estResponsable(role);

/** Valeur du stock et coût des sorties : cachés aux responsables. */
export const voitLesCouts = role => !estResponsable(role);

/** Le technicien consulte le parc sans rien y modifier. Les catégories sont gérées par l'administrateur. */
export const droitsParc = role => ({ modifier: ["admin", "responsable_atelier", "responsable_materiel", "magasinier", "magasinier_preparateur"].includes(role), categories: role === "admin" });

/** Le rôle peut-il ouvrir cette page ? Une case cochée n'y suffit pas : App.jsx refuse l'affichage aux autres rôles. */
export const pagePossible = (id, role) => NAV_ALL.find(n => n.id === id)?.roles.includes(role) ?? true;

/** Page montrée dans les menus ? modules : pages choisies pour le compte (null = celles du rôle). */
export function pageVisible(item, { role, siteId, modules }) {
  if (!item.sites.includes(siteId)) return false;
  if (Array.isArray(modules) && modules.length > 0) {
    if (role === "admin") return item.roles.includes("admin");
    return pagePossible(item.id, role) && (modules.includes(item.id) || (DEFAULT_PERMISSIONS[role] || []).includes(item.id));
  }
  return item.roles.includes(role);
}

// ── BARRE DU BAS (téléphone) ─────────────────────────────────────────────────
const PAGES_BARRE_BAS = 5;

/** « Accueil », puis les premières pages du menu. Les autres, dont le tableau de bord, sont derrière « Plus ». */
export function pagesBarreBas(pages) {
  const mouvements = pages.find(p => p.id === "mouvements");
  // Administrateur : entrées et sorties sous la main, à la place des statistiques.
  const suite = mouvements && pages.some(p => p.id === "admin")
    ? [{ ...mouvements, court: "Entrées\nSorties" }, ...pages.filter(p => !["dashboard", "statistiques", "mouvements"].includes(p.id))]
    : pages.filter(p => p.id !== "dashboard");
  return [{ id: ACCUEIL, label: "Accueil" }, ...suite].slice(0, PAGES_BARRE_BAS);
}

const LIBELLES_COURTS = {
  admin:"Admin", statistiques:"Stats", stock_critique:"Critique", barcodes:"Codes",
  mouvements:"Sorties", scanner:"Scanner", ordres:"OR", equivalences:"Équiv.", vue_eclatee:"Vues", ref_filtres:"Filtres",
};

/** Libellé qui tient dans une case de la barre du bas. */
export const libelleCourt = ({ id, label, court }) => court ?? LIBELLES_COURTS[id] ?? label.split(" ")[0];

// ── BARRE DU HAUT (ordinateur) ───────────────────────────────────────────────
// Mêmes pages et mêmes droits que NAV_SECTIONS, rangés en cinq groupes. direct : cliquer sur le groupe ouvre sa page. "accueil" : accueil du magasin sur ordinateur, de
// l'atelier sur téléphone.
export const ACCUEIL = "accueil";

const GROUPES = [
  { id:"magasin",  label:"Magasin",  pages:["stock","mouvements","a_commander","stock_critique","bons_commande","fournisseurs","barcodes","dashboard"] },
  { id:"atelier",  label:"Atelier",  pages:["ordres","scanner","chantiers","equivalences","vue_eclatee","ref_filtres"] },
  { id:"materiel", label:"Matériel", pages:["parc","outillage","location","pret"] },
  { id:"gestion",  label:"Gestion",  pages:["statistiques","prix","catalogue","seuils","taux","utilisateurs"] },
  { id:"administration", label:"Administration", direct:true, pages:["admin"] },
];

/** Groupes à montrer, sans groupe vide : [{ id, label, pages: [{ id, label }] }]. */
export function groupesDePages(droits) {
  const visibles = new Map(NAV_SECTIONS.flatMap(s => s.items).filter(i => pageVisible(i, droits)).map(i => [i.id, i.label]));
  return GROUPES.map(({ id, label, pages, direct }) => {
    const siennes = pages.filter(p => visibles.has(p)).map(p => ({ id: p, label: visibles.get(p) }));
    return { id, label, ...(direct && { direct }), pages: id === "magasin" ? [{ id: ACCUEIL, label: "Accueil" }, ...siennes] : siennes };
  }).filter(g => g.pages.length > 0);
}

/** La page s'ouvre-t-elle vraiment pour ce compte (menu ET contrôle à l'affichage) ? */
export function pageOuvrable(id, droits) {
  const item = NAV_SECTIONS.flatMap(s => s.items).find(i => i.id === id);
  if (!item || !pageVisible(item, droits)) return false;
  return pagePossible(id, droits.role);
}
