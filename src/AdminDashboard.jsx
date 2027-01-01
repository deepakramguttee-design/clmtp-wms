import { useCallback, useEffect, useMemo, useState } from "react";
import { getCatalogueComplet, getEquivalences, getMouvementsDepuis, getPremiereSortie, getPretsTousSites, getResumeOrdres, getSeuilsOverridesSite, getStockOverridesSite, getUtilisateurs } from "./db.js";
import { lireLotsOuverts } from "./lotsOuverts.js";
import { SITE_LABELS } from "./logoSociete.js";
import { JOURS_A_LIRE } from "./tendances.js";
import { resumerSites } from "./resumeSites.js";
import Administration from "./components/Administration.jsx";

const SITES = Object.keys(SITE_LABELS);
const parSite = lire => Promise.all(SITES.map(site => lire(site))).then(l => Object.fromEntries(SITES.map((site, i) => [site, l[i]])));

async function toutLire() {
  const depuis = new Date();
  depuis.setDate(depuis.getDate() - JOURS_A_LIRE);
  depuis.setHours(0, 0, 0, 0);
  const lectures = {
    catalogues: parSite(getCatalogueComplet), stocks: parSite(site => getStockOverridesSite(site, null)), seuils: parSite(site => getSeuilsOverridesSite(site, null)),
    lots: parSite(lireLotsOuverts), premieres: parSite(getPremiereSortie), equivalences: getEquivalences(null),
    mouvements: getMouvementsDepuis(depuis), ordres: getResumeOrdres(), prets: getPretsTousSites(), utilisateurs: getUtilisateurs(),
  };
  const noms = Object.keys(lectures), resultats = await Promise.allSettled(Object.values(lectures));
  for (const r of resultats) if (r.status === "rejected") console.error("[administration]", r.reason);
  return { ...Object.fromEntries(noms.map((nom, i) => [nom, resultats[i].value ?? null])), luLe: new Date() };
}

/** Page Administration : lit les 3 sites, Administration.jsx affiche. */
export default function AdminDashboard({ user, navigateTo, ouvrirSite, roles }) {
  const estAdmin = user?.role === "admin";
  const [donnees, setDonnees] = useState(null);
  const [enCours, setEnCours] = useState(false);

  const actualiser = useCallback(async () => {
    setEnCours(true);
    try { setDonnees(await toutLire()); } finally { setEnCours(false); }
  }, []);
  useEffect(() => { if (estAdmin) actualiser(); }, [estAdmin, actualiser]);

  const sites = useMemo(() => donnees && resumerSites(SITES, donnees), [donnees]);
  if (!estAdmin) return <p role="alert" className="adm-refus">Accès réservé aux administrateurs</p>;
  return <Administration donnees={donnees} sites={sites} enCours={enCours} roles={roles} onActualiser={actualiser} onPage={navigateTo} onSite={ouvrirSite}/>;
}
