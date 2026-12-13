// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (node --test).
import test from "node:test";
import assert from "node:assert/strict";
// Extension explicite : sans elle, node --test ne résout pas l'import TypeScript (ERR_MODULE_NOT_FOUND).
import { describeFolderSizeError, FOLDER_SIZE_SERVER_TOO_OLD } from "./folder-size-error.ts";

const withStatus = (status: number | undefined, message: string, code?: string) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

test("404 « Erreur 404 » (ancien serveur, page HTML d'Express) → serveur trop ancien", () => {
  const message = describeFolderSizeError(withStatus(404, "Erreur 404"));
  assert.equal(message, FOLDER_SIZE_SERVER_TOO_OLD);
  assert.match(message, /trop ancien/);
  assert.match(message, /systemctl restart martinews-scribe/);
  assert.match(message, /fonctionne normalement/);
});

test("404 du handler JSON « Route inconnue » (serveur avec le handler mais sans /api/size) → même message", () => {
  const message = describeFolderSizeError(withStatus(404, "Route inconnue : mets à jour le serveur Scribe puis redémarre-le"));
  assert.equal(message, FOLDER_SIZE_SERVER_TOO_OLD);
});

test("404 « Dossier introuvable » (dossier supprimé entre-temps) → conservé tel quel, pas de bandeau", () => {
  assert.equal(describeFolderSizeError(withStatus(404, "Dossier introuvable")), null);
});

test("code stable (serveur à jour) : folder_not_found → rien, unknown_route → serveur trop ancien", () => {
  assert.equal(describeFolderSizeError(withStatus(404, "Dossier introuvable", "folder_not_found")), null);
  assert.equal(describeFolderSizeError(withStatus(404, "Route inconnue : mets à jour le serveur Scribe puis redémarre-le", "unknown_route")), FOLDER_SIZE_SERVER_TOO_OLD);
  // Le code prime sur le texte : un message reformulé ne change rien.
  assert.equal(describeFolderSizeError(withStatus(404, "message reformulé", "folder_not_found")), null);
  assert.equal(describeFolderSizeError(withStatus(404, "message reformulé", "unknown_route")), FOLDER_SIZE_SERVER_TOO_OLD);
});

test("les autres erreurs ne sont pas concernées", () => {
  assert.equal(describeFolderSizeError(withStatus(500, "Erreur 500")), null);
  assert.equal(describeFolderSizeError(withStatus(undefined, "Serveur injoignable")), null);
});
