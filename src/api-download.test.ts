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
const rangesRequested: string[] = [];
const rangesAttempted: string[] = [];

type FakeMode = "range" | "no-range" | "no-length";
function fakeFetchFactory(mode: FakeMode, failFirstGet = false) {
  let gets = 0;
  return async (url: string, init: Record<string, unknown> = {}) => {
    const headers = (init.headers || {}) as Record<string, string>;
    if (init.method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: mode === "no-length" ? {} : { "content-length": String(CONTENT.length) },
      });
    }
    gets++;
    const range = headers.Range as string | undefined;
    if (range) rangesAttempted.push(range);
    if (failFirstGet && gets === 1) throw new TypeError("fetch failed");
    if (mode === "no-range" || !range) {
      return new Response(CONTENT, { status: 200 });
    }
    rangesRequested.push(range);
    const match = /bytes=(\d+)-(\d+)/.exec(range);
    const start = Number(match[1]);
    const end = Number(match[2]);
    return new Response(CONTENT.slice(start, end + 1), {
      status: 206,
      headers: { "content-range": `bytes ${start}-${end}/${CONTENT.length}` },
    });
  };
}

test("téléchargement par morceaux Range avec progression jusqu'à 100 %", async () => {
  rangesRequested.length = 0;
  globalThis.fetch = fakeFetchFactory("range");
  const seen: number[] = [];
  const blob = await downloadResumable("https://exemple/fichier.bin", (p) => seen.push(p));
  assert.equal(seen[seen.length - 1], 100);
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), CONTENT);
  // 10 Mo en morceaux de 4 Mio : 3 requêtes Range successives, sans retour en arrière.
  assert.deepEqual(rangesRequested, ["bytes=0-4194303", "bytes=4194304-8388607", "bytes=8388608-9999999"]);
});

test("morceau coupé : le téléchargement reprend au même offset, pas depuis zéro", async () => {
  rangesRequested.length = 0;
  rangesAttempted.length = 0;
  globalThis.fetch = fakeFetchFactory("range", true);
  const blob = await downloadResumable("https://exemple/fichier.bin");
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), CONTENT);
  // Le premier morceau a été tenté deux fois (échec puis reprise au même
  // offset), et les morceaux validés ne reviennent jamais en arrière.
  assert.deepEqual(rangesAttempted.slice(0, 2), ["bytes=0-4194303", "bytes=0-4194303"]);
  assert.deepEqual(rangesRequested, ["bytes=0-4194303", "bytes=4194304-8388607", "bytes=8388608-9999999"]);
});

test("serveur sans Range : repli sur le téléchargement en une fois", async () => {
  globalThis.fetch = fakeFetchFactory("no-range");
  const blob = await downloadResumable("https://exemple/fichier.bin");
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), CONTENT);
});

test("taille inconnue (pas de content-length) : repli sur le téléchargement en une fois", async () => {
  globalThis.fetch = fakeFetchFactory("no-length");
  const blob = await downloadResumable("https://exemple/fichier.bin");
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), CONTENT);
});
