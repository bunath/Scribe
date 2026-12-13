// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";
import { appVersion, toUpdateStatus } from "./update";

test("version de l'app : lue depuis package.json", () => {
  assert.match(appVersion, /^\d+\.\d+\.\d+$/);
});

test("mise à jour : pas de mise à jour quand le plugin n'en trouve pas", () => {
  assert.deepEqual(toUpdateStatus(null, "1.1.0"), { status: "up-to-date", version: "1.1.0" });
});

test("mise à jour : à jour quand la version proposée est la même", () => {
  assert.deepEqual(toUpdateStatus({ version: "1.1.0" }, "1.1.0"), { status: "up-to-date", version: "1.1.0" });
});

test("mise à jour : disponible quand une version plus récente existe", () => {
  assert.deepEqual(toUpdateStatus({ version: "1.2.0" }, "1.1.0"), { status: "available", version: "1.1.0", latest: "1.2.0" });
});
