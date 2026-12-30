/** Même contenu : on garde l'ancien objet. Un nouvel objet identique ferait relire toutes les données de l'app. */
export const garderSiIdentique = (ancien, nouveau) => (JSON.stringify(ancien) === JSON.stringify(nouveau) ? ancien : nouveau)

/** Aucune ligne trouvée (compte inconnu), à ne pas confondre avec une lecture en échec (réseau). */
export const estCompteInconnu = erreur => erreur?.code === 'PGRST116'

const ABSENCE_RELECTURE_MS = 5 * 60 * 1000
/** Faut-il relire les données au retour sur l'app ? cacheeDepuis : heure de départ, null si l'app est restée visible. */
export const relireAuRetour = (cacheeDepuis, maintenant) => cacheeDepuis !== null && maintenant - cacheeDepuis >= ABSENCE_RELECTURE_MS
