// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (node --test).
import test from "node:test";
import assert from "node:assert/strict";
import { describeFileAccessError, formatSkippedNotice, isAbortError, noFileCollectedError } from "./transfer-errors";

const notFound = () => {
  const error = new Error("A requested file or directory could not be found at the time an operation was processed.");
  error.name = "NotFoundError";
  return error;
};

test("NotFoundError (message brut de l'issue #3) devient un message français actionnable", () => {
  const message = describeFileAccessError(notFound(), "devoir.docx");
  assert.match(message, /introuvable/);
  assert.match(message, /déplacé, renommé ou supprimé/);
  assert.match(message, /Choisis-le de nouveau/);
  assert.doesNotMatch(message, /could not be found/);
});

test("le message anglais brut est reconnu même sans name NotFoundError", () => {
  const message = describeFileAccessError(new Error("A requested file or directory could not be found at the time an operation was processed."), "a/b.txt");
  assert.match(message, /introuvable/);
});

test("refus d'accès, quota et accès expiré ont chacun leur piste d'action", () => {
  const denied = new Error("x"); denied.name = "NotAllowedError";
  assert.match(describeFileAccessError(denied, "f.txt"), /refusé par le navigateur/);
  const quota = new Error("x"); quota.name = "QuotaExceededError";
  assert.match(describeFileAccessError(quota, "f.txt"), /espace de stockage/);
  const expired = new Error("x"); expired.name = "InvalidStateError";
  assert.match(describeFileAccessError(expired, "f.txt"), /expiré/);
});

test("isAbortError ne confond pas une annulation utilisateur avec un fichier mort", () => {
  const abort = new Error("x"); abort.name = "AbortError";
  assert.equal(isAbortError(abort), true);
  assert.equal(isAbortError(notFound()), false);
});

test("formatSkippedNotice résume 1 puis N fichiers ignorés", () => {
  assert.equal(formatSkippedNotice([]), null);
  assert.match(formatSkippedNotice([{ path: "a.txt", reason: "r" }]) || "", /1 fichier ignoré/);
  const many = formatSkippedNotice([
    { path: "a", reason: "r1" }, { path: "b", reason: "r2" },
    { path: "c", reason: "r3" }, { path: "d", reason: "r4" },
  ]) || "";
  assert.match(many, /4 fichiers ignorés/);
  assert.match(many, /et 1 autre/);
});

test("noFileCollectedError : dossier vide, un seul fichier mort, plusieurs fichiers morts", () => {
  assert.equal(noFileCollectedError([]).message, "Ce dossier ne contient aucun fichier.");
  assert.match(noFileCollectedError([{ path: "a", reason: "raison A" }]).message, /raison A/);
  assert.match(noFileCollectedError([
    { path: "a", reason: "r1" }, { path: "b", reason: "r2" },
  ]).message, /aucun des 2 fichiers/);
});
