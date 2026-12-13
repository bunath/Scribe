// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";

const { convertTextFileToDocx } = await import("./convert-text-file");

const never = () => new Promise(() => {});
const fakeDocx = (marker: string) => new Blob([marker], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });

test("un petit .txt devient un DOCX avec le bon nom", async () => {
  const seen: string[] = [];
  const file = new File(["Bonjour\nMonde"], "note.txt", { type: "text/plain" });
  const { docx, name } = await convertTextFileToDocx(file, {
    importHtml: async (html) => { seen.push(html); return "modele"; },
    toDocx: async (model) => { assert.equal(model, "modele"); return fakeDocx("docx"); },
  });
  assert.equal(name, "note.docx");
  assert.equal(await docx.text(), "docx");
  assert.match(seen[0], /<p>Bonjour<\/p>.*<p>Monde<\/p>/);
});

test("un .html garde son contenu sans la coquille <body>", async () => {
  const seen: string[] = [];
  const file = new File(["<html><head><title>t</title></head><body><p>Salut</p></body></html>"], "page.html", { type: "text/html" });
  await convertTextFileToDocx(file, {
    importHtml: async (html) => { seen.push(html); return "modele"; },
    toDocx: async () => fakeDocx("docx"),
  });
  assert.equal(seen[0], "<p>Salut</p>");
});

test("une conversion qui ne répond jamais : erreur bornée avec le nom du fichier", { timeout: 8000 }, async () => {
  const file = new File(["texte"], "lent.txt", { type: "text/plain" });
  const started = Date.now();
  await assert.rejects(
    convertTextFileToDocx(file, { importHtml: never, toDocx: async () => fakeDocx("docx"), timeoutMs: 100 }),
    /lent\.txt.*trop de temps|trop de temps.*lent\.txt/,
  );
  assert.ok(Date.now() - started < 5000, "la conversion ne doit pas attendre indéfiniment");
});

test("une création de DOCX qui ne répond jamais : erreur bornée", { timeout: 8000 }, async () => {
  const file = new File(["texte"], "lent.txt", { type: "text/plain" });
  await assert.rejects(
    convertTextFileToDocx(file, { importHtml: async () => "modele", toDocx: never, timeoutMs: 100 }),
    /trop de temps/,
  );
});

test("une annulation pendant la conversion : rejet immédiat", { timeout: 8000 }, async () => {
  const file = new File(["texte"], "annule.txt", { type: "text/plain" });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(
    convertTextFileToDocx(file, { importHtml: never, toDocx: never, signal: controller.signal, timeoutMs: 10_000 }),
    /interrompu/i,
  );
});

test("un fichier déjà annulé avant de commencer : rejet sans rien convertir", async () => {
  const file = new File(["texte"], "annule.txt", { type: "text/plain" });
  const controller = new AbortController();
  controller.abort();
  let called = false;
  await assert.rejects(
    convertTextFileToDocx(file, {
      importHtml: async () => { called = true; return "modele"; },
      toDocx: async () => fakeDocx("docx"),
      signal: controller.signal,
    }),
    /interrompu/i,
  );
  assert.equal(called, false);
});
