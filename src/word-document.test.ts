// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { withWordTimeout, WordTimeoutError, WORD_TIMEOUT_MS, WORD_TIMEOUT_MESSAGES } from "./word-document";

const never = () => new Promise(() => { /* ne se résout jamais : comme un whenReady() bloqué en production */ });

describe("withWordTimeout (délai d'attente de l'éditeur Word)", () => {
  test("une promesse qui ne se résout jamais rejette avec le bon message français et le bon nom d'étape", async () => {
    await assert.rejects(
      withWordTimeout(never(), "demarrage", 50),
      (e: unknown) => {
        assert.ok(e instanceof WordTimeoutError);
        assert.equal((e as WordTimeoutError).step, "demarrage");
        assert.equal((e as Error).message, WORD_TIMEOUT_MESSAGES.demarrage);
        assert.match((e as Error).message, /éditeur Word n'a pas démarré/);
        return true;
      },
    );
  });

  test("chaque étape a son propre message français qui nomme ce qui cale", () => {
    assert.match(WORD_TIMEOUT_MESSAGES.import, /module Word/);
    assert.match(WORD_TIMEOUT_MESSAGES.demarrage, /éditeur Word n'a pas démarré/);
    assert.match(WORD_TIMEOUT_MESSAGES.document, /document Word/);
    assert.match(WORD_TIMEOUT_MESSAGES.export, /export/);
    for (const message of Object.values(WORD_TIMEOUT_MESSAGES)) {
      assert.equal(typeof message, "string");
      assert.ok(message.length > 10, "message en français, pas un code");
    }
  });

  test("le délai par défaut du démarrage est de 25 secondes", () => {
    assert.equal(WORD_TIMEOUT_MS, 25_000);
  });

  test("une promesse qui se résout vite renvoie sa valeur, sans faux délai", async () => {
    assert.equal(await withWordTimeout(Promise.resolve("ok"), "export", 50), "ok");
  });

  test("une promesse qui rejette vite propage son erreur telle quelle, sans la masquer en délai expiré", async () => {
    const cause = new Error("échec réel");
    await assert.rejects(withWordTimeout(Promise.reject(cause), "document", 50), (e: unknown) => e === cause);
  });
});
