// @ts-nocheck — node:test n'a pas de types dans ce projet (@types/node absent des devDependencies) ; le fichier est vérifié par l'exécution (tsx --test).
import test from "node:test";
import assert from "node:assert/strict";

// api.ts lit sessionStorage/localStorage au chargement : on les simule avant l'import.
const store = () => ({ getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
globalThis.sessionStorage = store();
globalThis.localStorage = store();
globalThis.window = globalThis;

const { downloadStreamed, createMemorySink, MEDIA_TICKET_TTL_MS } = await import("./file-download");
const { downloadResumable } = await import("./api");

const CONTENT = new Uint8Array(10_000_000).map((_, i) => i % 251);
const CHUNK = 4 * 1024 * 1024;

/** Un serveur factice qui sert CONTENT par morceaux Range, avec tickets révocables. */
function makeFakeServer() {
  let ticketSeq = 1;
  const valid = new Set(["ticket-1"]);
  const requests = [];
  const server = {
    requests,
    valid,
    /** Invalide le ticket courant : les requêtes suivantes répondent 401. */
    expireCurrentTicket() { valid.delete(`ticket-${ticketSeq}`); },
    /** Nouveau ticket valide (ce que ferait POST /media-ticket). */
    refreshUrl: async () => {
      ticketSeq += 1;
      const ticket = `ticket-${ticketSeq}`;
      valid.add(ticket);
      return `https://exemple/fichier.bin?ticket=${ticket}`;
    },
    fetch: async (url, init = {}) => {
      const ticket = new URL(url).searchParams.get("ticket") || "";
      const headers = init.headers || {};
      const range = headers.Range;
      requests.push({ url, range: range || null, ticket, method: init.method || "GET" });
      if (!valid.has(ticket)) {
        return new Response(JSON.stringify({ error: "Lien média expiré" }), { status: 401, headers: { "content-type": "application/json" } });
      }
      if (init.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-length": String(CONTENT.length) } });
      }
      const match = /bytes=(\d+)-(\d+)/.exec(range || "");
      const start = match ? Number(match[1]) : 0;
      const end = match ? Number(match[2]) : CONTENT.length - 1;
      return new Response(CONTENT.slice(start, end + 1), {
        status: 206,
        headers: { "content-range": `bytes ${start}-${end}/${CONTENT.length}` },
      });
    },
  };
  return server;
}

/** Un puits qui enregistre chaque écriture (taille, ordre) sans rien retenir d'autre. */
function makeCountingSink() {
  const sink = createMemorySink();
  const writes = [];
  const origWrite = sink.write.bind(sink);
  sink.write = async (chunk) => { writes.push(chunk.byteLength); await origWrite(chunk); };
  return { sink, writes };
}

test("expiration du ticket en cours de route : 401, nouveau ticket, reprise au même offset", { timeout: 8000 }, async () => {
  const server = makeFakeServer();
  // Le ticket expire juste après le premier morceau : la 2e requête Range répond 401.
  let chunkCount = 0;
  const origFetch = server.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const res = await origFetch(url, init);
    if (init.method !== "HEAD" && res.status === 206) {
      chunkCount += 1;
      if (chunkCount === 1) server.expireCurrentTicket();
    }
    return res;
  };
  const { sink, writes } = makeCountingSink();
  let refreshCalls = 0;
  const result = await downloadStreamed("https://exemple/fichier.bin?ticket=ticket-1", sink, {
    refreshUrl: async () => { refreshCalls += 1; return server.refreshUrl(); },
  });
  assert.equal(refreshCalls, 1, "un seul renouvellement de ticket");
  assert.equal(result.bytesDone, CONTENT.length);
  assert.equal(result.totalBytes, CONTENT.length);
  assert.deepEqual(sink.toBlob ? new Uint8Array(await sink.toBlob().arrayBuffer()) : null, CONTENT);
  // Le 2e morceau a été demandé deux fois (401 puis 206), le 1er une seule fois :
  // aucun octet déjà validé n'a été re-téléchargé.
  const ranges = server.requests.filter((r) => r.range).map((r) => r.range);
  assert.deepEqual(ranges, ["bytes=0-4194303", "bytes=4194304-8388607", "bytes=4194304-8388607", "bytes=8388608-9999999"]);
  // Mémoire bornée : aucune écriture ne dépasse un morceau.
  assert.ok(writes.length > 0 && writes.every((n) => n <= CHUNK));
});

test("renouvellement proactif : le ticket est renouvelé avant expiration, sans 401", { timeout: 8000 }, async () => {
  const server = makeFakeServer();
  globalThis.fetch = server.fetch;
  // Horloge pilotée : le téléchargement démarre à t=0, le ticket vit 15 min,
  // on renouvelle quand il reste moins de 5 min. On avance le temps entre
  // les morceaux pour franchir ce seuil sans jamais atteindre l'expiration.
  let now = 0;
  let chunkCount = 0;
  const origFetch = server.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const res = await origFetch(url, init);
    if (init.method !== "HEAD" && res.status === 206) {
      chunkCount += 1;
      if (chunkCount === 1) now = MEDIA_TICKET_TTL_MS - 5 * 60_000 + 1;
    }
    return res;
  };
  const { sink } = makeCountingSink();
  let refreshCalls = 0;
  const result = await downloadStreamed("https://exemple/fichier.bin?ticket=ticket-1", sink, {
    refreshUrl: async () => { refreshCalls += 1; return server.refreshUrl(); },
    now: () => now,
  });
  assert.equal(refreshCalls, 1, "renouvellement proactif avant expiration");
  assert.equal(result.bytesDone, CONTENT.length);
  assert.equal(server.requests.filter((r) => r.method === "GET" && r.url.includes("ticket-2")).length, 2, "les morceaux suivants utilisent le nouveau ticket");
  assert.ok(!server.requests.some((r) => r.method === "GET" && r.url.includes("ticket-1") && r.range?.startsWith("bytes=4194304")), "aucun morceau après le 1er avec l'ancien ticket");
});

test("streaming : les morceaux sont écrits au fur et à mesure, pas accumulés", { timeout: 8000 }, async () => {
  // Le serveur délivre le premier morceau en petites pièces, puis attend un
  // signal du test avant de délivrer la suite : si le téléchargement
  // accumulait tout en mémoire, le puits ne recevrait rien avant la fin.
  const piece = new Uint8Array(64 * 1024).map((_, i) => i % 251);
  let releaseSecondPiece;
  const secondPieceGate = new Promise((resolve) => { releaseSecondPiece = resolve; });
  let pulls = 0;
  globalThis.fetch = async (url, init = {}) => {
    if (init.method === "HEAD") {
      return new Response(null, { status: 200, headers: { "content-length": String(piece.length * 2) } });
    }
    const stream = new ReadableStream({
      async pull(controller) {
        pulls += 1;
        if (pulls === 1) { controller.enqueue(piece); return; }
        if (pulls === 2) { await secondPieceGate; controller.enqueue(piece); controller.close(); }
      },
    });
    return new Response(stream, { status: 206, headers: { "content-range": `bytes 0-131071/131072` } });
  };
  const { sink, writes } = makeCountingSink();
  const done = downloadStreamed("https://exemple/fichier.bin?ticket=ticket-1", sink, { chunkBytes: 1024 * 1024 });
  // Attendre que la première pièce soit écrite, alors que la deuxième n'a
  // même pas encore été délivrée par le serveur.
  for (let i = 0; i < 100 && writes.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(writes.length, 1, "la première pièce est écrite avant la fin du morceau");
  assert.equal(writes[0], piece.length, "écrite telle quelle, sans regroupement");
  releaseSecondPiece();
  const result = await done;
  assert.equal(result.bytesDone, piece.length * 2);
  assert.equal(writes.length, 2, "une écriture par pièce reçue, pas une seule à la fin");
});

test("reprise à un offset : seuls les octets manquants sont demandés", { timeout: 8000 }, async () => {
  const server = makeFakeServer();
  globalThis.fetch = server.fetch;
  const { sink } = makeCountingSink();
  // Simulation d'une première session : les 4 premiers Mo déjà écrits.
  await sink.write(CONTENT.slice(0, CHUNK));
  const result = await downloadStreamed("https://exemple/fichier.bin?ticket=ticket-1", sink, { startOffset: CHUNK });
  assert.equal(result.bytesDone, CONTENT.length);
  const ranges = server.requests.filter((r) => r.range).map((r) => r.range);
  assert.deepEqual(ranges, ["bytes=4194304-8388607", "bytes=8388608-9999999"]);
  assert.deepEqual(new Uint8Array(await sink.toBlob().arrayBuffer()), CONTENT);
});

test("annulation : rejet immédiat, le puits n'est pas fermé par le téléchargement", { timeout: 8000 }, async () => {
  globalThis.fetch = async (_url, init = {}) => {
    if (init.method === "HEAD") return new Response(null, { status: 200, headers: { "content-length": String(CONTENT.length) } });
    return new Promise((_resolve, reject) => {
      const signal = init.signal;
      signal?.addEventListener("abort", () => { const e = new Error("aborted"); e.name = "AbortError"; reject(e); }, { once: true });
    });
  };
  const { sink } = makeCountingSink();
  let closed = false;
  const origClose = sink.close.bind(sink);
  sink.close = async () => { closed = true; await origClose(); };
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(
    downloadStreamed("https://exemple/fichier.bin?ticket=ticket-1", sink, { signal: controller.signal, chunkTimeoutMs: 10_000 }),
    /interrompu/i,
  );
  assert.equal(closed, false, "le téléchargement ne ferme pas le puits : c'est l'appelant qui décide (abandon ou reprise)");
});

test("401 sans moyen de renouveler le ticket : erreur française claire, pas de boucle", { timeout: 8000 }, async () => {
  const server = makeFakeServer();
  server.expireCurrentTicket();
  globalThis.fetch = server.fetch;
  const { sink } = makeCountingSink();
  await assert.rejects(
    downloadStreamed("https://exemple/fichier.bin?ticket=ticket-1", sink, { maxAttempts: 3 }),
    /lien.*expiré|expiré.*lien/i,
  );
  assert.equal(server.requests.filter((r) => r.method === "GET").length, 1, "pas de réessais inutiles sans refreshUrl");
});

test("downloadResumable accepte refreshUrl : le Blob final reste identique", { timeout: 8000 }, async () => {
  const server = makeFakeServer();
  let chunkCount = 0;
  const origFetch = server.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const res = await origFetch(url, init);
    if (init.method !== "HEAD" && res.status === 206) {
      chunkCount += 1;
      if (chunkCount === 1) server.expireCurrentTicket();
    }
    return res;
  };
  const blob = await downloadResumable("https://exemple/fichier.bin?ticket=ticket-1", undefined, undefined, {
    refreshUrl: () => server.refreshUrl(),
  });
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), CONTENT);
});

test("reprise réseau : le téléchargement attend le retour du réseau au lieu de brûler ses tentatives", { timeout: 8000 }, async () => {
  // Le réseau tombe pendant le 1er morceau, puis revient : le téléchargement
  // doit attendre (sans consommer ses 5 tentatives) puis terminer.
  const server = makeFakeServer();
  let calls = 0;
  let onlineWaitCalls = 0;
  let releaseOnline;
  const onlineGate = new Promise((resolve) => { releaseOnline = resolve; });
  const prevNavigator = globalThis.navigator;
  Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
  try {
    globalThis.fetch = async (url, init = {}) => {
      calls += 1;
      if (init.method === "HEAD") return server.fetch(url, init);
      if (calls <= 2) throw new TypeError("Failed to fetch");
      return server.fetch(url, init);
    };
    const { sink } = makeCountingSink();
    const done = downloadStreamed("https://exemple/fichier.bin?ticket=ticket-1", sink, {
      maxAttempts: 5,
      waitForOnline: async () => { onlineWaitCalls += 1; await onlineGate; },
    });
    // Le 1er morceau échoue, puis le délai entre tentatives (800 ms) passe :
    // c'est seulement ensuite que le téléchargement attend le réseau.
    await new Promise((r) => setTimeout(r, 1200));
    assert.ok(onlineWaitCalls >= 1, "le téléchargement a attendu le retour du réseau");
    releaseOnline();
    const result = await done;
    assert.equal(result.bytesDone, CONTENT.length);
    assert.deepEqual(new Uint8Array(await sink.toBlob().arrayBuffer()), CONTENT);
  } finally {
    Object.defineProperty(globalThis, "navigator", { value: prevNavigator, configurable: true });
  }
});

test("annulation pendant l'attente entre deux tentatives : rejet immédiat, pas d'attente du délai", { timeout: 8000 }, async () => {
  globalThis.fetch = async (_url, init = {}) => {
    if (init.method === "HEAD") return new Response(null, { status: 200, headers: { "content-length": "1000" } });
    throw new TypeError("Failed to fetch");
  };
  const { sink } = makeCountingSink();
  const controller = new AbortController();
  const startedAt = Date.now();
  const promise = downloadStreamed("https://exemple/fichier.bin?ticket=ticket-1", sink, {
    signal: controller.signal, maxAttempts: 5, chunkTimeoutMs: 5_000,
  });
  // Annuler 100 ms après le premier échec : le délai entre tentatives est
  // de 800 ms, le rejet doit arriver bien avant la fin de ce délai.
  setTimeout(() => controller.abort(), 150);
  await assert.rejects(promise, /interrompu/i);
  assert.ok(Date.now() - startedAt < 1500, `annulation rapide, mesuré ${Date.now() - startedAt} ms`);
});

test("coupure serveur en cours de morceau : ping léger, reprise sans brûler les tentatives", { timeout: 15000 }, async () => {
  const server = makeFakeServer();
  // Le serveur tombe après le 1er morceau : les requêtes suivantes n'ont
  // plus de réponse du tout (TypeError, comme un serveur arrêté ou un
  // tunnel coupé — le navigateur, lui, reste « en ligne »).
  let serverDown = false;
  let rangeCalls = 0;
  const origFetch = server.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (init.method !== "HEAD" && serverDown) throw new TypeError("Failed to fetch");
    const res = await origFetch(url, init);
    if (init.method !== "HEAD" && res.status === 206) {
      rangeCalls += 1;
      if (rangeCalls === 1) serverDown = true;
    }
    return res;
  };
  // Le ping échoue 2 fois (serveur toujours coupé) puis réussit : c'est le
  // signal de reprise, pas un nouvel essai de téléchargement.
  let pingCalls = 0;
  const pingServer = async () => {
    pingCalls += 1;
    if (pingCalls >= 3) serverDown = false;
    return pingCalls >= 3;
  };
  const unreachableSeconds = [];
  let backCalls = 0;
  const { sink, writes } = makeCountingSink();
  const result = await downloadStreamed("https://exemple/fichier.bin?ticket=ticket-1", sink, {
    refreshUrl: async () => server.refreshUrl(),
    pingServer,
    serverPingIntervalMs: 2000,
    serverPingCountdownMs: 1000,
    onServerUnreachable: (secondsLeft) => unreachableSeconds.push(secondsLeft),
    onServerBack: () => { backCalls += 1; },
  });
  assert.equal(result.bytesDone, CONTENT.length);
  assert.equal(result.totalBytes, CONTENT.length);
  assert.deepEqual(new Uint8Array(await sink.toBlob().arrayBuffer()), CONTENT);
  // Chaque morceau n'a été demandé qu'une fois au serveur : la tentative
  // en coupure n'a jamais atteint le serveur, et la reprise n'a rien
  // re-téléchargé (pas de 5 tentatives brûlées comme avant).
  const ranges = server.requests.filter((r) => r.range).map((r) => r.range);
  assert.deepEqual(ranges, ["bytes=0-4194303", "bytes=4194304-8388607", "bytes=8388608-9999999"]);
  assert.ok(writes.every((n) => n <= CHUNK), "mémoire toujours bornée à un morceau");
  // Le ping a bien servi de détecteur de retour : 2 échecs puis 1 succès,
  // avec un compte à rebours (2 s puis 1 s) entre les deux premiers pings.
  assert.equal(pingCalls, 3);
  assert.deepEqual(unreachableSeconds, [2, 1, 2, 1], "compte à rebours avant chaque nouveau ping");
  assert.equal(backCalls, 1, "reprise annoncée une seule fois");
});

test("coupure serveur dès le HEAD initial : attend le retour puis démarre", { timeout: 15000 }, async () => {
  const server = makeFakeServer();
  let serverDown = true;
  globalThis.fetch = async (url, init = {}) => {
    if (serverDown) throw new TypeError("Failed to fetch");
    return server.fetch(url, init);
  };
  let pingCalls = 0;
  const { sink } = makeCountingSink();
  const result = await downloadStreamed("https://exemple/fichier.bin?ticket=ticket-1", sink, {
    refreshUrl: async () => server.refreshUrl(),
    pingServer: async () => { pingCalls += 1; if (pingCalls >= 2) serverDown = false; return pingCalls >= 2; },
    serverPingIntervalMs: 1000,
    serverPingCountdownMs: 500,
  });
  assert.equal(pingCalls, 2);
  assert.equal(result.bytesDone, CONTENT.length);
  assert.deepEqual(new Uint8Array(await sink.toBlob().arrayBuffer()), CONTENT);
});

test("sans ping configuré : l'ancien comportement est conservé (5 tentatives puis échec)", { timeout: 15000 }, async () => {
  // HEAD OK (taille connue), mais chaque morceau échoue sans réponse.
  let chunkCalls = 0;
  globalThis.fetch = async (_url, init = {}) => {
    if (init.method === "HEAD") return new Response(null, { status: 200, headers: { "content-length": String(CONTENT.length) } });
    chunkCalls += 1;
    throw new TypeError("Failed to fetch");
  };
  const { sink } = makeCountingSink();
  await assert.rejects(
    downloadStreamed("https://exemple/fichier.bin?ticket=ticket-1", sink, { maxAttempts: 5 }),
    /Failed to fetch/,
  );
  assert.equal(chunkCalls, 5, "5 tentatives de morceau, pas de ping, pas d'attente d'une minute");
});

test("annulation pendant l'attente du ping serveur : rejet immédiat", { timeout: 8000 }, async () => {
  globalThis.fetch = async (_url, init = {}) => {
    if (init.method === "HEAD") return new Response(null, { status: 200, headers: { "content-length": "1000" } });
    throw new TypeError("Failed to fetch");
  };
  const { sink } = makeCountingSink();
  const controller = new AbortController();
  const startedAt = Date.now();
  const promise = downloadStreamed("https://exemple/fichier.bin?ticket=ticket-1", sink, {
    signal: controller.signal,
    pingServer: async () => false,
    serverPingIntervalMs: 60_000,
    serverPingCountdownMs: 1000,
  });
  setTimeout(() => controller.abort(), 150);
  await assert.rejects(promise, /interrompu/i);
  assert.ok(Date.now() - startedAt < 3000, `annulation rapide, mesuré ${Date.now() - startedAt} ms`);
});
