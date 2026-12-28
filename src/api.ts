import { createStallWatchdog, fetchWithTimeout, retryDelay, withTimeout } from "./transfer-timeout";
import { describeHttpError, httpError } from "./transfer-errors";
import { createMemorySink, downloadStreamed, type StreamedDownloadOptions } from "./file-download";

// Client Scribe : l'adresse du serveur vient de la configuration de publication, jamais de l'écran de connexion.
export type Me = { sheet: string; id: string; role: "admin" | "user"; name: string; sheetName: string; mustReset: boolean };
export type Entry = { name: string; type: "file" | "dir"; size?: number; mtime: number };
export type CorrectionInfo = { at: number; status: string; comment?: string };
export type Correction = { submitted: string; corrected: string; at: number; status: string; comment?: string };
export type Share = { id: string; name: string; path: string; owner: string; ownerName: string; with: string[]; withNames: string[]; teacherName: string | null; mode: "view" | "edit"; toTeacher: boolean; createdAt: number; sourceDeleted: boolean; hasSnapshot: boolean; submission: { at: number; size: number } | null; correction: CorrectionInfo | null };
/** Où se trouve un fichier : mon dossier, le dossier partagé, ou un document partagé avec moi.
 *  `ref` : pour un projet vidéo partagé, chemin « Mes dossiers » du propriétaire,
 *  référencé par le projet (serveur : route share + ref). */
export type Loc = { scope?: "me" | "shared"; path?: string; share?: string; asset?: string; ref?: string };
export type Version = { at: number; by: string; userId: string; role: string; size: number };
/** Collaboration (issue #4) : qui est présent sur un document et qui détient le verrou d'édition. */
export type PresenceUser = { userId: string; name: string; role: string; mode: "edit" | "view" | "correction"; since: number };
export type PresenceLock = { userId: string; name: string; role: string; since: number; expiresAt: number } | null;
export type PresenceInfo = { lock: PresenceLock; editors: PresenceUser[]; viewers: PresenceUser[]; correctors: PresenceUser[]; holdsLock: boolean; myMode: "edit" | "view" | "correction" | null };
export type FileInfo = { exists: boolean; mtime: number; size: number; canWrite: boolean };
/** Détails d'un refus serveur (conflit de collaboration) : code "locked" ou "conflict". */
export type ScribeErrorDetails = { code?: string; holder?: { userId: string; name: string; role: string; since: number; expiresAt: number }; currentMtime?: number };

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** Adresse de production de l'API Scribe : la même pour tout le monde, web comme Tauri.
 *  Repli documenté uniquement : la source unique est public/config.js
 *  (window.SCRIBE_CONFIG.api) ; cette constante ne sert que si la config
 *  publique est absente (page servie sans config.js, tests). */
const PRODUCTION_API = "https://nath.tailffd3b0.ts.net:10000/api";

declare global { interface Window { SCRIBE_CONFIG?: { api: string } } }
/**
 * Adresse de l'API. Elle ne vient jamais de l'interface ni du stockage local :
 * - en dev uniquement, `VITE_SCRIBE_API` permet de pointer vers un serveur local
 *   (ex. `VITE_SCRIBE_API=http://localhost:8787/api pnpm run dev`) ;
 * - sinon `window.SCRIBE_CONFIG.api` (public/config.js, copié dans docs/ au build) ;
 * - sinon l'adresse de production codée en dur ci-dessus.
 * En build de production la branche dev est éliminée : l'utilisateur final n'a
 * aucun moyen de choisir un autre serveur.
 */
export const apiBase = () => {
  // `import.meta.env` n'existe que sous Vite (dev et build) : sous tsx
  // (tests front) il est indéfini — on retombe alors sur la config
  // publique ou l'adresse de production, comme en build.
  const env = (import.meta as { env?: { DEV?: boolean; VITE_SCRIBE_API?: string } }).env;
  if (env?.DEV && env.VITE_SCRIBE_API) return env.VITE_SCRIBE_API.replace(/\/+$/, "");
  return (window.SCRIBE_CONFIG?.api || PRODUCTION_API).replace(/\/+$/, "");
};
let token = sessionStorage.getItem("scribe_token") || localStorage.getItem("scribe_token") || "";
export function setToken(t: string, remember: boolean) {
  token = t; sessionStorage.setItem("scribe_token", t);
  if (remember) localStorage.setItem("scribe_token", t); else localStorage.removeItem("scribe_token");
}
export const rememberedSheetName = () => localStorage.getItem("scribe_sheet") || "";
export function rememberSheetName(sheetName: string) {
  const sheet = sheetName.trim();
  if (sheet) localStorage.setItem("scribe_sheet", sheet);
}
// La feuille mémorisée est une préférence de connexion et doit survivre à la déconnexion.
export function logout() { token = ""; sessionStorage.removeItem("scribe_token"); localStorage.removeItem("scribe_token"); }
export const hasToken = () => !!token;

const qs = (l: Loc, extra: Record<string, string> = {}) =>
  new URLSearchParams({ ...(l.share ? { share: l.share, ...(l.asset ? { asset: l.asset } : {}), ...(l.ref ? { ref: l.ref } : {}) } : { scope: l.scope || "me", path: l.path || "" }), ...extra }).toString();

async function call<T>(method: string, url: string, body?: unknown, raw?: BodyInit, timeoutMs = 15_000): Promise<T> {
  const res = await fetchWithTimeout(apiBase() + url, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(raw instanceof Blob && raw.type ? { "Content-Type": raw.type } : {}),
    },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  }, timeoutMs);
  const ct = res.headers.get("content-type") || "";
  const payload = ct.includes("json") ? await res.json() : await res.text();
  if (!res.ok) throw httpError(res.status, typeof payload === "object" && payload !== null ? payload as { error?: string; code?: string; details?: unknown } : null);
  return payload as T;
}

async function callBytes(url: string, timeoutMs = 30_000): Promise<ArrayBuffer> {
  const res = await fetchWithTimeout(apiBase() + url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  }, timeoutMs);
  if (!res.ok) {
    const text = await res.text();
    let parsed: { error?: string; code?: string; details?: unknown } | null = null;
    try { parsed = JSON.parse(text); } catch { /* réponse non JSON */ }
    throw httpError(res.status, parsed);
  }
  return await res.arrayBuffer();
}

/** Délai sans réponse du serveur pendant un envoi (morceau ou écriture directe). */
const XHR_TIMEOUT_MS = 30_000;
/** Silence maximal sans octet envoyé avant d'interrompre un morceau et de reprendre. */
const CHUNK_STALL_MS = 20_000;

/** Envoi brut avec avancement réseau pour les imports de fichiers. */
function writeWithProgress(l: Loc, data: XMLHttpRequestBodyInit, onProgress: (percent: number) => void, snap = false): Promise<void> {
  const url = `${apiBase()}/file?${qs(l, snap ? { snap: "1" } : {})}`;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const fail = (error: Error) => { if (!settled) { settled = true; reject(error); } };
    xhr.open("PUT", url);
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    // Sans délai, une connexion calée en plein envoi attendait indéfiniment.
    xhr.timeout = XHR_TIMEOUT_MS;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.min(100, Math.round(event.loaded / event.total * 100)));
    };
    xhr.onerror = () => fail(new Error("Serveur injoignable pendant l’import"));
    xhr.ontimeout = () => fail(new Error("Le serveur ne répond plus pendant l’import ; réessaie, la reprise reprendra là où l’envoi s’était arrêté."));
    xhr.onload = () => {
      if (settled) return;
      if (xhr.status >= 200 && xhr.status < 300) { settled = true; resolve(); }
      else {
        let parsed: { error?: string; code?: string; details?: unknown } | null = null;
        try { parsed = JSON.parse(xhr.responseText); } catch { /* réponse non JSON */ }
        fail(httpError(xhr.status, parsed));
      }
    };
    xhr.send(data);
  });
}

function sendChunk(id: string, offset: number, chunk: Blob, fileSize: number, chunkHash: string, onProgress: (percent: number) => void, signal?: AbortSignal): Promise<void> {
  const url = apiBase() + "/upload/" + encodeURIComponent(id) + "/chunk?offset=" + offset;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const fail = (error: Error) => { if (!settled) { settled = true; reject(error); } };
    const abort = () => xhr.abort();
    // Sans chien de garde, un morceau qui cale sans progresser attendait le
    // délai total de la requête (30 s) avant chaque reprise : la barre
    // restait figée à 0 % pendant des minutes sans rien dire. Le chien de
    // garde interrompt le morceau après 20 s de silence, chaque progression
    // le réarme : un envoi lent mais vivant n'est jamais interrompu.
    const stall = createStallWatchdog(CHUNK_STALL_MS, () => {
      fail(new Error("L’envoi du morceau a calé ; reprise de l’import…"));
      xhr.abort();
    });
    xhr.open("PUT", url);
    if (token) xhr.setRequestHeader("Authorization", "Bearer " + token);
    xhr.setRequestHeader("X-Chunk-SHA256", chunkHash);
    // Sans délai, une connexion calée en plein morceau attendait indéfiniment.
    xhr.timeout = XHR_TIMEOUT_MS;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && fileSize > 0) {
        onProgress(Math.min(100, Math.round((offset + event.loaded) / fileSize * 100)));
        stall.kick();
      }
    };
    xhr.onerror = () => fail(new Error("Connexion interrompue; reprise de l’import…"));
    xhr.ontimeout = () => fail(new Error("Le serveur ne répond plus pendant l’envoi du morceau ; reprise de l’import…"));
    xhr.onabort = () => fail(new Error("Import interrompu"));
    xhr.onload = () => {
      if (settled) return;
      if (xhr.status >= 200 && xhr.status < 300) { settled = true; resolve(); }
      else {
        let parsed: { error?: string; code?: string; details?: unknown } | null = null;
        try { parsed = JSON.parse(xhr.responseText); } catch { /* réponse non JSON */ }
        fail(httpError(xhr.status, parsed));
      }
    };
    if (signal?.aborted) { stall.clear(); fail(new Error("Import interrompu")); return; }
    signal?.addEventListener("abort", abort, { once: true });
    xhr.onloadend = () => { stall.clear(); signal?.removeEventListener("abort", abort); };
    xhr.send(chunk);
  });
}
/** Budget de reprises d'un envoi : par défaut 6, comme avant. Un appelant
 *  qui attend une réponse rapide (export vidéo) peut le resserrer et être
 *  prévenu de chaque reprise pour l'afficher au lieu d'une barre figée. */
export type UploadOptions = { maxFailures?: number; onRetry?: (failure: number, error: Error) => void };
async function uploadFile(l: Loc, file: File, onProgress: (percent: number) => void, signal?: AbortSignal, options: UploadOptions = {}) {
  const session = await call<{ id: string; offset: number; resumed: boolean; completed?: boolean }>("POST", "/upload/start?" + qs(l), { size: file.size, lastModified: file.lastModified });
  if (session.completed) { onProgress(100); return; }
  let offset = session.offset, failures = 0;
  const chunkSize = 8 * 1024 * 1024;
  const maxFailures = options.maxFailures ?? 6;
  onProgress(file.size ? Math.floor(offset / file.size * 100) : 0);
  while (offset < file.size) {
    if (signal?.aborted) throw new Error("Import interrompu");
    const end = Math.min(file.size, offset + chunkSize);
    try {
      const chunk = file.slice(offset, end);
      // La lecture du morceau sur disque n'avait aucun délai : un fichier
      // devenu illisible (déplacé, support indisponible) pouvait bloquer
      // l'import sans erreur. Passé 30 s, le morceau est réessayé puis le
      // fichier est compté en échec et l'import continue avec le suivant.
      const chunkBuffer = await withTimeout(
        chunk.arrayBuffer(),
        30_000,
        `La lecture du fichier « ${file.name} » prend trop de temps : il a peut-être été déplacé ou son support est indisponible.`,
        signal,
      );
      const digest = new Uint8Array(await withTimeout(
        crypto.subtle.digest("SHA-256", chunkBuffer),
        30_000,
        `La préparation du morceau de « ${file.name} » prend trop de temps.`,
        signal,
      ));
      const chunkHash = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
      await sendChunk(session.id, offset, chunk, file.size, chunkHash, onProgress, signal);
      offset = end; failures = 0; onProgress(Math.floor(offset / file.size * 100));
    } catch (e) {
      if (signal?.aborted) throw new Error("Import interrompu");
      const status = (e as Error & { status?: number }).status;
      if (status && status < 500 && status !== 408 && status !== 429) throw e;
      if (++failures > maxFailures) throw e;
      options.onRetry?.(failures, e as Error);
      await retryDelay(failures, signal);
      const current = await call<{ offset: number }>("GET", "/upload/" + encodeURIComponent(session.id));
      offset = current.offset; onProgress(Math.floor(offset / file.size * 100));
    }
  }
  await call("POST", "/upload/" + encodeURIComponent(session.id) + "/complete", {});
  onProgress(100);
}

export type DownloadResumableOptions = {
  /** Délai maximal pour la requête HEAD initiale (15 s par défaut). */
  headTimeoutMs?: number;
  /** Délai maximal sans aucun octet reçu, par requête et par lecture (30 s par défaut). */
  chunkTimeoutMs?: number;
  /** Nombre de tentatives par morceau, première tentative incluse (5 par défaut). */
  maxAttempts?: number;
  /**
   * Renouvelle l'URL de téléchargement (nouveau ticket média) avant
   * expiration et sur 401 : sans elle, un ticket expiré en cours de route
   * arrête le téléchargement avec une erreur claire.
   */
  refreshUrl?: () => Promise<string>;
  /**
   * Coupure serveur (déc. 2026) : ping léger et compte à rebours, comme
   * pour le flux disque (voir StreamedDownloadOptions dans
   * file-download.ts). `healthUrl` est fournie par downloadResumable.
   */
  pingServer?: StreamedDownloadOptions["pingServer"];
  serverPingIntervalMs?: StreamedDownloadOptions["serverPingIntervalMs"];
  serverPingCountdownMs?: StreamedDownloadOptions["serverPingCountdownMs"];
  onServerUnreachable?: StreamedDownloadOptions["onServerUnreachable"];
  onServerBack?: StreamedDownloadOptions["onServerBack"];
};

/**
 * Téléchargement reprenable par morceaux (en-tête Range, issue #3 « export reprise »).
 * Le serveur sert GET /file via sendFile, qui gère Range. Chaque morceau est
 * re-demandé en cas de coupure, puis le téléchargement reprend au dernier
 * morceau validé au lieu de repartir de zéro. Si le serveur ne gère pas Range
 * (réponse 200 au lieu de 206) sur le premier morceau, le corps reçu vaut
 * pour tout le fichier. Si la taille est inconnue, on retombe sur un
 * téléchargement simple en une fois.
 *
 * Bornes de temps (déc. 2026) : avant, ni le HEAD initial, ni chaque requête
 * de morceau, ni la lecture du corps n'avaient de délai — une requête qui ne
 * répondait jamais ou un corps qui ne délivrait plus rien bloquait le
 * téléchargement indéfiniment, sans erreur et sans possibilité d'annuler.
 * Désormais, chaque étape est bornée par un délai d'inactivité : passé ce
 * délai sans octet reçu, le morceau est réessayé, puis le téléchargement
 * échoue avec un message français clair au lieu de rester bloqué.
 *
 * Mémoire (déc. 2026) : cette fonction accumule le fichier en mémoire avant
 * de rendre un Blob — elle reste adaptée aux fichiers ordinaires, mais pas
 * aux très gros volumes. Pour 110 Go, utiliser `downloadStreamed`
 * (file-download.ts) avec un puits sur disque (File System Access API).
 */
export async function downloadResumable(
  url: string,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
  options: DownloadResumableOptions = {},
): Promise<Blob> {
  const sink = createMemorySink();
  await downloadStreamed(url, sink, {
    ...options,
    signal,
    // Coupure serveur (déc. 2026, voir server-ping.ts) : comme pour le
    // flux disque, on attend le retour du serveur par ping léger au lieu
    // de brûler les tentatives de morceau — mais seulement si l'appelant
    // a branché l'attente (callbacks ou ping injecté) : sans interface
    // pour afficher « nouvelle tentative dans X s », un HEAD qui ne
    // répond jamais doit rester une erreur bornée, pas une attente sans
    // fin. Le Viewer branche les deux chemins (flux disque et repli).
    ...(options.pingServer || options.onServerUnreachable || options.onServerBack
      || options.serverPingIntervalMs !== undefined || options.serverPingCountdownMs !== undefined
      ? { healthUrl: `${apiBase()}/health` }
      : {}),
    onProgress: (progress) => {
      if (progress.percent !== null) onProgress?.(progress.percent);
    },
  });
  onProgress?.(100);
  return sink.toBlob();
}

export const A = {
  health: async () => {
    const controller = new AbortController();
    const timeoutMs = 4_000;
    const markId = `scribe:health:${Math.round(performance.now() * 1000)}`;
    performance.mark(`${markId}:start`);
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${apiBase()}/health`, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw Object.assign(new Error(describeHttpError(response.status)), { scribeHttpError: true });
      const result = await response.json() as { ok?: boolean };
      if (result.ok !== true) throw Object.assign(new Error("Le serveur Scribe est indisponible."), { scribeHttpError: true });
      return result;
    } catch (error) {
      if ((error as Error).name === "AbortError") throw new Error("Le serveur ne répond pas après 4 secondes.");
      if ((error as { scribeHttpError?: boolean }).scribeHttpError) throw error;
      throw new Error("Serveur injoignable. Vérifie la connexion puis réessaie.");
    } finally {
      window.clearTimeout(timeout);
      performance.mark(`${markId}:end`);
      performance.measure("scribe:server-health", `${markId}:start`, `${markId}:end`);
    }
  },
  login: (sheet: string, user: string, secret: string) => call<{ token: string; mustReset: boolean; role: string }>("POST", "/login", { sheet, user, secret }),
  password: (newPassword: string) => call("POST", "/password", { newPassword }),
  /** Changer son mot de passe (v1.1.0) : vérifie l'ancien côté serveur et
   *  renvoie un nouveau token — le changement invalide le token courant
   *  (authVersion), le front doit stocker celui-ci aussitôt. */
  changePassword: (currentPassword: string, newPassword: string) => call<{ ok: boolean; token: string }>("POST", "/me/password", { currentPassword, newPassword }),
  me: () => call<Me>("GET", "/me", undefined, undefined, 4_000),
  users: () => call<{ id: string; name: string }[]>("GET", "/users"),
  ls: (l: Loc) => call<{ entries: Entry[]; canWrite: boolean }>("GET", `/ls?${qs(l)}`),
  size: (l: Loc) => call<{ size: number; files: number }>("GET", `/size?${qs(l)}`),
  mkdir: (l: Loc) => call("POST", `/mkdir?${qs(l)}`, {}),
  move: (l: Loc, to: string) => call("POST", `/move?${qs(l)}`, { to }),
  del: (l: Loc) => call<{ ok: boolean; withdrawnShares?: number }>("DELETE", `/file?${qs(l)}`),
  read: async (l: Loc) => {
    const value = await call<unknown>("GET", `/file?${qs(l)}`);
    return typeof value === "string" ? value : JSON.stringify(value);
  },
  readBytes: (l: Loc) => callBytes(`/file?${qs(l)}`),
  write: (l: Loc, data: BodyInit, snap = false, opts?: { baseMtime?: number }) =>
    call<{ ok: boolean; mtime: number; size: number }>("PUT", `/file?${qs(l, { ...(snap ? { snap: "1" } : {}), ...(opts?.baseMtime != null ? { baseMtime: String(opts.baseMtime) } : {}) })}`, undefined, data),
  writeWithProgress,
  uploadFile,
  downloadResumable,
  /** Ticket de média temporaire : le jeton de session reste dans l'en-tête Authorization. */
  fileUrl: async (l: Loc) => {
    const { ticket } = await call<{ ticket: string }>("POST", `/media-ticket?${qs(l)}`, {});
    return `${apiBase()}/file?${qs(l, { ticket })}`;
  },
  versions: (l: Loc) => call<Version[]>("GET", `/versions?${qs(l)}`),
  /** Version chargée : la sauvegarde est refusée si le fichier a changé depuis (409 conflit). */
  fileInfo: (l: Loc) => call<FileInfo>("GET", `/file-info?${qs(l)}`),
  /** Présence + verrou d'édition (issue #4). En mode edit, 409 si un autre utilisateur détient le verrou. */
  presence: (l: Loc, mode: "edit" | "view" | "correction", baseMtime?: number) =>
    call<PresenceInfo>("POST", `/presence?${qs(l)}`, { mode, ...(baseMtime != null ? { baseMtime } : {}) }),
  getPresence: (l: Loc) => call<PresenceInfo>("GET", `/presence?${qs(l)}`),
  presenceHeartbeat: (l: Loc) => call<PresenceInfo>("POST", `/presence/heartbeat?${qs(l)}`, {}),
  presenceLeave: (l: Loc) => call("POST", `/presence/leave?${qs(l)}`, {}),
  version: async (l: Loc, v: number) => {
    const value = await call<unknown>("GET", `/version?${qs(l, { v: String(v) })}`);
    return typeof value === "string" ? value : JSON.stringify(value);
  },
  versionBytes: (l: Loc, v: number) => callBytes(`/version?${qs(l, { v: String(v) })}`),
  shares: () => call<{ incoming: Share[]; outgoing: Share[] }>("GET", "/shares"),
  share: (path: string, withUsers: string[], toTeacher: boolean, mode: "view" | "edit", resend = false) => call<{ ok: boolean; id: string }>("POST", "/shares", { path, withUsers, toTeacher, mode, resend }),
  /** Lecture avec normalisation des anciens champs base/html (serveurs antérieurs). */
  correction: async (id: string) => {
    const c = await call<{ submitted?: string; corrected?: string; base?: string; html?: string; at: number; status: string; comment?: string } | null>("GET", `/correction?share=${id}`);
    if (!c) return null;
    return { submitted: c.submitted ?? c.base ?? "", corrected: c.corrected ?? c.html ?? "", at: c.at, status: c.status, ...(c.comment ? { comment: c.comment } : {}) } as Correction;
  },
  saveCorrection: (id: string, corrected: string, submitted: string) => call("PUT", `/correction?share=${id}`, { corrected, submitted }),
  rejectCorrection: (id: string, comment: string) => call("POST", `/correction/reject?share=${id}`, { comment }),
  withdrawShare: (id: string) => call("DELETE", `/shares/${id}`),
  acceptCorrection: (id: string, docx?: Blob) => docx
    // Le Content-Type doit être exactement celui du DOCX : un Blob exporté
    // sans type n'envoyait aucun Content-Type et l'acceptation échouait.
    ? call("POST", `/correction/accept?share=${id}`, undefined, new Blob([docx], { type: DOCX_MIME }), 30_000)
    : call("POST", `/correction/accept?share=${id}`, {}),
  adminUsers: () => call<{ id: string; name: string; pending: boolean }[]>("GET", "/admin/users"),
  regenerate: (ids: string[]) => call<{ users: Code[] }>("POST", "/admin/regenerate", { ids }),
  rules: () => call<Rule[]>("GET", "/admin/shared-rules"),
  saveRules: (rules: Rule[]) => call("PUT", "/admin/shared-rules", { rules }),
  settings: () => call<{ teacherEmail: string }>("GET", "/admin/settings"),
  saveSettings: (teacherEmail: string) => call("PUT", "/admin/settings", { teacherEmail }),
};
export type Code = { id: string; name: string; user: string; code: string };
export type Rule = { path: string; editors: string[] };
