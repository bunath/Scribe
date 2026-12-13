// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";
import {
  assetDirPath,
  findMissingMedia,
  findOrphanAssets,
  mediaDisplayName,
  mediaItems,
  mediaSignature,
  ownerReferencedPaths,
  packageFilename,
  referencedPaths,
  safeFilePart,
  type VideoProjectLike,
} from "./video-media";

const project = (items: unknown[]): VideoProjectLike => ({ id: "p1", mediaLibrary: { items: items as never } });

test("mediaItems : projet vide ou sans bibliothèque → []", () => {
  assert.deepEqual(mediaItems(null), []);
  assert.deepEqual(mediaItems({ id: "p" }), []);
  assert.deepEqual(mediaItems(project([{ id: "a" }])).map((i) => i.id), ["a"]);
});

test("mediaDisplayName : nom, sinon fichier, sinon libellé générique", () => {
  assert.equal(mediaDisplayName({ id: "a", name: "clip.mp4" }), "clip.mp4");
  assert.equal(mediaDisplayName({ id: "a", scribeFile: "a-clip.mp4" }), "a-clip.mp4");
  assert.equal(mediaDisplayName({ id: "a" }), "Média sans nom");
});

test("referencedPaths : déduplique, garde scope et chemin ; ownerReferencedPaths ne garde que « me »", () => {
  const p = project([
    { id: "a", scribeReference: { scope: "me", path: "clip.mp4" } },
    { id: "b", scribeReference: { scope: "me", path: "clip.mp4" } },
    { id: "c", scribeReference: { scope: "shared", path: "musique.mp3" } },
    { id: "d", scribeReference: { scope: "me", path: "" } },
    { id: "e", scribeFile: "e-x.mp4" },
  ]);
  assert.deepEqual(referencedPaths(p), [
    { scope: "me", path: "clip.mp4" },
    { scope: "shared", path: "musique.mp3" },
  ]);
  assert.deepEqual(ownerReferencedPaths(p), ["clip.mp4"]);
});

test("findMissingMedia : asset absent, lien absent, média jamais envoyé → manquant", () => {
  const p = project([
    { id: "ok-asset", scribeFile: "ok.mp4" },
    { id: "gone-asset", scribeFile: "gone.mp4" },
    { id: "ok-ref", scribeReference: { scope: "me", path: "present.mp4" } },
    { id: "gone-ref", scribeReference: { scope: "me", path: "moved.mp4" } },
    { id: "gone-shared", scribeReference: { scope: "shared", path: "gone-shared.mp4" } },
    { id: "pending", metadata: { fileSize: 1234 } },
    { id: "title", metadata: { fileSize: 0 } },
    { id: "no-size" },
  ]);
  const missing = findMissingMedia(p, new Set(["ok.mp4"]), new Set(["present.mp4"])).map((i) => i.id);
  assert.deepEqual(missing, ["gone-asset", "gone-ref", "gone-shared", "pending"]);
});

test("findMissingMedia : projet sans média → rien, tout présent → rien", () => {
  assert.deepEqual(findMissingMedia(project([]), new Set(), new Set()), []);
  const p = project([{ id: "a", scribeFile: "a.mp4" }]);
  assert.deepEqual(findMissingMedia(p, new Set(["a.mp4"]), new Set()), []);
});

test("findOrphanAssets : ne liste que les fichiers non référencés", () => {
  const p = project([
    { id: "a", scribeFile: "a-clip.mp4" },
    { id: "b", scribeReference: { scope: "me", path: "b.mp4" } },
  ]);
  assert.deepEqual(findOrphanAssets(p, ["a-clip.mp4", "old-1.mp4", "old-2.mp4"]), ["old-1.mp4", "old-2.mp4"]);
  assert.deepEqual(findOrphanAssets(project([]), ["x.mp4"]), ["x.mp4"]);
  assert.deepEqual(findOrphanAssets(p, ["a-clip.mp4"]), []);
});

test("mediaSignature : change quand un média est ajouté, retiré ou relocalisé", () => {
  const a = project([{ id: "x", scribeFile: "x.mp4" }]);
  const b = project([{ id: "x", scribeFile: "x.mp4" }, { id: "y", scribeFile: "y.mp4" }]);
  const c = project([{ id: "x", scribeFile: "x2.mp4" }]);
  assert.notEqual(mediaSignature(a), mediaSignature(b));
  assert.notEqual(mediaSignature(a), mediaSignature(c));
  assert.equal(mediaSignature(a), mediaSignature(project([{ id: "x", scribeFile: "x.mp4" }])));
  assert.equal(mediaSignature(null), "");
});

test("assetDirPath et packageFilename", () => {
  assert.equal(assetDirPath("Dossier/montage.videoscribe"), "Dossier/montage.videoscribe.assets");
  assert.equal(assetDirPath("montage.videoscribe"), "montage.videoscribe.assets");
  assert.equal(packageFilename("Mon montage", "2026-12-13-20-00"), "Mon montage-2026-12-13-20-00.oreelpack");
  assert.equal(packageFilename("a/b:c", "s"), "a-b-c-s.oreelpack");
});

test("safeFilePart : caractères interdits remplacés, tronqué, repli « media »", () => {
  assert.equal(safeFilePart("a/b\\c:d"), "a-b-c-d");
  assert.equal(safeFilePart(""), "media");
  assert.equal(safeFilePart("x".repeat(200)).length, 150);
});
