// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";

const { createMemoryDownloadStore, createIndexedDBDownloadStore, getDownloadStore, pendingDownloadId } = await import("./download-resume");

const fakeHandle = (name) => ({ kind: "file", name });
const entry = (overrides = {}) => ({
  id: pendingDownloadId({ scope: "me", path: "video.mp4" }, "video.mp4"),
  loc: { scope: "me", path: "video.mp4" },
  name: "video.mp4",
  size: 110_000_000_000,
  bytesDone: 4_194_304,
  savedAt: 1_000_000,
  handle: fakeHandle("video.mp4"),
  ...overrides,
});

test("pendingDownloadId est stable pour le même fichier, distinct sinon", () => {
  const a = pendingDownloadId({ scope: "me", path: "a.mp4" }, "a.mp4");
  assert.equal(a, pendingDownloadId({ scope: "me", path: "a.mp4" }, "a.mp4"));
  assert.notEqual(a, pendingDownloadId({ scope: "me", path: "b.mp4" }, "b.mp4"));
  assert.notEqual(a, pendingDownloadId({ scope: "shared", path: "a.mp4" }, "a.mp4"));
});

test("le stockage en mémoire conserve, liste et oublie les téléchargements en attente", async () => {
  const store = createMemoryDownloadStore();
  assert.deepEqual(await store.list(), []);
  await store.save(entry());
  await store.save(entry({ id: "autre", name: "autre.mp4", bytesDone: 0 }));
  const listed = await store.list();
  assert.equal(listed.length, 2);
  assert.equal(listed.find((e) => e.name === "video.mp4").bytesDone, 4_194_304);
  // Même handle, progression mise à jour : l'entrée est remplacée, pas dupliquée.
  await store.save(entry({ bytesDone: 8_388_608 }));
  assert.equal((await store.list()).length, 2);
  assert.equal((await store.list()).find((e) => e.name === "video.mp4").bytesDone, 8_388_608);
  await store.remove(entry().id);
  assert.equal((await store.list()).length, 1);
  await store.remove("inexistant");
  assert.equal((await store.list()).length, 1);
});

/** Un faux IndexedDB minimal, juste ce que le stockage utilise (open, upgrade, put/getAll/delete). */
class FakeRequest {
  constructor() { this.result = undefined; this.error = null; this.onsuccess = null; this.onerror = null; this.onupgradeneeded = null; }
  succeed(result) { this.result = result; queueMicrotask(() => this.onsuccess?.()); }
  fail(error) { this.error = error; queueMicrotask(() => this.onerror?.()); }
}
function makeFakeIndexedDB() {
  const data = new Map();
  const createdStores = new Set();
  const db = {
    objectStoreNames: { contains: (name) => createdStores.has(name) },
    createObjectStore: (name) => { createdStores.add(name); },
    transaction: (_names, _mode) => ({
      objectStore: () => ({
        put: (value) => { const req = new FakeRequest(); data.set(value.id, value); req.succeed(undefined); return req; },
        getAll: () => { const req = new FakeRequest(); req.succeed([...data.values()]); return req; },
        delete: (id) => { const req = new FakeRequest(); data.delete(id); req.succeed(undefined); return req; },
      }),
    }),
    close: () => {},
  };
  return {
    open: (_name, _version) => {
      const req = new FakeRequest();
      req.result = db;
      queueMicrotask(() => {
        if (!createdStores.has("pending")) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

test("le stockage IndexedDB conserve le handle et la progression entre deux ouvertures", async () => {
  globalThis.indexedDB = makeFakeIndexedDB();
  const store = createIndexedDBDownloadStore();
  await store.save(entry());
  // Une deuxième instance du stockage (nouvelle ouverture de la base) revoit l'entrée.
  const reopened = createIndexedDBDownloadStore();
  const listed = await reopened.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, "video.mp4");
  assert.equal(listed[0].bytesDone, 4_194_304);
  assert.equal(listed[0].handle.name, "video.mp4");
  await reopened.remove(entry().id);
  assert.deepEqual(await store.list(), []);
});

test("getDownloadStore choisit IndexedDB quand disponible, sinon la mémoire", async () => {
  globalThis.indexedDB = makeFakeIndexedDB();
  const withIdb = getDownloadStore();
  await withIdb.save(entry());
  assert.equal((await withIdb.list()).length, 1);
  delete globalThis.indexedDB;
  const withoutIdb = getDownloadStore();
  assert.deepEqual(await withoutIdb.list(), []);
});
