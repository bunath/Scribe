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

// Alignement (déc. 2026, v1.1.0) : la roue dentée Paramètres n'était pas
// centrée dans sa boîte. Cause : `.app-titlebar>button` (min-height 36 px,
// padding 7px 13px, spécificité 0,1,1) battait `.settings-gear` (0,1,0) —
// la boîte devenait rectangulaire et l'icône n'était plus centrée dedans,
// ni alignée verticalement avec « Déconnexion » (36 px de haut).
test("la roue dentée est un carré 36x36 centré, aligné avec Déconnexion", () => {
  const css = read("style.css");
  const gear = /\.app-titlebar>button\.settings-gear\s*\{[^}]*\}/.exec(css);
  assert.ok(gear, "une règle .app-titlebar>button.settings-gear doit exister (spécificité > .app-titlebar>button)");
  assert.match(gear[0], /width:\s*36px/, "la roue doit faire 36 px de large");
  assert.match(gear[0], /height:\s*36px/, "la roue doit faire 36 px de haut");
  assert.match(gear[0], /min-height:\s*36px/, "la roue doit garder 36 px de haut minimum");
  assert.match(gear[0], /padding:\s*0/, "la roue ne doit pas reprendre le padding 7px 13px des boutons de l'en-tête");
  assert.match(gear[0], /align-self:\s*center/, "la roue doit être centrée verticalement dans l'en-tête");
  const svg = /\.app-titlebar>button\.settings-gear svg\s*\{[^}]*\}/.exec(css);
  assert.ok(svg, "une règle pour le svg de la roue doit exister");
  assert.match(svg[0], /display:\s*block/, "le svg ne doit pas être en ligne (décalage de ligne de base)");
  assert.match(svg[0], /width:\s*18px/, "l'icône doit faire 18 px de large");
  assert.match(svg[0], /height:\s*18px/, "l'icône doit faire 18 px de haut");
});

// Recherche (déc. 2026, v1.1.0) : la boîte « Rechercher dans ce dossier… »
// affichait la loupe centrée en haut et le placeholder en dessous, à gauche.
// Cause : `.search-box` est un <label>, et la règle globale
// `label{display:flex;flex-direction:column}` (style.css:16) s'appliquait —
// `.search-box` redéclarait `display:flex` mais jamais `flex-direction`,
// donc la loupe et le champ s'empilaient en colonne au lieu d'être en ligne.
// Le champ gardait aussi `width:100%` (règle globale des inputs) et
// `min-width:auto`, ce qui l'empêchait de rétrécir dans la boîte.
test("la barre de recherche est en ligne : loupe à gauche, champ sur la même ligne", () => {
  const css = read("style.css");
  assert.match(css, /\.search-box\s*\{[^}]*flex-direction:\s*row/, "la boîte de recherche doit être en ligne, pas en colonne comme les autres <label>");
  assert.match(css, /\.search-box\s*\{[^}]*align-items:\s*center/, "loupe et champ doivent être centrés verticalement");
  assert.match(css, /\.search-box input\s*\{[^}]*flex:\s*1/, "le champ doit prendre la largeur restante");
  assert.match(css, /\.search-box input\s*\{[^}]*min-width:\s*0/, "le champ doit pouvoir rétrécir dans la boîte");
  assert.match(css, /\.search-box input\s*\{[^}]*width:\s*auto/, "le champ ne doit pas garder width:100% (règle globale des inputs)");
  assert.match(css, /\.search-box svg\s*\{[^}]*flex:\s*0 0 auto/, "la loupe ne doit pas rétrécir");
});

// Même cause que la recherche : « Modification autorisée » était décalé
// par rapport à l'en-tête du tableau, car `.file-list-head` avait un
// padding horizontal de 4 px alors que `.file-list-columns` en a 12 px.
test("« Modification autorisée » est aligné avec l'en-tête du tableau", () => {
  const css = read("style.css");
  assert.match(css, /\.file-list-head\s*\{[^}]*padding:\s*0 12px/, "l'en-tête de liste doit avoir le même padding horizontal (12 px) que les colonnes du tableau");
});
