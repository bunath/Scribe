import { abortError, readBodyStreaming, throwIfAborted, withTimeout } from "./transfer-timeout";
import {
  SERVER_PING_COUNTDOWN_MS,
  SERVER_PING_INTERVAL_MS,
  isServerUnreachableError,
  pingServerHealth,
  waitForServerBack,
} from "./server-ping";

/**
 * Téléchargement de très gros fichiers (jusqu'à 110 Go, déc. 2026).
 *
 * Constat : `downloadResumable` (api.ts) accumulait TOUS les morceaux en
 * RAM avant de construire un Blob — impossible pour un fichier de 110 Go —
 * et le ticket média (15 min côté serveur) expirait en plein téléchargement.
 *
 * Ce module télécharge en flux : chaque pièce reçue est écrite aussitôt
 * dans un « puits » (fichier sur le disque via File System Access API, ou
 * mémoire pour le repli), la mémoire reste bornée à un morceau, et le
 * ticket est renouvelé avant expiration (et sur 401) sans repartir de zéro.
 *
 * Choix d'API (déc. 2026) : File System Access API (`showSaveFilePicker` +
 * `FileSystemWritableFileStream`), pas de plugin Tauri fs/dialog — le projet
 * n'en embarque aucun (ni dans package.json, ni dans src-tauri/Cargo.toml)
 * et l'ajouter demanderait du Rust + des capabilities. Conséquence : dans
 * la version bureau Tauri, l'API n'est disponible que là où la WebView la
 * propose (Chromium / WebView2, donc Windows) ; ailleurs, le repli Blob
 * s'applique avec un avertissement pour les très gros fichiers. Un plugin
 * Tauri fs/dialog reste la piste si le repli s'avère insuffisant.
 */

/** Durée de vie d'un ticket média côté serveur (server/src/index.js). */
export const MEDIA_TICKET_TTL_MS = 15 * 60_000;
/** On renouvelle le ticket quand il reste moins que cette marge avant expiration. */
export const TICKET_REFRESH_MARGIN_MS = 5 * 60_000;
/** Taille d'un morceau Range (4 Mo, comme l'ancien downloadResumable). */
export const DOWNLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

/** Destination des octets téléchargés : le téléchargement ne retient rien en mémoire. */
export type DownloadSink = {
  /** Écrit une pièce à la position courante (écriture séquentielle). */
  write(chunk: Uint8Array): Promise<void>;
  /** Replace le curseur à `position` (reprise d'un morceau après échec). */
  seek(position: number): Promise<void>;
  /** Tronque le contenu à `size` octets (supprime une queue partielle non validée). */
  truncate(size: number): Promise<void>;
  /** Ferme le puits en conservant ce qui a été écrit. */
  close(): Promise<void>;
  /** Abandonne le puits et écarte ce qui a été écrit (fichier partiel). */
  abort(): Promise<void>;
};

export type DownloadProgressInfo = {
  bytesDone: number;
  totalBytes: number | null;
  percent: number | null;
  /** Débit moyen depuis le début, en octets/s (null si pas encore mesurable). */
  bytesPerSecond: number | null;
};

export type StreamedDownloadOptions = {
  /** Délai maximal pour la requête HEAD initiale (15 s par défaut). */
  headTimeoutMs?: number;
  /** Délai maximal sans aucun octet reçu, par requête et par lecture (30 s par défaut). */
  chunkTimeoutMs?: number;
  /** Nombre de tentatives par morceau, première tentative incluse (5 par défaut). */
  maxAttempts?: number;
  /** Taille d'un morceau Range (4 Mo par défaut). */
  chunkBytes?: number;
  /** Octets déjà écrits dans le puits (reprise) : on ne redemande que la suite. */
  startOffset?: number;
  /**
   * Renouvelle l'URL de téléchargement (nouveau ticket média) : appelée
   * avant expiration du ticket et sur 401 en cours de route. Sans elle,
   * un 401 arrête le téléchargement avec une erreur claire.
   */
  refreshUrl?: () => Promise<string>;
  /** Durée de vie du ticket (15 min par défaut, celle du serveur). */
  ticketTtlMs?: number;
  /** Marge avant expiration pour le renouvellement proactif (5 min par défaut). */
  refreshMarginMs?: number;
  onProgress?: (progress: DownloadProgressInfo) => void;
  signal?: AbortSignal;
  /** Horloge injectable (tests) ; Date.now par défaut. */
  now?: () => number;
  /**
   * URL du health check du serveur (ex. `${apiBase()}/health`) : quand
   * elle est fournie, une coupure serveur n'épuise plus les tentatives
   * de morceau — le téléchargement attend le retour du serveur en le
   * pinguant (HEAD /health, une fois par minute, voir server-ping.ts)
   * puis reprend au même offset. Sans elle, l'ancien comportement est
   * conservé (réessais du morceau, puis échec).
   */
  healthUrl?: string;
  /**
   * Ping injectable (tests) : remplace le ping par défaut sur `healthUrl`.
   * Il ne sert qu'à détecter le retour du serveur, jamais à télécharger.
   */
  pingServer?: () => Promise<boolean>;
  /** Délai entre deux pings pendant une coupure (60 s par défaut). */
  serverPingIntervalMs?: number;
  /** Pas du compte à rebours affiché entre deux pings (1 s par défaut). */
  serverPingCountdownMs?: number;
  /**
   * Appelée chaque seconde pendant l'attente du serveur, avec les
   * secondes restantes jusqu'au prochain ping — c'est elle qui alimente
   * l'affichage « Serveur injoignable — nouvelle tentative dans X s ».
   */
  onServerUnreachable?: (secondsLeft: number) => void;
  /** Appelée quand le ping réussit, juste avant la reprise du téléchargement. */
  onServerBack?: () => void;
  /**
   * Attente du retour du réseau, appelée quand le navigateur est hors
   * ligne (déc. 2026, bug d'interface après reprise réseau) : par défaut,
   * attend l'événement `online` de la fenêtre. Injectable en test.
   * Sans elle, le téléchargement attend quand même le retour du réseau.
   */
  waitForOnline?: (signal?: AbortSignal | null) => Promise<void>;
};

export type StreamedDownloadResult = { bytesDone: number; totalBytes: number | null };

/** Erreur définitive d'un morceau : réessayer ne changera rien, on arrête tout de suite. */
function nonRetryable(message: string): Error {
  return Object.assign(new Error(message), { nonRetryable: true });
}

/** Le navigateur est-il hors ligne (false aussi quand on ne sait pas) ? */
export function isOffline(): boolean {
  return typeof navigator !== "undefined" && (navigator as { onLine?: boolean }).onLine === false;
}

/**
 * Attend le retour du réseau (événement `online`, avec un contrôle
 * périodique en secours si l'événement est raté). L'annulation rejette
 * immédiatement. Utilisée quand le navigateur est hors ligne : le
 * téléchargement *attend* au lieu de brûler ses tentatives de réessai
 * (avant, 5 échecs pendant une coupure = échec définitif, alors que le
 * réseau revenait quelques secondes plus tard).
 */
export async function defaultWaitForOnline(signal?: AbortSignal | null): Promise<void> {
  if (!isOffline()) return;
  await new Promise<void>((resolve, reject) => {
    const target = (typeof window !== "undefined" && typeof window.addEventListener === "function"
      ? window
      : globalThis) as unknown as { addEventListener?: (type: string, listener: () => void) => void; removeEventListener?: (type: string, listener: () => void) => void };
    const interval = setInterval(() => { if (!isOffline()) done(); }, 1000);
    const done = () => {
      clearInterval(interval);
      target.removeEventListener?.("online", onOnline);
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const onOnline = () => done();
    const onAbort = () => {
      clearInterval(interval);
      target.removeEventListener?.("online", onOnline);
      reject(abortError("Téléchargement interrompu"));
    };
    if (!target.addEventListener) { clearInterval(interval); resolve(); return; }
    target.addEventListener("online", onOnline);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Attente bornée entre deux tentatives, interruptible par l'annulation. */
export function sleepAbortable(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError("Téléchargement interrompu"));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(abortError("Téléchargement interrompu")); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Puits en mémoire (repli quand l'écriture directe sur disque n'est pas
 * disponible) : accumule les pièces, comme l'ancien downloadResumable.
 * À n'utiliser que pour les petits fichiers — la mémoire croît avec la taille.
 */
export function createMemorySink(): DownloadSink & { toBlob(): Blob } {
  const parts: Uint8Array[] = [];
  const sink: DownloadSink & { toBlob(): Blob } = {
    async write(chunk: Uint8Array) { parts.push(chunk); },
    async seek(position: number) {
      let kept = 0;
      const keptParts: Uint8Array[] = [];
      for (const part of parts) {
        if (kept >= position) break;
        const take = Math.min(part.byteLength, position - kept);
        keptParts.push(take === part.byteLength ? part : part.slice(0, take));
        kept += take;
      }
      parts.length = 0;
      parts.push(...keptParts);
    },
    async truncate(size: number) { await sink.seek(size); },
    async close() { /* rien à fermer en mémoire */ },
    async abort() { parts.length = 0; },
    toBlob() { return new Blob(parts as BlobPart[]); },
  };
  return sink;
}

/** Le navigateur permet-il l'écriture directe sur le disque (File System Access API) ? */
export function supportsStreamingDownload(): boolean {
  return typeof window !== "undefined"
    && typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === "function";
}

/** Demande à l'utilisateur où enregistrer le fichier (geste utilisateur requis). */
export async function pickSaveFile(name: string): Promise<FileSystemFileHandle> {
  const picker = (window as unknown as {
    showSaveFilePicker: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
  }).showSaveFilePicker;
  return await picker({ suggestedName: name });
}

/** Puits adossé à un fichier choisi via showSaveFilePicker. */
export function createFileSink(writable: FileSystemWritableFileStream): DownloadSink {
  return {
    write: (chunk: Uint8Array) => writable.write(chunk),
    seek: (position: number) => writable.seek(position),
    truncate: (size: number) => writable.truncate(size),
    close: () => writable.close(),
    abort: () => writable.abort(),
  };
}

/**
 * Télécharge `url` par morceaux Range en écrivant chaque pièce reçue dans
 * `sink` dès sa réception : la mémoire reste bornée à un morceau, quelle
 * que soit la taille du fichier (110 Go et plus).
 *
 * - Ticket média : renouvelé proactivement quand il approche de
 *   l'expiration (`ticketTtlMs - refreshMarginMs`), et sur 401 en cours de
 *   route — le morceau en cours est alors repris au même offset, sans
 *   perdre les octets déjà écrits ni re-télécharger les morceaux validés.
 * - Reprise : `startOffset` indique les octets déjà écrits ; seuls les
 *   octets manquants sont demandés. Un morceau partiellement écrit après
 *   un échec est réécrit depuis son début (seek + truncate en cas d'échec
 *   définitif), jamais dupliqué.
 * - Annulation : le signal rejette immédiatement avec une AbortError ; le
 *   puits n'est ni fermé ni abandonné par cette fonction — c'est l'appelant
 *   qui décide (fermer pour conserver, abandonner pour supprimer le partiel).
 * - Reprise réseau (déc. 2026) : quand le navigateur est hors ligne, le
 *   téléchargement *attend* le retour du réseau (événement `online`) au
 *   lieu de brûler ses tentatives — une coupure ne vaut plus un échec
 *   définitif. L'attente entre deux tentatives est interruptible : cliquer
 *   Annuler pendant cette attente rejette tout de suite.
 * - Coupure serveur (déc. 2026, voir server-ping.ts) : quand le serveur
 *   ne répond plus du tout alors que le navigateur reste « en ligne »
 *   (serveur arrêté, tunnel coupé), le téléchargement n'essaie plus de
 *   re-télécharger le morceau en boucle — il attend le retour du serveur
 *   en le pinguant (HEAD /health, une fois par minute, timeout 5 s) et
 *   reprend au même offset dès le premier ping réussi, sans brûler ses
 *   tentatives. Nécessite `healthUrl` (ou `pingServer` en test) ; sans
 *   ping configuré, l'ancien comportement est conservé.
 * - Vérification finale : cette fonction garantit les octets *reçus*
 *   (chaque morceau est contrôlé en longueur), mais pas les octets *écrits*
 *   sur le disque — c'est l'appelant qui compare la taille du fichier
 *   final avec la taille attendue (voir download-verification.ts).
 */
export async function downloadStreamed(
  url: string,
  sink: DownloadSink,
  options: StreamedDownloadOptions = {},
): Promise<StreamedDownloadResult> {
  const headTimeoutMs = options.headTimeoutMs ?? 15_000;
  const chunkTimeoutMs = options.chunkTimeoutMs ?? 30_000;
  const maxAttempts = options.maxAttempts ?? 5;
  const chunkBytes = options.chunkBytes ?? DOWNLOAD_CHUNK_BYTES;
  const startOffset = options.startOffset ?? 0;
  const ticketTtlMs = options.ticketTtlMs ?? MEDIA_TICKET_TTL_MS;
  const refreshMarginMs = options.refreshMarginMs ?? TICKET_REFRESH_MARGIN_MS;
  const signal = options.signal;
  const now = options.now ?? Date.now;
  const startedAt = now();
  const failIfAborted = () => throwIfAborted(signal, "Téléchargement interrompu");
  const isNonRetryable = (e: unknown) => !!(e as { nonRetryable?: boolean } | null)?.nonRetryable;

  let currentUrl = url;
  let urlIssuedAt = now();
  let bytesDone = startOffset;
  let size: number | null = null;

  const reportProgress = () => {
    if (!options.onProgress) return;
    const elapsedS = (now() - startedAt) / 1000;
    options.onProgress({
      bytesDone,
      totalBytes: size,
      percent: size ? Math.floor(bytesDone / size * 100) : null,
      bytesPerSecond: elapsedS > 0 ? Math.round((bytesDone - startOffset) / elapsedS) : null,
    });
  };

  /** Renouvelle l'URL (nouveau ticket) ; lève une erreur non réessayable sans refreshUrl. */
  const refresh = async (): Promise<void> => {
    if (!options.refreshUrl) {
      throw nonRetryable("Le lien de téléchargement a expiré et n'a pas pu être renouvelé. Relance le téléchargement.");
    }
    try {
      currentUrl = await withTimeout(
        options.refreshUrl(),
        30_000,
        "Le renouvellement du lien de téléchargement prend trop de temps.",
        signal,
      );
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      throw new Error(`Impossible de renouveler le lien de téléchargement : ${(e as Error).message}`);
    }
    urlIssuedAt = now();
  };

  /** Renouvelle le ticket avant qu'il n'expire (marge de sécurité). */
  const refreshIfStale = async (): Promise<void> => {
    if (!options.refreshUrl) return;
    if (now() - urlIssuedAt > ticketTtlMs - refreshMarginMs) await refresh();
  };

  /** Un fetch borné par un délai d'inactivité (premier octet) + l'annulation. */
  const fetchBounded = async (fetchUrl: string, init: RequestInit): Promise<Response> => {
    failIfAborted();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), chunkTimeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await fetch(fetchUrl, { ...init, signal: controller.signal });
    } catch (e) {
      if (signal?.aborted || controller.signal.aborted) {
        // Distinguer l'annulation volontaire du délai dépassé.
        if (signal?.aborted) throw abortError("Téléchargement interrompu");
        throw new Error("Le serveur ne répond plus pendant le téléchargement.");
      }
      throw e;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  };

  const retryDelay = (attempt: number) => sleepAbortable(Math.min(5000, attempt * 800), signal);
  const waitForOnline = options.waitForOnline ?? defaultWaitForOnline;
  /** Hors ligne : on attend le retour du réseau, sans brûler de tentative. */
  const waitIfOffline = async () => { if (isOffline()) await waitForOnline(signal); };

  /**
   * Ping léger du serveur (HEAD /health) : par défaut sur `healthUrl`,
   * ou le ping injecté (tests). Sans aucun des deux, pas d'attente par
   * ping — l'ancien comportement (réessais puis échec) est conservé.
   */
  const ping = options.pingServer
    ?? (options.healthUrl ? () => pingServerHealth({ url: options.healthUrl as string, signal }) : null);
  /**
   * Coupure serveur : on attend le retour du serveur par ping (une fois
   * par minute) au lieu de retenter le téléchargement en boucle. Résout
   * dès le premier ping réussi ; l'annulation rejette immédiatement.
   */
  const waitForServer = async (): Promise<void> => {
    if (!ping) return;
    await waitForServerBack({
      ping,
      intervalMs: options.serverPingIntervalMs ?? SERVER_PING_INTERVAL_MS,
      countdownMs: options.serverPingCountdownMs ?? SERVER_PING_COUNTDOWN_MS,
      onCountdown: options.onServerUnreachable,
      signal,
    });
    options.onServerBack?.();
  };

  // --- Taille du fichier (HEAD) : un 401 ici renouvelle le ticket et réessaie. ---
  await waitIfOffline();
  for (;;) {
    try {
      let head = await withTimeout(
        fetch(currentUrl, { method: "HEAD", signal }),
        headTimeoutMs,
        "Le serveur ne répond pas pendant le téléchargement.",
        signal,
      );
      if (head.status === 401 && options.refreshUrl) {
        await refresh();
        head = await withTimeout(
          fetch(currentUrl, { method: "HEAD", signal }),
          headTimeoutMs,
          "Le serveur ne répond pas pendant le téléchargement.",
          signal,
        );
      }
      if (head.ok) {
        const length = Number(head.headers.get("content-length"));
        if (Number.isSafeInteger(length) && length >= 0) size = length;
      }
      break;
    } catch (e) {
      // HEAD sans réponse ou annulé : l'annulation se propage, sinon la taille
      // reste inconnue et on tente quand même le téléchargement simple.
      if ((e as Error).name === "AbortError") throw e;
      // Coupure serveur avant même le premier octet : on attend le retour
      // du serveur par ping, puis on refait le HEAD — le téléchargement
      // n'a pas commencé, rien n'est perdu ni brûlé.
      if (isServerUnreachableError(e) && ping) {
        await waitForServer();
        continue;
      }
      if (e instanceof Error && /ne répond pas/.test(e.message)) throw e;
      break;
    }
  }
  failIfAborted();

  if (size !== null && startOffset > size) {
    throw new Error("Le fichier a changé sur le serveur depuis le début du téléchargement. Relance le téléchargement depuis le début.");
  }
  if (size !== null && startOffset === size && size > 0) {
    reportProgress();
    return { bytesDone: size, totalBytes: size };
  }

  // --- Taille inconnue (ou fichier vide) : téléchargement simple, en flux. ---
  if (size === null || size === 0) {
    let attempt = 0;
    for (;;) {
      try {
        failIfAborted();
        await waitIfOffline();
        await refreshIfStale();
        const res = await fetchBounded(currentUrl, {});
        if (res.status === 401) {
          await refresh();
          throw new Error("Lien média expiré, nouveau ticket obtenu, reprise du téléchargement.");
        }
        if (!res.ok) throw new Error(`Erreur ${res.status} pendant le téléchargement`);
        bytesDone = startOffset;
        await readBodyStreaming(res, async (piece) => {
          await sink.write(piece);
          bytesDone += piece.byteLength;
          reportProgress();
        }, chunkTimeoutMs, signal);
        reportProgress();
        return { bytesDone, totalBytes: null };
      } catch (e) {
        failIfAborted();
        if (isServerUnreachableError(e) && ping) {
          // Coupure serveur : on attend son retour par ping léger (une
          // fois par minute) au lieu de retenter le téléchargement — la
          // coupure ne brûle pas les tentatives, et la reprise repart du
          // même offset sans rien re-télécharger.
          await waitForServer();
          try { await sink.seek(startOffset); } catch { /* le puits ne permet pas de revenir en arrière */ }
          attempt = 0;
          continue;
        }
        if (isNonRetryable(e) || ++attempt >= maxAttempts) throw e;
        try { await sink.seek(startOffset); } catch { /* le puits ne permet pas de revenir en arrière */ }
        await retryDelay(attempt);
      }
    }
  }

  // --- Téléchargement par morceaux Range, avec reprise au morceau validé. ---
  await sink.seek(startOffset);
  let offset = startOffset;
  while (offset < size) {
    failIfAborted();
    const end = Math.min(size, offset + chunkBytes);
    const chunkStart = offset;
    let attempt = 0;
    for (;;) {
      try {
        failIfAborted();
        await waitIfOffline();
        await refreshIfStale();
        const res = await fetchBounded(currentUrl, { headers: { Range: `bytes=${offset}-${end - 1}` } });
        if (res.status === 401) {
          await refresh();
          throw new Error("Lien média expiré, nouveau ticket obtenu, reprise du morceau.");
        }
        if (res.status === 200 && offset === 0) {
          // Le serveur ignore Range : le corps est le fichier entier.
          bytesDone = 0;
          const received = await readBodyStreaming(res, async (piece) => {
            await sink.write(piece);
            bytesDone += piece.byteLength;
            reportProgress();
          }, chunkTimeoutMs, signal);
          if (received !== size) throw new Error("Fichier incomplet reçu du serveur");
          reportProgress();
          return { bytesDone, totalBytes: size };
        }
        if (res.status === 200) {
          // Le serveur ignore Range en plein téléchargement : réessayer ne
          // changera rien, on arrête tout de suite avec une erreur claire.
          throw nonRetryable("Le serveur ne reprend pas le téléchargement à ce morceau (Range ignoré). Réessaie depuis le début.");
        }
        if (res.status === 416) throw nonRetryable("Le serveur ne peut pas reprendre ce téléchargement. Réessaie depuis le début.");
        if (!res.ok || res.status !== 206) throw new Error(`Erreur ${res.status} pendant le téléchargement`);
        const received = await readBodyStreaming(res, async (piece) => {
          await sink.write(piece);
          bytesDone += piece.byteLength;
          reportProgress();
        }, chunkTimeoutMs, signal);
        if (received !== end - offset) throw new Error("Morceau incomplet reçu du serveur");
        offset = end;
        reportProgress();
        break;
      } catch (e) {
        failIfAborted();
        if (isServerUnreachableError(e) && ping) {
          // Coupure serveur : on attend son retour par ping léger (une
          // fois par minute) au lieu de retenter le morceau — la coupure
          // ne brûle pas les tentatives, et la reprise repart du même
          // offset sans rien re-télécharger.
          await waitForServer();
          try { await sink.seek(chunkStart); } catch { /* le puits ne permet pas de revenir en arrière */ }
          bytesDone = chunkStart;
          attempt = 0;
          continue;
        }
        if (isNonRetryable(e) || ++attempt >= maxAttempts) {
          // Échec définitif du morceau : on retire la queue partielle non
          // validée, pour que le fichier ne garde que les octets validés
          // (la reprise repartira de `offset`, pas d'un morceau à moitié écrit).
          try { await sink.truncate(offset); } catch { /* le puits ne permet pas de tronquer */ }
          throw e;
        }
        // Le morceau sera redemandé depuis son début : on revient en arrière
        // dans le puits pour ne pas dupliquer les octets déjà écrits.
        try { await sink.seek(chunkStart); } catch { /* le puits ne permet pas de revenir en arrière */ }
        bytesDone = chunkStart;
        await retryDelay(attempt);
      }
    }
  }
  return { bytesDone: offset, totalBytes: size };
}
