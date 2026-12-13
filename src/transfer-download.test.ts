// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";

// api.ts lit sessionStorage/localStorage au chargement : on les simule avant l'import.
const store = () => ({ getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
globalThis.sessionStorage = store();
globalThis.localStorage = store();
globalThis.window = globalThis;

const { downloadResumable } = await import("./api");

const CONTENT = new Uint8Array(10_000_000).map((_, i) => i % 251);

/**
 * Un fetch qui ne répond jamais : ni en-têtes, ni corps, ni erreur.
 * Comme un vrai fetch, il rejette avec une AbortError quand son signal
 * est annulé — c'est ce qui permet au délai de débloquer la requête.
 */
const neverFetch = (_url: string, init: Record<string, unknown> = {}) => new Promise((_resolve, reject) => {
  const signal = init.signal as AbortSignal | undefined;
  if (signal?.aborted) { const e = new Error("aborted"); e.name = "AbortError"; reject(e); return; }
  signal?.addEventListener("abort", () => { const e = new Error("aborted"); e.name = "AbortError"; reject(e); }, { once: true });
});

/** Un corps qui ne délivre plus aucun octet (connexion calée en plein morceau). */
function stalledBodyResponse(status = 206) {
  const stream = new ReadableStream({ start() { /* ne délivre rien, ne se ferme jamais */ } });
  return new Response(stream, { status, headers: { "content-range": "bytes 0-4194303/10000000" } });
}

function rangeFetchFactory(mode: "stalled-body" | "stalled-fetch" | "no-range-midway") {
  return async (url: string, init: Record<string, unknown> = {}) => {
    const headers = (init.headers || {}) as Record<string, string>;
    if (init.method === "HEAD") {
      return new Response(null, { status: 200, headers: { "content-length": String(CONTENT.length) } });
    }
    if (mode === "stalled-fetch") return neverFetch(url, init);
    const range = headers.Range as string | undefined;
    const match = /bytes=(\d+)-(\d+)/.exec(range || "");
    const start = match ? Number(match[1]) : 0;
    if (mode === "stalled-body") return stalledBodyResponse();
    if (mode === "no-range-midway" && start > 0) return new Response(CONTENT, { status: 200 });
    const end = match ? Number(match[2]) : CONTENT.length - 1;
    return new Response(CONTENT.slice(start, end + 1), {
      status: 206,
      headers: { "content-range": `bytes ${start}-${end}/${CONTENT.length}` },
    });
  };
}

test("HEAD qui ne répond jamais : erreur bornée dans le temps, pas de blocage", { timeout: 8000 }, async () => {
  globalThis.fetch = neverFetch;
  const started = Date.now();
  await assert.rejects(
    downloadResumable("https://exemple/fichier.bin", undefined, undefined, { headTimeoutMs: 100 }),
    /ne répond pas|temps/,
  );
  assert.ok(Date.now() - started < 5000, "le téléchargement ne doit pas attendre indéfiniment le HEAD");
});

test("morceau dont le corps ne délivre rien : erreur bornée après reprises, pas de blocage", { timeout: 15000 }, async () => {
  globalThis.fetch = rangeFetchFactory("stalled-body");
  const started = Date.now();
  await assert.rejects(
    downloadResumable("https://exemple/fichier.bin", undefined, undefined, { chunkTimeoutMs: 100, maxAttempts: 2 }),
    /ne répond plus|temps|interrompu/,
  );
  assert.ok(Date.now() - started < 12000, "un morceau calé ne doit pas bloquer le téléchargement indéfiniment");
});

test("fetch du morceau qui ne répond jamais : erreur bornée après reprises", { timeout: 15000 }, async () => {
  globalThis.fetch = rangeFetchFactory("stalled-fetch");
  const started = Date.now();
  await assert.rejects(
    downloadResumable("https://exemple/fichier.bin", undefined, undefined, { chunkTimeoutMs: 100, maxAttempts: 2 }),
    /ne répond plus|temps|interrompu/,
  );
  assert.ok(Date.now() - started < 12000, "une requête calée ne doit pas bloquer le téléchargement indéfiniment");
});

test("serveur qui ignore Range en plein téléchargement : erreur claire, pas de boucle", { timeout: 8000 }, async () => {
  globalThis.fetch = rangeFetchFactory("no-range-midway");
  await assert.rejects(
    downloadResumable("https://exemple/fichier.bin"),
    /ne reprend pas|Range/,
  );
});

test("annulation via AbortSignal : rejet immédiat, même sur une requête calée", { timeout: 8000 }, async () => {
  globalThis.fetch = neverFetch;
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(
    downloadResumable("https://exemple/fichier.bin", undefined, controller.signal, { headTimeoutMs: 10_000 }),
    /interrompu/i,
  );
});

test("téléchargement simple (taille inconnue) dont le corps cale : erreur bornée", { timeout: 15000 }, async () => {
  globalThis.fetch = async (url: string, init: Record<string, unknown> = {}) => {
    if (init.method === "HEAD") return new Response(null, { status: 200, headers: {} });
    return stalledBodyResponse(200);
  };
  const started = Date.now();
  await assert.rejects(
    downloadResumable("https://exemple/fichier.bin", undefined, undefined, { chunkTimeoutMs: 100, maxAttempts: 1 }),
    /ne répond plus|temps|interrompu/,
  );
  assert.ok(Date.now() - started < 12000, "le repli simple ne doit pas bloquer indéfiniment");
});
