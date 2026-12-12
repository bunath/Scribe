import { useSyncExternalStore } from "react";
import { forgetSavedSource } from "./transfer-source";

export type TransferMode = "files" | "folder";
export type TransferStatus = "active" | "paused" | "interrupted" | "error" | "complete";
export type TransferSnapshot = {
  scope: "me" | "shared";
  dir: string;
  mode: TransferMode;
  status: TransferStatus;
  index: number;
  total: number;
  name: string;
  sourceName?: string;
  phase: string;
  percent: number | null;
  bytesDone: number;
  totalBytes: number;
  sourceId?: string;
  startedAt?: number;
  updatedAt?: number;
  retryCount?: number;
  error?: string;
  /** Chemins relatifs des fichiers déjà envoyés : la reprise les ignore au lieu de les renvoyer. */
  completedPaths?: string[];
};

const STORAGE_KEY = "scribe_pending_transfer_v1";
const listeners = new Set<() => void>();
let activeController: AbortController | null = null;
let snapshot: TransferSnapshot | null = loadSnapshot();
let lastStored = 0;

function loadSnapshot(): TransferSnapshot | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as TransferSnapshot;
    if (!saved || !["me", "shared"].includes(saved.scope) || !["files", "folder"].includes(saved.mode)) return null;
    return saved.status === "active" ? { ...saved, status: "interrupted", phase: "Application arrêtée", error: "L’import a été interrompu. Reprends-le pour continuer." } : saved;
  } catch { return null; }
}

function notify(persist = true) {
  for (const listener of listeners) listener();
  if (!persist || !snapshot) return;
  const now = Date.now();
  if (now - lastStored < 750 && snapshot.status === "active") return;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot)); lastStored = now; } catch { /* stockage local indisponible */ }
}

export const subscribeTransfer = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };
export const getTransferSnapshot = () => snapshot;
export const useTransferSnapshot = () => useSyncExternalStore(subscribeTransfer, getTransferSnapshot, () => null);

export function beginTransfer(job: Omit<TransferSnapshot, "status" | "index" | "name" | "phase" | "percent" | "bytesDone" | "error" | "startedAt" | "updatedAt"> & { total: number; name: string }) {
  const previous = snapshot;
  const resume = !!previous && previous.scope === job.scope && previous.dir === job.dir && previous.sourceId === job.sourceId && previous.status !== "complete";
  const now = Date.now();
  // Les fichiers terminés ne sont repris que pour une source mémorisée
  // (sourceId) : sans elle, une nouvelle sélection pourrait contenir des
  // fichiers différents portant les mêmes noms.
  snapshot = { ...job, sourceName: job.name, status: "active", index: 0, phase: "Préparation", percent: null, bytesDone: 0, startedAt: resume ? previous.startedAt || now : now, updatedAt: now, retryCount: resume ? (previous.retryCount || 0) + 1 : 0, completedPaths: resume && previous.sourceId ? previous.completedPaths || [] : [] };
  armTransferUnloadGuard();
  notify(true);
}

/** Marque un fichier comme entièrement envoyé : la reprise l'ignorera. */
export function markTransferFileComplete(relativePath: string) {
  if (!snapshot || snapshot.status !== "active") return;
  const completedPaths = snapshot.completedPaths || [];
  if (!completedPaths.includes(relativePath)) {
    snapshot = { ...snapshot, completedPaths: [...completedPaths, relativePath], updatedAt: Date.now() };
    notify(true);
  }
}

// L'envoi vit dans la page : fermer l'onglet (web) ou quitter l'application
// l'interrompt. On prévient avant une fermeture accidentelle pendant un envoi.
// Dans la version bureau Tauri, fermer la fenêtre ne fait que la masquer
// (barre d'état) : la page reste vivante et l'envoi continue.
let unloadGuardArmed = false;
const onBeforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); };
function armTransferUnloadGuard() {
  if (unloadGuardArmed || typeof window === "undefined") return;
  window.addEventListener("beforeunload", onBeforeUnload);
  unloadGuardArmed = true;
}
function disarmTransferUnloadGuard() {
  if (!unloadGuardArmed || typeof window === "undefined") return;
  window.removeEventListener("beforeunload", onBeforeUnload);
  unloadGuardArmed = false;
}

export function updateTransfer(progress: Pick<TransferSnapshot, "index" | "total" | "name" | "phase" | "percent" | "bytesDone" | "totalBytes">) {
  if (!snapshot || snapshot.status !== "active") return;
  snapshot = { ...snapshot, ...progress, updatedAt: Date.now(), error: undefined };
  notify(true);
}

export function markTransfer(status: TransferStatus, phase: string, error?: string) {
  if (!snapshot) return;
  snapshot = { ...snapshot, status, phase, updatedAt: Date.now(), error };
  if (status !== "active") disarmTransferUnloadGuard();
  notify(true);
}

export function markTransferOffline(message: string) {
  if (!snapshot || snapshot.status !== "active") return;
  snapshot = { ...snapshot, status: "error", phase: "Serveur indisponible", updatedAt: Date.now(), error: message };
  disarmTransferUnloadGuard();
  notify(true);
  activeController?.abort();
}

export function clearTransfer() {
  if (snapshot?.sourceId) void forgetSavedSource(snapshot.sourceId);
  activeController = null;
  snapshot = null;
  disarmTransferUnloadGuard();
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* stockage local indisponible */ }
  notify(false);
}

export function setTransferController(controller: AbortController | null) { activeController = controller; }
export function pauseTransfer() { activeController?.abort(); }
