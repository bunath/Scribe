import { describeFileAccessError, noFileCollectedError, type CollectedFiles, type SkippedFile } from "./transfer-errors";
import { withTimeout } from "./transfer-timeout";

/**
 * Délai maximal pour lire un seul fichier local (déc. 2026) : sans borne,
 * un handle dont le fichier est sur un support lent ou indisponible pouvait
 * laisser la collecte — donc la reprise — attendre indéfiniment.
 */
const READ_FILE_TIMEOUT_MS = 30_000;
/** Délai maximal pour parcourir un dossier entier lors d'une reprise. */
const WALK_FOLDER_TIMEOUT_MS = 180_000;

type Permission = "granted" | "denied" | "prompt";

export type SavedFileHandle = {
  kind: "file";
  name: string;
  getFile: () => Promise<File>;
  queryPermission?: (options: { mode: "read" }) => Promise<Permission>;
  requestPermission?: (options: { mode: "read" }) => Promise<Permission>;
};

export type SavedDirectoryHandle = {
  kind: "directory";
  name: string;
  entries: () => AsyncIterableIterator<[string, SavedFileHandle | SavedDirectoryHandle]>;
  queryPermission?: (options: { mode: "read" }) => Promise<Permission>;
  requestPermission?: (options: { mode: "read" }) => Promise<Permission>;
};

export type SavedSource = { id: string; kind: "files" | "folder"; name: string; handles: Array<SavedFileHandle | SavedDirectoryHandle> };
export type PickedSource = CollectedFiles & { source: SavedSource };
export type SavedSourceFiles = CollectedFiles & { allDead: boolean };

type PickerWindow = Window & {
  showOpenFilePicker?: (options?: { multiple?: boolean }) => Promise<SavedFileHandle[]>;
  showDirectoryPicker?: (options?: { mode?: "read" }) => Promise<SavedDirectoryHandle>;
};

const DB_NAME = "scribe-transfer-sources";
const STORE = "sources";

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Stockage de reprise indisponible"));
  });
}

export const inTauriApp = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

// Permission d'accès aux fichiers (déc. 2026) : les handles survivent
// dans IndexedDB, pas leurs permissions. Chrome 122+ affiche une fenêtre
// à trois choix quand on redemande l'accès à un handle mémorisé :
// « Autoriser cette fois » ne vaut que pour la session en cours,
// « Autoriser à chaque visite » persiste jusqu'à révocation, et les apps
// installées conservent l'accès automatiquement. Sans « à chaque visite »,
// queryPermission() retombe à "prompt" à chaque nouvelle visite et le
// navigateur redemande l'accès — ce n'est pas un bug de l'app, c'est le
// modèle de permission du navigateur. On ne demande donc jamais
// l'autorisation au chargement (geste utilisateur requis), seulement
// sur le clic « Autoriser et reprendre », et le bandeau dit explicitement
// de choisir « Autoriser à chaque visite ».
export const PERSISTENT_PERMISSION_HINT = "Dans la fenêtre du navigateur, choisis « Autoriser à chaque visite » : « Autoriser cette fois » ne vaut que pour cette visite, le navigateur redemandera l'accès à la prochaine ouverture.";

export const supportsPersistentFilePicker = () => !inTauriApp() && !!(window as PickerWindow).showOpenFilePicker && typeof indexedDB !== "undefined";
export const supportsPersistentFolderPicker = () => !inTauriApp() && !!(window as PickerWindow).showDirectoryPicker && typeof indexedDB !== "undefined";

/**
 * Collecte les fichiers de chaque handle, un par un : avant, un seul fichier
 * mort (déplacé, renommé, supprimé depuis la sélection) faisait échouer toute
 * la sélection via Promise.all(getFile()) — c'est l'erreur de l'issue #3.
 * Les fichiers illisibles sont désormais ignorés avec une raison en français,
 * et l'import continue avec les autres.
 */
export async function collectFilesFromHandles(handles: SavedFileHandle[]): Promise<CollectedFiles> {
  const files: File[] = [];
  const skipped: SkippedFile[] = [];
  for (const handle of handles) {
    try {
      files.push(await withTimeout(
        handle.getFile(),
        READ_FILE_TIMEOUT_MS,
        `La lecture de « ${handle.name} » prend trop de temps : le fichier est peut-être sur un support lent ou indisponible.`,
      ));
    } catch (error) {
      skipped.push({ path: handle.name, reason: describeFileAccessError(error, handle.name) });
    }
  }
  return { files, skipped };
}

/** Parcours d'un dossier : chaque entrée est lue isolément, un fichier mort n'arrête pas le parcours. */
export async function collectFilesFromDirectory(root: SavedDirectoryHandle, prefix: string): Promise<CollectedFiles> {
  const collected: CollectedFiles = { files: [], skipped: [] };
  try {
    await withTimeout(
      walkFolder(root, prefix, collected),
      WALK_FOLDER_TIMEOUT_MS,
      `Le parcours du dossier « ${prefix} » prend trop de temps : certains fichiers n'ont pas pu être relus.`,
    );
  } catch (error) {
    // Le parcours a dépassé son délai : on garde les fichiers déjà collectés
    // et on signale l'arrêt au lieu de laisser la reprise attendre sans fin.
    // (La promesse du parcours continue en arrière-plan ; on renvoie une
    // copie pour que ses écritures tardives ne modifient pas le résultat.)
    return {
      files: [...collected.files],
      skipped: [...collected.skipped, { path: prefix, reason: describeFileAccessError(error, prefix) }],
    };
  }
  return collected;
}

async function walkFolder(directory: SavedDirectoryHandle, prefix: string, collected: CollectedFiles) {
  let entries: AsyncIterableIterator<[string, SavedFileHandle | SavedDirectoryHandle]>;
  try {
    entries = directory.entries();
  } catch (error) {
    collected.skipped.push({ path: prefix, reason: describeFileAccessError(error, prefix) });
    return;
  }
  try {
    for await (const [name, handle] of entries) {
      const relative = `${prefix}/${name}`;
      if (handle.kind === "directory") {
        await walkFolder(handle, relative, collected);
      } else {
        try {
          const file = await withTimeout(
            handle.getFile(),
            READ_FILE_TIMEOUT_MS,
            `La lecture de « ${relative} » prend trop de temps : le fichier est peut-être sur un support lent ou indisponible.`,
          );
          try {
            Object.defineProperty(file, "webkitRelativePath", { configurable: true, value: relative });
          } catch { /* chemin relatif indisponible : l'import utilise le nom du fichier */ }
          collected.files.push(file);
        } catch (error) {
          collected.skipped.push({ path: relative, reason: describeFileAccessError(error, relative) });
        }
      }
    }
  } catch (error) {
    // Le parcours s'est interrompu en cours de route (dossier supprimé pendant
    // la lecture, accès révoqué) : on garde les fichiers déjà collectés.
    collected.skipped.push({ path: prefix, reason: describeFileAccessError(error, prefix) });
  }
}

export async function pickFiles(): Promise<PickedSource> {
  const picker = window as PickerWindow;
  if (!picker.showOpenFilePicker) throw new Error("Le sélecteur persistant n’est pas disponible dans cette fenêtre.");
  const handles = await picker.showOpenFilePicker({ multiple: true });
  const { files, skipped } = await collectFilesFromHandles(handles);
  const source: SavedSource = { id: crypto.randomUUID(), kind: "files", name: handles.length === 1 ? handles[0].name : `${handles.length} fichiers`, handles };
  // On mémorise tous les handles, y compris ceux des fichiers ignorés : ils
  // pourront être relus à la reprise si le fichier réapparaît.
  await saveSource(source);
  if (!files.length) throw noFileCollectedError(skipped);
  return { files, skipped, source };
}

export async function pickFolder(): Promise<PickedSource> {
  const picker = window as PickerWindow;
  if (!picker.showDirectoryPicker) throw new Error("Le sélecteur persistant n’est pas disponible dans cette fenêtre.");
  const handle = await picker.showDirectoryPicker({ mode: "read" });
  const { files, skipped } = await collectFilesFromDirectory(handle, handle.name);
  const source: SavedSource = { id: crypto.randomUUID(), kind: "folder", name: handle.name, handles: [handle] };
  await saveSource(source);
  if (!files.length) throw noFileCollectedError(skipped);
  return { files, skipped, source };
}

async function saveSource(source: SavedSource) {
  const database = await db();
  await new Promise<void>((resolve, reject) => {
    const request = database.transaction(STORE, "readwrite").objectStore(STORE).put(source);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error("Impossible de mémoriser les fichiers choisis"));
  });
  database.close();
}

export async function getSavedSource(id: string): Promise<SavedSource | null> {
  if (typeof indexedDB === "undefined") return null;
  const database = await db();
  const source = await new Promise<SavedSource | null>((resolve, reject) => {
    const request = database.transaction(STORE, "readonly").objectStore(STORE).get(id);
    request.onsuccess = () => resolve((request.result as SavedSource | undefined) || null);
    request.onerror = () => reject(request.error || new Error("Impossible de retrouver les fichiers choisis"));
  });
  database.close();
  return source;
}

export async function forgetSavedSource(id: string) {
  if (typeof indexedDB === "undefined") return;
  const database = await db();
  await new Promise<void>((resolve) => {
    const request = database.transaction(STORE, "readwrite").objectStore(STORE).delete(id);
    request.onsuccess = request.onerror = () => resolve();
  });
  database.close();
}

async function permissionOf(handle: SavedFileHandle | SavedDirectoryHandle, request: boolean): Promise<Permission> {
  try {
    // Mode "read" seulement : l'import ne fait que lire les fichiers, on
    // ne demande jamais plus que le besoin réel. Un retour "prompt" (la
    // fenêtre a été fermée sans choisir) n'est ni un accord ni un refus :
    // on le renvoie tel quel, l'appelant garde le bandeau de reprise.
    // Une vérification d'accès qui ne répond jamais (handle mort) ne doit pas
    // bloquer la vérification des autres handles : délai de 10 s, puis on
    // retombe sur l'état prudent (refusé si on demandait, à confirmer sinon).
    if (request) return (await withTimeout(Promise.resolve(handle.requestPermission?.({ mode: "read" })), 10_000, "Vérification d'accès trop longue.")) || (await withTimeout(Promise.resolve(handle.queryPermission?.({ mode: "read" })), 10_000, "Vérification d'accès trop longue.")) || "denied";
    return (await withTimeout(Promise.resolve(handle.queryPermission?.({ mode: "read" })), 10_000, "Vérification d'accès trop longue.")) || "granted";
  } catch {
    // Un handle mort ou révoqué fait échouer sa propre vérification, pas
    // celles des autres : état inconnu en lecture, refusé si on demandait.
    return request ? "denied" : "prompt";
  }
}

export async function sourcePermission(source: SavedSource, request = false): Promise<Permission> {
  const states = await Promise.all(source.handles.map((handle) => permissionOf(handle, request)));
  return states.every((state) => state === "granted") ? "granted" : states.includes("denied") ? "denied" : "prompt";
}

/**
 * Relit une source mémorisée. Les handles morts sont signalés un par un
 * (skipped) au lieu de faire échouer toute la reprise ; `allDead` vaut vrai
 * quand plus aucun fichier n'est lisible — l'interface invite alors à
 * rechoisir la source plutôt que d'afficher l'erreur brute du navigateur.
 */
export async function filesFromSavedSource(source: SavedSource): Promise<SavedSourceFiles> {
  const files: File[] = [];
  const skipped: SkippedFile[] = [];
  for (const handle of source.handles) {
    if (handle.kind === "file") {
      const collected = await collectFilesFromHandles([handle]);
      files.push(...collected.files);
      skipped.push(...collected.skipped);
    } else {
      const collected = await collectFilesFromDirectory(handle, handle.name);
      files.push(...collected.files);
      skipped.push(...collected.skipped);
    }
  }
  return { files, skipped, allDead: files.length === 0 && skipped.length > 0 };
}
