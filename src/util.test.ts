// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";
import { fmtSize } from "./util";

test("fmtSize : binaire, avec Go — 110 Go ne s'affiche plus en Mo", () => {
  assert.equal(fmtSize(0), "0 o");
  assert.equal(fmtSize(512), "512 o");
  assert.equal(fmtSize(2048), "2.0 Ko");
  assert.equal(fmtSize(5 * 1024 * 1024), "5.0 Mo");
  assert.equal(fmtSize(110 * 1024 ** 3), "110.00 Go");
  assert.equal(fmtSize(1536), "1.5 Ko");
});
