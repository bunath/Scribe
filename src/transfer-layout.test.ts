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

// Bug 2 suite (déc. 2026) : « tous les popups » — les 2 prompt() natifs
// restants (renommer dans Files.tsx, motif de refus dans
// WordCanvasEditor.tsx) sont remplacés par une modale de saisie in-app
// (usePrompt dans confirm-dialog.tsx). Objectif : zéro popup natif
// (confirm / prompt / alert) dans le front.
test("aucun prompt() ni alert() natif ne subsiste dans le front", () => {
  const offenders = [];
  for (const file of srcFiles()) {
    const content = read(file);
    // Appels natifs : prompt("…") / alert("…"). Les usages du hook sont
    // `prompt({ title, … })` — ils ne doivent pas être comptés ici. La
    // chaîne "prompt" de Files.tsx (permission de la source mémorisée)
    // n'est pas un appel et n'est pas comptée non plus.
    const hits = [...content.matchAll(/(?<![A-Za-z0-9_$.])(?:prompt|alert)\s*\(\s*["'`]/g)];
    if (hits.length) offenders.push(`${file} (${hits.length})`);
  }
  assert.deepEqual(offenders, [], `popup natif encore présent : ${offenders.join(", ")}`);
  assert.match(read("confirm-dialog.tsx"), /export function usePrompt/, "confirm-dialog.tsx doit exposer usePrompt");
  for (const file of ["Files.tsx", "WordCanvasEditor.tsx"]) {
    assert.match(read(file), /usePrompt/, `${file} doit utiliser la modale de saisie in-app`);
  }
});

test("la modale de saisie gère vide et annulation comme le prompt natif", () => {
  const dialog = read("confirm-dialog.tsx");
  // Annuler (Échap / clic dehors) résout à null, comme prompt() natif.
  assert.match(dialog, /resolve\(null\)/, "annuler la saisie doit résoudre à null");
  // Le renommage refuse une valeur vide ou inchangée (l'ancien code
  // faisait `if (n && n !== path)`) ; le motif de refus, facultatif,
  // autorise le vide (l'ancien code envoyait alors "").
  assert.match(dialog, /allowEmpty/, "la modale doit distinguer valeur vide autorisée ou non");
  assert.match(read("Files.tsx"), /prompt\(\{[^}]*initialValue: path/, "le renommage doit pré-remplir le chemin actuel");
  assert.match(read("WordCanvasEditor.tsx"), /allowEmpty: true/, "le motif de refus doit autoriser le champ vide");
  // Le bouton qui a déclenché la saisie est désactivé tant qu'elle est ouverte.
  assert.match(read("Files.tsx"), /disabled=\{prompting\}/, "le bouton Renommer doit être désactivé pendant la saisie");
  assert.match(read("WordCanvasEditor.tsx"), /disabled=\{prompting\}/, "le bouton Refuser doit être désactivé pendant la saisie");
});
// Reprise (déc. 2026) : le navigateur redemande l'accès à chaque visite
// si l'utilisateur a choisi « Autoriser cette fois » — les handles
// survivent dans IndexedDB, pas les permissions (Chrome 122+ : seule
// « Autoriser à chaque visite » persiste). Le bandeau doit le dire
// explicitement, et un retour "prompt" (fenêtre fermée sans choisir)
// ne doit pas basculer la reprise vers « rechoisir la source ».
test("la reprise guide vers « Autoriser à chaque visite » et ne bascule pas en re-sélection sur un simple \"prompt\"", () => {
  const files = read("Files.tsx");
  assert.match(files, /Autoriser à chaque visite/, "le bandeau doit nommer « Autoriser à chaque visite »");
  // Le texte du conseil vit dans transfer-source.ts (constante
  // PERSISTENT_PERMISSION_HINT) et Files.tsx l'utilise.
  assert.match(read("transfer-source.ts"), /ne vaut que pour cette visite/, "le conseil doit dire que « cette fois » ne persiste pas");
  assert.match(read("transfer-source.ts"), /redemandera l'accès/, "le conseil doit dire que le navigateur redemandera l'accès");
  assert.match(files, /PERSISTENT_PERMISSION_HINT/, "Files.tsx doit utiliser le conseil sur la permission persistante");
  // Le bouton « Autoriser et reprendre » ne s'affiche que quand la source
  // mémorisée est utilisable ; sinon on propose de rechoisir la source.
  assert.match(files, /savedSourceUsable/, "le bandeau doit distinguer source mémorisée utilisable ou non");
  // Un "prompt" (fenêtre fermée sans choisir) garde le bandeau de reprise,
  // seul un refus explicite propose de rechoisir la source.
  assert.match(files, /permission === "prompt"/, "la reprise doit traiter le retour \"prompt\" à part");
  const resume = files.slice(files.indexOf("const resumeSavedTransfer"));
  assert.doesNotMatch(resume.slice(0, resume.indexOf("const files = await filesFromSavedSource")), /setResumeNeedsReselect\(true\)[^}]*permission === "prompt"|permission === "prompt"[^}]*setResumeNeedsReselect\(true\)/, "un retour \"prompt\" ne doit pas proposer de rechoisir la source");
});

// Dans Tauri, le sélecteur persistant est désactivé : la WebView Chromium
// expose showDirectoryPicker et affiche la fenêtre native de permission
// du navigateur, sans réglage « à chaque visite » côté Tauri.
test("le sélecteur persistant est désactivé dans Tauri", () => {
  const source = read("transfer-source.ts");
  assert.match(source, /__TAURI_INTERNALS__/, "transfer-source doit détecter Tauri");
  assert.match(source, /supportsPersistentFilePicker[\s\S]*inTauri|inTauri[\s\S]*supportsPersistent/, "le sélecteur persistant doit tenir compte de Tauri");
});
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
