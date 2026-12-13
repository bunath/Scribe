// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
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
/** Un transfert actif tout neuf, dans une instance fraîche du module. */
const freshJobStore = async () => {
  resetStorage();
  const store = await freshStore();
  store.beginTransfer({
    scope: "me", dir: "", mode: "files", total: 2, totalBytes: 1000, name: "2 fichiers",
  });
  return store;
};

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

test("un transfert sans progression bascule en erreur après le délai de blocage", async () => {
  const store = await freshJobStore();
  const started = store.getTransferSnapshot();
  assert.equal(started.status, "active");
  assert.equal(started.phase, "Préparation");
  // Premier contrôle : on mémorise la dernière activité, pas d'erreur.
  store.checkTransferStall(started.updatedAt + 10_000);
  assert.equal(store.getTransferSnapshot().status, "active");
  // Deuxième contrôle, bien après le délai, sans aucune progression entre-temps.
  store.checkTransferStall(started.updatedAt + 200_000);
  const stuck = store.getTransferSnapshot();
  assert.equal(stuck.status, "error");
  assert.match(stuck.phase, /bloqué/i);
  assert.match(stuck.error || "", /90 secondes|progression/);
});

test("une progression récente empêche le basculement en erreur", async () => {
  const store = await freshJobStore();
  const started = store.getTransferSnapshot();
  store.checkTransferStall(started.updatedAt + 10_000);
  // De la progression arrive : la dernière activité avance, le minuteur repart.
  store.updateTransfer({ index: 0, total: 2, name: "a.docx", phase: "Envoi par morceaux", percent: 10, bytesDone: 100, totalBytes: 1000 });
  const progressed = store.getTransferSnapshot();
  assert.equal(progressed.status, "active");
  // Même en regardant loin dans le futur, une seule vérification sans
  // progression constatée ne suffit pas : il faut deux contrôles d'affilée.
  store.checkTransferStall(progressed.updatedAt + 200_000);
  assert.equal(store.getTransferSnapshot().status, "active");
  // … mais si rien ne bouge ensuite, le transfert finit par être déclaré bloqué.
  store.checkTransferStall(progressed.updatedAt + 400_000);
  assert.equal(store.getTransferSnapshot().status, "error");
});

test("le minuteur ne déclare pas bloqué un transfert terminé ou mis en pause", async () => {
  const store = await freshJobStore();
  const started = store.getTransferSnapshot();
  store.markTransfer("complete", "Import terminé");
  store.checkTransferStall(started.updatedAt + 500_000);
  assert.equal(store.getTransferSnapshot().status, "complete");

  const store2 = await freshJobStore();
  store2.markTransfer("paused", "En pause", "Import mis en pause.");
  store2.checkTransferStall(Date.now() + 500_000);
  assert.equal(store2.getTransferSnapshot().status, "paused");
});

test("clearTransfer désarme la surveillance", async () => {
  const store = await freshJobStore();
  store.clearTransfer();
  assert.equal(store.getTransferSnapshot(), null);
  store.checkTransferStall(Date.now() + 500_000);
  assert.equal(store.getTransferSnapshot(), null);
});

test("touchTransfer signale une activité sans changer la progression", async () => {
  const store = await freshJobStore();
  const started = store.getTransferSnapshot();
  store.touchTransfer("Lecture du texte… 12 s");
  const touched = store.getTransferSnapshot();
  assert.equal(touched.status, "active");
  assert.equal(touched.phase, "Lecture du texte… 12 s");
  assert.equal(touched.percent, null);
  assert.ok((touched.updatedAt || 0) >= (started.updatedAt || 0));
});

test("reprise auto après coupure serveur : seul un transfert arrêté par le serveur est éligible", async () => {
  const store = await freshStore();
  // Rien à reprendre sans instantané.
  assert.equal(store.shouldAutoResumeAfterServerReturn(null), false);
  // Arrêté par le serveur indisponible : éligible.
  assert.equal(store.shouldAutoResumeAfterServerReturn(pendingSnapshot({ status: "error", phase: "Serveur indisponible" })), true);
  // Arrêté pour une autre raison (blocage, erreur de fichier) : pas de
  // reprise auto, l'utilisateur clique « Reprendre » lui-même.
  assert.equal(store.shouldAutoResumeAfterServerReturn(pendingSnapshot({ status: "error", phase: "Transfert bloqué" })), false);
  assert.equal(store.shouldAutoResumeAfterServerReturn(pendingSnapshot({ status: "error", phase: "Import terminé avec des erreurs" })), false);
  assert.equal(store.shouldAutoResumeAfterServerReturn(pendingSnapshot({ status: "paused", phase: "En pause" })), false);
  assert.equal(store.shouldAutoResumeAfterServerReturn(pendingSnapshot({ status: "complete", phase: "Import terminé" })), false);
});

test("beginTransfer refuse un second démarrage tant qu'un transfert est actif", async () => {
  const store = await freshJobStore();
  const first = store.getTransferSnapshot();
  assert.equal(first.status, "active");
  // Un second démarrage du MÊME transfert (même scope, dossier et source)
  // ne doit pas réinitialiser la progression du premier.
  store.beginTransfer({ scope: "me", dir: "", mode: "files", total: 5, totalBytes: 5000, name: "5 fichiers" });
  const kept = store.getTransferSnapshot();
  assert.equal(kept.total, first.total);
  assert.equal(kept.totalBytes, first.totalBytes);
  assert.equal(kept.name, first.name);
});
