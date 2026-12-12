import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-correction-docx-"));
process.env.WORKSPACE_CREATE_KEY = "k";
const { app, pool } = await import("../src/index.js");
after(async () => { await pool.end(); });

const RUN = Date.now().toString(36);
const SHEET = `CD${RUN}`;

// Tour complet de correction d'un DOCX (retours de test, point 3) :
// l'envoi en correction d'un .docx doit fonctionner exactement comme pour
// un document texte (.doc.html / .word.json), et un type vraiment non
// corrigeable (.txt, .pdf, image) doit rester refusé avec le message
// « WordScribe », jamais l'ancien « Seuls les documents texte… »
// (message d'un serveur antérieur au passage au DOCX comme format de
// travail, commit 5450277, main 4164074).
// Couvre en plus les trajets que le test #6 ne couvrait pas : lecture du
// DOCX soumis par l'enseignant via ?share= (chemin de l'éditeur),
// refus puis renvoi, .DOCX en majuscules, fichier dans un sous-dossier,
// et retrait de la soumission quand la source est supprimée.
test("correction DOCX : envoi, ouverture enseignant, refus/renvoi, acceptation", async () => {
  const srv = app.listen(0); const B = `http://localhost:${srv.address().port}/api`;
  const j = async (m, u, body, tok, raw) => {
    const r = await fetch(B + u, { method: m, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    return { status: r.status, body: await r.text().then((t) => { try { return JSON.parse(t); } catch { return t; } }) };
  };
  const getBytes = async (u, tok) => {
    const r = await fetch(B + u, { headers: { authorization: `Bearer ${tok}` } });
    return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()) };
  };
  // Faux DOCX minimal : seule la signature ZIP (PK) est validée par le serveur ;
  // la validité OOXML complète relève de l'éditeur WordScribe.
  const fakeDocx = (tag) => Buffer.from(`PK\x03\x04${tag}`, "latin1");
  try {
    const ws = (await j("POST", "/workspaces", { key: "k", sheetId: SHEET, adminUser: "prof", adminPassword: "12345678", names: ["Léa Martin"] })).body;
    assert.equal(ws.users?.length, 1, "création de l'espace");
    const { user, code } = ws.users[0];
    const first = (await j("POST", "/login", { sheet: SHEET, user, secret: code })).body;
    await j("POST", "/password", { newPassword: "nouveaumdp1" }, first.token);
    const t = (await j("POST", "/login", { sheet: SHEET, user, secret: "nouveaumdp1" })).body.token;
    const at = (await j("POST", "/login", { sheet: SHEET, user: "prof", secret: "12345678" })).body.token;

    // Fichiers de l'élève : deux DOCX (dont un en majuscules et un en sous-dossier),
    // et trois types vraiment non corrigeables.
    assert.equal((await j("PUT", "/file?path=devoir.docx", undefined, t, fakeDocx("ORIGINAL"))).status, 200);
    assert.equal((await j("PUT", "/file?path=DEVOIR2.DOCX", undefined, t, fakeDocx("MAJUSCULES"))).status, 200);
    assert.equal((await j("PUT", "/file?path=dossier/devoir3.docx", undefined, t, fakeDocx("DOSSIER"))).status, 200);
    assert.equal((await j("PUT", "/file?path=notes.txt", undefined, t, "texte brut")).status, 200);
    assert.equal((await j("PUT", "/file?path=doc.pdf", undefined, t, Buffer.from("%PDF-faux", "latin1"))).status, 200);
    assert.equal((await j("PUT", "/file?path=image.png", undefined, t, Buffer.from("PNG", "latin1"))).status, 200);

    // Les types non WordScribe restent refusés en correction, avec le message actuel.
    for (const p of ["notes.txt", "doc.pdf", "image.png"]) {
      const refused = await j("POST", "/shares", { path: p, toTeacher: true }, t);
      assert.equal(refused.status, 400, `${p} refusé`);
      assert.match(refused.body.error, /WordScribe/, `${p} : message WordScribe`);
      assert.doesNotMatch(refused.body.error, /documents texte/, `${p} : plus l'ancien message`);
    }

    // Envoi des trois DOCX en correction : acceptés comme les documents texte.
    for (const p of ["devoir.docx", "DEVOIR2.DOCX", "dossier/devoir3.docx"]) {
      assert.equal((await j("POST", "/shares", { path: p, toTeacher: true }, t)).status, 200, `${p} envoyé`);
    }
    const incoming = (await j("GET", "/shares", undefined, at)).body.incoming;
    assert.equal(incoming.length, 3);
    const byPath = Object.fromEntries(incoming.map((s) => [s.path, s]));
    assert.equal(byPath["devoir.docx"].correction.status, "submitted");

    // L'enseignant ouvre le DOCX soumis via le partage (chemin de l'éditeur
    // WordScribe : GET /file?share= puis openDocx) : il reçoit les octets envoyés.
    const read = await getBytes(`/file?share=${byPath["devoir.docx"].id}`, at);
    assert.equal(read.status, 200);
    assert.equal(read.bytes.toString("latin1"), "PK\x03\x04ORIGINAL");

    // Correction par l'enseignant (ligne ~946 : accepte les .docx).
    const correctedJson = JSON.stringify({ doc: "corrige" });
    const submittedJson = JSON.stringify({ doc: "original" });
    assert.equal((await j("PUT", `/correction?share=${byPath["devoir.docx"].id}`, { submitted: submittedJson, corrected: correctedJson }, at)).status, 200);
    assert.equal((await j("GET", `/correction?share=${byPath["devoir.docx"].id}`, undefined, t)).body.status, "pending");
    // Un brouillon de correction peut être ré-enregistré.
    assert.equal((await j("PUT", `/correction?share=${byPath["devoir.docx"].id}`, { submitted: submittedJson, corrected: correctedJson }, at)).status, 200);

    // Refus puis renvoi sur le deuxième DOCX : le cycle repart à « submitted ».
    assert.equal((await j("POST", `/correction/reject?share=${byPath["DEVOIR2.DOCX"].id}`, { comment: "À refaire" }, at)).status, 200);
    assert.equal((await j("GET", `/correction?share=${byPath["DEVOIR2.DOCX"].id}`, undefined, t)).body.status, "rejected");
    assert.equal((await j("POST", "/shares", { path: "DEVOIR2.DOCX", toTeacher: true, resend: true }, t)).status, 200);
    assert.equal((await j("GET", `/correction?share=${byPath["DEVOIR2.DOCX"].id}`, undefined, t)).body.status, "submitted");

    // Une fois la correction en attente (pending), l'élève peut supprimer sa
    // source : la soumission est retirée avec le fichier, l'enseignant ne
    // voit plus le document supprimé (ni sa copie figée).
    assert.equal((await j("PUT", `/correction?share=${byPath["DEVOIR2.DOCX"].id}`, { submitted: submittedJson, corrected: correctedJson }, at)).status, 200);
    assert.equal((await j("DELETE", "/file?path=DEVOIR2.DOCX", undefined, t)).status, 200);
    const afterDelete = (await j("GET", "/shares", undefined, at)).body.incoming;
    assert.ok(!afterDelete.some((s) => s.path === "DEVOIR2.DOCX"), "la soumission est retirée avec le fichier");
    const readSnap = await getBytes(`/file?share=${byPath["DEVOIR2.DOCX"].id}`, at);
    assert.equal(readSnap.status, 404);

    // Acceptation du premier DOCX : sans Content-Type DOCX, le serveur valide
    // la signature PK ; un corps non DOCX reste refusé.
    assert.equal((await j("POST", `/correction/accept?share=${byPath["devoir.docx"].id}`, undefined, t, Buffer.from("pas un docx", "latin1"))).status, 400);
    assert.equal((await j("POST", `/correction/accept?share=${byPath["devoir.docx"].id}`, undefined, t, fakeDocx("CORRIGE"))).status, 200);
    assert.equal((await getBytes("/file?path=devoir.docx", t)).bytes.toString("latin1"), "PK\x03\x04CORRIGE");
    assert.equal((await j("GET", `/correction?share=${byPath["devoir.docx"].id}`, undefined, t)).body.status, "accepted");
  } finally { srv.close(); }
});
