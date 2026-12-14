// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { withWordTimeout, WordTimeoutError, WORD_TIMEOUT_MS, WORD_TIMEOUT_MESSAGES, demarrageTimeoutMessage, enrichDemarrageTimeout } from "./word-document";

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

describe("demarrageTimeoutMessage (où le démarrage a calé, selon la progression)", () => {
  test("à 0 % : le fichier de l'éditeur n'a pas pu se charger", () => {
    assert.match(demarrageTimeoutMessage(0), /bloqué à 0 %/);
    assert.match(demarrageTimeoutMessage(0), /n'a pas pu se charger/);
  });

  test("à 15 % : le fichier est chargé, le montage n'a pas abouti", () => {
    assert.match(demarrageTimeoutMessage(15), /bloqué à 15 %/);
    assert.match(demarrageTimeoutMessage(15), /ne finit pas de démarrer/);
  });

  test("au-delà de 15 % : les polices n'ont pas abouti", () => {
    assert.match(demarrageTimeoutMessage(60), /bloqué à 60 %/);
    assert.match(demarrageTimeoutMessage(60), /polices/);
  });

  test("enrichDemarrageTimeout précise le délai de démarrage, et laisse passer les autres erreurs", () => {
    const enriched = enrichDemarrageTimeout(new WordTimeoutError("demarrage"), 0);
    assert.match(enriched.message, /bloqué à 0 %/);
    const otherStep = new WordTimeoutError("document");
    assert.equal(enrichDemarrageTimeout(otherStep, 0), otherStep);
    const cause = new Error("échec réel");
    assert.equal(enrichDemarrageTimeout(cause, 0), cause);
  });
});
