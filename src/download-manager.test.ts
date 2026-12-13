// @ts-nocheck — node:test n'a pas de types dans ce projet ; vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";

const { createDownloadManager } = await import("./download-manager");

test("un second démarrage du même fichier ne crée pas un second téléchargement", () => {
  const manager = createDownloadManager();
  const first = manager.start("dl:me:/a.bin", "a.bin");
  const second = manager.start("dl:me:/a.bin", "a.bin");
  assert.equal(first, second, "le même objet session est rendu : un seul téléchargement actif par fichier");
  assert.equal(manager.isActive("dl:me:/a.bin"), true);
});

test("réattachement après démontage : la progression et l'accusé survivent", () => {
  const manager = createDownloadManager();
  const session = manager.start("dl:me:/b.bin", "b.bin");
  session.setProgress({ bytesDone: 3_000_000, totalBytes: 10_000_000, bytesPerSecond: 500_000 });
  // Simule le démontage du Viewer (écran hors ligne) puis son remontage :
  // un nouvel abonné reçoit l'état courant, pas un état vide.
  let seen = null;
  const unsubscribe = manager.subscribe("dl:me:/b.bin", (state) => { seen = state; });
  assert.equal(seen.bytesDone, 3_000_000);
  session.complete({ size: 10_000_000, verified: true, expectedSize: 10_000_000, actualSize: 10_000_000 });
  assert.equal(seen.status, "complete");
  assert.equal(seen.receipt.size, 10_000_000);
  assert.equal(seen.receipt.verified, true);
  unsubscribe();
});

test("annulation : le contrôleur enregistré est abandonné, la session passe en cancelled", () => {
  const manager = createDownloadManager();
  const session = manager.start("dl:me:/c.bin", "c.bin");
  const controller = new AbortController();
  session.registerController(controller);
  manager.cancel("dl:me:/c.bin");
  assert.equal(controller.signal.aborted, true);
  assert.equal(manager.get("dl:me:/c.bin").status, "cancelled");
});

test("erreur puis reprise : l'erreur est conservée, un nouveau démarrage repart proprement", () => {
  const manager = createDownloadManager();
  const session = manager.start("dl:me:/d.bin", "d.bin");
  session.fail("Connexion perdue pendant le téléchargement.");
  assert.equal(manager.get("dl:me:/d.bin").status, "error");
  assert.match(manager.get("dl:me:/d.bin").error, /Connexion perdue/);
  const again = manager.start("dl:me:/d.bin", "d.bin");
  assert.notEqual(again, session, "après une erreur, un nouveau démarrage crée une nouvelle session");
  assert.equal(again.state.status, "downloading");
});

test("hasActiveDownload : vrai tant qu'un téléchargement tourne, faux ensuite", () => {
  const manager = createDownloadManager();
  assert.equal(manager.hasActiveDownload(), false);
  const session = manager.start("dl:me:/e.bin", "e.bin");
  assert.equal(manager.hasActiveDownload(), true);
  session.complete({ size: 5, verified: false, expectedSize: null, actualSize: 5 });
  assert.equal(manager.hasActiveDownload(), false);
});

test("attente du serveur : le compte à rebours survit au remontage, puis se réinitialise", () => {
  const manager = createDownloadManager();
  const session = manager.start("dl:me:/d.bin", "d.bin");
  assert.equal(manager.get("dl:me:/d.bin").serverWaitSeconds, null);
  // Le Viewer démonté puis remonté retrouve le compte à rebours en cours.
  session.setServerWait(42);
  let seen = null;
  const unsubscribe = manager.subscribe("dl:me:/d.bin", (state) => { seen = state; });
  assert.equal(seen.serverWaitSeconds, 42);
  session.setServerWait(null);
  assert.equal(seen.serverWaitSeconds, null);
  // Fin du téléchargement (succès ou échec) : plus d'attente affichée.
  session.setServerWait(17);
  session.complete({ size: 10_000_000, verified: false, expectedSize: null, actualSize: null });
  assert.equal(manager.get("dl:me:/d.bin").serverWaitSeconds, null);
  unsubscribe();
});
