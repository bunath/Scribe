import { useSyncExternalStore } from "react";
import { forgetSavedSource } from "./transfer-source";

export type TransferMode = "files" | "folder";
export type TransferStatus = "active" | "paused" | "interrupted" | "error" | "complete";
/**
 * Empreinte d'un fichier entièrement envoyé : chemin relatif + taille +
 * date de modification. Elle permet de reconnaître un fichier déjà envoyé
 * quand l'utilisateur rechoisit la même source (reprise sans accès
 * persistant, ex. version bureau Tauri) : un même chemin avec une taille
 * ou une date différente n'est jamais considéré comme déjà envoyé.
 */
export type CompletedTransferFile = { path: string; size: number; lastModified: number };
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
  /** Empreintes des fichiers déjà envoyés (voir CompletedTransferFile). */
  completedFiles?: CompletedTransferFile[];
};

const STORAGE_KEY = "scribe_pending_transfer_v1";
/**
 * Rejet durable d'une reprise : quand l'utilisateur ferme le bandeau de
 * reprise (croix), on mémorise QUEL transfert a été rejeté — pas seulement
 * qu'on a effacé l'instantané. Sans ça, le simple effacement de la clé
 * `scribe_pending_transfer_v1` ne protège pas contre une réécriture
 * concurrente (autre onglet, autre fenêtre, écriture différée) : au
 * redémarrage suivant, l'instantané réapparaissait et le bandeau revenait.
 * `loadSnapshot` ignore un instantané qui correspond exactement au rejet
 * enregistré ; un nouveau transfert (nouveau startedAt / nouvelle source)
 * n'est jamais concerné.
 */
const DISMISSED_KEY = "scribe_dismissed_transfer_v1";
type DismissedTransfer = { scope: "me" | "shared"; dir: string; sourceId?: string; startedAt?: number; dismissedAt: number };
const listeners = new Set<() => void>();
let activeController: AbortController | null = null;
let snapshot: TransferSnapshot | null = loadSnapshot();
let lastStored = 0;

function loadDismissed(): DismissedTransfer | null {
  try {
    const raw = localStorage.getItem(DISMISSED_KEY);
    if (!raw) return null;
    const dismissed = JSON.parse(raw) as DismissedTransfer;
    if (!dismissed || !["me", "shared"].includes(dismissed.scope) || typeof dismissed.dir !== "string") return null;
    return dismissed;
  } catch { return null; }
}

function dismissalMatches(saved: TransferSnapshot, dismissed: DismissedTransfer): boolean {
  return dismissed.scope === saved.scope
    && dismissed.dir === saved.dir
    && (dismissed.sourceId ?? null) === (saved.sourceId ?? null)
    && (dismissed.startedAt ?? null) === (saved.startedAt ?? null);
}

function loadSnapshot(): TransferSnapshot | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as TransferSnapshot;
    if (!saved || !["me", "shared"].includes(saved.scope) || !["files", "folder"].includes(saved.mode)) return null;
    // Rejet durable : ce transfert précis a été fermé par l'utilisateur,
    // il ne doit plus proposer de reprise, même si l'instantané a été
    // réécrit entre-temps par un autre onglet ou une ancienne écriture.
    const dismissed = loadDismissed();
    if (dismissed && dismissalMatches(saved, dismissed)) return null;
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

/** Le transfert a déjà été envoyé : la reprise l'ignore au lieu de le renvoyer. */
export function isTransferFileComplete(file: { path: string; size: number; lastModified: number }, sourceMatches: boolean): boolean {
  if (!snapshot) return false;
  if (sourceMatches && (snapshot.completedPaths || []).includes(file.path)) return true;
  return (snapshot.completedFiles || []).some((done) => done.path === file.path && done.size === file.size && done.lastModified === file.lastModified);
}

export function beginTransfer(job: Omit<TransferSnapshot, "status" | "index" | "name" | "phase" | "percent" | "bytesDone" | "error" | "startedAt" | "updatedAt"> & { total: number; name: string }) {
  const previous = snapshot;
  const resume = !!previous && previous.scope === job.scope && previous.dir === job.dir && previous.sourceId === job.sourceId && previous.status !== "complete";
  const now = Date.now();
  // Un transfert (re)démarré explicitement par l'utilisateur annule tout
  // rejet enregistré : s'il est de nouveau interrompu, le bandeau pourra
  // réapparaître — le rejet ne vaut que pour l'interruption précédente.
  try { localStorage.removeItem(DISMISSED_KEY); } catch { /* stockage local indisponible */ }
  // Les fichiers terminés ne sont repris par chemin que pour une source mémorisée
  // (sourceId) : sans elle, une nouvelle sélection pourrait contenir des
  // fichiers différents portant les mêmes noms. Les empreintes
  // (chemin + taille + date) sont sûres même sans sourceId : elles sont
  // conservées dans les deux cas.
  snapshot = { ...job, sourceName: job.name, status: "active", index: 0, phase: "Préparation", percent: null, bytesDone: 0, startedAt: resume ? previous.startedAt || now : now, updatedAt: now, retryCount: resume ? (previous.retryCount || 0) + 1 : 0, completedPaths: resume && previous.sourceId ? previous.completedPaths || [] : [], completedFiles: resume ? previous.completedFiles || [] : [] };
  armTransferUnloadGuard();
  notify(true);
}

/** Marque un fichier comme entièrement envoyé : la reprise l'ignorera. */
export function markTransferFileComplete(relativePath: string, size?: number, lastModified?: number) {
  if (!snapshot || snapshot.status !== "active") return;
  const completedPaths = snapshot.completedPaths || [];
  const completedFiles = snapshot.completedFiles || [];
  const hasPath = completedPaths.includes(relativePath);
  const hasFingerprint = Number.isSafeInteger(size) && Number.isSafeInteger(lastModified)
    && completedFiles.some((done) => done.path === relativePath && done.size === size && done.lastModified === lastModified);
  if (hasPath && (hasFingerprint || !Number.isSafeInteger(size) || !Number.isSafeInteger(lastModified))) return;
  snapshot = {
    ...snapshot,
    completedPaths: hasPath ? completedPaths : [...completedPaths, relativePath],
    completedFiles: hasFingerprint || !Number.isSafeInteger(size) || !Number.isSafeInteger(lastModified)
      ? completedFiles
      : [...completedFiles, { path: relativePath, size: size as number, lastModified: lastModified as number }],
    updatedAt: Date.now(),
  };
  notify(true);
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
  // Rejet durable (voir DISMISSED_KEY) : on enregistre l'identité du
  // transfert fermé AVANT d'effacer l'instantané, pour que le bandeau ne
  // revienne pas au redémarrage suivant si l'instantané est réécrit
  // entre-temps. Un nouveau transfert efface ce rejet (beginTransfer).
  if (snapshot && snapshot.status !== "complete") {
    try {
      localStorage.setItem(DISMISSED_KEY, JSON.stringify({
        scope: snapshot.scope,
        dir: snapshot.dir,
        ...(snapshot.sourceId ? { sourceId: snapshot.sourceId } : {}),
        ...(snapshot.startedAt ? { startedAt: snapshot.startedAt } : {}),
        dismissedAt: Date.now(),
      } satisfies DismissedTransfer));
    } catch { /* stockage local indisponible : le rejet ne survit pas au redémarrage */ }
  }
  if (snapshot?.sourceId) void forgetSavedSource(snapshot.sourceId);
  activeController = null;
  snapshot = null;
  disarmTransferUnloadGuard();
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* stockage local indisponible */ }
  notify(false);
}

export function setTransferController(controller: AbortController | null) { activeController = controller; }
export function pauseTransfer() { activeController?.abort(); }
