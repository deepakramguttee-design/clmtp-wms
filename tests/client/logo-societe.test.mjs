import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as XLSX from "xlsx";
import { unzipSync, strFromU8 } from "fflate";
import { identiteSite, chargerLogo, dessinerLogoPdf, bandeauExcel, ajouterLogoXlsx } from "../../src/logoSociete.js";

const racine = new URL("../../", import.meta.url);
const lirePublic = chemin => readFile(new URL(`public${chemin}`, racine));
const fetchLocal = async url => new Response(await lirePublic(url));

const SITES = [
  ["clmtp_sable", "CLMTP SABLÉ", "/logos/clmtp.jpg"],
  ["claisse_rail", "CLAISSE RAIL", "/logos/claisse_rail.jpg"],
  ["stmf", "STMF", "/logos/stmf.jpg"],
];

for (const [site, nom, url] of SITES) {
  test(`${site} : son nom et son propre logo`, async () => {
    assert.deepEqual(identiteSite(site), { nom, logoUrl: url });
    const logo = await chargerLogo(site, fetchLocal);
    assert.deepEqual(Buffer.from(logo.octets), await lirePublic(url));
    assert.ok(logo.largeur > 0 && logo.hauteur > 0);
  });
}

test("site inconnu : le nom seul, aucune image demandée", async () => {
  let appels = 0;
  const espion = async () => { appels++; return new Response(""); };
  for (const site of ["autre_site", "constructor", "", null, undefined]) {
    assert.deepEqual(identiteSite(site), { nom: site || "", logoUrl: null });
    assert.equal(await chargerLogo(site, espion), null);
  }
  assert.equal(appels, 0);
});

test("échec de chargement : null, sans exception", async () => {
  const echecs = [
    async () => { throw new TypeError("réseau coupé"); },
    async () => new Response("absent", { status: 404 }),
    async () => new Response("<!doctype html><html></html>"), // repli SPA servi en 200
    async () => new Response(new Uint8Array([0xff, 0xd8, 0xff])), // JPEG tronqué
  ];
  for (const f of echecs) assert.equal(await chargerLogo("stmf", f), null);
});

test("PDF : JPEG aux proportions gardées, et texte à gauche sans logo", () => {
  const appels = [];
  const doc = { addImage: (...a) => appels.push(a) };
  const octets = new Uint8Array(1);
  assert.equal(dessinerLogoPdf(doc, { octets, largeur: 200, hauteur: 100 }, 10, 8, 18), 32);
  assert.deepEqual(appels, [[octets, "JPEG", 10, 12.5, 18, 9]]);
  assert.equal(dessinerLogoPdf(doc, null, 10, 8, 18), 10);
  const casse = { addImage: () => { throw new Error("image illisible"); } };
  assert.equal(dessinerLogoPdf(casse, { octets, largeur: 1, hauteur: 1 }, 10, 8, 18), 10);
});

const DONNEES = [["Numéro", "Coût (€)"], ["OR-1", 12.5], ["OR-2 & <é>", 0]];
const classeur = nom => {
  const ws = XLSX.utils.aoa_to_sheet([...bandeauExcel(nom), ...DONNEES]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "OR");
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
};

for (const [site, nom, url] of SITES) {
  test(`xlsx ${site} : image présente, cellules inchangées`, async () => {
    const avant = classeur(nom);
    const apres = await ajouterLogoXlsx(avant, await chargerLogo(site, fetchLocal), nom);
    const f = unzipSync(apres);
    assert.deepEqual(Buffer.from(f["xl/media/image1.jpeg"]), await lirePublic(url));
    assert.match(strFromU8(f["[Content_Types].xml"]), /Extension="jpeg" ContentType="image\/jpeg"/);
    assert.match(strFromU8(f["[Content_Types].xml"]), /\/xl\/drawings\/drawing1\.xml/);
    assert.match(strFromU8(f["xl/worksheets/_rels/sheet1.xml.rels"]), /drawings\/drawing1\.xml/);
    assert.match(strFromU8(f["xl/drawings/_rels/drawing1.xml.rels"]), /media\/image1\.jpeg/);
    assert.match(strFromU8(f["xl/worksheets/sheet1.xml"]), /<drawing [^>]*r:id="rId1"\/><\/worksheet>$/);
    const lire = o => XLSX.utils.sheet_to_json(XLSX.read(o, { type: "array" }).Sheets.OR, { header: 1, blankrows: true });
    assert.deepEqual(lire(apres), lire(avant));
    assert.deepEqual(lire(apres).slice(2), DONNEES); // les deux premières lignes sont réservées au logo
  });
}

test("aucun document exporté n'utilise plus le W de l'application", async () => {
  for (const f of ["src/App.jsx", "src/components/BonsCommande.jsx"]) {
    const source = await readFile(new URL(f, racine), "utf8");
    assert.doesNotMatch(source, /icon-\d+\.png/, f);
    assert.doesNotMatch(source, /doc\.text\([^\n]*CLMTP SABLÉ|— CLMTP Sablé —/, f);
  }
});
