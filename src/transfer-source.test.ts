// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (node --test).
import test from "node:test";
import assert from "node:assert/strict";
import { collectFilesFromDirectory, collectFilesFromHandles, filesFromSavedSource, sourcePermission } from "./transfer-source";

const notFoundError = () => {
  const error = new Error("A requested file or directory could not be found at the time an operation was processed.");
  error.name = "NotFoundError";
  return error;
};
const fileHandle = (name: string, content = "x") => ({
  kind: "file", name,
  getFile: async () => new File([content], name),
  queryPermission: async () => "granted",
});
const deadHandle = (name: string) => ({
  kind: "file", name,
  getFile: async () => { throw notFoundError(); },
  queryPermission: async () => { throw notFoundError(); },
});
const dirHandle = (name: string, entries: Array<[string, unknown]>) => ({
  kind: "directory", name,
  entries: async function* () { for (const entry of entries) yield entry; },
  queryPermission: async () => "granted",
});

test("un seul fichier mort n'empêche plus l'import des autres (cas de l'issue #3)", async () => {
  const { files, skipped } = await collectFilesFromHandles([
    fileHandle("ok.docx"), deadHandle("deplace.docx"), fileHandle("autre.txt"),
  ]);
  assert.equal(files.length, 2);
  assert.deepEqual(files.map((f) => f.name), ["ok.docx", "autre.txt"]);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].path, "deplace.docx");
  assert.match(skipped[0].reason, /introuvable/);
  assert.doesNotMatch(skipped[0].reason, /could not be found/);
});

test("parcours de dossier : fichiers imbriqués collectés avec leur chemin, fichier mort ignoré", async () => {
  const root = dirHandle("dossier", [
    ["a.txt", fileHandle("a.txt")],
    ["sous", dirHandle("sous", [["b.txt", fileHandle("b.txt")], ["mort.txt", deadHandle("mort.txt")]])],
  ]);
  const { files, skipped } = await collectFilesFromDirectory(root, "dossier");
  assert.equal(files.length, 2);
  assert.equal(files[1].webkitRelativePath, "dossier/sous/b.txt");
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].path, "dossier/sous/mort.txt");
});

test("dossier supprimé pendant le parcours : les fichiers déjà lus sont gardés", async () => {
  const root = {
    kind: "directory", name: "dossier",
    entries: async function* () {
      yield ["a.txt", fileHandle("a.txt")];
      throw notFoundError();
    },
    queryPermission: async () => "granted",
  };
  const { files, skipped } = await collectFilesFromDirectory(root, "dossier");
  assert.equal(files.length, 1);
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].reason, /introuvable/);
});

test("reprise : source partiellement morte, et source entièrement morte (allDead)", async () => {
  const partial = await filesFromSavedSource({
    id: "1", kind: "files", name: "2 fichiers",
    handles: [fileHandle("ok.docx"), deadHandle("mort.docx")],
  });
  assert.equal(partial.files.length, 1);
  assert.equal(partial.allDead, false);

  const dead = await filesFromSavedSource({
    id: "2", kind: "folder", name: "dossier",
    handles: [dirHandle("dossier", [["mort.txt", deadHandle("mort.txt")]])],
  });
  assert.equal(dead.files.length, 0);
  assert.equal(dead.allDead, true);
});

test("sourcePermission : un handle mort ne fait pas échouer la vérification des autres", async () => {
  const state = await sourcePermission({
    id: "3", kind: "files", name: "2 fichiers",
    handles: [fileHandle("ok.docx"), deadHandle("mort.docx")],
  });
  assert.equal(state, "prompt");
});
