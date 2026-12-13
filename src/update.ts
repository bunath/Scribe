// Mises à jour de l'app Tauri : vérification au lancement, signée, depuis les releases GitHub.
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

export async function checkForUpdate(ask: (v: string) => boolean | Promise<boolean>) {
  // Releases are only published for packaged builds; dev mode should not make
  // noisy requests to an updater endpoint that may not have a latest.json yet.
  if (!inTauri() || import.meta.env.DEV) return;
  if (checkedRecently()) return;
  markUpdateChecked();
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const { invoke } = await import("@tauri-apps/api/core");
    if (!await invoke<boolean>("can_self_update")) return;
    const up = await check();
    if (up && await ask(up.version)) { await up.downloadAndInstall(); await invoke("restart_app"); }
  } catch (e) { console.warn("[update]", e); }
}
