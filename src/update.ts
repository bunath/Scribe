// Mises à jour de l'app Tauri : vérification au lancement, signée, depuis les releases GitHub.
import pkg from "../package.json";

/** Version de l'app (package.json, héritée aussi par src-tauri/tauri.conf.json). */
export const appVersion: string = pkg.version;

export const inTauri = () => "__TAURI_INTERNALS__" in window;

// LANCEMENT 2 : ne pas re-vérifier les mises à jour à chaque lancement.
// Une vérification par jour suffit : au 2e lancement (et aux suivants),
// la requête réseau vers les releases GitHub est évitée.
const UPDATE_CHECK_KEY = "scribe_last_update_check";
const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

function checkedRecently(): boolean {
  try {
    const last = Number(localStorage.getItem(UPDATE_CHECK_KEY) || 0);
    return Number.isFinite(last) && Date.now() - last < UPDATE_CHECK_INTERVAL_MS;
  } catch { return false; }
}

function markUpdateChecked() {
  try { localStorage.setItem(UPDATE_CHECK_KEY, String(Date.now())); } catch { /* stockage local indisponible */ }
}

/** Résultat d'une vérification de mise à jour, sans installation (v1.1.0,
 *  écran Paramètres, roue dentée) : à jour, nouvelle version disponible, ou vérification
 *  impossible (web, dev, mise à jour désactivée, erreur réseau). */
export type UpdateStatus =
  | { status: "up-to-date"; version: string }
  | { status: "available"; version: string; latest: string }
  | { status: "unavailable"; reason: "web" | "dev" | "disabled" | "error" };

/** Décision pure, testable : à partir du résultat du plugin updater. */
export function toUpdateStatus(up: { version: string } | null, currentVersion: string): UpdateStatus {
  if (!up || up.version === currentVersion) return { status: "up-to-date", version: currentVersion };
  return { status: "available", version: currentVersion, latest: up.version };
}

/** Vérifie s'il existe une mise à jour, SANS l'installer. Contrairement à
 *  la vérification automatique au lancement, un clic manuel dans les
 *  Paramètres contourne la limite d'une vérification par 24 h. Dans le
 *  navigateur web (ou en dev), il n'y a pas de mise à jour automatique :
 *  elle passe par l'app bureau. */
export async function checkUpdateStatus(): Promise<UpdateStatus> {
  if (!inTauri()) return { status: "unavailable", reason: "web" };
  const env = (import.meta as { env?: { DEV?: boolean } }).env;
  if (env?.DEV) return { status: "unavailable", reason: "dev" };
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    if (!await invoke<boolean>("has_updater")) return { status: "unavailable", reason: "disabled" };
    if (!await invoke<boolean>("can_self_update")) return { status: "unavailable", reason: "disabled" };
    const { check } = await import("@tauri-apps/plugin-updater");
    markUpdateChecked();
    return toUpdateStatus(await check(), appVersion);
  } catch (e) {
    console.warn("[update]", e);
    return { status: "unavailable", reason: "error" };
  }
}

export async function checkForUpdate(ask: (v: string) => boolean | Promise<boolean>, opts: { force?: boolean } = {}) {
  // Releases are only published for packaged builds; dev mode should not make
  // noisy requests to an updater endpoint that may not have a latest.json yet.
  const env = (import.meta as { env?: { DEV?: boolean } }).env;
  if (!inTauri() || env?.DEV) return;
  if (!opts.force && checkedRecently()) return;
  markUpdateChecked();
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    if (!await invoke<boolean>("has_updater")) return;
    if (!await invoke<boolean>("can_self_update")) return;
    const { check } = await import("@tauri-apps/plugin-updater");
    const up = await check();
    if (up && await ask(up.version)) { await up.downloadAndInstall(); await invoke("restart_app"); }
  } catch (e) { console.warn("[update]", e); }
}
