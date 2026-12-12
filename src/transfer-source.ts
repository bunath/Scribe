import { describeFileAccessError, noFileCollectedError, type CollectedFiles, type SkippedFile } from "./transfer-errors";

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

export const supportsPersistentFilePicker = () => !!(window as PickerWindow).showOpenFilePicker && typeof indexedDB !== "undefined";
export const supportsPersistentFolderPicker = () => !!(window as PickerWindow).showDirectoryPicker && typeof indexedDB !== "undefined";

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
      files.push(await handle.getFile());
    } catch (error) {
      skipped.push({ path: handle.name, reason: describeFileAccessError(error, handle.name) });
    }
  }
  return { files, skipped };
}

/** Parcours d'un dossier : chaque entrée est lue isolément, un fichier mort n'arrête pas le parcours. */
export async function collectFilesFromDirectory(root: SavedDirectoryHandle, prefix: string): Promise<CollectedFiles> {
  const collected: CollectedFiles = { files: [], skipped: [] };
  await walkFolder(root, prefix, collected);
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
          const file = await handle.getFile();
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
    if (request) return (await handle.requestPermission?.({ mode: "read" })) || (await handle.queryPermission?.({ mode: "read" })) || "denied";
    return (await handle.queryPermission?.({ mode: "read" })) || "granted";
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
