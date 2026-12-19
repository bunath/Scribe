import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "work", "openreel-video");
const work = path.dirname(source);
const patch = path.join(root, "patches", "openreel-scribe.patch");
const toolsRoot = path.join(root, "public", "tools");
const destination = path.join(toolsRoot, "openreel");
const marker = path.join(root, "outputs", "openreel-build.sha256");
const commit = "ba936fc9e678e7f86aab7083f99747370d65b180";
const repository = "https://github.com/bunath/videoscribe.git";
const force = process.argv.includes("--force");
const buildSignature = createHash("sha256").update(commit).update(readFileSync(patch)).digest("hex");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: options.cwd || root, env: options.env || process.env, stdio: "inherit", shell: process.platform === "win32" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} a échoué (${result.status ?? "signal"}).`);
}

function git(args) {
  const result = spawnSync("git", ["-C", source, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} a échoué : ${result.stderr.trim()}`);
  return result.stdout.trim();
}

function hasPatchApplied() {
  const reverse = spawnSync("git", ["-C", source, "apply", "--reverse", "--check", patch], { stdio: "ignore" });
  return reverse.status === 0;
}

function ensureSource() {
  if (!existsSync(path.join(source, ".git"))) {
    if (existsSync(source)) throw new Error(`Le dossier ${source} existe mais n’est pas un dépôt Git. Il n’a pas été modifié.`);
    mkdirSync(work, { recursive: true });
    run("git", ["clone", "--no-checkout", repository, source]);
    git(["checkout", "--detach", commit]);
  }
  if (!existsSync(path.join(source, "package.json"))) throw new Error(`Le dépôt OpenReel est incomplet : ${source}`);
  if (git(["rev-parse", "HEAD"]) !== commit) {
    // Le clone local est sur un autre commit (ex. après un git pull qui a
    // changé le commit épinglé) : on bascule automatiquement dessus au lieu
    // d'échouer et d'obliger à supprimer le dossier à la main.
    console.log(`OpenReel est sur un autre commit, bascule vers ${commit}...`);
    const fetch = spawnSync("git", ["-C", source, "fetch", "origin"], { stdio: "ignore" });
    const checkout = fetch.status === 0 ? spawnSync("git", ["-C", source, "checkout", "--detach", commit], { stdio: "ignore" }) : null;
    if (!checkout || checkout.status !== 0) {
      console.log("Bascule impossible, re-clonage du dépôt...");
      rmSync(source, { recursive: true, force: true });
      run("git", ["clone", "--no-checkout", repository, source]);
      git(["checkout", "--detach", commit]);
    }
  }
  // La branche clipchamp-redesign contient déjà l'intégration Scribe
  // (fichiers scribe-embed.ts / scribe-package.ts présents) : le patch
  // ne s'applique plus ni à l'endroit ni à l'envers sur ce code, on le saute.
  if (existsSync(path.join(source, "apps", "web", "src", "scribe-embed.ts"))) return;
  if (!existsSync(patch)) throw new Error(`Le patch Scribe est absent : ${patch}`);
  if (hasPatchApplied()) return;
  const check = spawnSync("git", ["-C", source, "apply", "--check", patch], { stdio: "inherit" });
  if (check.status !== 0) throw new Error("Le patch Scribe ne correspond pas à cette source. Les changements locaux sont conservés.");
  git(["apply", patch]);
}

function publish(sourceDirectory) {
  const expectedPrefix = `${toolsRoot}${path.sep}`.toLowerCase();
  const resolved = path.resolve(destination);
  if (!resolved.toLowerCase().startsWith(expectedPrefix)) throw new Error(`Dossier de publication inattendu : ${resolved}`);
  if (!existsSync(path.join(sourceDirectory, "index.html"))) throw new Error("Le build OpenReel est incomplet; aucun fichier publié.");
  let backup = "";
  if (existsSync(destination)) {
    const backupRoot = path.join(root, "outputs", "video-tool-backups");
    mkdirSync(backupRoot, { recursive: true });
    backup = path.join(backupRoot, `openreel-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    if (existsSync(backup)) throw new Error(`La sauvegarde existe déjà : ${backup}`);
    renameSync(destination, backup);
  }
  try {
    mkdirSync(destination, { recursive: true });
    for (const name of readdirSync(sourceDirectory)) cpSync(path.join(sourceDirectory, name), path.join(destination, name), { recursive: true, force: true });
    const license = path.join(source, "LICENSE");
    if (existsSync(license)) cpSync(license, path.join(destination, "LICENSE"));
  } catch (error) {
    rmSync(destination, { recursive: true, force: true });
    if (backup && existsSync(backup)) renameSync(backup, destination);
    throw error;
  }
}

if (!force && existsSync(path.join(destination, "index.html")) && existsSync(path.join(destination, "assets")) && readdirSync(path.join(destination, "assets")).length > 0 && existsSync(marker) && readFileSync(marker, "utf8").trim() === buildSignature) {
  console.log("OpenReel est déjà prêt dans public/tools/openreel.");
  process.exit(0);
}

ensureSource();
if (!existsSync(path.join(source, "apps", "web", "node_modules", ".bin", process.platform === "win32" ? "vite.cmd" : "vite")) ||
    !existsSync(path.join(source, "packages", "core", "node_modules", ".bin", process.platform === "win32" ? "asc.cmd" : "asc"))) {
  run("pnpm", ["install", "--ignore-scripts", "--frozen-lockfile"], { cwd: source });
}

const env = { ...process.env, VITE_SCRIBE_EMBEDDED: "1", VITE_SCRIBE_BASE: "./" };
run("pnpm", ["build"], { cwd: source, env });
const dist = path.join(source, "apps", "web", "dist");
if (!existsSync(dist) || !statSync(dist).isDirectory()) throw new Error("Le build OpenReel n’a pas créé apps/web/dist.");
publish(dist);
mkdirSync(path.dirname(marker), { recursive: true });
writeFileSync(marker, `${buildSignature}\n`, "utf8");
console.log("OpenReel est intégré dans public/tools/openreel. Le serveur distant ne sert que l’API et les fichiers.");

