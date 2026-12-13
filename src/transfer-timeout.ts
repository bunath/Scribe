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
    );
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
      );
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
 * Lit entièrement le corps d'une réponse `fetch` en ne tolérant qu'une
 * inactivité limitée : chaque octet reçu repousse l'échéance de `timeoutMs`.
 * Une connexion qui cale en plein morceau (serveur muet, tunnel coupé)
 * rejette donc avec une erreur claire au lieu d'attendre indéfiniment.
 * L'annulation du signal rejette immédiatement avec une AbortError.
 */
export async function readBodyWithInactivityTimeout(
  res: Response,
  timeoutMs: number,
  signal?: AbortSignal | null,
): Promise<Uint8Array[]> {
  const parts: Uint8Array[] = [];
  await readBodyStreaming(res, (chunk) => { parts.push(chunk); }, timeoutMs, signal);
  return parts;
}
