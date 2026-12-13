// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";

const {
  SERVER_PING_INTERVAL_MS,
  SERVER_PING_TIMEOUT_MS,
  pingServerHealth,
  isServerUnreachableError,
  waitForServerBack,
} = await import("./server-ping");

test("constantes : ping toutes les 60 s, timeout court de 5 s", () => {
  assert.equal(SERVER_PING_INTERVAL_MS, 60_000);
  assert.equal(SERVER_PING_TIMEOUT_MS, 5_000);
});

test("pingServerHealth : HEAD sur /health, vrai quand le serveur répond 2xx", async () => {
  const calls = [];
  const ok = await pingServerHealth({
    url: "https://exemple/api/health",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(null, { status: 200 });
    },
  });
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://exemple/api/health");
  assert.equal(calls[0].init.method, "HEAD");
  assert.equal(calls[0].init.cache, "no-store");
});

test("pingServerHealth : faux sur erreur réseau, sur 500 et sur timeout (sans télécharger de données)", async () => {
  const networkDown = await pingServerHealth({
    url: "https://exemple/api/health",
    fetchImpl: async () => { throw new TypeError("Failed to fetch"); },
  });
  assert.equal(networkDown, false);

  const serverError = await pingServerHealth({
    url: "https://exemple/api/health",
    fetchImpl: async () => new Response(null, { status: 500 }),
  });
  assert.equal(serverError, false);

  // Un fetch qui ne répond jamais : le ping doit échouer au bout du délai,
  // pas attendre indéfiniment.
  const startedAt = Date.now();
  const timeout = await pingServerHealth({
    url: "https://exemple/api/health",
    timeoutMs: 50,
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }),
  });
  assert.equal(timeout, false);
  assert.ok(Date.now() - startedAt < 1000, `ping borné, mesuré ${Date.now() - startedAt} ms`);
});

test("isServerUnreachableError : ne retient que les erreurs « pas de réponse du serveur »", () => {
  assert.equal(isServerUnreachableError(new TypeError("Failed to fetch")), true);
  assert.equal(isServerUnreachableError(new TypeError("NetworkError when attempting to fetch resource.")), true);
  // Flag posé par l'émetteur (délai d'inactivité réseau) : c'est lui qui
  // décide, pas le texte du message.
  assert.equal(isServerUnreachableError(Object.assign(new Error("Le serveur ne répond plus pendant le téléchargement."), { serverUnreachable: true })), true);
  assert.equal(isServerUnreachableError(Object.assign(new Error("Le serveur ne répond pas pendant le téléchargement."), { serverUnreachable: true })), true);
  // Le même texte sans flag ne vaut plus « injoignable » : reformuler le
  // message ne doit plus changer le comportement.
  assert.equal(isServerUnreachableError(new Error("Le serveur ne répond plus pendant le téléchargement.")), false);
  assert.equal(isServerUnreachableError(new Error("Le serveur ne répond pas pendant le téléchargement.")), false);
  // Une réponse du serveur (même en erreur) ou un problème de contenu ne
  // veut pas dire que le serveur est injoignable : on garde l'ancien
  // comportement (réessais du morceau, puis échec).
  assert.equal(isServerUnreachableError(new Error("Erreur 500 pendant le téléchargement")), false);
  assert.equal(isServerUnreachableError(new Error("Erreur 404 pendant le téléchargement")), false);
  assert.equal(isServerUnreachableError(Object.assign(new Error("Range ignoré"), { nonRetryable: true })), false);
  // L'annulation volontaire n'est pas une coupure : elle se propage.
  assert.equal(isServerUnreachableError(Object.assign(new Error("Téléchargement interrompu"), { name: "AbortError" })), false);
});

test("waitForServerBack : ping immédiat, puis un ping par intervalle jusqu'au succès", { timeout: 15000 }, async () => {
  let pingCalls = 0;
  const countdowns = [];
  await waitForServerBack({
    intervalMs: 3000,
    countdownMs: 1000,
    ping: async () => { pingCalls += 1; return pingCalls >= 2; },
    onCountdown: (secondsLeft) => countdowns.push(secondsLeft),
  });
  assert.equal(pingCalls, 2, "un ping immédiat, puis un second après l'intervalle");
  assert.deepEqual(countdowns, [3, 2, 1], "compte à rebours en secondes jusqu'au prochain ping");
});

test("waitForServerBack : succès immédiat, aucun compte à rebours", async () => {
  let pingCalls = 0;
  const countdowns = [];
  await waitForServerBack({
    ping: async () => { pingCalls += 1; return true; },
    onCountdown: (secondsLeft) => countdowns.push(secondsLeft),
  });
  assert.equal(pingCalls, 1);
  assert.deepEqual(countdowns, []);
});

test("waitForServerBack : annulation pendant l'attente, rejet immédiat", { timeout: 8000 }, async () => {
  const controller = new AbortController();
  const startedAt = Date.now();
  const promise = waitForServerBack({
    intervalMs: 60_000,
    countdownMs: 1000,
    ping: async () => false,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 150);
  await assert.rejects(promise, /interrompu/i);
  assert.ok(Date.now() - startedAt < 3000, `annulation rapide, mesuré ${Date.now() - startedAt} ms`);
});
