import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import mysql from "mysql2/promise";

const args = new Set(process.argv.slice(2));
const apply = args.has("--apply");
const exportJson = args.has("--export-json");
const allowed = new Set(["--apply", "--export-json"]);
for (const arg of args) if (!allowed.has(arg)) throw new Error(`Option inconnue : ${arg}`);
if (apply && exportJson) throw new Error("Choisis soit --apply, soit --export-json.");

const dataRoot = path.resolve(process.env.DATA_DIR || "./data");
const workspacesRoot = path.join(dataRoot, "Scribe");
const db = await mysql.createConnection({
  host: process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.DB_PORT || 3306),
  database: process.env.DB_NAME || "martinews_scribe",
  user: process.env.DB_USER || "",
  password: process.env.DB_PASSWORD || "",
  charset: "utf8mb4",
  connectTimeout: 10_000,
});

const slug = (value) => String(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim()
  .replace(/[^a-z0-9]+/g, ".").replace(/^\.+|\.+$/g, "") || "x";
const ensureRoot = () => {
  if (!fs.existsSync(workspacesRoot) || !fs.statSync(workspacesRoot).isDirectory()) {
    throw new Error(`Dossier absent : ${workspacesRoot}. Vérifie DATA_DIR avant toute migration.`);
  }
  return fs.realpathSync(workspacesRoot);
};
const validateMeta = (sheetId, meta, source) => {
  if (!/^[a-z0-9.]{1,120}$/.test(sheetId) || slug(sheetId) !== sheetId) throw new Error(`Identifiant de feuille inattendu dans ${source}`);
  if (!meta || typeof meta !== "object" || Array.isArray(meta) || !meta.admin || typeof meta.admin !== "object" || !meta.users || typeof meta.users !== "object" || Array.isArray(meta.users)) {
    throw new Error(`Métadonnées invalides ou incomplètes : ${source}`);
  }
  const sheetName = String(meta.name || sheetId).trim();
  if (!sheetName || sheetName.length > 120) throw new Error(`Nom de feuille invalide : ${source}`);
  return { sheetId, sheetName, meta };
};

try {
  await db.query("SELECT 1 FROM scribe_workspaces LIMIT 0");
  ensureRoot();

  if (exportJson) {
    const [rows] = await db.execute("SELECT sheet_id, meta_json FROM scribe_workspaces ORDER BY sheet_id");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const canonicalRoot = ensureRoot();
    const prepared = rows.map((row) => {
      const sheetId = String(row.sheet_id);
      if (slug(sheetId) !== sheetId || !/^[a-z0-9.]{1,120}$/.test(sheetId)) throw new Error(`Identifiant MariaDB non exportable : ${sheetId}`);
      const meta = JSON.parse(row.meta_json);
      validateMeta(sheetId, meta, `MariaDB:${sheetId}`);
      return { sheetId, meta };
    });
    for (const { sheetId } of prepared) {
      const directory = path.resolve(workspacesRoot, sheetId);
      if (path.dirname(directory) !== workspacesRoot) throw new Error(`Chemin de feuille hors DATA_DIR : ${sheetId}`);
      if (fs.existsSync(directory) && (!fs.lstatSync(directory).isDirectory() || fs.lstatSync(directory).isSymbolicLink())) {
        throw new Error(`Dossier de feuille non sûr : ${directory}`);
      }
      fs.mkdirSync(directory, { recursive: true });
      const realDirectory = fs.realpathSync(directory);
      const relative = path.relative(canonicalRoot, realDirectory);
      if (!relative || relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) {
        throw new Error(`Dossier de feuille hors DATA_DIR : ${directory}`);
      }
      const target = path.join(directory, "_meta.json");
      if (fs.existsSync(target) && (!fs.lstatSync(target).isFile() || fs.lstatSync(target).isSymbolicLink())) {
        throw new Error(`Fichier de métadonnées non sûr : ${target}`);
      }
    }
    let written = 0;
    for (const { sheetId, meta } of prepared) {
      const directory = path.resolve(workspacesRoot, sheetId);
      const target = path.join(directory, "_meta.json");
      if (fs.existsSync(target)) {
        const backup = `${target}.before-mariadb-${stamp}`;
        fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
        console.log(`Sauvegarde JSON existante : ${backup}`);
      }
      const temporary = `${target}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(temporary, `${JSON.stringify(meta, null, 2)}\n`, { flag: "wx", mode: 0o600 });
      fs.renameSync(temporary, target);
      written++;
    }
    console.log(`Export de retour terminé : ${written} espace(s) écrit(s) dans ${workspacesRoot}.`);
    process.exitCode = 0;
  } else {
    const directories = fs.readdirSync(workspacesRoot, { withFileTypes: true }).filter((item) => item.isDirectory());
    const candidates = [];
    const problems = [];
    for (const item of directories) {
      const source = path.join(workspacesRoot, item.name, "_meta.json");
      if (!fs.existsSync(source)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(source, "utf8"));
        candidates.push({ ...validateMeta(item.name, meta, source), source });
      } catch (error) { problems.push(error.message); }
    }
    if (problems.length) throw new Error(`Migration annulée :\n- ${problems.join("\n- ")}`);
    if (!candidates.length) throw new Error(`Aucun _meta.json trouvé sous ${workspacesRoot}; aucune écriture effectuée.`);

    const conflicts = [];
    for (const workspace of candidates) {
      const [existing] = await db.execute("SELECT sheet_id FROM scribe_workspaces WHERE sheet_id = ?", [workspace.sheetId]);
      if (existing.length) conflicts.push(workspace.sheetId);
    }
    if (conflicts.length) throw new Error(`Lignes MariaDB déjà présentes (aucun écrasement effectué) : ${conflicts.join(", ")}`);

    console.log(`${apply ? "Import préparé" : "Simulation seulement"} : ${candidates.length} espace(s), ${candidates.reduce((n, item) => n + Object.keys(item.meta.users).length, 0)} compte(s).`);
    if (!apply) {
      console.log("Aucune ligne n’a été modifiée. Après sauvegarde, relance avec --apply pour importer.");
    } else {
      await db.beginTransaction();
      try {
        for (const workspace of candidates) {
          await db.execute(
            "INSERT INTO scribe_workspaces (sheet_id, sheet_name, meta_json, row_version) VALUES (?, ?, ?, 1)",
            [workspace.sheetId, workspace.sheetName, JSON.stringify(workspace.meta)],
          );
        }
        await db.commit();
        console.log(`Import MariaDB terminé : ${candidates.length} espace(s). Les fichiers JSON d’origine sont conservés.`);
      } catch (error) { await db.rollback(); throw error; }
    }
  }
} finally { await db.end(); }
