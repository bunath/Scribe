import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-"));
process.env.WORKSPACE_CREATE_KEY = "k";
// Baux courts pour tester l'expiration sans attendre les durées de production (30 s / 60 s).
process.env.LOCK_TTL_MS = "300";
process.env.PRESENCE_TTL_MS = "500";
// /tmp est un tmpfs de 512 Mo : le garde-fou de 2 Go rendrait /upload/start
// inutilisable en test (507). La reprise, pas le garde-fou, est testée ici.
process.env.MIN_FREE_BYTES = "1024";
const { app, pool } = await import("../src/index.js");
// Sans ça, le pool MySQL garde la boucle d'événements active et `npm test` ne se termine jamais.
after(async () => { await pool.end(); });

// Identifiants uniques par exécution : la suite peut tourner plusieurs fois sur la même base
// sans collision sur les feuilles (ni faux échec, ni blocage en sortie).
const RUN = Date.now().toString(36);
const SHEET_A = `A${RUN}`, SHEET_B = `B${RUN}`, SHEET_C = `C${RUN}`, SHEET_D = `D${RUN}`, SHEET_E = `E${RUN}`, SHEET_F = `F${RUN}`, SHEET_G = `G${RUN}`, SHEET_H = `H${RUN}`, SHEET_COLLAB = `COLLAB${RUN}`, SHEET_VIDEO = `V${RUN}`;

// --- DOCX minimal (ZIP stocké, construit à la main : pas de dépendance zip) ---
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function minimalDocx(text) {
  const entries = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ["word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`],
  ];
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name), data = Buffer.from(content);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0, 6);
    head.writeUInt16LE(0, 8); head.writeUInt16LE(0, 10); head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26); head.writeUInt16LE(0, 28);
    chunks.push(head, nameBuf, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0, 8); c.writeUInt16LE(0, 10); c.writeUInt32LE(crc32(data), 16);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nameBuf.length, 28); c.writeUInt16LE(0, 30); c.writeUInt16LE(0, 32);
    c.writeUInt16LE(0, 34); c.writeUInt16LE(0, 36); c.writeUInt32LE(0, 38); c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += head.length + nameBuf.length + data.length;
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, ...central, end]);
}

async function makeSheet(B, sheet, studentName) {
  const ws = await (async () => {
    const r = await fetch(B + "/workspaces", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "k", sheetId: sheet, adminUser: "prof", adminPassword: "12345678", names: [studentName] }) });
    assert.equal(r.status, 200, `création espace ${sheet}`);
    return r.json();
  })();
  const { user, code } = ws.users[0];
  const j = async (m, u, body, tok, raw, contentType) => {
    const r = await fetch(B + u, { method: m, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(body ? { "content-type": "application/json" } : {}), ...(contentType ? { "content-type": contentType } : {}) }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    return { status: r.status, body: await r.text().then((t) => { try { return JSON.parse(t); } catch { return t; } }) };
  };
  const first = (await j("POST", "/login", { sheet, user, secret: code })).body;
  await j("POST", "/password", { newPassword: "nouveaumdp1" }, first.token);
  const student = (await j("POST", "/login", { sheet, user, secret: "nouveaumdp1" })).body.token;
  const teacher = (await j("POST", "/login", { sheet, user: "prof", secret: "12345678" })).body.token;
  const getBytes = async (u, tok) => {
    const r = await fetch(B + u, { headers: { authorization: `Bearer ${tok}` } });
    return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()) };
  };
  return { j, getBytes, student, teacher, userId: user };
}


test("santé : HEAD /api/health répond 200 sans corps (ping léger du téléchargement)", async () => {
  const srv = app.listen(0); const B = `http://localhost:${srv.address().port}/api`;
  try {
    // Le ping du téléchargement (déc. 2026) utilise HEAD : il ne doit
    // télécharger aucune donnée, juste prouver que le serveur répond.
    const head = await fetch(B + "/health", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "", "aucun corps sur HEAD");
    const get = await fetch(B + "/health");
    assert.equal(get.status, 200);
    assert.deepEqual(await get.json(), { ok: true });
  } finally { srv.close(); }
});

test("changement de mot de passe : ancien mot de passe vérifié, nouveau token renvoyé (v1.1.0)", async () => {
  const srv = app.listen(0); const B = `http://localhost:${srv.address().port}/api`;
  try {
    const { j, student, teacher, userId } = await makeSheet(B, SHEET_H, "Noa Test");
    // Mauvais mot de passe actuel → 401 wrong_password ; l'ancien mot de passe marche toujours.
    const bad = await j("POST", "/me/password", { currentPassword: "mauvaismot", newPassword: "nouveaumdp2" }, student);
    assert.equal(bad.status, 401);
    assert.equal(bad.body.code, "wrong_password");
    assert.equal((await j("GET", "/me", undefined, student)).status, 200);
    // Nouveau mot de passe trop court → 400.
    assert.equal((await j("POST", "/me/password", { currentPassword: "nouveaumdp1", newPassword: "court" }, student)).status, 400);
    // Changement OK : nouveau token renvoyé, ancien token invalidé, nouveau mot de passe accepté.
    const ok = await j("POST", "/me/password", { currentPassword: "nouveaumdp1", newPassword: "nouveaumdp2" }, student);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
    assert.equal(typeof ok.body.token, "string");
    assert.ok(ok.body.token.length > 0);
    assert.equal((await j("GET", "/me", undefined, student)).status, 401, "l'ancien token est invalidé");
    assert.equal((await j("GET", "/me", undefined, ok.body.token)).status, 200, "le nouveau token marche");
    assert.equal((await j("POST", "/login", { sheet: SHEET_H, user: userId, secret: "nouveaumdp2" })).status, 200);
    assert.equal((await j("POST", "/login", { sheet: SHEET_H, user: userId, secret: "nouveaumdp1" })).status, 401, "l'ancien mot de passe ne marche plus");
    // Enseignant : même parcours.
    const okProf = await j("POST", "/me/password", { currentPassword: "12345678", newPassword: "nouveaumdpprof" }, teacher);
    assert.equal(okProf.status, 200);
    assert.equal((await j("GET", "/me", undefined, teacher)).status, 401, "l'ancien token enseignant est invalidé");
    assert.equal((await j("GET", "/me", undefined, okProf.body.token)).status, 200);
    assert.equal((await j("POST", "/login", { sheet: SHEET_H, user: "prof", secret: "nouveaumdpprof" })).status, 200);
  } finally { srv.close(); }
});

test("parcours complet : espace, 1re connexion, mot de passe, fichiers, correction", async () => {
  const srv = app.listen(0); const B = `http://localhost:${srv.address().port}/api`;
  const j = async (m, u, body, tok, raw) => {
    const r = await fetch(B + u, { method: m, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    return { status: r.status, body: await r.text().then((t) => { try { return JSON.parse(t); } catch { return t; } }) };
  };
  try {
    assert.equal((await j("POST", "/workspaces", { key: "x", sheetId: SHEET_A, adminUser: "p", adminPassword: "12345678", names: [] })).status, 403);
    const ws = (await j("POST", "/workspaces", { key: "k", sheetId: SHEET_A, adminUser: "prof", adminPassword: "12345678", names: ["Léa Martin"] })).body;
    const { user, code } = ws.users[0];
    assert.match(code, /^\d{6}$/);
    const first = (await j("POST", "/login", { sheet: SHEET_A, user, secret: code })).body;
    assert.equal(first.mustReset, true);
    await j("POST", "/password", { newPassword: "nouveaumdp1" }, first.token);
    assert.equal((await j("POST", "/login", { sheet: SHEET_A, user, secret: code })).status, 401, "le code est supprimé");
    const t = (await j("POST", "/login", { sheet: SHEET_A, user, secret: "nouveaumdp1" })).body.token;
    assert.equal((await j("PUT", "/file?path=a.doc.html", undefined, t, "<p>Bonjour</p>")).status, 200);
    assert.equal((await j("GET", "/file?path=../x", undefined, t)).status, 400);
    // Le tronc commun est ouvert en écriture à tous par défaut depuis la
    // migration MariaDB (73254fc : sharedRules [{ path: "/", editors: ["*"] }]).
    assert.equal((await j("PUT", "/file?scope=shared&path=x.txt", undefined, t, "x")).status, 200);
    assert.equal((await j("GET", "/file?scope=shared&path=x.txt", undefined, t)).body, "x");
    // Un .doc.html n'est plus envoyable en correction depuis le passage au
    // DOCX comme format de travail (5450277) : la correction porte sur un DOCX.
    assert.equal((await j("POST", "/shares", { path: "a.doc.html", toTeacher: true }, t)).status, 400);
    assert.equal((await j("PUT", "/file?path=a.docx", undefined, t, Buffer.from("PK\x03\x04ORIGINAL", "latin1"))).status, 200);
    await j("POST", "/shares", { path: "a.docx", toTeacher: true }, t);
    const at = (await j("POST", "/login", { sheet: SHEET_A, user: "prof", secret: "12345678" })).body.token;
    const sid = (await j("GET", "/shares", undefined, at)).body.incoming[0].id;
    await j("PUT", `/correction?share=${sid}`, { corrected: "{}", submitted: "{}" }, at);
    await j("POST", `/correction/accept?share=${sid}`, undefined, t, Buffer.from("PK\x03\x04CORRIGE", "latin1"));
    assert.equal((await j("GET", "/file?path=a.docx", undefined, t)).body, "PK\x03\x04CORRIGE");
    // Tailles de dossiers (issue #8) : dossier, fichier seul, dossier absent, route inconnue.
    assert.equal((await j("POST", "/mkdir?path=dossier", {}, t)).status, 200);
    assert.equal((await j("PUT", "/file?path=dossier/a.txt", undefined, t, "abc")).status, 200);
    assert.equal((await j("PUT", "/file?path=dossier/b.txt", undefined, t, "de")).status, 200);
    assert.deepEqual((await j("GET", "/size?path=dossier", undefined, t)).body, { size: 5, files: 2 });
    assert.deepEqual((await j("GET", "/size?path=dossier/a.txt", undefined, t)).body, { size: 3, files: 1 });
    const missing = await j("GET", "/size?path=inexistant", undefined, t);
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, "Dossier introuvable");
    assert.equal(missing.body.code, "folder_not_found");
    const unknown = await j("GET", "/route-inconnue", undefined, t);
    assert.equal(unknown.status, 404);
    assert.match(unknown.body.error, /Route inconnue/);
    assert.equal(unknown.body.code, "unknown_route");
  // Le pool est fermé une seule fois pour tout le fichier, par le hook `after` en tête
  // de fichier : le fermer ici coupait MariaDB pour tous les tests suivants
  // (« Pool is closed ») et la suite ne pouvait plus rien valider.
  } finally { srv.close(); }
});

test("collaboration : verrou, présence et conflit de version", async () => {
  const srv = app.listen(0); const B = `http://localhost:${srv.address().port}/api`;
  const j = async (m, u, body, tok, raw) => {
    const r = await fetch(B + u, { method: m, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    return { status: r.status, body: await r.text().then((t) => { try { return JSON.parse(t); } catch { return t; } }) };
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    const ws = (await j("POST", "/workspaces", { key: "k", sheetId: SHEET_COLLAB, adminUser: "prof", adminPassword: "12345678", names: ["Léa Martin", "Hugo Petit"] })).body;
    const [lea, hugo] = ws.users;
    const login = async (user, code) => {
      const first = (await j("POST", "/login", { sheet: SHEET_COLLAB, user: user.user, secret: code })).body;
      await j("POST", "/password", { newPassword: "nouveaumdp1" }, first.token);
      return (await j("POST", "/login", { sheet: SHEET_COLLAB, user: user.user, secret: "nouveaumdp1" })).body.token;
    };
    const tLea = await login(lea, lea.code), tHugo = await login(hugo, hugo.code);
    const tProf = (await j("POST", "/login", { sheet: SHEET_COLLAB, user: "prof", secret: "12345678" })).body.token;

    // Fichier inexistant : pas d'infos de version, pas de présence.
    assert.equal((await j("GET", "/file-info?path=doc.docx", undefined, tLea)).status, 404);
    assert.equal((await j("POST", "/presence?path=doc.docx", { mode: "edit" }, tLea)).status, 404);

    const put1 = await j("PUT", "/file?path=doc.docx", undefined, tLea, "fake-docx-v1");
    assert.equal(put1.status, 200);
    const v1 = put1.body.mtime;
    assert.equal((await j("GET", "/file-info?path=doc.docx", undefined, tLea)).body.mtime, v1);

    // Léa prend le verrou ; Hugo partage le document en écriture mais ne peut pas le prendre.
    const lock = await j("POST", "/presence?path=doc.docx", { mode: "edit", baseMtime: v1 }, tLea);
    assert.equal(lock.status, 200);
    assert.equal(lock.body.holdsLock, true);
    assert.equal(lock.body.editors[0].name, "Léa Martin");
    await j("POST", "/shares", { path: "doc.docx", withUsers: [hugo.user], mode: "edit" }, tLea);
    const sid = (await j("GET", "/shares", undefined, tLea)).body.outgoing[0].id;
    const denied = await j("POST", `/presence?share=${sid}`, { mode: "edit" }, tHugo);
    assert.equal(denied.status, 409);
    assert.equal(denied.body.details.code, "locked");
    assert.equal(denied.body.details.holder.name, "Léa Martin");
    // Hugo reste présent en consultation : il voit qui modifie.
    const seen = await j("GET", `/presence?share=${sid}`, undefined, tHugo);
    assert.equal(seen.body.lock.name, "Léa Martin");
    assert.deepEqual(seen.body.editors.map((u) => u.name), ["Léa Martin"]);
    assert.deepEqual(seen.body.viewers.map((u) => u.name), ["Hugo Petit"]);
    // Écriture refusée tant que le verrou est détenu par un autre.
    assert.equal((await j("PUT", `/file?share=${sid}`, undefined, tHugo, "fake-docx-hugo")).status, 409);

    // Léa enregistre avec la bonne version, puis libère le verrou.
    const put2 = await j("PUT", `/file?path=doc.docx&baseMtime=${v1}`, undefined, tLea, "fake-docx-v2");
    assert.equal(put2.status, 200);
    const v2 = put2.body.mtime;
    assert.notEqual(v2, v1);
    assert.equal((await j("POST", "/presence/leave?path=doc.docx", {}, tLea)).status, 200);

    // Version périmée : conflit explicite, fichier intact.
    const stale = await j("PUT", `/file?share=${sid}&baseMtime=${v1}`, undefined, tHugo, "fake-docx-hugo");
    assert.equal(stale.status, 409);
    assert.equal(stale.body.details.code, "conflict");
    assert.equal(stale.body.details.currentMtime, v2);
    assert.equal((await j("GET", "/file?path=doc.docx", undefined, tLea)).body, "fake-docx-v2");
    const put3 = await j("PUT", `/file?share=${sid}&baseMtime=${v2}`, undefined, tHugo, "fake-docx-v3");
    assert.equal(put3.status, 200);
    const v3 = put3.body.mtime;

    // Heartbeat : Hugo garde le verrou ; après expiration, Léa peut le reprendre.
    const held = await j("POST", `/presence?share=${sid}`, { mode: "edit", baseMtime: v3 }, tHugo);
    assert.equal(held.body.holdsLock, true);
    assert.equal((await j("POST", `/presence/heartbeat?share=${sid}`, {}, tHugo)).body.holdsLock, true);
    await sleep(400);
    const retaken = await j("POST", "/presence?path=doc.docx", { mode: "edit", baseMtime: v3 }, tLea);
    assert.equal(retaken.status, 200, "le verrou expiré doit pouvoir être repris");
    assert.equal(retaken.body.holdsLock, true);

    // La correction de l'enseignant reste séparée : elle passe même pendant que Léa détient le verrou.
    await j("POST", "/shares", { path: "doc.docx", withUsers: [hugo.user], toTeacher: true, mode: "edit" }, tLea);
    const corr = await j("PUT", `/correction?share=${sid}`, { html: "<p>Corrigé</p>", base: "fake-docx-v3" }, tProf);
    assert.equal(corr.status, 200);
    assert.equal((await j("GET", `/correction?share=${sid}`, undefined, tLea)).body.status, "pending");
    assert.equal((await j("POST", "/presence/heartbeat?path=doc.docx", {}, tLea)).body.holdsLock, true);
    assert.equal((await j("GET", `/presence?path=doc.docx`, undefined, tLea)).body.lock.name, "Léa Martin");
  } finally { srv.close(); }
});

test("collaboration vidéo : verrou, présence et conflit de version sur un montage partagé", async () => {
  const srv = app.listen(0); const B = `http://localhost:${srv.address().port}/api`;
  const j = async (m, u, body, tok, raw) => {
    const r = await fetch(B + u, { method: m, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    return { status: r.status, body: await r.text().then((t) => { try { return JSON.parse(t); } catch { return t; } }) };
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const video = (id) => JSON.stringify({ schemaVersion: 1, editor: "openreel", project: { id, mediaLibrary: { items: [] }, tracks: [] } });
  try {
    const ws = (await j("POST", "/workspaces", { key: "k", sheetId: SHEET_VIDEO, adminUser: "prof", adminPassword: "12345678", names: ["Léa Martin", "Hugo Petit"] })).body;
    const [lea, hugo] = ws.users;
    const login = async (user, code) => {
      const first = (await j("POST", "/login", { sheet: SHEET_VIDEO, user: user.user, secret: code })).body;
      await j("POST", "/password", { newPassword: "nouveaumdp1" }, first.token);
      return (await j("POST", "/login", { sheet: SHEET_VIDEO, user: user.user, secret: "nouveaumdp1" })).body.token;
    };
    const tLea = await login(lea, lea.code), tHugo = await login(hugo, hugo.code);

    const put1 = await j("PUT", "/file?path=montage.videoscribe", undefined, tLea, video("p1"));
    assert.equal(put1.status, 200);
    const v1 = put1.body.mtime;

    // Léa prend le verrou ; le partage en écriture conserve le mode edit pour la vidéo.
    const lock = await j("POST", "/presence?path=montage.videoscribe", { mode: "edit", baseMtime: v1 }, tLea);
    assert.equal(lock.status, 200);
    assert.equal(lock.body.holdsLock, true);
    await j("POST", "/shares", { path: "montage.videoscribe", withUsers: [hugo.user], mode: "edit" }, tLea);
    const sid = (await j("GET", "/shares", undefined, tLea)).body.outgoing[0].id;
    assert.equal((await j("GET", "/shares", undefined, tLea)).body.outgoing[0].mode, "edit");
    // L'invité peut écrire le projet et ses assets.
    assert.equal((await j("GET", `/file-info?share=${sid}`, undefined, tHugo)).body.canWrite, true);
    assert.equal((await j("PUT", `/file?share=${sid}&asset=clip.mp4`, undefined, tHugo, "fake-mp4")).status, 200);
    // Mais pas prendre le verrou tant que Léa le détient.
    const denied = await j("POST", `/presence?share=${sid}`, { mode: "edit" }, tHugo);
    assert.equal(denied.status, 409);
    assert.equal(denied.body.details.code, "locked");
    assert.equal(denied.body.details.holder.name, "Léa Martin");
    const seen = await j("GET", `/presence?share=${sid}`, undefined, tHugo);
    assert.equal(seen.body.lock.name, "Léa Martin");
    assert.deepEqual(seen.body.editors.map((u) => u.name), ["Léa Martin"]);
    assert.deepEqual(seen.body.viewers.map((u) => u.name), ["Hugo Petit"]);
    assert.equal((await j("PUT", `/file?share=${sid}`, undefined, tHugo, video("p-hugo"))).status, 409);

    // Léa enregistre avec la bonne version, puis libère le verrou.
    const put2 = await j("PUT", `/file?path=montage.videoscribe&baseMtime=${v1}`, undefined, tLea, video("p2"));
    assert.equal(put2.status, 200);
    const v2 = put2.body.mtime;
    assert.notEqual(v2, v1);
    assert.equal((await j("POST", "/presence/leave?path=montage.videoscribe", {}, tLea)).status, 200);

    // Version périmée : conflit explicite, fichier intact.
    const stale = await j("PUT", `/file?share=${sid}&baseMtime=${v1}`, undefined, tHugo, video("p-hugo"));
    assert.equal(stale.status, 409);
    assert.equal(stale.body.details.code, "conflict");
    assert.equal(stale.body.details.currentMtime, v2);
    assert.deepEqual((await j("GET", "/file?path=montage.videoscribe", undefined, tLea)).body, JSON.parse(video("p2")));
    const put3 = await j("PUT", `/file?share=${sid}&baseMtime=${v2}`, undefined, tHugo, video("p3"));
    assert.equal(put3.status, 200);
    const v3 = put3.body.mtime;

    // Heartbeat : Hugo garde le verrou ; après expiration, Léa peut le reprendre.
    const held = await j("POST", `/presence?share=${sid}`, { mode: "edit", baseMtime: v3 }, tHugo);
    assert.equal(held.body.holdsLock, true);
    assert.equal((await j("POST", `/presence/heartbeat?share=${sid}`, {}, tHugo)).body.holdsLock, true);
    await sleep(400);
    const retaken = await j("POST", "/presence?path=montage.videoscribe", { mode: "edit", baseMtime: v3 }, tLea);
    assert.equal(retaken.status, 200, "le verrou expiré doit pouvoir être repris");
    assert.equal(retaken.body.holdsLock, true);

    // La correction reste réservée aux documents Word.
    assert.equal((await j("POST", `/presence?share=${sid}`, { mode: "correction" }, tHugo)).status, 400);
  } finally { srv.close(); }
});

test("issue #5 : copie figée DOCX — suppression de la source retire la soumission, correction puis acceptation", async () => {
  const srv = app.listen(0); const B = `http://localhost:${srv.address().port}/api`;
  const { j, getBytes, student: t, teacher: at } = await makeSheet(B, SHEET_B, "Léa Martin");
  try {
    const original = minimalDocx("Devoir original");
    const corrected = minimalDocx("Devoir corrigé");
    assert.equal(original.subarray(0, 4).toString("latin1"), "PK\x03\x04");
    assert.equal((await j("PUT", "/file?path=devoir.docx", undefined, t, original)).status, 200);
    assert.equal((await j("POST", "/shares", { path: "devoir.docx", toTeacher: true }, t)).status, 200);
    let incoming = (await j("GET", "/shares", undefined, at)).body.incoming;
    assert.equal(incoming.length, 1);
    assert.equal(incoming[0].correction.status, "submitted");
    assert.equal(incoming[0].sourceDeleted, false);
    assert.ok(incoming[0].submission.size > 0);
    // Supprimer la source retire aussi la soumission non traitée : l'enseignant
    // ne voit plus un document supprimé (ni sa copie figée).
    const deleted = await j("DELETE", "/file?path=devoir.docx", undefined, t);
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.withdrawnShares, 1);
    incoming = (await j("GET", "/shares", undefined, at)).body.incoming;
    assert.equal(incoming.length, 0, "la soumission est retirée avec le fichier supprimé");
    // Renvoi pour la suite du test : correction puis acceptation.
    assert.equal((await j("PUT", "/file?path=devoir.docx", undefined, t, original)).status, 200);
    assert.equal((await j("POST", "/shares", { path: "devoir.docx", toTeacher: true }, t)).status, 200);
    incoming = (await j("GET", "/shares", undefined, at)).body.incoming;
    assert.equal(incoming.length, 1);
    assert.equal(incoming[0].correction.status, "submitted");
    // Compat : l'ancien format {base, html} est accepté et relu en {submitted, corrected}.
    assert.equal((await j("PUT", `/correction?share=${incoming[0].id}`, { base: "ancien-base", html: "ancien-html" }, at)).status, 200);
    let c = (await j("GET", `/correction?share=${incoming[0].id}`, undefined, at)).body;
    assert.equal(c.submitted, "ancien-base");
    assert.equal(c.corrected, "ancien-html");
    // Correction au nouveau format, base vide acceptée pour un DOCX.
    const sid = incoming[0].id;
    assert.equal((await j("PUT", `/correction?share=${sid}`, { submitted: "", corrected: JSON.stringify({ doc: "corrige" }) }, at)).status, 200);
    // Même corrigée (pending), supprimer la source retire la soumission.
    assert.equal((await j("DELETE", "/file?path=devoir.docx", undefined, t)).status, 200);
    incoming = (await j("GET", "/shares", undefined, at)).body.incoming;
    assert.equal(incoming.length, 0, "la soumission corrigée est aussi retirée avec le fichier");
    // Renvoi, correction puis acceptation : le fichier vivant est mis à jour.
    assert.equal((await j("PUT", "/file?path=devoir.docx", undefined, t, original)).status, 200);
    assert.equal((await j("POST", "/shares", { path: "devoir.docx", toTeacher: true }, t)).status, 200);
    const sid2 = (await j("GET", "/shares", undefined, at)).body.incoming[0].id;
    assert.equal((await j("PUT", `/correction?share=${sid2}`, { submitted: "", corrected: JSON.stringify({ doc: "corrige" }) }, at)).status, 200);
    const docxType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    assert.equal((await j("POST", `/correction/accept?share=${sid2}`, undefined, t, corrected, docxType)).status, 200);
    const restored = await getBytes("/file?path=devoir.docx", t);
    assert.equal(restored.status, 200);
    assert.deepEqual(restored.bytes, corrected);
    incoming = (await j("GET", "/shares", undefined, at)).body.incoming;
    assert.equal(incoming[0].sourceDeleted, false);
    assert.equal(incoming[0].correction.status, "accepted");
    // Une correction acceptée ne peut plus être acceptée une seconde fois.
    assert.equal((await j("POST", `/correction/accept?share=${sid2}`, undefined, t, corrected, docxType)).status, 400);
  } finally { srv.close(); }
});

test("issue #5 : refus avec commentaire, renvoi, retrait enseignant, renommage conservé", async () => {
  const srv = app.listen(0); const B = `http://localhost:${srv.address().port}/api`;
  const { j, student: t, teacher: at } = await makeSheet(B, SHEET_C, "Léa Martin");
  try {
    assert.equal((await j("PUT", "/file?path=redac.docx", undefined, t, minimalDocx("Rédaction"))).status, 200);
    assert.equal((await j("POST", "/shares", { path: "redac.docx", toTeacher: true }, t)).status, 200);
    let sid = (await j("GET", "/shares", undefined, at)).body.incoming[0].id;
    // Annuler l'envoi d'une soumission non traitée est refusé côté élève.
    assert.equal((await j("POST", "/shares", { path: "redac.docx", toTeacher: false }, t)).status, 409);
    // Refus avec commentaire.
    assert.equal((await j("POST", `/correction/reject?share=${sid}`, { comment: "À refaire" }, at)).status, 200);
    let outgoing = (await j("GET", "/shares", undefined, t)).body.outgoing;
    assert.equal(outgoing[0].correction.status, "rejected");
    assert.equal(outgoing[0].correction.comment, "À refaire");
    // Après refus, supprimer la source retire aussi la soumission refusée.
    assert.equal((await j("DELETE", "/file?path=redac.docx", undefined, t)).status, 200);
    assert.equal((await j("GET", "/shares", undefined, at)).body.incoming.length, 0);
    // Renvoi explicite : nouveau cycle, source de nouveau présente.
    assert.equal((await j("PUT", "/file?path=redac.docx", undefined, t, minimalDocx("Rédaction v2"))).status, 200);
    assert.equal((await j("POST", "/shares", { path: "redac.docx", toTeacher: true, resend: true }, t)).status, 200);
    outgoing = (await j("GET", "/shares", undefined, t)).body.outgoing;
    assert.equal(outgoing[0].correction.status, "submitted");
    assert.equal(outgoing[0].sourceDeleted, false);
    // Retrait par l'enseignant : la soumission disparaît, puis la suppression est libre.
    sid = outgoing[0].id;
    assert.equal((await j("DELETE", `/shares/${sid}`, undefined, t)).status, 403, "le retrait est réservé à l'enseignant");
    assert.equal((await j("DELETE", `/shares/${sid}`, undefined, at)).status, 200);
    assert.equal((await j("GET", "/shares", undefined, at)).body.incoming.length, 0);
    assert.equal((await j("DELETE", "/file?path=redac.docx", undefined, t)).status, 200);
    // Renommage : le partage et la soumission suivent le nouveau chemin.
    assert.equal((await j("PUT", "/file?path=a.docx", undefined, t, minimalDocx("A"))).status, 200);
    assert.equal((await j("POST", "/shares", { path: "a.docx", toTeacher: true }, t)).status, 200);
    assert.equal((await j("POST", "/move?path=a.docx", { to: "b.docx" }, t)).status, 200);
    const moved = (await j("GET", "/shares", undefined, at)).body.incoming;
    assert.equal(moved.length, 1);
    assert.equal(moved[0].path, "b.docx");
  } finally { srv.close(); }
});

test("correction DOCX : envoi, correction enseignant, acceptation", async () => {
  const srv = app.listen(0); const B = `http://localhost:${srv.address().port}/api`;
  const j = async (m, u, body, tok, raw) => {
    const r = await fetch(B + u, { method: m, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    return { status: r.status, body: await r.text().then((t) => { try { return JSON.parse(t); } catch { return t; } }) };
  };
  // Faux DOCX minimal : seule la signature ZIP (PK) est validée par le serveur ;
  // la validité OOXML complète relève de l'éditeur WordScribe.
  const fakeDocx = (tag) => Buffer.from(`PK\x03\x04${tag}`, "latin1");
  try {
    const ws = (await j("POST", "/workspaces", { key: "k", sheetId: SHEET_D, adminUser: "prof", adminPassword: "12345678", names: ["Léa Martin"] })).body;
    const { user, code } = ws.users[0];
    const first = (await j("POST", "/login", { sheet: SHEET_D, user, secret: code })).body;
    await j("POST", "/password", { newPassword: "nouveaumdp1" }, first.token);
    const t = (await j("POST", "/login", { sheet: SHEET_D, user, secret: "nouveaumdp1" })).body.token;
    assert.equal((await j("PUT", "/file?path=devoir.docx", undefined, t, fakeDocx("ORIGINAL"))).status, 200);
    // Un fichier non WordScribe reste refusé en correction.
    assert.equal((await j("PUT", "/file?path=image.png", undefined, t, Buffer.from("PNG", "latin1"))).status, 200);
    assert.equal((await j("POST", "/shares", { path: "image.png", toTeacher: true }, t)).status, 400);
    // Envoi du DOCX en correction (400 avant le passage au format DOCX).
    assert.equal((await j("POST", "/shares", { path: "devoir.docx", toTeacher: true }, t)).status, 200);
    const at = (await j("POST", "/login", { sheet: SHEET_D, user: "prof", secret: "12345678" })).body.token;
    const incoming = (await j("GET", "/shares", undefined, at)).body.incoming;
    assert.equal(incoming.length, 1);
    assert.equal(incoming[0].path, "devoir.docx");
    const sid = incoming[0].id;
    // Correction de l'enseignant, base + corrigé d'environ 3 Mo au total : la
    // limite JSON globale de 2 Mo ne doit pas bloquer un DOCX avec images.
    const big = "x".repeat(1_500_000);
    assert.equal((await j("PUT", `/correction?share=${sid}`, { html: big, base: big }, at)).status, 200);
    assert.equal((await j("GET", `/correction?share=${sid}`, undefined, t)).body.status, "pending");
    // Acceptation sans Content-Type DOCX : le serveur valide la signature PK,
    // pas l'en-tête (cas d'un Blob exporté sans type).
    assert.equal((await j("POST", `/correction/accept?share=${sid}`, undefined, t, fakeDocx("CORRIGE"))).status, 200);
    assert.equal((await j("GET", "/file?path=devoir.docx", undefined, t)).body, "PK\x03\x04CORRIGE");
    assert.equal((await j("GET", `/correction?share=${sid}`, undefined, t)).body.status, "accepted");
    // Un corps qui n'est pas un DOCX reste refusé.
    assert.equal((await j("POST", `/correction/accept?share=${sid}`, undefined, t, Buffer.from("pas un docx", "latin1"))).status, 400);

  } finally { srv.close(); }
});

test("partages : collaboration et correction distingués ; suppression d'un fichier partagé retire le partage", async () => {
  const srv = app.listen(0); const B = `http://localhost:${srv.address().port}/api`;
  const j = async (m, u, body, tok, raw, contentType) => {
    const r = await fetch(B + u, { method: m, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(body ? { "content-type": "application/json" } : {}), ...(contentType ? { "content-type": contentType } : {}) }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    return { status: r.status, body: await r.text().then((t) => { try { return JSON.parse(t); } catch { return t; } }) };
  };
  try {
    const ws = (await j("POST", "/workspaces", { key: "k", sheetId: SHEET_G, adminUser: "prof", adminPassword: "12345678", names: ["Léa Martin", "Hugo Petit"] })).body;
    const [lea, hugo] = ws.users;
    const login = async (user, code) => {
      const first = (await j("POST", "/login", { sheet: SHEET_G, user: user.user, secret: code })).body;
      await j("POST", "/password", { newPassword: "nouveaumdp1" }, first.token);
      return (await j("POST", "/login", { sheet: SHEET_G, user: user.user, secret: "nouveaumdp1" })).body.token;
    };
    const tLea = await login(lea, lea.code), tHugo = await login(hugo, hugo.code);
    const tProf = (await j("POST", "/login", { sheet: SHEET_G, user: "prof", secret: "12345678" })).body.token;
    const docx = minimalDocx("Devoir");
    const sharesOf = async (tok) => (await j("GET", "/shares", undefined, tok)).body;

    // 1) Collaboration : le destinataire voit le document, avec le nom du destinataire côté envoyeur.
    assert.equal((await j("PUT", "/file?path=collab.docx", undefined, tLea, docx)).status, 200);
    assert.equal((await j("POST", "/shares", { path: "collab.docx", withUsers: [hugo.user], toTeacher: false, mode: "view" }, tLea)).status, 200);
    let hugoIn = (await sharesOf(tHugo)).incoming;
    assert.equal(hugoIn.length, 1, "le collaborateur doit voir le document reçu");
    assert.equal(hugoIn[0].path, "collab.docx");
    assert.equal(hugoIn[0].toTeacher, false);
    const leaOut = (await sharesOf(tLea)).outgoing;
    assert.deepEqual(leaOut[0].withNames, ["Hugo Petit"], "le nom du destinataire est renvoyé, pas seulement son identifiant");
    assert.equal(leaOut[0].teacherName, null);

    // 2) Correction seule : aucun collaborateur, le destinataire est l'enseignant (jamais « 0 personnes »).
    assert.equal((await j("PUT", "/file?path=correct.docx", undefined, tLea, docx)).status, 200);
    assert.equal((await j("POST", "/shares", { path: "correct.docx", withUsers: [], toTeacher: true, mode: "view" }, tLea)).status, 200);
    const profIn = (await sharesOf(tProf)).incoming;
    assert.equal(profIn.length, 1, "l'enseignant doit voir la soumission en correction");
    assert.equal(profIn[0].path, "correct.docx");
    assert.equal(profIn[0].teacherName, "Enseignant");
    assert.deepEqual(profIn[0].withNames, []);
    assert.equal((await sharesOf(tHugo)).incoming.length, 1, "la correction ne doit pas apparaître chez le collaborateur");
    const leaOut2 = (await sharesOf(tLea)).outgoing.find((s) => s.path === "correct.docx");
    assert.deepEqual(leaOut2.withNames, []);
    assert.equal(leaOut2.teacherName, "Enseignant");

    // 3) Même document en collaboration ET en correction : visible des deux côtés, sans se mélanger.
    assert.equal((await j("PUT", "/file?path=mixte.docx", undefined, tLea, docx)).status, 200);
    assert.equal((await j("POST", "/shares", { path: "mixte.docx", withUsers: [hugo.user], toTeacher: true, mode: "view" }, tLea)).status, 200);
    assert.ok((await sharesOf(tHugo)).incoming.some((s) => s.path === "mixte.docx"), "le collaborateur voit le document mixte");
    assert.ok((await sharesOf(tProf)).incoming.some((s) => s.path === "mixte.docx"), "l'enseignant voit le document mixte");
    const mixteOut = (await sharesOf(tLea)).outgoing.find((s) => s.path === "mixte.docx");
    assert.deepEqual(mixteOut.withNames, ["Hugo Petit"]);
    assert.equal(mixteOut.teacherName, "Enseignant");

    // 4) Supprimer la source retire aussi le partage en collaboration : le
    // document disparaît de « Partagés avec moi » chez le destinataire.
    const deleted = await j("DELETE", "/file?path=collab.docx", undefined, tLea);
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.withdrawnShares, 1);
    assert.ok(!(await sharesOf(tHugo)).incoming.some((s) => s.path === "collab.docx"),
      "le document ne doit plus être visible chez le destinataire");
  } finally { srv.close(); }
});

test("import par morceaux : reprise à l'offset serveur après interruption", async () => {
  const srv = app.listen(0); const B = `http://localhost:${srv.address().port}/api`;
  const { j, getBytes, student: t } = await makeSheet(B, SHEET_E, "Léa Martin");
  try {
    const content = Buffer.from("abcdefghij".repeat(1000)); // 10 000 octets
    const size = content.length, lastModified = 1700000000000;
    const start = await j("POST", "/upload/start?scope=me&path=video.mp4", { size, lastModified }, t);
    assert.equal(start.status, 200);
    assert.equal(start.body.offset, 0);
    assert.equal(start.body.resumed, false);
    const id = start.body.id;
    const chunk = async (offset, buf) => {
      const hash = crypto.createHash("sha256").update(buf).digest("hex");
      const r = await fetch(`${B}/upload/${id}/chunk?offset=${offset}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${t}`, "x-chunk-sha256": hash },
        body: buf,
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    // Premier morceau, puis interruption simulée (nouveau start).
    const first = await chunk(0, content.subarray(0, 4000));
    assert.equal(first.status, 200);
    assert.equal(first.body.offset, 4000);
    const resumed = await j("POST", "/upload/start?scope=me&path=video.mp4", { size, lastModified }, t);
    assert.equal(resumed.status, 200);
    assert.equal(resumed.body.id, id);
    assert.equal(resumed.body.offset, 4000);
    assert.equal(resumed.body.resumed, true);
    // Un morceau au mauvais offset est refusé (409), pas écrit.
    assert.equal((await chunk(0, content.subarray(0, 100))).status, 409);
    const second = await chunk(4000, content.subarray(4000));
    assert.equal(second.status, 200);
    assert.equal(second.body.offset, 10000);
    assert.equal((await j("POST", `/upload/${id}/complete`, {}, t)).status, 200);
    const got = await getBytes("/file?path=video.mp4", t);
    assert.equal(got.status, 200);
    assert.deepEqual(got.bytes, content);
    // Après complétion, un nouveau start reconnaît le fichier terminé.
    const done = await j("POST", "/upload/start?scope=me&path=video.mp4", { size, lastModified }, t);
    assert.equal(done.body.completed, true);
    assert.equal(done.body.offset, size);
  } finally { srv.close(); }
});

test("suppression d'un dossier retire les soumissions qu'il contient", async () => {
  const srv = app.listen(0); const B = `http://localhost:${srv.address().port}/api`;
  const { j, student: t, teacher: at } = await makeSheet(B, SHEET_F, "Léa Martin");
  try {
    assert.equal((await j("POST", "/mkdir?path=dossier", {}, t)).status, 200);
    assert.equal((await j("PUT", "/file?path=dossier/devoir.docx", undefined, t, minimalDocx("Devoir"))).status, 200);
    assert.equal((await j("POST", "/shares", { path: "dossier/devoir.docx", toTeacher: true }, t)).status, 200);
    assert.equal((await j("GET", "/shares", undefined, at)).body.incoming.length, 1);
    const deleted = await j("DELETE", "/file?path=dossier", undefined, t);
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.withdrawnShares, 1);
    assert.equal((await j("GET", "/shares", undefined, at)).body.incoming.length, 0);
    assert.equal((await j("GET", "/file?path=dossier/devoir.docx", undefined, t)).status, 404);
  } finally { srv.close(); }
});

test("partage vidéo : l'invité lit le projet, ses assets et ses références liées", async () => {
  const srv = app.listen(0); const B = `http://localhost:${srv.address().port}/api`;
  const j = async (m, u, body, tok, raw) => {
    const r = await fetch(B + u, { method: m, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    return { status: r.status, body: await r.text().then((t) => { try { return JSON.parse(t); } catch { return t; } }) };
  };
  try {
    const ws = (await j("POST", "/workspaces", { key: "k", sheetId: SHEET_VIDEO, adminUser: "prof", adminPassword: "12345678", names: ["Léa Martin", "Hugo Petit"] })).body;
    const [lea, hugo] = ws.users;
    const login = async (user, code) => {
      const first = (await j("POST", "/login", { sheet: SHEET_VIDEO, user: user.user, secret: code })).body;
      await j("POST", "/password", { newPassword: "nouveaumdp1" }, first.token);
      return (await j("POST", "/login", { sheet: SHEET_VIDEO, user: user.user, secret: "nouveaumdp1" })).body.token;
    };
    const tLea = await login(lea, lea.code), tHugo = await login(hugo, hugo.code);
    const tProf = (await j("POST", "/login", { sheet: SHEET_VIDEO, user: "prof", secret: "12345678" })).body.token;

    // Léa : un média lié depuis « Mes dossiers », un asset du projet, et le projet qui les référence.
    assert.equal((await j("PUT", "/file?path=clip.mp4", undefined, tLea, "FAKE-MP4")).status, 200);
    assert.equal((await j("PUT", "/file?path=montage.videoscribe.assets/a-clip.mp4", undefined, tLea, "FAKE-ASSET")).status, 200);
    const project = JSON.stringify({ schemaVersion: 1, editor: "openreel", project: { id: "proj1", mediaLibrary: { items: [
      { id: "m1", name: "clip.mp4", scribeReference: { scope: "me", path: "clip.mp4" } },
      { id: "m2", name: "a-clip.mp4", scribeFile: "a-clip.mp4" },
    ] } } });
    assert.equal((await j("PUT", "/file?path=montage.videoscribe", undefined, tLea, project)).status, 200);

    // Partage du projet avec Hugo (lecture seule : la vidéo n'est pas collaborative).
    assert.equal((await j("POST", "/shares", { path: "montage.videoscribe", withUsers: [hugo.user], mode: "view" }, tLea)).status, 200);
    const sid = (await j("GET", "/shares", undefined, tLea)).body.outgoing[0].id;

    // Hugo lit le projet, son asset (route share + asset, déjà existante)…
    assert.equal((await j("GET", `/file-info?share=${sid}&asset=a-clip.mp4`, undefined, tHugo)).status, 200);
    // …et le média lié (nouvelle route share + ref).
    assert.equal((await j("GET", `/file-info?share=${sid}&ref=clip.mp4`, undefined, tHugo)).status, 200);
    const ticket = (await j("POST", `/media-ticket?share=${sid}&ref=clip.mp4`, {}, tHugo)).body.ticket;
    assert.ok(typeof ticket === "string" && ticket.length > 0);
    const r = await fetch(`${B}/file?share=${sid}&ref=clip.mp4&ticket=${ticket}`);
    assert.equal(r.status, 200);
    assert.equal(await r.text(), "FAKE-MP4");

    // Garde-fous : un fichier non référencé par le projet reste inaccessible…
    assert.equal((await j("GET", `/file-info?share=${sid}&ref=secret.mp4`, undefined, tHugo)).status, 403);
    assert.equal((await j("GET", `/file-info?share=${sid}&ref=../clip.mp4`, undefined, tHugo)).status, 400);
    // …et quelqu'un qui n'est pas invité n'accède à rien, même enseignant.
    assert.equal((await j("GET", `/file-info?share=${sid}&ref=clip.mp4`, undefined, tProf)).status, 403);
  } finally { srv.close(); }
});
