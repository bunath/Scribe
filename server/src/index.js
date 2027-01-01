// Martinews Scribe — serveur : comptes, fichiers, partages, corrections, notifications Brevo.
import express from "express";
import cors from "cors";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import mysql from "mysql2/promise";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  acquireLock, checkSave, createCollabStore, docKey,
  heartbeatLock, leavePresence, listPresence, liveLock, pruneExpired, touchPresence,
} from "./collab.js";
import { referencedScribePaths } from "./video-project-refs.js";

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const DATA = path.resolve(process.env.DATA_DIR || "./data");
const PRESENCE_API_URL = process.env.PRESENCE_API_URL || "http://127.0.0.1:5100/";
const ROOT = path.join(DATA, "Scribe");
fs.mkdirSync(ROOT, { recursive: true });
const UPLOADS = path.join(DATA, ".uploads");
// Copies figées des soumissions en correction : un dossier par partage, sous le dossier de la feuille.
// La copie ne dépend plus du fichier vivant : suppression, renommage ou remplacement de la source
// ne font plus disparaître le document à corriger.
const SUBMISSIONS = ".submissions";
const MAX_SUBMISSION_SNAPSHOT_BYTES = 20 * 1024 * 1024;
const submissionDir = (sheet, shareId) => path.join(sheetDir(sheet), SUBMISSIONS, shareId);
const submissionFile = (sheet, share) => (share?.submission?.file ? path.join(submissionDir(sheet, share.id), share.submission.file) : null);
function takeSubmissionSnapshot(sheet, share, liveAbs) {
  const at = Date.now();
  const stat = fs.statSync(liveAbs);
  // Au-delà du plafond, l'envoi reste possible mais sans copie figée (comportement historique).
  if (stat.size > MAX_SUBMISSION_SNAPSHOT_BYTES) return { at, size: stat.size, file: null, snapshotMissing: "too-large" };
  const dir = submissionDir(sheet, share.id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.basename(share.path);
  fs.copyFileSync(liveAbs, path.join(dir, file));
  fs.chmodSync(path.join(dir, file), 0o600);
  return { at, size: stat.size, file };
}
function removeSubmissionSnapshot(sheet, share) {
  fs.rmSync(submissionDir(sheet, share.id), { recursive: true, force: true });
}
const MAX_FILE_BYTES = Number(process.env.MAX_FILE_BYTES || 200 * 1024 ** 3);
const MIN_FREE_BYTES = Number(process.env.MIN_FREE_BYTES || 2 * 1024 ** 3);
const HISTORY_DAYS = 21;
const secretFile = path.join(DATA, ".jwt-secret");
const JWT_SECRET =
  process.env.JWT_SECRET ||
  (fs.existsSync(secretFile)
    ? fs.readFileSync(secretFile, "utf8")
    : (() => { const s = crypto.randomBytes(48).toString("hex"); fs.writeFileSync(secretFile, s, { mode: 0o600 }); return s; })());

const slug = (s) =>
  String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, ".").replace(/^\.+|\.+$/g, "") || "x";
// Erreur HTTP : `code` stable (déc. 2026) pour que le front décide sur le
// statut et le code, jamais sur le texte du message — le message reste
// français et lisible, mais il peut être reformulé sans rien casser.
// Sans code explicite, le handler d'erreurs dérive `http_<statut>`.
const fail = (status, error, code) => Object.assign(new Error(error), { status, ...(code ? { code } : {}) });
const sheetDir = (sheet) => path.join(ROOT, slug(sheet));
const pool = mysql.createPool({
  host: process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.DB_PORT || 3306),
  database: process.env.DB_NAME || "martinews_scribe",
  user: process.env.DB_USER || "",
  password: process.env.DB_PASSWORD || "",
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  charset: "utf8mb4",
});
const loadMeta = async (sheet) => {
  const [rows] = await pool.execute("SELECT meta_json, row_version FROM scribe_workspaces WHERE sheet_id = ?", [slug(sheet)]);
  if (!rows.length) return null;
  const meta = JSON.parse(rows[0].meta_json);
  Object.defineProperty(meta, "_dbVersion", { value: Number(rows[0].row_version), writable: true, enumerable: false });
  return meta;
};
const saveMeta = async (sheet, meta) => {
  const id = slug(sheet), name = String(meta.name || sheet).slice(0, 120), json = JSON.stringify(meta);
  if (meta._dbVersion == null) {
    try {
      await pool.execute("INSERT INTO scribe_workspaces (sheet_id, sheet_name, meta_json, row_version) VALUES (?, ?, ?, 1)", [id, name, json]);
      Object.defineProperty(meta, "_dbVersion", { value: 1, writable: true, enumerable: false });
    } catch (e) {
      if (e.code === "ER_DUP_ENTRY") throw fail(409, "Un espace existe déjà pour cette feuille");
      throw e;
    }
    return;
  }
  const [result] = await pool.execute(
    "UPDATE scribe_workspaces SET sheet_name = ?, meta_json = ?, row_version = row_version + 1 WHERE sheet_id = ? AND row_version = ?",
    [name, json, id, Number(meta._dbVersion)],
  );
  if (result.affectedRows !== 1) throw fail(409, "Cette feuille vient d'être modifiée. Recharge la page puis réessaie.");
  meta._dbVersion = Number(meta._dbVersion) + 1;
};
const code6 = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
const rid = () => crypto.randomBytes(8).toString("hex");

// Un chemin relatif reste toujours dans sa racine (pas de ../, pas de fichiers cachés).
function safeJoin(base, rel = "") {
  const parts = String(rel).split(/[\\/]+/).filter((p) => p && p !== ".");
  if (parts.some((p) => p === ".." || p.startsWith("."))) throw fail(400, "Chemin invalide");
  const abs = path.join(base, ...parts);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw fail(400, "Chemin invalide");
  return abs;
}

// ── Brevo ────────────────────────────────────────────────────────────────
async function mail(to, subject, html) {
  if (!process.env.BREVO_API_KEY || !process.env.BREVO_SENDER_EMAIL || !to) return;
  try {
    const response = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": process.env.BREVO_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({
        sender: { email: process.env.BREVO_SENDER_EMAIL, name: process.env.BREVO_SENDER_NAME || "Martinews Scribe" },
        to: [{ email: to }], subject, htmlContent: html,
      }),
    });
    if (!response.ok) console.error(`[brevo] HTTP ${response.status}`);
  } catch (e) { console.error("[brevo]", e.message); }
}
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ── Anti force brute (par IP + identifiant) ──────────────────────────────
const attempts = new Map();
function throttle(key) {
  const now = Date.now();
  const a = (attempts.get(key) || []).filter((t) => now - t < 10 * 60_000);
  if (a.length >= 10) throw fail(429, "Trop d'essais, réessaie dans quelques minutes");
  a.push(now); attempts.set(key, a);
}

const app = express();
app.use(cors({ origin: process.env.CORS_ORIGINS && process.env.CORS_ORIGINS !== "*" ? process.env.CORS_ORIGINS.split(",") : true }));
const jsonBody = express.json({ limit: "2mb" });
app.use((req, res, next) => {
  // PUT /api/correction a son propre parseur JSON (voir plus bas) : la
  // correction envoie deux copies du document sérialisé (base + html), et un
  // DOCX avec images dépasse vite la limite globale de 2 Mo.
  if (req.method === "PUT" && req.path === "/api/correction") return next();
  return jsonBody(req, res, next);
});
app.disable("x-powered-by");
app.use((_req, res, next) => { res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Referrer-Policy", "no-referrer"); next(); });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

// ── Authentification ─────────────────────────────────────────────────────
function auth(req, _res, next) {
  const h = req.headers.authorization;
  const t = h && h.startsWith("Bearer ") ? h.slice(7) : null;
  let p;
  try { p = jwt.verify(String(t), JWT_SECRET); }
  catch { return next(fail(401, "Non connecté", "unauthorized")); }
  loadMeta(p.sheet).then((meta) => {
    if (!meta) throw fail(401, "Non connecté", "unauthorized");
    const user = p.role === "admin" ? meta.admin : meta.users[p.id];
    if (!user || Number(p.v || 0) !== Number(user.authVersion || 0)) throw fail(401, "Non connecté", "unauthorized");
    if (p.role === "user" && user.mustReset && req.path !== "/api/password") throw fail(403, "Choisis d'abord un nouveau mot de passe", "must_reset_password");
    req.me = { sheet: p.sheet, id: p.id, role: p.role, name: user.name || "Enseignant", meta };
    next();
  }).catch(next);
}
const adminOnly = (req, _res, next) => (req.me.role === "admin" ? next() : next(fail(403, "Réservé à l'enseignant")));
const token = (sheet, id, role, user) => jwt.sign({ sheet, id, role, v: Number(user?.authVersion || 0) }, JWT_SECRET, { expiresIn: "30d" });
const mediaTickets = new Map();
function mediaAuth(req, _res, next) {
  const ticket = mediaTickets.get(String(req.query.ticket || ""));
  if (!req.query.ticket) return auth(req, _res, next);
  if (!ticket || ticket.expires < Date.now()) { mediaTickets.delete(String(req.query.ticket)); return next(fail(401, "Lien média expiré", "media_ticket_expired")); }
  const requested = { share: req.query.share || "", scope: req.query.scope || "", path: req.query.path || "", asset: req.query.asset || "", ref: req.query.ref || "" };
  if (JSON.stringify(requested) !== JSON.stringify(ticket.loc)) return next(fail(403, "Lien média invalide"));
  loadMeta(ticket.sheet).then((meta) => {
    const user = ticket.role === "admin" ? meta?.admin : meta?.users[ticket.id];
    if (!user || Number(user.authVersion || 0) !== ticket.authVersion || (ticket.role === "user" && user.mustReset)) {
      mediaTickets.delete(String(req.query.ticket)); throw fail(401, "Lien média expiré", "media_ticket_expired");
    }
    req.me = { sheet: ticket.sheet, id: ticket.id, role: ticket.role, name: user.name || "Enseignant", meta };
    next();
  }).catch(next);
}

// Vérifie le jeton de session auprès de l'API Presence locale, sans exposer de clé serveur au navigateur.
async function loadPresenceSheet(id, sessionToken) {
  if (!id || !sessionToken) throw fail(401, "Reconnecte-toi à Presence avant de créer l'espace Scribe");
  let response, result;
  try {
    const body = new URLSearchParams({ action: "bootstrap", id: String(id), token: String(sessionToken) });
    response = await fetch(PRESENCE_API_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(10000),
    });
    result = await response.json();
  } catch {
    throw fail(503, "Presence ne répond pas; réessaie dans un instant");
  }
  const data = result?.data;
  if (!response.ok || !result?.ok || !data?.feuille || String(data.feuille.id) !== String(id) || !Array.isArray(data.persons)) {
    throw fail(401, "Session Presence invalide ou expirée; reconnecte-toi");
  }
  return data;
}

// Presence peut afficher l'état de l'espace sans exposer de codes ni de mots de passe.
app.post("/api/workspaces/status", wrap(async (req, res) => {
  const { presenceId, presenceToken } = req.body || {};
  const presence = await loadPresenceSheet(presenceId, presenceToken);
  const sheetName = String(presence.feuille.name || "").trim();
  if (!sheetName) throw fail(400, "Nom de feuille Presence manquant");
  const sheet = slug(sheetName), meta = await loadMeta(sheet);
  const folderExists = fs.existsSync(sheetDir(sheet));
  if (!meta && !folderExists) return res.json({ exists: false });
  if (!meta) return res.json({ exists: true, incomplete: true, sheetName, usersCount: 0, adminUser: "" });
  res.json({
    exists: true,
    sheetName: meta.name,
    createdAt: Number(meta.created || 0),
    usersCount: Object.keys(meta.users || {}).length,
    adminUser: String(meta.admin?.user || ""),
  });
}));

// Création de l'espace, autorisée uniquement par une session Presence valide.
app.post("/api/workspaces", wrap(async (req, res) => {
  throttle(`${req.ip}|workspace-create`);
  const { key, sheetId, sheetName, presenceId, presenceToken, adminUser, adminPassword, names: legacyNames, teacherEmail } = req.body || {};
  const legacyKey = String(process.env.WORKSPACE_CREATE_KEY || "");
  const legacyAuthorized = Boolean(legacyKey && key && key === legacyKey);
  if (key && !legacyAuthorized) throw fail(403, "Clé de création incorrecte");
  if (!String(adminUser || "").trim() || !adminPassword) throw fail(400, "Identifiant et mot de passe administrateur obligatoires");
  let displayName, sheet, people, presenceEmail = "";
  if (legacyAuthorized) {
    if (!String(sheetId || "").trim() || !Array.isArray(legacyNames)) throw fail(400, "Paramètres manquants");
    displayName = String(sheetName || sheetId).trim();
    sheet = slug(sheetId);
    people = legacyNames.map((n) => String(n).trim()).filter(Boolean);
  } else {
    const presence = await loadPresenceSheet(presenceId, presenceToken);
    displayName = String(presence.feuille.name || "").trim();
    sheet = slug(displayName);
    people = presence.persons
      .filter((p) => p && p.active !== false && p.active !== "false")
      .map((p) => String(p.name || "").trim()).filter(Boolean);
    presenceEmail = String(presence.feuille.email || "").trim();
  }
  const adminId = slug(adminUser);
  if (String(adminPassword).length < 8 || String(adminPassword).length > 256) throw fail(400, "Mot de passe admin : 8 caractères minimum");
  if (!displayName || displayName.length > 120 || sheet.length > 120 || String(adminUser).trim().length > 80) throw fail(400, "Nom de feuille ou identifiant manquant ou trop long");
  const email = String(teacherEmail ?? presenceEmail ?? "").trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail(400, "Adresse e-mail du professeur invalide");
  if (!people.length || people.length > 300 || people.some((n) => n.length > 120)) throw fail(400, "La feuille doit contenir entre 1 et 300 noms valides");
  const directory = sheetDir(sheet);
  if (fs.existsSync(directory)) throw fail(409, "Un espace existe déjà pour cette feuille");
  try { fs.mkdirSync(directory); } catch (e) { if (e.code === "EEXIST") throw fail(409, "Un espace existe déjà pour cette feuille"); throw e; }
  const meta = {
    name: displayName, created: Date.now(), teacherEmail: email,
    admin: { user: adminId, name: "Enseignant", hash: await bcrypt.hash(String(adminPassword), 10), authVersion: 0 },
    users: {}, shares: [], sharedRules: [{ path: "/", editors: ["*"] }], sharedRulesInitialized: true,
  };
  const out = [];
  try {
    fs.mkdirSync(path.join(directory, "shared"));
    for (const name of people) {
    let id = slug(name); let i = 2;
    while (meta.users[id] || id === adminId) id = `${slug(name)}.${i++}`;
    const code = code6();
    meta.users[id] = { name, hash: null, codeHash: await bcrypt.hash(code, 8), mustReset: true, authVersion: 0 };
    fs.mkdirSync(path.join(directory, id));
    out.push({ name, user: id, code });
    }
    await saveMeta(sheet, meta);
  } catch (e) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw e;
  }
  res.json({ sheet, sheetName: meta.name, users: out });
}));

// 1re connexion : feuille + user + code à 6 chiffres → mustReset ; ensuite mot de passe.
app.post("/api/login", wrap(async (req, res) => {
  const { sheet, user, secret } = req.body || {};
  if (!sheet || !user || !secret) throw fail(400, "Champs manquants");
  throttle(`${req.ip}|${slug(sheet)}|${slug(user)}`);
  const meta = await loadMeta(sheet);
  const bad = fail(401, "Identifiants incorrects", "invalid_credentials");
  if (!meta) throw bad;
  if (slug(user) === meta.admin.user && (await bcrypt.compare(String(secret), meta.admin.hash)))
    return res.json({ token: token(sheet, "_admin", "admin", meta.admin), mustReset: false, role: "admin" });
  const u = meta.users[slug(user)];
  if (!u) throw bad;
  if (u.mustReset) {
    if (!u.codeHash || !(await bcrypt.compare(String(secret), u.codeHash))) throw bad;
    return res.json({ token: token(sheet, slug(user), "user", u), mustReset: true, role: "user" });
  }
  if (!u.hash || !(await bcrypt.compare(String(secret), u.hash))) throw bad;
  res.json({ token: token(sheet, slug(user), "user", u), mustReset: false, role: "user" });
}));

// Choix du mot de passe : le code est supprimé et remplacé par le mot de passe.
app.post("/api/password", auth, wrap(async (req, res) => {
  const { newPassword } = req.body || {};
  if (String(newPassword || "").length < 8 || String(newPassword || "").length > 256) throw fail(400, "Mot de passe : 8 caractères minimum");
  const { sheet, id, role, meta } = req.me;
  if (role === "admin") { meta.admin.hash = await bcrypt.hash(newPassword, 10); meta.admin.authVersion = Number(meta.admin.authVersion || 0) + 1; }
  else { const u = meta.users[id]; u.hash = await bcrypt.hash(newPassword, 10); u.codeHash = null; u.mustReset = false; u.authVersion = Number(u.authVersion || 0) + 1; }
  await saveMeta(sheet, meta);
  res.json({ ok: true });
}));

// Changer son mot de passe (v1.1.0, onglet Paramètres) : comme /api/password
// mais avec vérification de l'ancien mot de passe. Le bump d'authVersion
// invalide le token courant (le JWT porte v=authVersion) : la route renvoie
// donc un NOUVEAU token, que le front stocke aussitôt, sinon la session
// serait coupée juste après le changement.
app.post("/api/me/password", auth, wrap(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (String(newPassword || "").length < 8 || String(newPassword || "").length > 256) throw fail(400, "Mot de passe : 8 caractères minimum");
  const { sheet, id, role, meta } = req.me;
  const user = role === "admin" ? meta.admin : meta.users[id];
  if (!user || !user.hash || !(await bcrypt.compare(String(currentPassword || ""), user.hash))) throw fail(401, "Mot de passe actuel incorrect", "wrong_password");
  const hash = await bcrypt.hash(newPassword, 10);
  if (role === "admin") { meta.admin.hash = hash; meta.admin.authVersion = Number(meta.admin.authVersion || 0) + 1; }
  else { const u = meta.users[id]; u.hash = hash; u.codeHash = null; u.mustReset = false; u.authVersion = Number(u.authVersion || 0) + 1; }
  await saveMeta(sheet, meta);
  const updated = role === "admin" ? meta.admin : meta.users[id];
  res.json({ ok: true, token: token(sheet, id, role, updated) });
}));

app.get("/api/me", auth, (req, res) => {
  const { sheet, id, role, name, meta } = req.me;
  res.json({ sheet, id, role, name, sheetName: meta.name, mustReset: role === "user" && meta.users[id].mustReset });
});
app.get("/api/users", auth, (req, res) =>
  res.json(Object.entries(req.me.meta.users).filter(([id]) => id !== req.me.id).map(([id, u]) => ({ id, name: u.name }))));

// ── Résolution d'une cible : mon dossier, dossier partagé, ou un document partagé ─────
function target(req, suppliedQuery) {
  const { sheet, id, role, meta } = req.me;
  const q = suppliedQuery || { ...req.query, ...(req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body) ? req.body : {}) };
  const sd = sheetDir(sheet);
  if (q.share) {
    const s = meta.shares.find((x) => x.id === q.share);
    if (!s) throw fail(404, "Partage introuvable");
    const isOwner = s.owner === id, invited = s.with.includes(id), teacher = role === "admin" && s.toTeacher;
    if (!isOwner && !invited && !teacher) throw fail(403, "Accès refusé");
    if (q.ref) {
      // Média lié d'un projet vidéo partagé : l'invité ne peut lire que les
      // fichiers « Mes dossiers » du propriétaire listés dans le projet
      // (aucun autre fichier du propriétaire n'est accessible par ce biais).
      if (!isVideoProject(s.path)) throw fail(400, "Référence invalide");
      const refPath = String(q.ref).replace(/\\/g, "/");
      if (refPath.startsWith("/") || refPath.split("/").includes("..")) throw fail(400, "Référence invalide");
      let allowed = [];
      try { allowed = referencedScribePaths(JSON.parse(fs.readFileSync(safeJoin(path.join(sd, s.owner), s.path), "utf8")).project); }
      catch { allowed = []; }
      if (!allowed.includes(refPath)) throw fail(403, "Accès refusé");
      const base = path.join(sd, s.owner);
      return { abs: safeJoin(base, refPath), owner: s.owner, rel: refPath, share: s, fromSnapshot: false, canWrite: false, base };
    }
    if (q.asset) {
      if (!isVideoProject(s.path) || String(q.asset).includes("/") || String(q.asset).includes("\\")) throw fail(400, "Pièce jointe invalide");
      const base = path.join(sd, s.owner), rel = `${s.path}.assets/${String(q.asset)}`;
      return { abs: safeJoin(base, rel), owner: s.owner, rel, share: s, fromSnapshot: false,
        canWrite: isOwner || (invited && s.mode === "edit" && isCollaborative(s.path)), base };
    }
    // Source supprimée mais copie figée disponible : le partage se résout sur la copie.
    // Les écritures directes sur une copie figée sont refusées par les routes concernées.
    const liveAbs = safeJoin(path.join(sd, s.owner), s.path);
    let abs = liveAbs, fromSnapshot = false;
    if (!fs.existsSync(liveAbs)) {
      const snap = submissionFile(sheet, s);
      if (snap && fs.existsSync(snap)) { abs = snap; fromSnapshot = true; }
    }
    return { abs, owner: s.owner, rel: s.path, share: s, fromSnapshot,
      canWrite: isOwner || (invited && s.mode === "edit" && isCollaborative(s.path)), base: path.join(sd, s.owner) };
  }
  const rel = String(q.path || "");
  if (q.scope === "shared") {
    const base = path.join(sd, "shared");
    let canWrite = role === "admin";
    if (!canWrite) {
      const norm = "/" + rel.split(/[\\/]+/).filter(Boolean).join("/");
      const configured = meta.sharedRulesInitialized ? (meta.sharedRules || []) : [{ path: "/", editors: ["*"] }];
      const rule = configured.filter((r) => r.path === "/" || norm === r.path || norm.startsWith(r.path + "/")).sort((a, b) => b.path.length - a.path.length)[0];
      canWrite = !!rule && (rule.path === "/" || norm === rule.path || norm.startsWith(rule.path + "/")) && (rule.editors.includes("*") || rule.editors.includes(id));
    }
    return { abs: safeJoin(base, rel), owner: "shared", rel, canWrite, base };
  }
  if (role === "admin") throw fail(400, "L'enseignant utilise le dossier partagé ou les partages");
  const base = path.join(sd, id);
  return { abs: safeJoin(base, rel), owner: id, rel, canWrite: true, base };
}
const needWrite = (t) => { if (!t.canWrite) throw fail(403, "Lecture seule"); };
const isDoc = (p) => p.endsWith(".doc.html");
const isWordDoc = (p) => p.endsWith(".word.json");
const isWordDocx = (p) => p.toLowerCase().endsWith(".docx");
const isWordDocument = (p) => isWordDoc(p) || isWordDocx(p);
const isSheet = (p) => p.endsWith(".sheet.json");
const isVideoProject = (p) => /\.(?:video\.json|videoscribe)$/i.test(p);
const isVersionable = (p) => isDoc(p) || isWordDocument(p) || isSheet(p) || isVideoProject(p) || p.endsWith(".slides.json") || p.endsWith(".canvas.json");
const isCollaborative = (p) => isWordDocument(p) || isVideoProject(p);

// États de correction : submitted (envoyé, pas encore traité) → pending (corrigé, en attente de l'élève)
// → accepted | rejected. Les champs historiques base/html sont relus (compatibilité) mais ne sont plus écrits.
function normalizeCorrection(c) {
  if (!c || typeof c !== "object") return null;
  const out = {
    at: Number(c.at || 0),
    status: String(c.status || "pending"),
    submitted: typeof c.submitted === "string" ? c.submitted : (typeof c.base === "string" ? c.base : ""),
    corrected: typeof c.corrected === "string" ? c.corrected : (typeof c.html === "string" ? c.html : ""),
  };
  if (typeof c.comment === "string" && c.comment) out.comment = c.comment;
  return out;
}
const correctionStatusOf = (share) => normalizeCorrection(share?.correction)?.status || "submitted";
const isCorrectionUnprocessed = (share) => share?.toTeacher &&
  (correctionStatusOf(share) === "submitted" || correctionStatusOf(share) === "pending");
// (La copie figée ne survit plus à une suppression par le propriétaire :
// DELETE /api/file retire la soumission avec le fichier. Elle ne sert
// qu'aux fichiers disparus hors de cette route.)

// Historique : versions détaillées conservées 21 jours.
const vDir = (t) => path.join(t.base, ".versions", crypto.createHash("sha1").update(t.rel).digest("hex").slice(0, 16));
function snapshot(t, force, actor = null) {
  if (!fs.existsSync(t.abs)) return;
  const d = vDir(t); fs.mkdirSync(d, { recursive: true });
  const list = fs.readdirSync(d).sort();
  const stamps = list.map((name) => Number(name.split(".")[0])).filter(Number.isFinite).sort((a, b) => a - b);
  const last = stamps.length ? stamps[stamps.length - 1] : 0;
  const at = Math.max(Date.now(), last + 1), cutoff = at - HISTORY_DAYS * 24 * 60 * 60 * 1000;
  const recent = stamps.filter((stamp) => stamp >= cutoff);
  const historyAge = recent.length ? at - recent[0] : 0;
  const interval = historyAge < 60 * 60_000 ? 10_000 : historyAge < 24 * 60 * 60_000 ? 60_000 : historyAge < 7 * 24 * 60 * 60_000 ? 5 * 60_000 : 15 * 60_000;
  if (!force && at - last < interval) return;
  const suffix = isDoc(t.rel) ? ".html.gz" : isWordDocx(t.rel) ? ".docx.gz" : ".json.gz", version = path.join(d, `${at}${suffix}`);
  const original = fs.readFileSync(t.abs);
  fs.writeFileSync(version, gzipSync(original, { level: 1 }), { mode: 0o600 });
  fs.writeFileSync(`${version}.meta.json`, JSON.stringify({ at, by: actor?.name || "Système", userId: actor?.id || "", role: actor?.role || "system", size: original.length, storedSize: fs.statSync(version).size }), { mode: 0o600 });
  for (const old of fs.readdirSync(d)) {
    const oldAt = Number(old.split(".")[0]);
    if (Number.isFinite(oldAt) && oldAt < cutoff) fs.rmSync(path.join(d, old), { force: true });
  }
}
let pruningHistory = false;
async function pruneHistory() {
  if (pruningHistory) return;
  pruningHistory = true;
  const cutoff = Date.now() - HISTORY_DAYS * 24 * 60 * 60 * 1000;
  const walk = async (dir) => {
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name === ".versions") {
        const buckets = await fs.promises.readdir(file, { withFileTypes: true });
        for (const bucket of buckets) {
          if (!bucket.isDirectory()) continue;
          const sub = path.join(file, bucket.name);
          for (const version of await fs.promises.readdir(sub)) {
            const at = Number(version.split(".")[0]);
            if (Number.isFinite(at) && at < cutoff) await fs.promises.rm(path.join(sub, version), { force: true });
          }
          if (!(await fs.promises.readdir(sub)).length) await fs.promises.rm(sub, { recursive: true, force: true });
        }
      } else if (!entry.name.startsWith(".")) await walk(file);
    }
  };
  try { await walk(ROOT); } finally { pruningHistory = false; }
}
let pruningReceipts = false;
async function pruneUploadReceipts() {
  if (pruningReceipts) return;
  pruningReceipts = true;
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const walk = async (dir, depth = 0) => {
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = path.join(dir, entry.name);
      if (depth === 2 && entry.name === "done") {
        for (const shard of await fs.promises.readdir(file, { withFileTypes: true })) {
          if (!shard.isDirectory()) continue;
          const shardDir = path.join(file, shard.name);
          for (const name of await fs.promises.readdir(shardDir)) {
            if (!name.endsWith(".json")) continue;
            const receipt = path.join(shardDir, name);
            try {
              const meta = JSON.parse(await fs.promises.readFile(receipt, "utf8"));
              if (Number(meta.completedAt || 0) < cutoff) await fs.promises.rm(receipt, { force: true });
            } catch { await fs.promises.rm(receipt, { force: true }); }
          }
          if (!(await fs.promises.readdir(shardDir)).length) await fs.promises.rm(shardDir, { recursive: true, force: true });
        }
      } else await walk(file, depth + 1);
    }
  };
  try { await walk(UPLOADS); } finally { pruningReceipts = false; }
}
const historyPruner = setInterval(() => {
  void pruneHistory().catch((error) => console.error("Nettoyage de l'historique impossible", error));
  void pruneUploadReceipts().catch((error) => console.error("Nettoyage des reçus d'import impossible", error));
}, 6 * 60 * 60 * 1000);
historyPruner.unref?.();

// ── Collaboration (issue #4) : présence + verrou d'édition, sans coédition temps réel ──
const collab = createCollabStore();
const collabLog = (event, detail = "") => console.log(`[collab] ${event}${detail ? ` — ${detail}` : ""}`);
const collabKey = (t, me) => docKey(me.sheet, t.owner, t.rel);
const collabLabel = (key) => { const [sheet, owner, rel] = key.split("\n"); return `${sheet}/${owner}/${rel}`; };
const pruneCollab = (now = Date.now()) => {
  for (const { key, lock } of pruneExpired(collab, now)) collabLog("verrou expiré", `${collabLabel(key)} · ${lock.name}`);
};
const collabSweeper = setInterval(() => pruneCollab(), 15_000);
collabSweeper.unref?.();
// Cible de collaboration : un document Word ou un montage vidéo existant, jamais une pièce jointe ni un dossier.
function collabTarget(req) {
  const t = target(req);
  if (req.query.asset || (req.body && typeof req.body === "object" && req.body.asset)) throw fail(400, "Pièce jointe invalide");
  if (!isCollaborative(t.rel)) throw fail(400, "Seuls les documents WordScribe et les montages vidéo peuvent être modifiés en collaboration");
  if (!fs.existsSync(t.abs) || fs.statSync(t.abs).isDirectory()) throw fail(404, "Introuvable");
  return t;
}
const presencePayload = (key, me, now) => {
  const lock = liveLock(collab, key, now);
  const room = collab.presence.get(key);
  return { lock, ...listPresence(collab, key, now), holdsLock: lock?.userId === me.id, myMode: room?.get(me.id)?.mode || null };
};

const folderSizeCache = new Map();
async function calculateFolderSize(root) {
  let size = 0, files = 0;
  const pending = [root];
  while (pending.length) {
    const dir = pending.pop();
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") continue; throw error; }
    const statJobs = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.isFile()) statJobs.push(full);
    }
    for (let i = 0; i < statJobs.length; i += 128) {
      const stats = await Promise.all(statJobs.slice(i, i + 128).map((file) => fs.promises.stat(file).catch((error) => error.code === "ENOENT" ? null : Promise.reject(error))));
      for (const stat of stats) if (stat?.isFile()) { size += stat.size; files += 1; }
    }
  }
  return { size, files };
}
const invalidateFolderSizes = () => folderSizeCache.clear();

app.get("/api/ls", auth, wrap((req, res) => {
  const t = target(req);
  if (!fs.existsSync(t.abs)) { if (!t.rel) fs.mkdirSync(t.abs, { recursive: true }); else throw fail(404, "Introuvable"); }
  const entries = fs.readdirSync(t.abs, { withFileTypes: true }).filter((e) => !e.name.startsWith(".") && !e.name.startsWith("_"))
    .map((e) => { const st = fs.statSync(path.join(t.abs, e.name));
      return { name: e.name, type: e.isDirectory() ? "dir" : "file", ...(e.isDirectory() ? {} : { size: st.size }), mtime: st.mtimeMs }; })
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, "fr") : a.type === "dir" ? -1 : 1));
  res.json({ entries, canWrite: t.canWrite });
}));
app.get("/api/size", auth, wrap(async (req, res) => {
  const t = target(req);
  let stat;
  try { stat = await fs.promises.stat(t.abs); }
  catch (error) { if (error.code === "ENOENT") throw fail(404, "Dossier introuvable", "folder_not_found"); throw error; }
  if (!stat.isDirectory()) return res.json({ size: stat.size, files: 1 });
  const cached = folderSizeCache.get(t.abs);
  if (cached && cached.until > Date.now()) return res.json(cached.value);
  const value = await calculateFolderSize(t.abs);
  folderSizeCache.set(t.abs, { value, until: Date.now() + 5 * 60_000 });
  res.json(value);
}));
app.post("/api/media-ticket", auth, wrap((req, res) => {
  const t = target(req);
  if (!fs.existsSync(t.abs) || fs.statSync(t.abs).isDirectory()) throw fail(404, "Introuvable");
  for (const [id, saved] of mediaTickets) if (saved.expires < Date.now()) mediaTickets.delete(id);
  if (mediaTickets.size >= 5_000) throw fail(503, "Trop de lectures en cours, réessaie plus tard");
  const id = crypto.randomBytes(24).toString("base64url");
  mediaTickets.set(id, { sheet: req.me.sheet, id: req.me.id, role: req.me.role, authVersion: Number((req.me.role === "admin" ? req.me.meta.admin : req.me.meta.users[req.me.id]).authVersion || 0),
      loc: { share: req.query.share || "", scope: req.query.share ? "" : req.query.scope || "me", path: req.query.share ? "" : req.query.path || "", asset: req.query.asset || "", ref: req.query.ref || "" }, expires: Date.now() + 15 * 60_000 });
  res.json({ ticket: id });
}));
app.post("/api/mkdir", auth, wrap((req, res) => { const t = target(req); needWrite(t); fs.mkdirSync(t.abs, { recursive: true }); invalidateFolderSizes(); res.json({ ok: true }); }));
app.post("/api/move", auth, wrap(async (req, res) => {
  const t = target(req); needWrite(t);
  if (t.fromSnapshot) throw fail(409, "Le fichier d'origine a été supprimé ; la copie figée de la soumission ne peut pas être déplacée");
  const to = safeJoin(t.base, req.body.to);
  if (to === t.abs || to.startsWith(t.abs + path.sep)) throw fail(400, "Impossible de déplacer un dossier dans lui-même");
  if (!fs.existsSync(t.abs) || fs.existsSync(to)) throw fail(409, "Source absente ou destination existante");
  fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(t.abs, to); invalidateFolderSizes();
  // Un renommage/déplacement ne doit pas faire perdre le partage ni la soumission figée.
  const oldRel = t.rel.replace(/\\/g, "/"), newRel = String(req.body.to).replace(/\\/g, "/");
  let sharesChanged = false;
  for (const s of req.me.meta.shares) {
    if (s.owner !== t.owner) continue;
    if (s.path === oldRel || s.path.startsWith(`${oldRel}/`)) {
      s.path = newRel + s.path.slice(oldRel.length);
      if (s.submission) s.submission.sourcePath = s.path;
      sharesChanged = true;
    }
  }
  if (sharesChanged) await saveMeta(req.me.sheet, req.me.meta);
  res.json({ ok: true });
}));
app.delete("/api/file", auth, wrap(async (req, res) => {
  const t = target(req); needWrite(t);
  if (!t.rel) throw fail(400, "Impossible de supprimer la racine");
  if (t.fromSnapshot) throw fail(409, "Le fichier d'origine a déjà été supprimé ; la copie figée de la soumission est conservée pour l'enseignant");
  // Le propriétaire peut supprimer son fichier même s'il est envoyé en
  // correction ou partagé en collaboration : la suppression retire aussi
  // la soumission et/ou le partage, pour que ni l'enseignant ni les
  // collaborateurs ne voient plus un document supprimé. Les copies figées
  // des soumissions retirées sont effacées avec elles.
  let withdrawnShares = 0;
  if (!req.query.share && req.me.role === "user" && (req.query.scope || "me") === "me" && t.owner === req.me.id) {
    const deletedPath = t.rel.replace(/\\/g, "/").replace(/\/+$/, "");
    const affected = req.me.meta.shares.filter((share) => share.owner === req.me.id &&
      (share.path === deletedPath || share.path.startsWith(`${deletedPath}/`)));
    for (const share of affected) if (share.toTeacher) removeSubmissionSnapshot(req.me.sheet, share);
    if (affected.length) {
      req.me.meta.shares = req.me.meta.shares.filter((share) => !affected.includes(share));
      withdrawnShares = affected.length;
    }
  }
  fs.rmSync(t.abs, { recursive: true, force: true });
  if (withdrawnShares) await saveMeta(req.me.sheet, req.me.meta);
  invalidateFolderSizes(); res.json({ ok: true, withdrawnShares });
}));
app.get("/api/file", mediaAuth, wrap((req, res) => {
  const t = target(req);
  if (!fs.existsSync(t.abs) || fs.statSync(t.abs).isDirectory()) throw fail(404, "Introuvable");
  res.sendFile(t.abs, { headers: { "Cache-Control": "no-store" } }); // gère aussi Range (audio/vidéo)
}));
// Version chargée par l'éditeur : la sauvegarde est conditionnée à cette date (issue #4).
app.get("/api/file-info", auth, wrap((req, res) => {
  const t = target(req);
  if (!fs.existsSync(t.abs) || fs.statSync(t.abs).isDirectory()) throw fail(404, "Introuvable");
  const st = fs.statSync(t.abs);
  res.json({ exists: true, mtime: st.mtimeMs, size: st.size, canWrite: t.canWrite });
}));
app.put("/api/file", auth, wrap(async (req, res) => {
  const t = target(req); needWrite(t);
  if (!t.rel) throw fail(400, "Chemin manquant");
  if (t.fromSnapshot) throw fail(409, "Le fichier d'origine a été supprimé ; réimporte-le avant de le modifier (la copie figée reste disponible pour la correction)");
  if (isCollaborative(t.rel)) {
    const key = docKey(req.me.sheet, t.owner, t.rel);
    pruneCollab();
    const baseMtime = req.query.baseMtime === undefined ? null : Number(req.query.baseMtime);
    const currentMtime = fs.existsSync(t.abs) ? fs.statSync(t.abs).mtimeMs : null;
    const blocked = checkSave(collab, key, req.me, baseMtime, currentMtime);
    if (blocked) {
      collabLog(blocked.details.code === "locked" ? "écriture refusée (verrou)" : "écriture refusée (conflit)",
        `${collabLabel(key)} · ${req.me.name} · base=${baseMtime} · actuelle=${currentMtime}`);
      throw Object.assign(fail(409, blocked.message), { details: blocked.details });
    }
  }
  fs.mkdirSync(path.dirname(t.abs), { recursive: true });
  const tmp = path.join(path.dirname(t.abs), "." + crypto.randomBytes(16).toString("hex") + ".upload");
  let bytes = 0;
  const limiter = new Transform({ transform(chunk, _encoding, callback) {
    bytes += chunk.length;
    if (bytes > 20 * 1024 * 1024) callback(fail(413, "Fichier trop volumineux pour cette écriture directe; utilise l’import par morceaux"));
    else callback(null, chunk);
  } });
  try {
    await pipeline(req, limiter, fs.createWriteStream(tmp, { flags: "wx", mode: 0o600 }));
    if (isVersionable(t.rel)) snapshot(t, req.query.snap === "1", req.me);
    fs.renameSync(tmp, t.abs); invalidateFolderSizes();
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  const st = fs.statSync(t.abs);
  res.json({ ok: true, mtime: st.mtimeMs, size: st.size });
}));
const uploadLoc = (req) => req.query.share
  ? { share: String(req.query.share), ...(req.query.asset ? { asset: String(req.query.asset) } : {}) }
  : { scope: String(req.query.scope || "me"), path: String(req.query.path || "") };
const uploadDirectory = (me) => path.join(UPLOADS, slug(me.sheet), crypto.createHash("sha256").update(me.role + ":" + me.id).digest("hex").slice(0, 24));
function sessionFiles(me, key) {
  const dir = uploadDirectory(me);
  return { dir, partPath: path.join(dir, key + ".part"), metaPath: path.join(dir, key + ".json"), donePath: path.join(dir, "done", key.slice(0, 2), key + ".json") };
}
function saveUploadMeta(file, meta) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(meta), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function pendingUploadBytes() {
  let bytes = 0;
  const walk = (dir, depth = 0) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!(depth === 2 && entry.name === "done")) walk(file, depth + 1); continue; }
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(file, "utf8"));
        const part = file.replace(/\.json$/, ".part");
        const age = Date.now() - Number(meta.updatedAt || meta.createdAt || meta.completedAt || 0);
        if (meta.completedAt && meta.offset === meta.size) {
          if (age > 30 * 24 * 60 * 60 * 1000) fs.rmSync(file, { force: true });
          continue;
        }
        if (!Number.isSafeInteger(meta.size) || !Number.isSafeInteger(meta.offset) || meta.offset < 0 || meta.offset > meta.size || !fs.existsSync(part)) {
          fs.rmSync(part, { force: true }); fs.rmSync(file, { force: true }); continue;
        }
        if (age > 30 * 24 * 60 * 60 * 1000) {
          fs.rmSync(part, { force: true }); fs.rmSync(file, { force: true });
          continue;
        }
        bytes += Math.max(0, meta.size - meta.offset);
      } catch { fs.rmSync(file.replace(/\.json$/, ".part"), { force: true }); fs.rmSync(file, { force: true }); }
    }
  };
  walk(UPLOADS);
  return bytes;
}
function readUpload(me, key) {
  if (!/^[a-f0-9]{64}$/.test(String(key))) throw fail(400, "Import invalide");
  const files = sessionFiles(me, key);
  if (!fs.existsSync(files.metaPath) || !fs.existsSync(files.partPath)) throw fail(404, "Import interrompu ou expiré");
  let meta;
  try { meta = JSON.parse(fs.readFileSync(files.metaPath, "utf8")); }
  catch { fs.rmSync(files.partPath, { force: true }); fs.rmSync(files.metaPath, { force: true }); throw fail(410, "Import invalide; sélectionne de nouveau le fichier pour reprendre"); }
  if (!Number.isSafeInteger(meta.size) || !Number.isSafeInteger(meta.offset) || meta.offset < 0 || meta.offset > meta.size) throw fail(410, "Import invalide; sélectionne de nouveau le fichier pour reprendre");
  if (meta.sheet !== me.sheet || meta.userId !== me.id || meta.role !== me.role) throw fail(403, "Accès refusé");
  const t = target({ me, query: {}, body: undefined }, meta.loc); needWrite(t);
  return { ...files, meta, target: t };
}
app.post("/api/upload/start", auth, wrap((req, res) => {
  const loc = uploadLoc(req), t = target(req, loc); needWrite(t);
  const size = Number(req.body?.size), lastModified = Number(req.body?.lastModified || 0);
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_FILE_BYTES) throw fail(413, "La taille dépasse la limite d’import configurée sur le serveur");
  const key = crypto.createHash("sha256").update(JSON.stringify([req.me.sheet, req.me.role, req.me.id, loc, size, lastModified])).digest("hex");
  const files = sessionFiles(req.me, key); fs.mkdirSync(files.dir, { recursive: true, mode: 0o700 });
  if (fs.existsSync(files.donePath)) {
    let done;
    try { done = JSON.parse(fs.readFileSync(files.donePath, "utf8")); } catch { fs.rmSync(files.donePath, { force: true }); }
    if (done && done.size === size && done.lastModified === lastModified && JSON.stringify(done.loc) === JSON.stringify(loc) && fs.existsSync(target(req, loc).abs)) {
      const st = fs.statSync(target(req, loc).abs);
      if (st.isFile() && st.size === size && st.mtimeMs === done.fileMtime) return res.json({ id: key, offset: size, resumed: true, completed: true });
    }
    fs.rmSync(files.donePath, { force: true });
  }
  if (fs.existsSync(files.metaPath) && fs.existsSync(files.partPath)) {
    let meta;
    try { meta = JSON.parse(fs.readFileSync(files.metaPath, "utf8")); }
    catch { fs.rmSync(files.partPath, { force: true }); fs.rmSync(files.metaPath, { force: true }); }
    if (meta && (!Number.isSafeInteger(meta.size) || !Number.isSafeInteger(meta.offset) || meta.offset < 0 || meta.offset > meta.size || meta.size !== size)) {
      fs.rmSync(files.partPath, { force: true }); fs.rmSync(files.metaPath, { force: true }); meta = undefined;
    }
    if (meta) {
    const age = Date.now() - Number(meta.updatedAt || meta.createdAt || 0);
    if (age <= 30 * 24 * 60 * 60 * 1000 && meta.size === size && JSON.stringify(meta.loc) === JSON.stringify(loc)) {
      const actual = fs.statSync(files.partPath).size;
      const offset = Math.min(actual, Number(meta.offset) || 0, size);
      if (actual !== offset) fs.truncateSync(files.partPath, offset);
      if (Number(meta.offset) !== offset) { meta.offset = offset; meta.updatedAt = Date.now(); saveUploadMeta(files.metaPath, meta); }
      return res.json({ id: key, offset, resumed: offset > 0 });
    }
    fs.rmSync(files.partPath, { force: true }); fs.rmSync(files.metaPath, { force: true });
    }
  }
  const space = fs.statfsSync(DATA);
  const available = Number(space.bavail) * Number(space.bsize);
  const reserved = pendingUploadBytes();
  if (available - reserved < size + MIN_FREE_BYTES) throw fail(507, "Espace disque insuffisant pour importer ce fichier en sécurité");
  fs.closeSync(fs.openSync(files.partPath, "wx", 0o600));
  const meta = { sheet: req.me.sheet, userId: req.me.id, role: req.me.role, loc, size, lastModified, offset: 0, createdAt: Date.now(), updatedAt: Date.now() };
  fs.writeFileSync(files.metaPath, JSON.stringify(meta), { mode: 0o600 });
  res.json({ id: key, offset: 0, resumed: false });
}));
app.get("/api/upload/:id", auth, wrap((req, res) => {
  const session = readUpload(req.me, req.params.id);
  const actual = fs.statSync(session.partPath).size;
  const offset = Math.min(actual, Number(session.meta.offset) || 0, session.meta.size);
  if (actual !== offset) fs.truncateSync(session.partPath, offset);
  if (Number(session.meta.offset) !== offset) { session.meta.offset = offset; session.meta.updatedAt = Date.now(); saveUploadMeta(session.metaPath, session.meta); }
  res.json({ id: req.params.id, offset, size: session.meta.size });
}));
app.put("/api/upload/:id/chunk", auth, express.raw({ type: () => true, limit: "10mb" }), wrap((req, res) => {
  const session = readUpload(req.me, req.params.id);
  const offset = Number(req.query.offset), body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const actual = fs.statSync(session.partPath).size;
  const safeOffset = Math.min(actual, Number(session.meta.offset) || 0, session.meta.size);
  if (actual !== safeOffset) fs.truncateSync(session.partPath, safeOffset);
  if (Number(session.meta.offset) !== safeOffset) { session.meta.offset = safeOffset; session.meta.updatedAt = Date.now(); saveUploadMeta(session.metaPath, session.meta); }
  if (!Number.isSafeInteger(offset) || offset !== safeOffset) throw fail(409, "Le morceau ne correspond pas au dernier point de reprise");
  if (!body.length || body.length > 8 * 1024 * 1024 || offset + body.length > session.meta.size) throw fail(400, "Taille de morceau invalide");
  const expectedHash = String(req.get("X-Chunk-SHA256") || "").toLowerCase();
  const actualHash = crypto.createHash("sha256").update(body).digest("hex");
  if (!/^[a-f0-9]{64}$/.test(expectedHash) || expectedHash !== actualHash) throw fail(400, "Vérification du morceau échouée; le transfert peut être relancé");
  const space = fs.statfsSync(DATA), available = Number(space.bavail) * Number(space.bsize);
  if (available < pendingUploadBytes() + MIN_FREE_BYTES) throw fail(507, "Espace disque insuffisant; l’import est conservé et pourra reprendre après libération d’espace");
  const fd = fs.openSync(session.partPath, "r+");
  try { fs.writeSync(fd, body, 0, body.length, offset); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  session.meta.offset = offset + body.length; session.meta.updatedAt = Date.now();
  saveUploadMeta(session.metaPath, session.meta);
  res.json({ offset: session.meta.offset, size: session.meta.size });
}));
app.post("/api/upload/:id/complete", auth, wrap((req, res) => {
  const session = readUpload(req.me, req.params.id);
  if (session.target.fromSnapshot) throw fail(409, "Le fichier d'origine a été supprimé ; réimporte-le avant de le modifier (la copie figée reste disponible pour la correction)");
  const size = fs.statSync(session.partPath).size;
  if (size !== session.meta.size || Number(session.meta.offset) !== size) throw fail(409, "L’import n’est pas terminé; reprends le transfert");
  fs.mkdirSync(path.dirname(session.target.abs), { recursive: true });
  if (isVersionable(session.target.rel)) snapshot(session.target, false, req.me);
  fs.renameSync(session.partPath, session.target.abs);
  invalidateFolderSizes();
  fs.rmSync(session.metaPath, { force: true });
  const completedAt = Date.now(), finalStat = fs.statSync(session.target.abs);
  fs.mkdirSync(path.dirname(session.donePath), { recursive: true, mode: 0o700 });
  saveUploadMeta(session.donePath, { sheet: req.me.sheet, userId: req.me.id, role: req.me.role, loc: session.meta.loc, size, lastModified: session.meta.lastModified, offset: size, fileMtime: finalStat.mtimeMs, completedAt, updatedAt: completedAt });
  res.json({ ok: true, size, mtime: Date.now() });
}));
app.get("/api/versions", auth, wrap((req, res) => {
  const t = target(req); const d = vDir(t);
  const suffix = isDoc(t.rel) ? ".html" : isWordDocx(t.rel) ? ".docx" : ".json";
  const cutoff = Date.now() - HISTORY_DAYS * 24 * 60 * 60 * 1000;
  const versions = fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith(suffix) || f.endsWith(`${suffix}.gz`)).map((file) => {
    const compressed = file.endsWith(".gz");
    const at = Number(file.slice(0, -(suffix.length + (compressed ? 3 : 0))));
    if (!Number.isFinite(at) || at < cutoff) return null;
    const metaPath = path.join(d, file + ".meta.json");
    const details = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, "utf8")) : {};
    return { at, by: details.by || "Système", userId: details.userId || "", role: details.role || "system", size: details.size || fs.statSync(path.join(d, file)).size };
  }).filter(Boolean).sort((a, b) => b.at - a.at) : [];
  res.json(versions);
}));
app.get("/api/version", auth, wrap((req, res) => {
  const t = target(req); const suffix = isDoc(t.rel) ? ".html" : isWordDocx(t.rel) ? ".docx" : ".json"; const d = vDir(t); const at = Number(req.query.v);
  const compressed = path.join(d, `${at}${suffix}.gz`), plain = path.join(d, `${at}${suffix}`), f = fs.existsSync(compressed) ? compressed : plain;
  if (!Number.isSafeInteger(at) || !fs.existsSync(f)) throw fail(404, "Version introuvable");
  const data = f.endsWith(".gz") ? gunzipSync(fs.readFileSync(f)) : fs.readFileSync(f);
  if (suffix === ".docx") res.type("application/vnd.openxmlformats-officedocument.wordprocessingml.document").send(data);
  else res.type(suffix === ".html" ? "text/html" : "application/json").send(data);
}));

// ── Partages ─────────────────────────────────────────────────────────────
app.get("/api/shares", auth, (req, res) => {
  const { id, role, meta } = req.me;
  const label = (s) => {
    const live = (() => {
      try { const file = safeJoin(path.join(sheetDir(req.me.sheet), s.owner), s.path); return fs.existsSync(file) && !fs.statSync(file).isDirectory(); }
      catch { return false; }
    })();
    const snap = submissionFile(req.me.sheet, s);
    const correction = normalizeCorrection(s.correction);
    return { id: s.id, name: s.name, path: s.path, owner: s.owner, ownerName: meta.users[s.owner]?.name || s.owner,
      with: s.with, withNames: s.with.map((u) => meta.users[u]?.name || u),
      teacherName: s.toTeacher ? (meta.admin?.name || "Enseignant") : null,
      mode: s.mode, toTeacher: s.toTeacher, createdAt: s.createdAt,
      sourceDeleted: !live, hasSnapshot: !!(snap && fs.existsSync(snap)),
      submission: s.submission ? { at: s.submission.at, size: s.submission.size } : null,
      correction: correction ? { at: correction.at, status: correction.status, ...(correction.comment ? { comment: correction.comment } : {}) } : null };
  };
  // Une soumission en correction survit à la suppression du fichier vivant grâce à sa copie figée.
  const activeShares = meta.shares.filter((share) => {
    const snap = submissionFile(req.me.sheet, share);
    if (share.toTeacher && snap && fs.existsSync(snap)) return true;
    try {
      const file = safeJoin(path.join(sheetDir(req.me.sheet), share.owner), share.path);
      return fs.existsSync(file) && !fs.statSync(file).isDirectory();
    } catch { return false; }
  });
  res.json({
    incoming: activeShares.filter((s) => (role === "admin" ? s.toTeacher : s.with.includes(id))).map(label),
    outgoing: role === "admin" ? [] : activeShares.filter((s) => s.owner === id).map(label),
  });
});
app.post("/api/shares", auth, wrap(async (req, res) => {
  const { sheet, id, role, meta } = req.me;
  if (role === "admin") throw fail(400, "Réservé aux élèves");
  const { path: rel, withUsers = [], toTeacher = false, mode = "view" } = req.body || {};
  if (typeof rel !== "string" || !Array.isArray(withUsers)) throw fail(400, "Paramètres de partage invalides");
  const abs = safeJoin(path.join(sheetDir(sheet), id), rel);
  if (!rel || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) throw fail(404, "Document introuvable");
  // Envoi en correction : les DOCX sont acceptés exactement comme les
  // documents texte WordScribe (.doc.html, .word.json). L'ancien garde
  // isTextDocument (texte seul) refusait les .docx avec le message
  // « Seuls les documents texte peuvent être envoyés en correction ».
  if (toTeacher && !isWordDocument(rel)) throw fail(400, "Seuls les documents WordScribe peuvent être envoyés en correction");
  const ids = withUsers.filter((u) => meta.users[u] && u !== id); // uniquement la même feuille d'appel
  let s = meta.shares.find((x) => x.owner === id && x.path === rel);
  if (!s) { s = { id: rid(), owner: id, path: rel, name: path.basename(rel).replace(/\.(?:doc\.html|word\.json|docx)$/i, ""), with: [], mode: "view", toTeacher: false, createdAt: Date.now() }; meta.shares.push(s); }
  const wasTeacher = s.toTeacher;
  // Annuler l'envoi en correction d'une soumission non traitée est réservé à l'enseignant
  // (retrait via DELETE /api/shares/:id) : sinon la garde de DELETE /api/file serait contournable.
  if (wasTeacher && !toTeacher && isCorrectionUnprocessed(s)) throw fail(409, "Cette soumission est en attente de correction. Demande à ton enseignant de la traiter ou de la retirer avant de l'annuler.");
  s.with = ids; s.mode = isCollaborative(rel) && mode === "edit" ? "edit" : "view";
  const newlyTeacher = !!toTeacher && !s.toTeacher;
  s.toTeacher = !!toTeacher;
  if (s.toTeacher && (newlyTeacher || req.body.resend === true)) {
    // (Ré)envoi : copie figée de la version envoyée + nouveau cycle de correction.
    // Un renvoi explicite après une correction en attente repart d'une copie neuve.
    s.submission = takeSubmissionSnapshot(sheet, s, abs);
    s.correction = { submitted: "", corrected: "", at: Date.now(), status: "submitted" };
  } else if (!s.toTeacher && wasTeacher) {
    // Soumission annulée après traitement : on efface la copie figée et la correction.
    removeSubmissionSnapshot(sheet, s);
    s.submission = undefined; s.correction = undefined;
  }
  if (!s.with.length && !s.toTeacher) meta.shares = meta.shares.filter((x) => x !== s);
  await saveMeta(sheet, meta);
  if (newlyTeacher) mail(meta.teacherEmail, `Scribe : « ${s.name} » partagé par ${req.me.name}`,
    `<p><b>${escapeHtml(req.me.name)}</b> a partagé le document « ${escapeHtml(s.name)} » avec vous dans Martinews Scribe (onglet Corrections).</p>`);
  res.json({ ok: true, id: s.id });
}));

// ── Présence et verrou d'édition (issue #4) ───────────────────────────────
// Une seule personne modifie un document Word ou un montage vidéo à la fois ;
// les autres voient qui modifie et qui regarde. Le verrou expire sans
// heartbeat (30 s par défaut) ; la correction de l'enseignant reste séparée
// (mode "correction", sans verrou, documents Word seulement).
app.get("/api/presence", auth, wrap((req, res) => {
  const t = collabTarget(req);
  pruneCollab();
  res.json(presencePayload(collabKey(t, req.me), req.me, Date.now()));
}));
app.post("/api/presence", auth, wrap(async (req, res) => {
  const t = collabTarget(req);
  const mode = req.body?.mode;
  if (!["edit", "view", "correction"].includes(mode)) throw fail(400, "Mode de présence invalide");
  if (mode === "edit") needWrite(t);
  if (mode === "correction" && !isWordDocument(t.rel)) throw fail(400, "La correction est réservée aux documents WordScribe");
  if (mode === "correction" && !(req.me.role === "admin" && t.share)) throw fail(403, "La correction est réservée à l'enseignant");
  const key = collabKey(t, req.me);
  const now = Date.now();
  pruneCollab(now);
  touchPresence(collab, key, req.me, mode, now);
  if (mode === "edit") {
    const baseMtime = req.body?.baseMtime === undefined ? null : Number(req.body.baseMtime);
    const acquired = acquireLock(collab, key, req.me, baseMtime, now);
    if (!acquired.ok) {
      // L'utilisateur reste présent en consultation : il voit qui modifie.
      touchPresence(collab, key, req.me, "view", now);
      collabLog("verrou refusé", `${collabLabel(key)} · ${req.me.name} · détenu par ${acquired.holder.name}`);
      throw Object.assign(fail(409, `« ${acquired.holder.name} » est en train de modifier ce document`), { details: { code: "locked", holder: acquired.holder } });
    }
    collabLog("verrou pris", `${collabLabel(key)} · ${req.me.name}`);
  }
  res.json({ ok: true, ...presencePayload(key, req.me, now) });
}));
app.post("/api/presence/heartbeat", auth, wrap(async (req, res) => {
  const t = collabTarget(req);
  const key = collabKey(t, req.me);
  const now = Date.now();
  pruneCollab(now);
  const room = collab.presence.get(key);
  const previous = room?.get(req.me.id);
  // Une présence expirée (ordinateur en veille, réseau coupé) repart en consultation :
  // le verrou perdu ne se reprend jamais tout seul.
  touchPresence(collab, key, req.me, previous?.mode || "view", now);
  const beat = heartbeatLock(collab, key, req.me.id, now);
  const payload = presencePayload(key, req.me, now);
  if (previous?.mode === "edit" && !beat.ok && beat.holder) {
    collabLog("verrou perdu", `${collabLabel(key)} · ${req.me.name} · repris par ${beat.holder.name}`);
  }
  res.json({ ok: true, ...payload });
}));
app.post("/api/presence/leave", auth, wrap(async (req, res) => {
  const t = collabTarget(req);
  const key = collabKey(t, req.me);
  const { releasedLock, lock } = leavePresence(collab, key, req.me.id);
  if (releasedLock) collabLog("verrou libéré", `${collabLabel(key)} · ${lock.name}`);
  res.json({ ok: true });
}));
// Correction par l'enseignant : le texte d'origine est conservé pour marquer les changements.
// Champs (nouveaux noms ; base/html historiques relus par normalizeCorrection) :
// submitted = version soumise par l'élève, corrected = version corrigée par l'enseignant.
// Limite JSON relevée (50 Mo, comme l'acceptation brute) : base + html
// contiennent deux copies du document sérialisé.
app.put("/api/correction", auth, adminOnly, express.json({ limit: "50mb" }), wrap(async (req, res) => {
  const t = target(req); const s = t.share;
  if (!s || !s.toTeacher || !isWordDocument(t.rel)) throw fail(400, "Seuls les documents WordScribe peuvent être corrigés");
  const previous = normalizeCorrection(s.correction);
  // La base soumise est conservée d'un brouillon à l'autre ; sinon on prend celle envoyée par le client.
  // Pour un DOCX, une base vide est acceptée : la copie figée de la soumission permet toujours
  // de rouvrir l'original et de calculer le diff côté client.
  let submitted = previous?.status === "pending" ? previous.submitted
    : (typeof req.body.submitted === "string" ? req.body.submitted : (typeof req.body.base === "string" ? req.body.base : ""));
  const corrected = typeof req.body.corrected === "string" ? req.body.corrected : (typeof req.body.html === "string" ? req.body.html : "");
  if (!corrected) throw fail(400, "Correction vide");
  if (!submitted && !isWordDocx(t.rel) && !isWordDoc(t.rel)) {
    try { submitted = fs.readFileSync(t.abs, "utf8"); } catch { submitted = ""; }
  }
  s.correction = { submitted, corrected, at: Date.now(), status: "pending" };
  await saveMeta(req.me.sheet, req.me.meta); res.json({ ok: true });
}));
app.get("/api/correction", auth, wrap((req, res) => { const t = target(req); res.json(normalizeCorrection(t.share?.correction)); }));
// Refus par l'enseignant, avec commentaire facultatif renvoyé à l'élève.
// L'élève peut ensuite renvoyer le document : un nouvel envoi rouvre un cycle (statut submitted).
app.post("/api/correction/reject", auth, adminOnly, wrap(async (req, res) => {
  const t = target(req); const s = t.share;
  if (!s || !s.toTeacher || !isWordDocument(t.rel)) throw fail(400, "Seule une soumission en correction peut être refusée");
  const previous = normalizeCorrection(s.correction);
  if (previous?.status === "accepted") throw fail(400, "Cette correction a déjà été acceptée");
  const comment = typeof req.body?.comment === "string" ? req.body.comment.slice(0, 2000) : "";
  s.correction = { submitted: previous?.submitted || "", corrected: previous?.corrected || "", at: Date.now(), status: "rejected", ...(comment ? { comment } : {}) };
  await saveMeta(req.me.sheet, req.me.meta); res.json({ ok: true });
}));
// Retrait d'une soumission par l'enseignant : la copie figée est effacée et le partage
// enseignant est levé. C'est ce retrait qui autorise ensuite l'élève à supprimer son fichier.
app.delete("/api/shares/:id", auth, adminOnly, wrap(async (req, res) => {
  const { meta, sheet } = req.me;
  const s = meta.shares.find((x) => x.id === req.params.id);
  if (!s || !s.toTeacher) throw fail(404, "Soumission en correction introuvable");
  removeSubmissionSnapshot(sheet, s);
  s.toTeacher = false; s.submission = undefined; s.correction = undefined;
  if (!s.with.length) meta.shares = meta.shares.filter((x) => x !== s);
  await saveMeta(sheet, meta); res.json({ ok: true });
}));
// L'acceptation ne dépend pas du Content-Type envoyé : un Blob exporté sans
// type (ou avec un autre type) était rejeté alors que le fichier était valide.
// La validation réelle est la signature ZIP (PK) du DOCX, vérifiée ci-dessous.
app.post("/api/correction/accept", express.raw({ type: () => true, limit: "50mb" }), auth, wrap(async (req, res) => {

  const t = target(req); const s = t.share;
  if (!s || !isWordDocument(t.rel) || s.owner !== req.me.id || !s.correction) throw fail(400, "Aucune correction WordScribe à accepter");
  const c = normalizeCorrection(s.correction);
  if (!c || c.status !== "pending") throw fail(400, "Aucune correction en attente à accepter");
  let restored;
  if (isWordDocx(t.rel)) {
    if (!Buffer.isBuffer(req.body) || req.body.length < 4 || req.body[0] !== 0x50 || req.body[1] !== 0x4b) throw fail(400, "Le document DOCX corrigé est manquant ou invalide");
    restored = req.body;
  } else restored = Buffer.from(c.corrected, "utf8");
  // La correction acceptée restaure/met à jour le fichier vivant, même si la source avait été supprimée.
  const liveAbs = safeJoin(path.join(sheetDir(req.me.sheet), s.owner), s.path);
  if (fs.existsSync(liveAbs)) snapshot({ abs: liveAbs, base: path.join(sheetDir(req.me.sheet), s.owner), rel: s.path }, true, req.me);
  fs.mkdirSync(path.dirname(liveAbs), { recursive: true });
  fs.writeFileSync(liveAbs, restored);
  invalidateFolderSizes();
  s.correction = { ...c, status: "accepted", at: Date.now() }; await saveMeta(req.me.sheet, req.me.meta); res.json({ ok: true });
}));

// ── Administration (enseignant) ──────────────────────────────────────────
app.get("/api/admin/users", auth, adminOnly, (req, res) =>
  res.json(Object.entries(req.me.meta.users).map(([id, u]) => ({ id, name: u.name, pending: u.mustReset }))));
// Réinitialiser le mot de passe = nouveau code à 6 chiffres + changement obligatoire.
app.post("/api/admin/regenerate", auth, adminOnly, wrap(async (req, res) => {
  const { meta, sheet } = req.me; const ids = Array.isArray(req.body.ids) && req.body.ids.length ? req.body.ids : Object.keys(meta.users);
  const out = [];
  for (const id of ids) { const u = meta.users[id]; if (!u) continue;
    const code = code6(); u.codeHash = await bcrypt.hash(code, 8); u.hash = null; u.mustReset = true; u.authVersion = Number(u.authVersion || 0) + 1;
    out.push({ id, name: u.name, user: id, code }); }
  await saveMeta(sheet, meta); res.json({ users: out });
}));
app.put("/api/admin/shared-rules", auth, adminOnly, wrap(async (req, res) => {
  const rules = (Array.isArray(req.body.rules) ? req.body.rules : []).map((r) => ({
    path: "/" + String(r.path || "").split(/[\\/]+/).filter((p) => p && p !== ".").join("/"),
    editors: Array.isArray(r.editors) ? [...new Set(r.editors.map(String).filter((id) => id === "*" || req.me.meta.users[id]))] : [] }));
  if (rules.some((r) => r.path.split("/").some((p) => p === ".." || p.startsWith(".")))) throw fail(400, "Chemin de dossier invalide");
  if (rules.some((r) => r.editors.includes("*") && r.editors.length > 1)) throw fail(400, "Une règle générale ne peut pas mélanger tous les utilisateurs et des comptes ciblés");
  req.me.meta.sharedRules = rules; req.me.meta.sharedRulesInitialized = true; await saveMeta(req.me.sheet, req.me.meta); res.json({ ok: true });
}));
app.get("/api/admin/shared-rules", auth, adminOnly, (req, res) => {
  const meta = req.me.meta;
  if (!meta.sharedRulesInitialized) {
    meta.sharedRules = [{ path: "/", editors: ["*"] }];
    meta.sharedRulesInitialized = true;
    return saveMeta(req.me.sheet, meta).then(() => res.json(meta.sharedRules)).catch((error) => res.status(error.status || 500).json({ error: error.status ? error.message : "Erreur serveur" }));
  }
  res.json(meta.sharedRules || []);
});
app.get("/api/admin/settings", auth, adminOnly, (req, res) => res.json({ teacherEmail: req.me.meta.teacherEmail || "" }));
app.put("/api/admin/settings", auth, adminOnly, wrap(async (req, res) => {
  req.me.meta.teacherEmail = String(req.body.teacherEmail || ""); await saveMeta(req.me.sheet, req.me.meta); res.json({ ok: true });
}));
app.get("/api/health", wrap(async (_q, r) => { await pool.query("SELECT 1 FROM scribe_workspaces LIMIT 1"); r.json({ ok: true }); }));
// HEAD explicite pour le ping léger du téléchargement (déc. 2026, voir
// src/server-ping.ts) : le front vérifie que le serveur répond sans
// télécharger aucune donnée — pas de corps, juste le statut 200.
app.head("/api/health", wrap(async (_q, r) => { await pool.query("SELECT 1 FROM scribe_workspaces LIMIT 1"); r.status(200).end(); }));

// Route API inconnue (ex. serveur plus ancien que le front) : erreur JSON explicite
// au lieu de la page HTML 404 d'Express, que le front ne peut qu'afficher comme « Erreur 404 ».
app.use("/api", (_req, res) => res.status(404).json({ error: "Route inconnue : mets à jour le serveur Scribe puis redémarre-le", code: "unknown_route" }));

app.use((err, _req, res, _next) => {
  if (!err.status) console.error(err);
  // `code` stable ajouté à chaque erreur JSON (déc. 2026) : le front décide
  // sur `status` + `code`, jamais sur le texte de `error`. Format inchangé
  // par ailleurs (`error`, `details`) pour ne pas casser le front.
  const code = err.code || (err.status ? `http_${err.status}` : "internal_error");
  res.status(err.status || 500).json({ error: err.status ? err.message : "Erreur serveur", code, ...(err.details ? { details: err.details } : {}) });
});
export { app, pool };
async function start() {
  if (!process.env.DB_USER || !process.env.DB_PASSWORD) throw new Error("DB_USER et DB_PASSWORD sont requis pour MariaDB");
  await pool.query("SELECT sheet_id FROM scribe_workspaces LIMIT 0");
  void pruneHistory().catch((error) => console.error("Nettoyage de l'historique impossible", error));
  void pruneUploadReceipts().catch((error) => console.error("Nettoyage des reçus d'import impossible", error));
  app.listen(PORT, HOST, () => console.log(`Scribe API sur ${HOST}:${PORT} — fichiers : ${ROOT}`));
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname))
  start().catch((e) => { console.error("Démarrage Scribe impossible:", e.message); process.exitCode = 1; });
