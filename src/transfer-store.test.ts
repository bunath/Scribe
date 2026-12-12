// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (node --test).
import test from "node:test";
import assert from "node:assert/strict";

// transfer-store.ts lit localStorage et window au chargement : on les simule
// avant chaque import frais du module (chaîne de requête = nouvelle instance).
const backing = new Map();
globalThis.localStorage = {
  getItem: (key) => (backing.has(key) ? backing.get(key) : null),
  setItem: (key, value) => { backing.set(key, String(value)); },
  removeItem: (key) => { backing.delete(key); },
};
globalThis.window = globalThis;
globalThis.addEventListener = () => undefined;
globalThis.removeEventListener = () => undefined;

let freshCount = 0;
const freshStore = async () => {
  freshCount += 1;
  return import(`./transfer-store.ts?fresh=${freshCount}`);
};
const resetStorage = () => { backing.clear(); };
const pendingSnapshot = (overrides = {}) => ({
  scope: "me", dir: "", mode: "files", status: "interrupted", index: 1, total: 3,
  name: "devoir.docx", phase: "Application arrêtée", percent: 40, bytesDone: 40,
  totalBytes: 100, sourceId: "source-1", startedAt: 1000, updatedAt: 2000,
  ...overrides,
});
const storeSnapshot = (snapshot) => {
  backing.set("scribe_pending_transfer_v1", JSON.stringify(snapshot));
};
const job = (overrides = {}) => ({
  scope: "me", dir: "", mode: "files", total: 2, totalBytes: 100,
  name: "2 fichiers", sourceId: "source-1", ...overrides,
});

test("la croix ferme durablement la reprise : le bandeau ne revient pas au redémarrage", async () => {
  resetStorage();
  storeSnapshot(pendingSnapshot({ status: "active" }));
  const store = await freshStore();
  // Au redémarrage, un transfert « active » devient « interrupted ».
  assert.equal(store.getTransferSnapshot()?.status, "interrupted");
  assert.equal(store.getTransferSnapshot()?.phase, "Application arrêtée");
  // L'utilisateur ferme le bandeau (croix).
  store.clearTransfer();
  assert.equal(store.getTransferSnapshot(), null);
  assert.equal(backing.get("scribe_pending_transfer_v1"), undefined);
  // Même si l'instantané est réécrit entre-temps (autre onglet, écriture
  // différée), le rejet enregistré gagne : pas de bandeau au redémarrage.
  storeSnapshot(pendingSnapshot({ status: "active" }));
  const restarted = await freshStore();
  assert.equal(restarted.getTransferSnapshot(), null);
});

test("un nouveau transfert après un rejet peut de nouveau proposer une reprise", async () => {
  resetStorage();
  storeSnapshot(pendingSnapshot({ status: "active" }));
  const store = await freshStore();
  store.clearTransfer();
  assert.equal(store.getTransferSnapshot(), null);
  // Nouveau transfert démarré explicitement : le rejet précédent est levé.
  store.beginTransfer(job({ total: 1, totalBytes: 50, name: "nouveau.docx" }));
  assert.equal(store.getTransferSnapshot()?.status, "active");
  // Interruption de ce nouveau transfert : la reprise est proposée.
  storeSnapshot({ ...JSON.parse(backing.get("scribe_pending_transfer_v1")), status: "active" });
  const restarted = await freshStore();
  assert.equal(restarted.getTransferSnapshot()?.status, "interrupted");
});

test("les empreintes reconnaissent un fichier déjà envoyé, même sans source mémorisée", async () => {
  resetStorage();
  const store = await freshStore();
  store.beginTransfer(job());
  store.markTransferFileComplete("a.docx", 10, 123);
  const done = { path: "a.docx", size: 10, lastModified: 123 };
  assert.equal(store.isTransferFileComplete(done, false), true);
  assert.equal(store.isTransferFileComplete({ ...done, size: 11 }, false), false);
  assert.equal(store.isTransferFileComplete({ ...done, lastModified: 124 }, false), false);
  assert.equal(store.isTransferFileComplete({ ...done, path: "b.docx" }, false), false);
  // Sans empreinte, le chemin seul ne suffit que pour une source mémorisée.
  store.markTransferFileComplete("b.docx");
  assert.equal(store.isTransferFileComplete({ path: "b.docx", size: 1, lastModified: 1 }, true), true);
  assert.equal(store.isTransferFileComplete({ path: "b.docx", size: 1, lastModified: 1 }, false), false);
});

test("la reprise conserve les fichiers terminés ; une autre source repart de zéro", async () => {
  resetStorage();
  const store = await freshStore();
  store.beginTransfer(job());
  store.markTransferFileComplete("a.docx", 10, 123);
  store.markTransfer("paused", "En pause");
  // Reprise de la même source : empreintes conservées.
  store.beginTransfer(job());
  assert.equal(store.isTransferFileComplete({ path: "a.docx", size: 10, lastModified: 123 }, false), true);
  // Nouvelle sélection (autre source) : rien n'est considéré comme envoyé.
  store.beginTransfer(job({ sourceId: "source-2" }));
  assert.equal(store.isTransferFileComplete({ path: "a.docx", size: 10, lastModified: 123 }, false), false);
});
