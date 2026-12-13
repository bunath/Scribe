// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";
import { validatePasswordChange } from "./password-change";

test("changement de mot de passe : cas valide", () => {
  assert.equal(validatePasswordChange("ancienmot", "nouveaumot", "nouveaumot"), null);
});

test("changement de mot de passe : mot de passe actuel vide", () => {
  assert.match(validatePasswordChange("", "nouveaumot", "nouveaumot") || "", /actuel/);
});

test("changement de mot de passe : nouveau trop court ou trop long", () => {
  assert.match(validatePasswordChange("ancienmot", "court", "court") || "", /entre 8 et 256/);
  assert.match(validatePasswordChange("ancienmot", "x".repeat(257), "x".repeat(257)) || "", /entre 8 et 256/);
});

test("changement de mot de passe : confirmation différente", () => {
  assert.match(validatePasswordChange("ancienmot", "nouveaumot", "autremot") || "", /différents/);
});

test("changement de mot de passe : nouveau identique à l'ancien", () => {
  assert.match(validatePasswordChange("meme-mot-de-passe", "meme-mot-de-passe", "meme-mot-de-passe") || "", /différent/);
});
