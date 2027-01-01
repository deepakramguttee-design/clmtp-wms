import test from "node:test";
import assert from "node:assert/strict";
import { statutSuivant } from "../../src/statutSuivant.js";

const ORDRE = ["Disponible", "En cours d'utilisation", "Endommagé", "Volé"];

test("chaque clic passe au statut suivant, puis revient à tous", () => {
  const vus = [];
  let statut = "tous";
  for (let i = 0; i < 5; i++) {
    statut = statutSuivant(statut, ORDRE, ORDRE);
    vus.push(statut);
  }
  assert.deepEqual(vus, [...ORDRE, "tous"]);
});

test("un statut sans outil est sauté", () => {
  assert.equal(statutSuivant("Disponible", ORDRE, ["Disponible", "Volé"]), "Volé");
  assert.equal(statutSuivant("tous", ORDRE, ["Endommagé"]), "Endommagé");
});

test("le statut affiché peut ne plus avoir d'outil", () => {
  assert.equal(statutSuivant("Endommagé", ORDRE, ["Disponible", "Volé"]), "Volé");
});

test("sans aucun statut, on reste sur tous", () => {
  assert.equal(statutSuivant("tous", ORDRE, []), "tous");
});
