// @ts-nocheck — node:test n'a pas de types dans ce projet ; vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const read = (name) => readFileSync(join(dir, name), "utf8");

// Bug (déc. 2026, Windows) : `pnpm tauri dev` compilait bien et l'app
// marchait, mais la console était inondée d'erreurs rouges
// « file watcher error: EBUSY: resource busy or locked, watch
// '...src-tauri/target/debug/build/.../out/*.exe' ».
// Le watcher de Tauri surveille src-tauri/ et essayait donc de surveiller
// aussi les .exe / .pdb / .dll verrouillés de target/ (l'app en cours
// d'exécution les tient ouverts, Windows refuse qu'on les observe).
// Ce sont des erreurs de surveillance, pas un plantage : l'import des
// 7355 fichiers tournait pendant ce temps (2,11 Go / 106,41 Go).
// Correctif : exclure target/ (et gen/) de la surveillance via
// src-tauri/.taurignore, et dire à Vite de ne pas surveiller src-tauri/.
test("le watcher de dev ne surveille plus les artefacts de build", () => {
  const taurignore = read("../src-tauri/.taurignore");
  assert.match(taurignore, /^target\/$/m, ".taurignore doit exclure target/");
  assert.match(taurignore, /^gen\/$/m, ".taurignore doit exclure gen/");

  const vite = read("../vite.config.ts");
  assert.match(vite, /watch:\s*\{\s*ignored:\s*\[\s*"\*\*\/src-tauri\/\*\*"\s*\]/, "Vite ne doit pas surveiller src-tauri/**");
});
