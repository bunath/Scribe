// Tests unitaires des références d'un projet .videoscribe (aucune base requise).
import test from "node:test";
import assert from "node:assert/strict";
import { referencedScribePaths } from "../src/video-project-refs.js";

const project = (items) => ({ id: "p1", mediaLibrary: { items } });

test("références « me » : dédupliquées, dans l'ordre", () => {
  assert.deepEqual(referencedScribePaths(project([
    { id: "a", scribeReference: { scope: "me", path: "clip.mp4" } },
    { id: "b", scribeReference: { scope: "me", path: "clip.mp4" } },
    { id: "c", scribeReference: { scope: "me", path: "Dossier/musique.mp3" } },
  ])), ["clip.mp4", "Dossier/musique.mp3"]);
});

test("références : liens partagés et assets ignorés, projet vide → []", () => {
  assert.deepEqual(referencedScribePaths(project([
    { id: "a", scribeReference: { scope: "shared", path: "commun.mp4" } },
    { id: "b", scribeFile: "b-clip.mp4" },
    { id: "c", scribeReference: { scope: "me", path: "" } },
    { id: "d" },
  ])), []);
  assert.deepEqual(referencedScribePaths(null), []);
  assert.deepEqual(referencedScribePaths({ id: "p" }), []);
  assert.deepEqual(referencedScribePaths({ id: "p", mediaLibrary: {} }), []);
});
