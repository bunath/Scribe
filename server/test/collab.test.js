// Tests unitaires du registre de collaboration (aucune base de données requise).
import test from "node:test";
import assert from "node:assert/strict";
import {
  acquireLock, checkSave, createCollabStore, docKey, heartbeatLock,
  leavePresence, listPresence, liveLock, pruneExpired, touchPresence,
} from "../src/collab.js";

const lea = { id: "lea", name: "Léa Martin", role: "user" };
const hugo = { id: "hugo", name: "Hugo Petit", role: "user" };
const key = docKey("feuille-a", "lea", "doc.docx");

test("verrou : prise, refus, reprise par le même utilisateur", () => {
  const store = createCollabStore();
  const first = acquireLock(store, key, lea, 1000, 10_000);
  assert.equal(first.ok, true);
  const denied = acquireLock(store, key, hugo, 1000, 10_100);
  assert.equal(denied.ok, false);
  assert.equal(denied.holder.name, "Léa Martin");
  // Le même utilisateur peut reprendre son verrou (deuxième onglet).
  assert.equal(acquireLock(store, key, lea, 1000, 10_200).ok, true);
  assert.equal(liveLock(store, key, 10_200)?.userId, "lea");
});

test("verrou : expiration puis reprise par un autre utilisateur", () => {
  const store = createCollabStore();
  acquireLock(store, key, lea, 1000, 10_000);
  // Bail de 30 s : vivant à +29 s, expiré à +31 s.
  assert.equal(liveLock(store, key, 39_000)?.userId, "lea");
  assert.equal(liveLock(store, key, 41_000), null);
  const retaken = acquireLock(store, key, hugo, 1000, 41_000);
  assert.equal(retaken.ok, true);
  assert.equal(pruneExpired(store, 41_000).length, 0);
});

test("heartbeat : prolonge le verrou détenu, ne vole jamais celui d'un autre", () => {
  const store = createCollabStore();
  acquireLock(store, key, lea, 1000, 10_000);
  assert.equal(heartbeatLock(store, key, "hugo", 20_000).ok, false);
  assert.equal(heartbeatLock(store, key, "hugo", 20_000).holder.name, "Léa Martin");
  assert.equal(heartbeatLock(store, key, "lea", 20_000).ok, true);
  // Sans heartbeat, le bail expire 30 s après la dernière prolongation.
  assert.equal(liveLock(store, key, 49_000)?.userId, "lea");
  assert.equal(liveLock(store, key, 51_000), null);
});

test("départ : libère le verrou détenu, ne touche pas celui d'un autre", () => {
  const store = createCollabStore();
  acquireLock(store, key, lea, 1000, 10_000);
  assert.equal(leavePresence(store, key, "hugo", 11_000).releasedLock, false);
  assert.equal(liveLock(store, key, 11_000)?.userId, "lea");
  assert.equal(leavePresence(store, key, "lea", 11_000).releasedLock, true);
  assert.equal(liveLock(store, key, 11_000), null);
});

test("sauvegarde : verrou d'un autre, conflit de version, cas autorisés", () => {
  const store = createCollabStore();
  acquireLock(store, key, lea, 1000, 10_000);
  const locked = checkSave(store, key, hugo, 1000, 1000, 11_000);
  assert.equal(locked?.details.code, "locked");
  assert.equal(locked?.details.holder.name, "Léa Martin");
  // Le détenteur du verrou peut écrire avec la bonne version.
  assert.equal(checkSave(store, key, lea, 1000, 1000, 11_000), null);
  // Sans verrou, seule la version compte : périmée → conflit, à jour → autorisé.
  leavePresence(store, key, "lea", 11_000);
  const conflict = checkSave(store, key, hugo, 1000, 2000, 12_000);
  assert.equal(conflict?.details.code, "conflict");
  assert.equal(conflict?.details.currentMtime, 2000);
  assert.equal(checkSave(store, key, hugo, 2000, 2000, 12_000), null);
  // Sans version de référence (ancien client, création), pas de vérification de version.
  assert.equal(checkSave(store, key, hugo, null, 2000, 12_000), null);
  // Écart d'1 ms : bruit d'arrondi, pas un conflit.
  assert.equal(checkSave(store, key, hugo, 2000, 2001, 12_000), null);
});

test("présence : l'éditeur affiché est le détenteur du verrou vivant", () => {
  const store = createCollabStore();
  touchPresence(store, key, lea, "edit", 10_000);
  touchPresence(store, key, hugo, "view", 10_000);
  acquireLock(store, key, lea, 1000, 10_000);
  let list = listPresence(store, key, 11_000);
  assert.deepEqual(list.editors.map((u) => u.name), ["Léa Martin"]);
  assert.deepEqual(list.viewers.map((u) => u.name), ["Hugo Petit"]);
  // Verrou expiré : l'ancien détenteur n'est plus affiché comme modifiant.
  list = listPresence(store, key, 45_000);
  assert.deepEqual(list.editors, []);
  assert.deepEqual(list.viewers.map((u) => u.name), ["Léa Martin", "Hugo Petit"]);
});
