// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { markdownToHtml } from "./markdown";

describe("markdownToHtml (rendu des notes de version)", () => {
  test("un # Titre devient un h1 et un **gras** devient du gras, sans # ni ** visibles", () => {
    const html = markdownToHtml("# Notes de version\n\n## 1.1.0\n\n- **Nouvel onglet** : changer son mot de passe.\n");
    assert.match(html, /<h1>Notes de version<\/h1>/);
    assert.match(html, /<h2>1\.1\.0<\/h2>/);
    assert.match(html, /<ul>[\s\S]*<li><strong>Nouvel onglet<\/strong> : changer son mot de passe\.<\/li>[\s\S]*<\/ul>/);
    assert.doesNotMatch(html, /[#*]{1,2}(?![^<]*>)/); // aucun # ni ** restant dans le texte rendu
    assert.doesNotMatch(html, /# Notes|## 1\.1\.0|\*\*/);
  });

  test("un paragraphe simple et du `code` sont rendus, sans balise injectée", () => {
    const html = markdownToHtml("Un texte simple avec `src-tauri/target/`.\n");
    assert.match(html, /<p>Un texte simple avec <code>src-tauri\/target\/<\/code>\.<\/p>/);
  });

  test("le HTML du texte est échappé : pas d'injection", () => {
    const html = markdownToHtml("# Titre <script>alert(1)</script>\n\n- **x** <img src=x onerror=alert(1)>\n");
    assert.doesNotMatch(html, /<script|<img/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  });

  test("les lignes vides ne produisent pas de paragraphes vides", () => {
    const html = markdownToHtml("# Titre\n\n\n- a\n\n- b\n");
    assert.doesNotMatch(html, /<p><\/p>/);
    assert.match(html, /<li>a<\/li>/);
    assert.match(html, /<li>b<\/li>/);
  });
});
