// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";

const { createStallWatchdog, fetchWithTimeout, retryDelay, sleepAbortable } = await import("./transfer-timeout");

const realFetch = globalThis.fetch;

test("fetchWithTimeout : réponse 2xx transmise telle quelle", async () => {
  globalThis.fetch = async () => new Response("ok", { status: 200 });
  try {
    const res = await fetchWithTimeout("https://exemple/api/me", { method: "GET" }, 1000);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "ok");
  } finally { globalThis.fetch = realFetch; }
});

test("fetchWithTimeout : délai dépassé → erreur française en secondes", async () => {
  globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });
  try {
    await assert.rejects(fetchWithTimeout("https://exemple/api/me", {}, 1000), /Le serveur ne répond pas après 1 seconde/);
  } finally { globalThis.fetch = realFetch; }
});

test("fetchWithTimeout : TypeError réseau → « Serveur injoignable » avec flag serverUnreachable", async () => {
  globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
  try {
    await assert.rejects(
      fetchWithTimeout("https://exemple/api/me", {}, 1000).catch((e) => {
        assert.equal(e.message, "Serveur injoignable");
        assert.equal(e.serverUnreachable, true);
        throw e;
      }),
      /Serveur injoignable/,
    );
  } finally { globalThis.fetch = realFetch; }
});

test("fetchWithTimeout : annulation explicite du signal → AbortError propagée, pas un délai", async () => {
  const controller = new AbortController();
  globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(Object.assign(new Error("annulé"), { name: "AbortError" })));
  });
  try {
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(fetchWithTimeout("https://exemple/api/me", {}, 10_000, controller.signal), (e) => e.name === "AbortError");
  } finally { globalThis.fetch = realFetch; }
});

test("sleepAbortable : résout après le délai, rejette aussitôt sur annulation", async () => {
  const startedAt = Date.now();
  await sleepAbortable(50);
  assert.ok(Date.now() - startedAt >= 40, "attend le délai");
  const controller = new AbortController();
  const promise = sleepAbortable(60_000, controller.signal);
  setTimeout(() => controller.abort(), 20);
  const abortedAt = Date.now();
  await assert.rejects(promise, /interrompu/i);
  assert.ok(Date.now() - abortedAt < 1000, "annulation immédiate, pas 60 s");
});

test("retryDelay : 800 ms par tentative, plafonné à 5 s, interruptible", async () => {
  const startedAt = Date.now();
  await retryDelay(1);
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed >= 750 && elapsed < 3000, `1re tentative ≈ 800 ms, mesuré ${elapsed} ms`);
  const controller = new AbortController();
  const promise = retryDelay(10, controller.signal);
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(promise, /interrompu/i);
});

test("createStallWatchdog : déclenche après le silence, kick() le réarme, clear() l’arrête", async () => {
  let stalled = 0;
  const watchdog = createStallWatchdog(30, () => { stalled++; });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(stalled, 1, "silence de 30 ms → onStall appelé une fois");
  watchdog.clear();

  stalled = 0;
  const alive = createStallWatchdog(30, () => { stalled++; });
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    alive.kick();
  }
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(stalled, 0, "kick() régulier → pas de déclenchement");
  alive.clear();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(stalled, 0, "clear() → plus aucun déclenchement");
});
