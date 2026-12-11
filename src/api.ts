// Client Scribe : l'adresse du serveur vient de la configuration de publication, jamais de l'écran de connexion.
export type Me = { sheet: string; id: string; role: "admin" | "user"; name: string; sheetName: string; mustReset: boolean };
export type Entry = { name: string; type: "file" | "dir"; size?: number; mtime: number };
export type Share = { id: string; name: string; path: string; owner: string; ownerName: string; with: string[]; mode: "view" | "edit"; toTeacher: boolean; createdAt: number; correction: { at: number; status: string } | null };
/** Où se trouve un fichier : mon dossier, le dossier partagé, ou un document partagé avec moi. */
export type Loc = { scope?: "me" | "shared"; path?: string; share?: string; asset?: string };
export type Version = { at: number; by: string; userId: string; role: string; size: number };

declare global { interface Window { SCRIBE_CONFIG?: { api: string } } }
export const apiBase = () => (window.SCRIBE_CONFIG?.api || "https://nath.tailffd3b0.ts.net:10000/api").replace(/\/+$/, "");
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
      Object.assign(error, { scribeHttpError: true, status: res.status });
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
  del: (l: Loc) => call("DELETE", `/file?${qs(l)}`),
  read: async (l: Loc) => {
    const value = await call<unknown>("GET", `/file?${qs(l)}`);
    return typeof value === "string" ? value : JSON.stringify(value);
  },
  readBytes: (l: Loc) => callBytes(`/file?${qs(l)}`),
  write: (l: Loc, data: BodyInit, snap = false) => call("PUT", `/file?${qs(l, snap ? { snap: "1" } : {})}`, undefined, data),
  writeWithProgress,
  uploadFile,
  /** Ticket de média temporaire : le jeton de session reste dans l'en-tête Authorization. */
  fileUrl: async (l: Loc) => {
    const { ticket } = await call<{ ticket: string }>("POST", `/media-ticket?${qs(l)}`, {});
    return `${apiBase()}/file?${qs(l, { ticket })}`;
  },
  versions: (l: Loc) => call<Version[]>("GET", `/versions?${qs(l)}`),
  version: async (l: Loc, v: number) => {
    const value = await call<unknown>("GET", `/version?${qs(l, { v: String(v) })}`);
    return typeof value === "string" ? value : JSON.stringify(value);
  },
  versionBytes: (l: Loc, v: number) => callBytes(`/version?${qs(l, { v: String(v) })}`),
  shares: () => call<{ incoming: Share[]; outgoing: Share[] }>("GET", "/shares"),
  share: (path: string, withUsers: string[], toTeacher: boolean, mode: "view" | "edit") => call<{ ok: boolean; id: string }>("POST", "/shares", { path, withUsers, toTeacher, mode }),
  correction: (id: string) => call<{ base: string; html: string; at: number; status: string } | null>("GET", `/correction?share=${id}`),
  saveCorrection: (id: string, html: string, base: string) => call("PUT", `/correction?share=${id}`, { html, base }),
  acceptCorrection: (id: string, docx?: Blob) => docx
    ? call("POST", `/correction/accept?share=${id}`, undefined, docx, 30_000)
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
