// Splashscreen (v1.1.0) : la vidéo de démarrage (public/splash.mp4, 10 s)
// joue au lancement, puis l'app s'affiche. Elle ne bloque jamais le
// démarrage : fin de lecture, clic / Échap (« Passer »), erreur de
// chargement ou dépassement du délai maximal basculent vers l'app comme
// avant — la vidéo seule fait office de splashscreen, sans texte ajouté
// en surimpression (déc. 2026 : « Chargement en cours » n'apparaît pas
// dans la vidéo et n'a pas à être rajouté).

/** Durée de la vidéo : 10 s. Au-delà, on bascule vers l'app même si la
 *  lecture est restée bloquée (lecture en pause, onglet en arrière-plan). */
export const SPLASH_MAX_MS = 10_000;
/** Si la vidéo n'a pas commencé à jouer après ce délai (fichier lent ou
 *  absent), on ne l'attend pas : l'app démarre comme avant. */
export const SPLASH_START_TIMEOUT_MS = 4_000;

/** Règle de fin du splash, testable sans DOM : vrai quand la durée
 *  maximale est dépassée, ou quand la vidéo n'a toujours pas démarré
 *  après le délai d'attente. La fin de lecture, l'erreur et le clic
 *  appellent directement `onDone` dans le composant. */
export function splashShouldFinish(state: { started: boolean; elapsedMs: number }): boolean {
  if (state.elapsedMs >= SPLASH_MAX_MS) return true;
  if (!state.started && state.elapsedMs >= SPLASH_START_TIMEOUT_MS) return true;
  return false;
}

/** URL de la vidéo : `public/splash.mp4` est copiée dans le dossier de
 *  sortie par Vite (dist/ pour Tauri, docs/ pour la version web), donc
 *  embarquée dans les bundles Windows/macOS/Linux. `BASE_URL` vaut « / »
 *  en build Tauri et « ./ » en build web (`build:web`). */
export function splashVideoUrl(): string {
  const env = (import.meta as { env?: { BASE_URL?: string } }).env;
  return `${env?.BASE_URL ?? "/"}splash.mp4`;
}
