// Clés React d'une liste d'articles. products.js contient environ 70 codes sur deux lignes, souvent avec deux
// désignations : l'id seul ne suffit pas. Première ligne : le code ; suivantes : « code (2) »…
export function clesUniques(articles) {
  const prises = new Set()
  return articles.map(({ id }) => {
    let cle = String(id)
    for (let n = 2; prises.has(cle); n++) cle = `${id} (${n})`
    prises.add(cle)
    return cle
  })
}
