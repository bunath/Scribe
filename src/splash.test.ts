// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
// Splashscreen (v1.1.0) : la vidéo de démarrage (public/splash.mp4, 10 s)
// joue au lancement, puis l'app s'affiche. Elle ne bloque jamais le
// démarrage : fin de lecture, clic / Échap, erreur de chargement ou
// dépassement du délai maximal basculent vers l'app comme avant.
import test from "node:test";
import assert from "node:assert/strict";
import { splashShouldFinish, SPLASH_MAX_MS, SPLASH_START_TIMEOUT_MS } from "./splash";

test("splash : ne se termine pas tant que la vidéo joue normalement", () => {
  assert.equal(splashShouldFinish({ started: true, elapsedMs: 0 }), false);
  assert.equal(splashShouldFinish({ started: true, elapsedMs: 5_000 }), false);
  assert.equal(splashShouldFinish({ started: false, elapsedMs: 1_000 }), false);
});

test("splash : se termine quand la durée maximale est dépassée", () => {
  assert.equal(splashShouldFinish({ started: true, elapsedMs: SPLASH_MAX_MS }), true);
  assert.equal(splashShouldFinish({ started: true, elapsedMs: SPLASH_MAX_MS + 500 }), true);
});

test("splash : se termine si la vidéo n'a pas démarré après le délai d'attente", () => {
  assert.equal(splashShouldFinish({ started: false, elapsedMs: SPLASH_START_TIMEOUT_MS }), true);
  assert.equal(splashShouldFinish({ started: false, elapsedMs: SPLASH_START_TIMEOUT_MS + 1_000 }), true);
  // Une vidéo qui vient de démarrer n'est pas coupée par le délai d'attente.
  assert.equal(splashShouldFinish({ started: true, elapsedMs: SPLASH_START_TIMEOUT_MS }), false);
});
