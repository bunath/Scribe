// @ts-nocheck — node:test n'a pas de types dans ce projet ; vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const read = (name) => readFileSync(join(dir, name), "utf8");
const srcFiles = () => readdirSync(dir).filter((f) => (f.endsWith(".ts") || f.endsWith(".tsx")) && !f.endsWith(".test.ts"));

// Bug 1 (déc. 2026) : la carte de détail d'un transfert en erreur devenait
// `display: flex` en ligne — la classe de la carte (`transfer-job-error`,
// posée par `transfer-job-${status}`) entrait en collision avec celle de
// l'encadré d'erreur. Résultat : tous les blocs de la carte s'alignaient
// en rangée, le « dernier fichier traité » débordait à droite de l'écran
// et le « 62 % » était coupé. La carte et l'encadré doivent avoir des
// classes distinctes, et aucun sélecteur ne doit remettre la carte en flex.
test("la carte de transfert ne partage plus sa classe avec l'encadré d'erreur", () => {
  const css = read("style-redesign.css");
  const details = read("TransferDetails.tsx");
  // L'encadré d'erreur a sa propre classe.
  assert.match(details, /transfer-job-error-box/, "l'encadré d'erreur doit utiliser transfer-job-error-box");
  assert.doesNotMatch(details, /className="transfer-job-error"/, "l'encadré ne doit plus porter la classe de la carte");
  // Aucun sélecteur ne doit appliquer display/flex à la carte en erreur :
  // seuls les sélecteurs descendant (icône) peuvent mentionner transfer-job-error.
  assert.doesNotMatch(css, /\.transfer-job-error\s*[,{]/, "aucune règle .transfer-job-error directe (elle viserait aussi la carte)");
  assert.match(css, /\.transfer-job-error-box\s*[,{]/, "l'encadré d'erreur doit être stylé par sa propre classe");
  // La carte ne doit jamais déborder horizontalement, même en fenêtre étroite.
  assert.match(css, /\.transfer-job-card\s*\{[^}]*min-width:\s*0/, "la carte doit pouvoir rétrécir (min-width: 0)");
  assert.match(css, /\.transfer-current-file\s*\{[^}]*min-width:\s*0/, "la ligne du fichier courant doit pouvoir rétrécir (min-width: 0)");
});

// Le chemin long du fichier courant est tronqué avec ellipsis, mais le
// chemin complet doit rester accessible au survol (title).
test("le chemin long du fichier courant est tronqué avec le chemin complet en title", () => {
  const details = read("TransferDetails.tsx");
  assert.match(details, /<b title=\{transfer\.name\}>/, "le nom du fichier courant doit porter title={transfer.name}");
});

// Bug 2 (déc. 2026) : les confirm() natives mettaient du temps à s'ouvrir
// et, pendant ce temps, l'utilisateur pouvait spammer le bouton qui les
// avait déclenchées. Toutes sont remplacées par la modale in-app
// (useConfirm dans confirm-dialog.tsx).
test("aucun confirm() natif ne subsiste dans le front", () => {
  const offenders = [];
  for (const file of srcFiles()) {
    const content = read(file);
    // `confirm()` natif : premier argument une chaîne (`confirm("…")` ou
    // confirm(`…`)). Les appels au hook sont `confirm({ title, … })` —
    // ils ne doivent pas être comptés ici.
    const hits = [...content.matchAll(/(?<![A-Za-z0-9_$.])confirm\s*\(\s*["'`]/g)];
    if (file !== "confirm-dialog.tsx" && hits.length) offenders.push(`${file} (${hits.length})`);
  }
  assert.deepEqual(offenders, [], `confirm() natif encore présent : ${offenders.join(", ")}`);
  for (const file of ["Files.tsx", "Admin.tsx", "Corrections.tsx", "WordCanvasEditor.tsx", "App.tsx"]) {
    assert.match(read(file), /useConfirm|confirm-dialog/, `${file} doit utiliser la modale in-app`);
  }
});
