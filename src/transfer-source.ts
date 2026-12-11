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

export async function pickFiles(): Promise<{ files: File[]; source: SavedSource }> {
  const picker = window as PickerWindow;
  if (!picker.showOpenFilePicker) throw new Error("Le sélecteur persistant n’est pas disponible dans cette fenêtre.");
  const handles = await picker.showOpenFilePicker({ multiple: true });
  const files = await Promise.all(handles.map((handle) => handle.getFile()));
  const source: SavedSource = { id: crypto.randomUUID(), kind: "files", name: handles.length === 1 ? handles[0].name : `${handles.length} fichiers`, handles };
  await saveSource(source);
  return { files, source };
}

export async function pickFolder(): Promise<{ files: File[]; source: SavedSource }> {
  const picker = window as PickerWindow;
  if (!picker.showDirectoryPicker) throw new Error("Le sélecteur persistant n’est pas disponible dans cette fenêtre.");
  const handle = await picker.showDirectoryPicker({ mode: "read" });
  const files = await collectFolder(handle, handle.name);
  if (!files.length) throw new Error("Ce dossier ne contient aucun fichier.");
  const source: SavedSource = { id: crypto.randomUUID(), kind: "folder", name: handle.name, handles: [handle] };
  await saveSource(source);
  return { files, source };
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

export async function sourcePermission(source: SavedSource, request = false): Promise<Permission> {
  if (request) {
    // Trigger prompts before awaiting, while the browser still has the click
    // activation for the “Reprendre” button.
    const requests = source.handles.map((handle) => handle.requestPermission?.({ mode: "read" }) || handle.queryPermission?.({ mode: "read" }) || Promise.resolve("denied" as Permission));
    const states = await Promise.all(requests);
    return states.every((state) => state === "granted") ? "granted" : states.includes("denied") ? "denied" : "prompt";
  }
  const states = await Promise.all(source.handles.map((handle) => handle.queryPermission?.({ mode: "read" }) || Promise.resolve("granted" as Permission)));
  return states.every((state) => state === "granted") ? "granted" : states.includes("denied") ? "denied" : "prompt";
}

export async function filesFromSavedSource(source: SavedSource): Promise<File[]> {
  const files: File[] = [];
  for (const handle of source.handles) {
    if (handle.kind === "file") files.push(await handle.getFile());
    else await walkFolder(handle, handle.name, files);
  }
  return files;
}

async function collectFolder(root: SavedDirectoryHandle, prefix: string): Promise<File[]> {
  const files: File[] = [];
  await walkFolder(root, prefix, files);
  return files;
}

async function walkFolder(directory: SavedDirectoryHandle, prefix: string, files: File[]) {
  for await (const [name, handle] of directory.entries()) {
    const relative = `${prefix}/${name}`;
    if (handle.kind === "directory") await walkFolder(handle, relative, files);
    else {
      const file = await handle.getFile();
      Object.defineProperty(file, "webkitRelativePath", { configurable: true, value: relative });
      files.push(file);
    }
  }
}
