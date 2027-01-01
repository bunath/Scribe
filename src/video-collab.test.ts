// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";
import { copyProjectName, othersPresent, presenceLabel } from "./video-collab";
import type { PresenceInfo } from "./api";

const user = (userId: string, name: string, mode: "edit" | "view" | "correction" = "view") => ({ userId, name, role: "user", mode, since: 1 });
const room = (editors: ReturnType<typeof user>[] = [], viewers: ReturnType<typeof user>[] = [], correctors: ReturnType<typeof user>[] = []): PresenceInfo => ({
  lock: editors[0] ? { userId: editors[0].userId, name: editors[0].name, role: "user", since: 1, expiresAt: 999 } : null,
  editors, viewers, correctors, holdsLock: false, myMode: "view",
});

test("othersPresent : regroupe éditeurs, spectateurs et correcteurs, hors soi-même", () => {
  const presence = room([user("a", "Léa", "edit")], [user("b", "Hugo")], [user("c", "Prof", "correction")]);
  assert.deepEqual(othersPresent(presence, "b").map((u) => u.name), ["Léa", "Prof"]);
  assert.deepEqual(othersPresent(null, "a"), []);
  assert.deepEqual(othersPresent(presence, "z").map((u) => u.name), ["Léa", "Hugo", "Prof"]);
});

test("presenceLabel : le détenteur du verrou modifie, les autres regardent", () => {
  assert.equal(presenceLabel(user("a", "Léa", "edit"), "a"), "Léa modifie");
  assert.equal(presenceLabel(user("b", "Hugo"), "a"), "Hugo regarde");
  assert.equal(presenceLabel(user("c", "Prof", "correction"), "a"), "Prof corrige");
  assert.equal(presenceLabel(user("a", "Léa", "edit"), null), "Léa regarde");
});

test("copyProjectName : premier nom libre, avec compteur en cas de collision", () => {
  assert.equal(copyProjectName("Montage", "Léa", ".videoscribe", []), "Montage (copie de Léa).videoscribe");
  assert.equal(
    copyProjectName("Montage", "Léa", ".videoscribe", ["Montage (copie de Léa).videoscribe"]),
    "Montage (copie de Léa 2).videoscribe",
  );
  assert.equal(
    copyProjectName("Montage", "Léa", ".video.json", ["Montage (copie de Léa).video.json", "Montage (copie de Léa 2).video.json"]),
    "Montage (copie de Léa 3).video.json",
  );
});
