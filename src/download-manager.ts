/**
 * Registre des téléchargements en cours (déc. 2026).
 *
 * Cause du bug d'interface après une reprise de réseau (déc. 2026) :
 * l'état d'un téléchargement vivait uniquement dans le composant Viewer
 * (useState + useRef). Quand le réseau tombait, le contrôle de santé
 * d'App.tsx (toutes les 5 s) basculait toute l'application sur l'écran
 * « Serveur indisponible », ce qui *démontait* le Viewer — mais le
 * téléchargement, lui, continuait en arrière-plan dans l'instance démontée
 * (ses fetch retentaient). Au retour du réseau, le Viewer se remontait
 * *neuf* : progression à zéro, accusé de réception perdu, reprise lue
 * depuis IndexedDB avec un offset périmé (sauvegarde limitée à 4 Mo / 5 s),
 * et rien n'empêchait de cliquer « Reprendre » pendant que l'ancien
 * téléchargement écrivait toujours dans le même fichier — deux écrivains
 * sur le même handle, progression qui se bat, fichier corrompu.
 *
 * Ce module sort l'état du téléchargement du composant : une session par
 * fichier (clé = pendingDownloadId), consultable et observable par
 * n'importe quelle instance du Viewer. Un remontage se *réattache* à la
 * session en cours (progression, erreur, accusé conservés) et un second
 * démarrage du même fichier est refusé tant qu'une session est active.
 * L'état est en mémoire de la page (pas persisté) : après fermeture de
 * l'onglet, c'est la reprise IndexedDB (download-resume.ts) qui prend le
 * relais — ce module ne couvre que la survie au démontage / remontage
 * dans la même page.
 */

export type DownloadSessionStatus = "downloading" | "error" | "complete" | "cancelled";

export type DownloadReceipt = {
  name: string;
  size: number;
  at: number;
  /** La taille finale a-t-elle été vérifiée (voir download-verification.ts) ? */
  verified: boolean;
  expectedSize: number | null;
  actualSize: number | null;
};

export type DownloadSessionState = {
  id: string;
  name: string;
  status: DownloadSessionStatus;
  bytesDone: number;
  totalBytes: number | null;
  percent: number | null;
  bytesPerSecond: number | null;
  /** Phase lisible : « Téléchargement… », « Connexion perdue — reprise automatique… », … */
  phase: string;
  error: string;
  /**
   * Coupure serveur (déc. 2026) : secondes restantes jusqu'au prochain
   * ping du serveur, null quand le serveur répond. Vit dans la session
   * (pas dans le Viewer) pour survivre à un démontage / remontage pendant
   * la coupure, comme la progression et l'accusé.
   */
  serverWaitSeconds: number | null;
  receipt: DownloadReceipt | null;
};

export type DownloadSession = {
  get state(): DownloadSessionState;
  setProgress(progress: { bytesDone: number; totalBytes: number | null; bytesPerSecond?: number | null; phase?: string }): void;
  setPhase(phase: string): void;
  /** Met à jour le compte à rebours d'attente du serveur (null = serveur joignable). */
  setServerWait(secondsLeft: number | null): void;
  registerController(controller: AbortController): void;
  fail(message: string): void;
  complete(receipt: Omit<DownloadReceipt, "name" | "at"> & { name?: string }): void;
  cancel(): void;
};

export type DownloadManager = {
  start(id: string, name: string): DownloadSession;
  get(id: string): DownloadSessionState | null;
  subscribe(id: string, listener: (state: DownloadSessionState) => void): () => void;
  isActive(id: string): boolean;
  hasActiveDownload(): boolean;
  cancel(id: string): void;
  clear(id: string): void;
};

/** Crée un registre indépendant (un par page en production, un par test sinon). */
export function createDownloadManager(): DownloadManager {
  const sessions = new Map<string, { state: DownloadSessionState; controller: AbortController | null; session: DownloadSession }>();
  const listeners = new Map<string, Set<(state: DownloadSessionState) => void>>();

  const emit = (id: string) => {
    const entry = sessions.get(id);
    if (!entry) return;
    for (const listener of listeners.get(id) ?? []) listener({ ...entry.state });
  };

  const sessionFor = (id: string): DownloadSession => ({
    get state() {
      const entry = sessions.get(id);
      if (!entry) throw new Error("Session de téléchargement introuvable");
      return { ...entry.state };
    },
    setProgress(progress) {
      const entry = sessions.get(id);
      if (!entry || entry.state.status !== "downloading") return;
      entry.state = {
        ...entry.state,
        bytesDone: progress.bytesDone,
        totalBytes: progress.totalBytes,
        percent: progress.totalBytes ? Math.floor(progress.bytesDone / progress.totalBytes * 100) : null,
        bytesPerSecond: progress.bytesPerSecond ?? entry.state.bytesPerSecond,
        ...(progress.phase ? { phase: progress.phase } : {}),
      };
      emit(id);
    },
    setPhase(phase) {
      const entry = sessions.get(id);
      if (!entry || entry.state.status !== "downloading") return;
      entry.state = { ...entry.state, phase };
      emit(id);
    },
    setServerWait(secondsLeft) {
      const entry = sessions.get(id);
      if (!entry || entry.state.status !== "downloading") return;
      entry.state = {
        ...entry.state,
        serverWaitSeconds: secondsLeft,
        phase: secondsLeft === null ? entry.state.phase : `Serveur injoignable — nouvelle tentative dans ${secondsLeft} s`,
      };
      emit(id);
    },
    registerController(controller) {
      const entry = sessions.get(id);
      if (entry) entry.controller = controller;
    },
    fail(message) {
      const entry = sessions.get(id);
      if (!entry) return;
      entry.state = { ...entry.state, status: "error", phase: "Échec du téléchargement", error: message, serverWaitSeconds: null };
      emit(id);
    },
    complete(receipt) {
      const entry = sessions.get(id);
      if (!entry) return;
      entry.state = {
        ...entry.state,
        status: "complete",
        phase: "Téléchargement terminé",
        error: "",
        serverWaitSeconds: null,
        receipt: { name: receipt.name ?? entry.state.name, size: receipt.size, at: Date.now(), verified: receipt.verified, expectedSize: receipt.expectedSize, actualSize: receipt.actualSize },
      };
      emit(id);
    },
    cancel() {
      const entry = sessions.get(id);
      if (!entry) return;
      entry.controller?.abort();
      entry.state = { ...entry.state, status: "cancelled", phase: "Téléchargement annulé", error: "", serverWaitSeconds: null };
      emit(id);
    },
  });

  return {
    start(id, name) {
      const existing = sessions.get(id);
      // Un second démarrage du même fichier rend la MÊME session (même
      // objet) : impossible de lancer deux téléchargements concurrents
      // sur le même fichier après un remontage du Viewer.
      if (existing && existing.state.status === "downloading") return existing.session;
      const entry: { state: DownloadSessionState; controller: AbortController | null; session: DownloadSession } = {
        state: { id, name, status: "downloading", bytesDone: 0, totalBytes: null, percent: null, bytesPerSecond: null, phase: "Téléchargement…", error: "", serverWaitSeconds: null, receipt: null },
        controller: null,
        session: null as unknown as DownloadSession,
      };
      entry.session = sessionFor(id);
      sessions.set(id, entry);
      emit(id);
      return entry.session;
    },
    get(id) {
      const entry = sessions.get(id);
      return entry ? { ...entry.state } : null;
    },
    subscribe(id, listener) {
      let set = listeners.get(id);
      if (!set) { set = new Set(); listeners.set(id, set); }
      set.add(listener);
      const current = sessions.get(id);
      if (current) listener({ ...current.state });
      return () => { set.delete(listener); };
    },
    isActive(id) {
      return sessions.get(id)?.state.status === "downloading";
    },
    hasActiveDownload() {
      for (const entry of sessions.values()) if (entry.state.status === "downloading") return true;
      return false;
    },
    cancel(id) {
      sessionFor(id).cancel();
    },
    clear(id) {
      sessions.delete(id);
      listeners.delete(id);
    },
  };
}

/** Registre partagé de la page : c'est lui qui survit au démontage du Viewer. */
export const downloadManager: DownloadManager = createDownloadManager();
