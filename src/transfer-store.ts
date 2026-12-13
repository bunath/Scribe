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

/**
 * Surveillance de blocage (déc. 2026) : un transfert restait parfois en
 * « Préparation » pour toujours quand l'étape en cours ne se terminait
 * jamais (conversion bloquée, requête calée, exception hors boucle).
 * Le minuteur vérifie toutes les 15 s si le transfert actif a progressé :
 * il faut deux contrôles d'affilée sans aucune progression ET plus de
 * 90 s depuis la dernière activité pour déclarer le transfert bloqué.
 * Deux contrôles sont exigés pour ne pas condamner un transfert lent mais
 * vivant (gros fichier, machine lente) sur une seule mesure.
 */
export const TRANSFER_STALL_MS = 90_000;
export const TRANSFER_STALL_CHECK_MS = 15_000;
let stallTimer: ReturnType<typeof setInterval> | null = null;
let lastSeenUpdatedAt = 0;
/**
 * Compteur monotone de progression : deux progressions dans la même
 * milliseconde ont la même date, donc la date seule ne suffit pas à dire
 * si le transfert a progressé depuis le dernier contrôle.
 */
let updateSeq = 0;
let lastSeenSeq = 0;

function armStallWatchdog() {
  disarmStallWatchdog();
  lastSeenUpdatedAt = snapshot?.updatedAt || Date.now();
  lastSeenSeq = updateSeq;
  stallTimer = setInterval(() => checkTransferStall(), TRANSFER_STALL_CHECK_MS);
  // Ne pas retenir le processus (tests Node) quand rien d'autre ne tourne.
  (stallTimer as unknown as { unref?: () => void }).unref?.();
}
function disarmStallWatchdog() {
  if (stallTimer !== null) { clearInterval(stallTimer); stallTimer = null; }
}

/**
 * Un contrôle de blocage, pilotable en test avec une date simulée.
 * Ne fait rien si le transfert n'est pas actif, s'il a progressé depuis le
 * dernier contrôle, ou si la dernière activité date de moins de
 * TRANSFER_STALL_MS. Sinon, le transfert passe en erreur avec un message
 * français actionnable, et le contrôleur en cours est annulé.
 */
export function checkTransferStall(now: number = Date.now()): void {
  if (!snapshot || snapshot.status !== "active") { disarmStallWatchdog(); return; }
  const updatedAt = snapshot.updatedAt || snapshot.startedAt || now;
  if (updateSeq !== lastSeenSeq) { lastSeenSeq = updateSeq; lastSeenUpdatedAt = updatedAt; return; }
  if (now - updatedAt <= TRANSFER_STALL_MS) return;
  const name = snapshot.name || "ce fichier";
  markTransfer(
    "error",
    "Transfert bloqué",
    `Aucune progression depuis ${Math.round(TRANSFER_STALL_MS / 1000)} secondes : « ${name} » semble bloqué en préparation. Réessaie le transfert, ou choisis de nouveau les fichiers.`,
  );
  activeController?.abort();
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
  // Garde anti-double-démarrage (déc. 2026) : un second appel pour le
  // MÊME transfert pendant qu'il est actif — double-clic sur
  // « Reprendre », remontage du composant pendant la reprise — ne doit
  // pas réinitialiser sa progression. Une NOUVELLE sélection (autre
  // source, autre dossier) reste autorisée : elle remplace le transfert
  // en cours, comme avant. L'appelant (Files.upload) refuse aussi le
  // démarrage ; ceci est le filet de sécurité au niveau du store.
  if (snapshot?.status === "active" && snapshot.scope === job.scope && snapshot.dir === job.dir && (snapshot.sourceId ?? null) === (job.sourceId ?? null)) return;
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
  updateSeq++;
  armTransferUnloadGuard();
  armStallWatchdog();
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
  updateSeq++;
  notify(true);
}

/**
 * Signale que le transfert est toujours vivant sans changer sa progression :
 * utilisé comme battement de cœur pendant les étapes longues sans
 * pourcentage (lecture / conversion d'un fichier), pour que le minuteur de
 * blocage ne condamne pas un travail lent mais en cours, et pour afficher
 * le temps écoulé à l'utilisateur.
 */
export function touchTransfer(phase?: string) {
  if (!snapshot || snapshot.status !== "active") return;
  snapshot = { ...snapshot, ...(phase ? { phase } : {}), updatedAt: Date.now() };
  updateSeq++;
  notify(true);
}

export function markTransfer(status: TransferStatus, phase: string, error?: string) {
  if (!snapshot) return;
  snapshot = { ...snapshot, status, phase, updatedAt: Date.now(), error };
  if (status !== "active") { disarmTransferUnloadGuard(); disarmStallWatchdog(); }
  notify(true);
}

export function markTransferOffline(message: string) {
  if (!snapshot || snapshot.status !== "active") return;
  snapshot = { ...snapshot, status: "error", phase: "Serveur indisponible", updatedAt: Date.now(), error: message };
  disarmTransferUnloadGuard();
  disarmStallWatchdog();
  notify(true);
  activeController?.abort();
}

/**
 * Reprise automatique après coupure serveur (déc. 2026) : un import
 * arrêté par `markTransferOffline` — statut « error », phase « Serveur
 * indisponible » — peut reprendre tout seul quand le serveur revient
 * (le contrôle de santé d'App.tsx le relance via resumeTransfer). Un
 * transfert arrêté pour une autre raison (blocage, erreur de fichier,
 * pause) ne reprend jamais tout seul : l'utilisateur clique « Reprendre ».
 */
export function shouldAutoResumeAfterServerReturn(saved: TransferSnapshot | null): boolean {
  return !!saved && saved.status === "error" && saved.phase === "Serveur indisponible";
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
  disarmStallWatchdog();
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* stockage local indisponible */ }
  notify(false);
}

export function setTransferController(controller: AbortController | null) { activeController = controller; }
export function pauseTransfer() { activeController?.abort(); }
