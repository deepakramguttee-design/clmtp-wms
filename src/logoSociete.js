// Nom et logo de la société sur les documents exportés (PDF et Excel).
// Site inconnu ou logo illisible : aucun logo, jamais celui d'une autre société.
export const SITE_LOGOS = {
  clmtp_sable:  '/logos/clmtp.jpg',
  claisse_rail: '/logos/claisse_rail.jpg',
  stmf:         '/logos/stmf.jpg',
};

export const SITE_LABELS = {
  clmtp_sable:  'CLMTP SABLÉ',
  claisse_rail: 'CLAISSE RAIL',
  stmf:         'STMF',
};

export function identiteSite(siteId) {
  if (!Object.hasOwn(SITE_LOGOS, siteId ?? "")) return { nom: siteId || "", logoUrl: null };
  return { nom: SITE_LABELS[siteId], logoUrl: SITE_LOGOS[siteId] };
}

// Dimensions lues dans l'en-tête SOF du JPEG ; null si ce n'est pas un JPEG complet.
function dimensionsJpeg(o) {
  if (o[0] !== 0xff || o[1] !== 0xd8) return null;
  let i = 2;
  while (i + 8 < o.length && o[i] === 0xff) {
    const marqueur = o[i + 1];
    const estSof = marqueur >= 0xc0 && marqueur <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marqueur);
    if (estSof) {
      const hauteur = (o[i + 5] << 8) | o[i + 6];
      const largeur = (o[i + 7] << 8) | o[i + 8];
      return largeur && hauteur ? { largeur, hauteur } : null;
    }
    i += 2 + ((o[i + 2] << 8) | o[i + 3]);
  }
  return null;
}

// → { octets, largeur, hauteur } ou null. Ne lève jamais : l'export doit aboutir sans logo.
export async function chargerLogo(siteId, charger = fetch) {
  const { logoUrl } = identiteSite(siteId);
  if (!logoUrl) return null;
  try {
    const reponse = await charger(logoUrl);
    if (!reponse.ok) throw new Error(`HTTP ${reponse.status}`);
    const octets = new Uint8Array(await reponse.arrayBuffer());
    const dimensions = dimensionsJpeg(octets);
    if (!dimensions) throw new Error("JPEG illisible");
    return { octets, ...dimensions };
  } catch (e) {
    console.warn(`Logo ${logoUrl} non chargé, export sans logo :`, e.message);
    return null;
  }
}

const ajuster = ({ largeur, hauteur }, cote) => {
  const echelle = cote / Math.max(largeur, hauteur);
  return { l: largeur * echelle, h: hauteur * echelle };
};

// Dessine le logo centré dans un carré de `cote` mm ; renvoie l'abscisse où écrire le nom.
export function dessinerLogoPdf(doc, logo, x, y, cote) {
  if (!logo) return x;
  const { l, h } = ajuster(logo, cote);
  try {
    doc.addImage(logo.octets, "JPEG", x + (cote - l) / 2, y + (cote - h) / 2, l, h);
    return x + cote + 4;
  } catch (e) {
    console.warn("Logo non dessiné, export sans logo :", e.message);
    return x;
  }
}

// Deux lignes en tête de feuille : le logo (colonne A) et le nom (colonne B), puis une ligne vide.
const HAUTEUR_BANDEAU_PT = 54;
const COTE_LOGO_PX = 64;
const EMU_PAR_PX = 9525;
export const LIGNES_BANDEAU = [{ hpt: HAUTEUR_BANDEAU_PT }];
export const bandeauExcel = nom => [[null, nom], []];

const ENTETE_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_PAQUET = "http://schemas.openxmlformats.org/package/2006";
const NS_DESSIN = "http://schemas.openxmlformats.org/drawingml/2006";
const echapper = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const relation = (type, cible) =>
  `${ENTETE_XML}<Relationships xmlns="${NS_PAQUET}/relationships"><Relationship Id="rId1" Type="${NS_REL}/${type}" Target="${cible}"/></Relationships>`;

function dessinXml(logo, nom) {
  const { l, h } = ajuster(logo, COTE_LOGO_PX);
  const [cx, cy] = [l, h].map(v => Math.round(v * EMU_PAR_PX));
  const marge = 4 * EMU_PAR_PX;
  return `${ENTETE_XML}<xdr:wsDr xmlns:xdr="${NS_DESSIN}/spreadsheetDrawing" xmlns:a="${NS_DESSIN}/main"><xdr:oneCellAnchor>`
    + `<xdr:from><xdr:col>0</xdr:col><xdr:colOff>${marge}</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>${marge}</xdr:rowOff></xdr:from><xdr:ext cx="${cx}" cy="${cy}"/>`
    + `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Logo" descr="Logo ${echapper(nom)}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>`
    + `<xdr:blipFill><a:blip xmlns:r="${NS_REL}" r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>`
    + `<xdr:spPr><a:xfrm><a:off x="${marge}" y="${marge}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>`
    + `<xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`;
}

// Ajoute le logo à la première feuille d'un .xlsx écrit par SheetJS (dont la version libre n'écrit pas d'image).
export async function ajouterLogoXlsx(xlsx, logo, nom = "") {
  const { unzipSync, zipSync, strFromU8, strToU8 } = await import("fflate");
  const fichiers = unzipSync(xlsx);
  const FEUILLE = "xl/worksheets/sheet1.xml", RELS = "xl/worksheets/_rels/sheet1.xml.rels", TYPES = "[Content_Types].xml";
  const feuille = strFromU8(fichiers[FEUILLE]);
  // Hors de la forme attendue, mieux vaut un export sans logo qu'un fichier à réparer.
  if (fichiers[RELS] || !feuille.endsWith("</worksheet>") || /<(drawing|legacyDrawing|tableParts|extLst)\b/.test(feuille)) {
    throw new Error("structure de feuille inattendue");
  }
  const types = strFromU8(fichiers[TYPES]);
  const typeJpeg = types.includes('Extension="jpeg"') ? "" : '<Default Extension="jpeg" ContentType="image/jpeg"/>';
  const typeDessin = '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>';
  return zipSync({
    ...fichiers,
    [TYPES]: strToU8(types.replace("</Types>", `${typeJpeg}${typeDessin}</Types>`)),
    [FEUILLE]: strToU8(feuille.replace(/<\/worksheet>$/, `<drawing xmlns:r="${NS_REL}" r:id="rId1"/></worksheet>`)),
    [RELS]: strToU8(relation("drawing", "../drawings/drawing1.xml")),
    "xl/drawings/drawing1.xml": strToU8(dessinXml(logo, nom)),
    "xl/drawings/_rels/drawing1.xml.rels": strToU8(relation("image", "../media/image1.jpeg")),
    "xl/media/image1.jpeg": logo.octets,
  });
}

function telecharger(octets, nomFichier) {
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const url = URL.createObjectURL(new Blob([octets], { type }));
  const lien = document.createElement("a");
  lien.href = url;
  lien.download = nomFichier;
  document.body.appendChild(lien);
  lien.click();
  lien.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// Remplace XLSX.writeFile : même fichier, avec le logo du site quand il est disponible.
export async function enregistrerExcelAvecLogo(XLSX, wb, nomFichier, siteId) {
  const logo = await chargerLogo(siteId);
  let octets = null;
  if (logo) {
    try {
      const brut = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
      octets = await ajouterLogoXlsx(brut, logo, identiteSite(siteId).nom);
    } catch (e) {
      console.warn("Logo non ajouté au classeur, export sans logo :", e.message);
    }
  }
  if (octets) telecharger(octets, nomFichier);
  else XLSX.writeFile(wb, nomFichier);
}
