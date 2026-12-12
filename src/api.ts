// Client Scribe : l'adresse du serveur vient de la configuration de publication, jamais de l'écran de connexion.
export type Me = { sheet: string; id: string; role: "admin" | "user"; name: string; sheetName: string; mustReset: boolean };
export type Entry = { name: string; type: "file" | "dir"; size?: number; mtime: number };
export type CorrectionInfo = { at: number; status: string; comment?: string };
export type Correction = { submitted: string; corrected: string; at: number; status: string; comment?: string };
export type Share = { id: string; name: string; path: string; owner: string; ownerName: string; with: string[]; withNames: string[]; teacherName: string | null; mode: "view" | "edit"; toTeacher: boolean; createdAt: number; sourceDeleted: boolean; hasSnapshot: boolean; submission: { at: number; size: number } | null; correction: CorrectionInfo | null };
/** Où se trouve un fichier : mon dossier, le dossier partagé, ou un document partagé avec moi. */
export type Loc = { scope?: "me" | "shared"; path?: string; share?: string; asset?: string };
export type Version = { at: number; by: string; userId: string; role: string; size: number };
/** Collaboration (issue #4) : qui est présent sur un document et qui détient le verrou d'édition. */
export type PresenceUser = { userId: string; name: string; role: string; mode: "edit" | "view" | "correction"; since: number };
export type PresenceLock = { userId: string; name: string; role: string; since: number; expiresAt: number } | null;
export type PresenceInfo = { lock: PresenceLock; editors: PresenceUser[]; viewers: PresenceUser[]; correctors: PresenceUser[]; holdsLock: boolean; myMode: "edit" | "view" | "correction" | null };
export type FileInfo = { exists: boolean; mtime: number; size: number; canWrite: boolean };
/** Détails d'un refus serveur (conflit de collaboration) : code "locked" ou "conflict". */
export type ScribeErrorDetails = { code?: string; holder?: { userId: string; name: string; role: string; since: number; expiresAt: number }; currentMtime?: number };

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** Adresse de production de l'API Scribe : la même pour tout le monde, web comme Tauri. */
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
  if (import.meta.env.DEV && import.meta.env.VITE_SCRIBE_API) return import.meta.env.VITE_SCRIBE_API.replace(/\/+$/, "");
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
  new URLSearchParams({ ...(l.share ? { share: l.share, ...(l.asset ? { asset: l.asset } : {}) } : { scope: l.scope || "me", path: l.path || "" }), ...extra }).toString();

async function call<T>(method: string, url: string, body?: unknown, raw?: BodyInit, timeoutMs = 15_000): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(apiBase() + url, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(raw instanceof Blob && raw.type ? { "Content-Type": raw.type } : {}),
      },
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
      signal: controller.signal,
    });
    const ct = res.headers.get("content-type") || "";
    const payload = ct.includes("json") ? await res.json() : await res.text();
    if (!res.ok) {
      const error = new Error((payload as { error?: string })?.error || `Erreur ${res.status}`);
      Object.assign(error, { scribeHttpError: true, status: res.status, details: (payload as { details?: ScribeErrorDetails })?.details });
      throw error;
    }
    return payload as T;
  } catch (error) {
    if ((error as Error).name === "AbortError") throw new Error(`Le serveur ne répond pas après ${Math.round(timeoutMs / 1000)} secondes.`);
    if ((error as { scribeHttpError?: boolean }).scribeHttpError) throw error;
    if (!(error instanceof TypeError)) throw error;
    throw new Error("Serveur injoignable");
  } finally { window.clearTimeout(timeout); }
}

async function callBytes(url: string, timeoutMs = 30_000): Promise<ArrayBuffer> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(apiBase() + url, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text();
      let message = `Erreur ${res.status}`;
      try { message = JSON.parse(text).error || message; } catch { /* réponse non JSON */ }
      const error = new Error(message);
      Object.assign(error, { scribeHttpError: true, status: res.status });
      throw error;
    }
    return await res.arrayBuffer();
  } catch (error) {
    if ((error as Error).name === "AbortError") throw new Error(`Le serveur ne répond pas après ${Math.round(timeoutMs / 1000)} secondes.`);
    if ((error as { scribeHttpError?: boolean }).scribeHttpError) throw error;
    if (error instanceof TypeError) throw new Error("Serveur injoignable");
    throw error;
  } finally { window.clearTimeout(timeout); }
}

/** Envoi brut avec avancement réseau pour les imports de fichiers. */
function writeWithProgress(l: Loc, data: XMLHttpRequestBodyInit, onProgress: (percent: number) => void, snap = false): Promise<void> {
  const url = `${apiBase()}/file?${qs(l, snap ? { snap: "1" } : {})}`;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.min(100, Math.round(event.loaded / event.total * 100)));
    };
    xhr.onerror = () => reject(new Error("Serveur injoignable pendant l’import"));
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else {
        let message = `Erreur ${xhr.status}`;
        try { message = JSON.parse(xhr.responseText).error || message; } catch { /* réponse non JSON */ }
        reject(new Error(message));
      }
    };
    xhr.send(data);
  });
}

function sendChunk(id: string, offset: number, chunk: Blob, fileSize: number, chunkHash: string, onProgress: (percent: number) => void, signal?: AbortSignal): Promise<void> {
  const url = apiBase() + "/upload/" + encodeURIComponent(id) + "/chunk?offset=" + offset;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open("PUT", url);
    if (token) xhr.setRequestHeader("Authorization", "Bearer " + token);
    xhr.setRequestHeader("X-Chunk-SHA256", chunkHash);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && fileSize > 0) onProgress(Math.min(100, Math.round((offset + event.loaded) / fileSize * 100)));
    };
    xhr.onerror = () => reject(new Error("Connexion interrompue; reprise de l’import…"));
    xhr.onabort = () => reject(new Error("Import interrompu"));
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else {
        let message = "Erreur " + xhr.status;
        try { message = JSON.parse(xhr.responseText).error || message; } catch { /* réponse non JSON */ }
        reject(Object.assign(new Error(message), { status: xhr.status }));
      }
    };
    if (signal?.aborted) { reject(new Error("Import interrompu")); return; }
    signal?.addEventListener("abort", abort, { once: true });
    xhr.onloadend = () => signal?.removeEventListener("abort", abort);
    xhr.send(chunk);
  });
}
async function uploadFile(l: Loc, file: File, onProgress: (percent: number) => void, signal?: AbortSignal) {
  const session = await call<{ id: string; offset: number; resumed: boolean; completed?: boolean }>("POST", "/upload/start?" + qs(l), { size: file.size, lastModified: file.lastModified });
  if (session.completed) { onProgress(100); return; }
  let offset = session.offset, failures = 0;
  const chunkSize = 8 * 1024 * 1024;
  onProgress(file.size ? Math.floor(offset / file.size * 100) : 0);
  while (offset < file.size) {
    if (signal?.aborted) throw new Error("Import interrompu");
    const end = Math.min(file.size, offset + chunkSize);
    try {
      const chunk = file.slice(offset, end);
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await chunk.arrayBuffer()));
      const chunkHash = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
      await sendChunk(session.id, offset, chunk, file.size, chunkHash, onProgress, signal);
      offset = end; failures = 0; onProgress(Math.floor(offset / file.size * 100));
    } catch (e) {
      if (signal?.aborted) throw new Error("Import interrompu");
      const status = (e as Error & { status?: number }).status;
      if (status && status < 500 && status !== 408 && status !== 429) throw e;
      if (++failures > 6) throw e;
      await new Promise((resolve) => window.setTimeout(resolve, Math.min(5000, failures * 800)));
      const current = await call<{ offset: number }>("GET", "/upload/" + encodeURIComponent(session.id));
      offset = current.offset; onProgress(Math.floor(offset / file.size * 100));
    }
  }
  await call("POST", "/upload/" + encodeURIComponent(session.id) + "/complete", {});
  onProgress(100);
}

const DOWNLOAD_CHUNK = 4 * 1024 * 1024;

/**
 * Téléchargement reprenable par morceaux (en-tête Range, issue #3 « export reprise »).
 * Le serveur sert GET /file via sendFile, qui gère Range. Chaque morceau est
 * re-demandé jusqu'à 4 fois en cas de coupure, puis le téléchargement reprend
 * au dernier morceau validé au lieu de repartir de zéro. Si le serveur ne
 * gère pas Range (réponse 200 au lieu de 206), le corps reçu vaut pour tout
 * le fichier. Si la taille est inconnue, on retombe sur un téléchargement
 * simple en une fois.
 */
export async function downloadResumable(url: string, onProgress?: (percent: number) => void, signal?: AbortSignal): Promise<Blob> {
  const failIfAborted = () => { if (signal?.aborted) throw new Error("Téléchargement interrompu"); };
  const fetchOnce = (init: RequestInit) => fetch(url, { ...init, signal });
  let size: number | null = null;
  try {
    const head = await fetchOnce({ method: "HEAD" });
    if (head.ok) {
      const length = Number(head.headers.get("content-length"));
      if (Number.isSafeInteger(length) && length >= 0) size = length;
    }
  } catch { /* taille inconnue : on tente quand même le téléchargement simple */ }
  failIfAborted();
  if (size === null || size === 0) {
    const res = await fetchOnce({});
    if (!res.ok) throw new Error(`Erreur ${res.status} pendant le téléchargement`);
    onProgress?.(100);
    return await res.blob();
  }
  const parts: BlobPart[] = [];
  let offset = 0;
  while (offset < size) {
    failIfAborted();
    const end = Math.min(size, offset + DOWNLOAD_CHUNK);
    let attempt = 0;
    for (;;) {
      try {
        const res = await fetchOnce({ headers: { Range: `bytes=${offset}-${end - 1}` } });
        if (res.status === 200 && offset === 0) {
          // Le serveur ignore Range : le corps est le fichier entier.
          onProgress?.(100);
          return await res.blob();
        }
        if (res.status === 416) throw new Error("Le serveur ne peut pas reprendre ce téléchargement. Réessaie depuis le début.");
        if (!res.ok || res.status !== 206) throw new Error(`Erreur ${res.status} pendant le téléchargement`);
        const chunk = await res.arrayBuffer();
        if (chunk.byteLength !== end - offset) throw new Error("Morceau incomplet reçu du serveur");
        parts.push(chunk);
        offset = end;
        onProgress?.(Math.floor(offset / size * 100));
        break;
      } catch (e) {
        failIfAborted();
        if (++attempt > 4) throw e;
        await new Promise((resolve) => setTimeout(resolve, Math.min(5000, attempt * 800)));
      }
    }
  }
  return new Blob(parts);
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
      if (!response.ok) throw new Error(`Le serveur répond avec l’erreur HTTP ${response.status}.`);
      const result = await response.json() as { ok?: boolean };
      if (result.ok !== true) throw new Error("Le serveur Scribe est indisponible.");
      return result;
    } catch (error) {
      if ((error as Error).name === "AbortError") throw new Error("Le serveur ne répond pas après 4 secondes.");
      if (/^Le serveur répond|^Le serveur Scribe/.test((error as Error).message)) throw error;
      throw new Error("Serveur injoignable. Vérifie la connexion puis réessaie.");
    } finally {
      window.clearTimeout(timeout);
      performance.mark(`${markId}:end`);
      performance.measure("scribe:server-health", `${markId}:start`, `${markId}:end`);
    }
  },
  login: (sheet: string, user: string, secret: string) => call<{ token: string; mustReset: boolean; role: string }>("POST", "/login", { sheet, user, secret }),
  password: (newPassword: string) => call("POST", "/password", { newPassword }),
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
