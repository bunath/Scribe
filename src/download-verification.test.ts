// @ts-nocheck — node:test n'a pas de types dans ce projet ; vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";

const { verifyDownloadSize } = await import("./download-verification");

test("taille exacte : vérification OK, 0 octet manquant", () => {
  const v = verifyDownloadSize(10_000_000, 10_000_000);
  assert.equal(v.ok, true);
  assert.equal(v.missingBytes, 0);
  assert.equal(v.expectedSize, 10_000_000);
  assert.equal(v.actualSize, 10_000_000);
});

test("fichier incomplet : 123 456 octets manquants, erreur en français", () => {
  const v = verifyDownloadSize(10_000_000, 9_876_544);
  assert.equal(v.ok, false);
  assert.equal(v.missingBytes, 123_456);
  assert.match(v.message, /123456|123 456/);
  assert.match(v.message, /manque/i);
});

test("fichier trop gros : écart signalé aussi (octets en trop)", () => {
  const v = verifyDownloadSize(1_000, 1_500);
  assert.equal(v.ok, false);
  assert.equal(v.missingBytes, -500);
  assert.match(v.message, /trop/i);
});

test("taille attendue inconnue : pas de vérification possible, dit clairement", () => {
  const v = verifyDownloadSize(null, 42);
  assert.equal(v.ok, false);
  assert.equal(v.verified, false);
  assert.match(v.message, /inconnue/i);
});

test("taille réelle inconnue : pas de vérification possible", () => {
  const v = verifyDownloadSize(42, null);
  assert.equal(v.ok, false);
  assert.equal(v.verified, false);
});

test("fichier vide attendu et reçu : OK", () => {
  const v = verifyDownloadSize(0, 0);
  assert.equal(v.ok, true);
  assert.equal(v.missingBytes, 0);
});

test("110 Go s'affiche en Go, pas en Mo (formateur unique, binaire)", () => {
  assert.match(verifyDownloadSize(110 * 1024 ** 3, 110 * 1024 ** 3).message, /110\.00 Go/);
  assert.match(verifyDownloadSize(110 * 1024 ** 3, 100 * 1024 ** 3).message, /manque/i);
  assert.doesNotMatch(verifyDownloadSize(110 * 1024 ** 3, 110 * 1024 ** 3).message, /110000/);
});
