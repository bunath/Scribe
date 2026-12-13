import { abortError } from "./transfer-timeout";

/**
 * Ping léger du serveur pendant une coupure réseau (déc. 2026).
 *
 * Problème : quand le serveur Scribe devenait injoignable en plein
 * téléchargement — serveur arrêté, tunnel coupé — alors que le navigateur
 * restait « en ligne », le téléchargement retentait le morceau en boucle
 * (5 tentatives, délais de 800 ms à 5 s) puis échouait définitivement,
 * alors que le serveur revenait souvent quelques minutes plus tard. Les
 * tentatives de téléchargement étaient brûlées pour rien, et l'utilisateur
 * devait relancer à la main.
 *
 * Inspiré de Presence (presence-api/index.html, lu le 13 déc. 2026) :
 * - `fetchT` : chaque appel réseau est borné par un AbortController
 *   (10 s en lecture, 20 s en écriture) ; en cas d'échec, Presence
 *   affiche son écran « Serveur inactif / Erreur du serveur ».
 * - `api()` retente 3 fois les erreurs réseau avec un délai croissant
 *   (1 500 ms × n), puis laisse l'utilisateur cliquer « Réessayer ».
 * - Un rafraîchissement automatique toutes les 120 s (et sur
 *   `visibilitychange` / `focus`) reprend les données quand le serveur
 *   revient — pas de nouvelle tentative manuelle à chaque fois.
 *
 * Différences avec Presence, voulues pour un téléchargement :
 * - Pas de bouton « Réessayer » manuel : le ping tourne seul toutes les
 *   60 s pendant la coupure, et le téléchargement reprend tout seul dès
 *   le premier ping réussi — un téléchargement de 110 Go ne doit pas
 *   attendre un clic.
 * - Le ping est un HEAD sur /health (aucune donnée téléchargée, timeout
 *   court de 5 s), pas un appel métier : il ne consomme ni ticket média,
 *   ni tentative de morceau, ni bande passante.
 * - Le compte à rebours (secondes jusqu'au prochain ping) est exposé à
 *   l'interface : « Serveur injoignable — nouvelle tentative dans X s ».
 *
 * Côté Presence, il n'y a rien à copier côté serveur : l'API Flask
 * (presence_api.py) n'a aucune route /health ni mécanisme de ping — tout
 * le mécanisme vit côté client. Côté Scribe, la route existe déjà :
 * GET /api/health (server/src/index.js, SELECT 1), doublée d'une route
 * HEAD explicite pour ce ping.
 */

/** Un ping par minute pendant une coupure (60 s, comme demandé). */
export const SERVER_PING_INTERVAL_MS = 60_000;
/** Délai maximal d'un ping : au-delà, le serveur est considéré injoignable. */
export const SERVER_PING_TIMEOUT_MS = 5_000;
/** Le compte à rebours affiché est rafraîchi chaque seconde. */
export const SERVER_PING_COUNTDOWN_MS = 1_000;

export type PingServerHealthOptions = {
  /** URL complète du health check (ex. `${apiBase()}/health`). */
  url: string;
  /** Délai maximal du ping (5 s par défaut). */
  timeoutMs?: number;
  /** Implémentation de fetch injectable (tests) ; le fetch global par défaut. */
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  /** Annulation : un ping annulé vaut « injoignable », il ne rejette pas. */
  signal?: AbortSignal;
};

/**
 * Un seul ping léger : HEAD sur /health, sans lire de corps. Vrai si le
 * serveur répond 2xx, faux sinon (erreur réseau, timeout, HTTP ≥ 400).
 * Ne rejette jamais sauf sur annulation explicite du signal.
 */
export async function pingServerHealth(options: PingServerHealthOptions): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? SERVER_PING_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await fetchImpl(options.url, {
      method: "HEAD",
      cache: "no-store",
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * L'erreur veut-elle dire « le serveur ne répond pas du tout » (coupure),
 * par opposition à « le serveur a répondu une erreur » (401, 404, 500) ou
 * à « le contenu est invalide » ? Seules les premières entrent dans
 * l'attente par ping : les autres gardent l'ancien comportement (réessais
 * du morceau, puis échec avec un message clair).
 */
export function isServerUnreachableError(error: unknown): boolean {
  if ((error as { name?: string } | null)?.name === "AbortError") return false;
  if ((error as { nonRetryable?: boolean } | null)?.nonRetryable) return false;
  if (error instanceof TypeError) return true;
  const message = (error as Error | null)?.message ?? "";
  return /ne répond (plus|pas) pendant le téléchargement/i.test(message);
}

export type WaitForServerBackOptions = {
  /** Le ping à répéter (par défaut : pingServerHealth sur l'URL donnée). */
  ping: () => Promise<boolean>;
  /** Délai entre deux pings (60 s par défaut). */
  intervalMs?: number;
  /** Pas du compte à rebours (1 s par défaut). */
  countdownMs?: number;
  /** Appelée à chaque seconde d'attente, avec les secondes restantes. */
  onCountdown?: (secondsLeft: number) => void;
  /** Annulation : rejette avec une AbortError. */
  signal?: AbortSignal;
};

/** Attente bornée, interruptible par l'annulation. */
function sleepAbortable(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError("Téléchargement interrompu"));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(abortError("Téléchargement interrompu")); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Attend le retour du serveur en le pinguant régulièrement : un ping
 * immédiat à l'entrée, puis un ping toutes les `intervalMs` (60 s) tant
 * que le serveur ne répond pas. Entre deux pings, `onCountdown` est
 * appelée chaque seconde avec le nombre de secondes restantes — c'est
 * elle qui alimente l'affichage « nouvelle tentative dans X s ». Résout
 * dès le premier ping réussi ; l'annulation rejette immédiatement.
 */
export async function waitForServerBack(options: WaitForServerBackOptions): Promise<void> {
  const intervalMs = options.intervalMs ?? SERVER_PING_INTERVAL_MS;
  const countdownMs = options.countdownMs ?? SERVER_PING_COUNTDOWN_MS;
  const signal = options.signal;
  for (;;) {
    if (signal?.aborted) throw abortError("Téléchargement interrompu");
    if (await options.ping()) return;
    let remaining = intervalMs;
    while (remaining > 0) {
      options.onCountdown?.(Math.ceil(remaining / 1000));
      const step = Math.min(countdownMs, remaining);
      await sleepAbortable(step, signal);
      remaining -= step;
    }
  }
}
