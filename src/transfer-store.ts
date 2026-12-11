import { useSyncExternalStore } from "react";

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
  phase: string;
  percent: number | null;
  bytesDone: number;
  totalBytes: number;
  error?: string;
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
    return saved.status === "active" ? { ...saved, status: "interrupted", phase: "Arrêté · sélectionne les mêmes sources pour reprendre" } : saved;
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

export function beginTransfer(job: Omit<TransferSnapshot, "status" | "index" | "name" | "phase" | "percent" | "bytesDone" | "error"> & { total: number; name: string }) {
  snapshot = { ...job, status: "active", index: 0, phase: "Préparation", percent: null, bytesDone: 0 };
  notify(true);
}

export function updateTransfer(progress: Pick<TransferSnapshot, "index" | "total" | "name" | "phase" | "percent" | "bytesDone" | "totalBytes">) {
  if (!snapshot) return;
  snapshot = { ...snapshot, ...progress, status: "active", error: undefined };
  notify(true);
}

export function markTransfer(status: TransferStatus, phase: string, error?: string) {
  if (!snapshot) return;
  snapshot = { ...snapshot, status, phase, error };
  notify(true);
}

export function clearTransfer() {
  activeController = null;
  snapshot = null;
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* stockage local indisponible */ }
  notify(false);
}

export function setTransferController(controller: AbortController | null) { activeController = controller; }
export function pauseTransfer() { activeController?.abort(); }
