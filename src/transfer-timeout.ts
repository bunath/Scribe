/**
 * Bornes de temps pour les transferts (import / téléchargement).
 *
 * Constat (déc. 2026) : plusieurs étapes du transfert n'avaient aucune
 * limite de temps — une promesse qui ne se résout jamais (lecture d'un
 * fichier mort, conversion bloquée, requête réseau calée) laissait le
 * transfert en « Préparation » pour toujours, sans erreur ni reprise.
 * Ces helpers bornent chaque étape : passé le délai, l'étape échoue avec
 * un message français clair, et le transfert peut continuer ou être repris.
 */

/** Erreur levée quand une étape de transfert dépasse son délai. */
export class TransferTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransferTimeoutError";
  }
}

/** Erreur d'annulation explicite (même forme que l'AbortError du navigateur). */
export function abortError(message = "Opération interrompue"): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

/**
 * Marque un dépassement de délai réseau comme « serveur injoignable » :
 * lu par isServerUnreachableError (server-ping.ts), qui ne décide plus sur
 * le texte du message. Réservé aux délais réseau (readBodyStreaming) :
 * un délai sur une étape locale (lecture de fichier) ne doit pas porter
 * ce flag.
 */
const tagTimeoutAsServerUnreachable = (error: unknown): never => {
  if (error instanceof TransferTimeoutError) Object.assign(error, { serverUnreachable: true });
  throw error;
};

/** Attente bornée, interruptible par l'annulation. */
export function sleepAbortable(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError("Téléchargement interrompu"));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(abortError("Téléchargement interrompu")); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Délai croissant entre deux tentatives, borné à 5 s, interruptible par
 * l'annulation : `Math.min(5000, attempt * 800)`. Une seule copie (déc.
 * 2026) : la formule était recopiée dans api.ts (avec un setTimeout brut,
 * non interruptible) et dans file-download.ts.
 */
export function retryDelay(attempt: number, signal?: AbortSignal | null): Promise<void> {
  return sleepAbortable(Math.min(5000, attempt * 800), signal);
}

/**
 * Un fetch borné par un délai maximal (déc. 2026) : factorise le cérémonial
 * partagé par `call` et `callBytes` (api.ts) — AbortController + délai,
 * AbortError devenue une erreur de délai en français, TypeError (réseau
 * coupé) devenue « Serveur injoignable » avec le flag `serverUnreachable`.
 * Une annulation explicite du signal appelant se propage telle quelle
 * (AbortError) : l'appelant distingue l'annulation du délai dépassé.
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal | null,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if ((error as Error).name === "AbortError") {
      if (signal?.aborted) throw error;
      throw new Error(`Le serveur ne répond pas après ${Math.round(timeoutMs / 1000)} secondes.`);
    }
    if (error instanceof TypeError) {
      throw Object.assign(new Error("Serveur injoignable"), { serverUnreachable: true });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Lève une AbortError si le signal a été annulé. */
export function throwIfAborted(signal?: AbortSignal | null, message = "Opération interrompue"): void {
  if (signal?.aborted) throw abortError(message);
}

/**
 * Fait courir `promise` avec un délai maximal. Passé `ms`, rejette avec un
 * TransferTimeoutError (message en français) ; une annulation du signal
 * rejette immédiatement avec une AbortError. La promesse d'origine n'est
 * pas annulée — elle continue en arrière-plan, son résultat est ignoré.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string, signal?: AbortSignal | null): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  return new Promise<T>((resolve, reject) => {
    const settle = (fn: () => void) => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => settle(() => reject(abortError()));
    timer = setTimeout(() => settle(() => reject(new TransferTimeoutError(message))), ms);
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => settle(() => resolve(value)),
      (error) => settle(() => reject(error)),
    );
  });
}

/**
 * Lit un corps de réponse `fetch` pièce par pièce, en ne tolérant qu'une
 * inactivité limitée : chaque octet reçu repousse l'échéance de `timeoutMs`.
 * Chaque pièce est remise à `onData` dès sa réception, au lieu d'être
 * accumulée : c'est ce qui permet d'écrire un très gros fichier sur le
 * disque au fur et à mesure, avec une mémoire bornée (un morceau à la fois).
 * Une connexion qui cale en plein morceau rejette donc avec une erreur
 * claire au lieu d'attendre indéfiniment. L'annulation du signal rejette
 * immédiatement avec une AbortError. Renvoie le nombre total d'octets lus.
 */
export async function readBodyStreaming(
  res: Response,
  onData: (chunk: Uint8Array) => Promise<void> | void,
  timeoutMs: number,
  signal?: AbortSignal | null,
): Promise<number> {
  throwIfAborted(signal, "Téléchargement interrompu");
  const reader = res.body?.getReader();
  if (!reader) {
    // Corps absent ou non lisible en flux : lecture simple, bornée elle aussi.
    const buffer = await withTimeout(
      res.arrayBuffer(),
      timeoutMs,
      "Le serveur ne répond plus pendant le téléchargement.",
      signal,
    ).catch(tagTimeoutAsServerUnreachable);
    const bytes = new Uint8Array(buffer);
    await onData(bytes);
    return bytes.byteLength;
  }
  let total = 0;
  try {
    for (;;) {
      const read = await withTimeout(
        reader.read(),
        timeoutMs,
        "Le serveur ne répond plus pendant le téléchargement.",
        signal,
      ).catch(tagTimeoutAsServerUnreachable);
      if (read.done) break;
      if (read.value) {
        total += read.value.byteLength;
        await onData(read.value);
      }
    }
  } finally {
    try { await reader.cancel(); } catch { /* lecteur déjà fermé */ }
  }
  return total;
}

/**
 * Chien de garde d'inactivité pour un envoi : appelle onStall si kick()
 * n'est pas rappelé dans idleMs. Un morceau qui cale sans qu'aucun octet
 * ne parte est interrompu au lieu d'attendre le délai total de la requête :
 * la reprise repart alors du dernier point confirmé, et l'appelant voit
 * l'échec en secondes au lieu de minutes. Appeler kick() à chaque progression.
 */
export function createStallWatchdog(idleMs: number, onStall: () => void): { kick: () => void; clear: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const kick = () => {
    if (stopped) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => { if (!stopped) onStall(); }, idleMs);
  };
  const clear = () => { stopped = true; if (timer !== undefined) clearTimeout(timer); };
  kick();
  return { kick, clear };
}
