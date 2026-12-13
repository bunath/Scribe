import type { Loc } from "./api";

/**
 * Reprise d'un téléchargement interrompu (déc. 2026).
 *
 * Quand un téléchargement vers le disque est interrompu (fermeture de
 * l'onglet, plantage, annulation réseau), le fichier partiel reste sur le
 * disque et son handle (`FileSystemFileHandle`) est conservé dans IndexedDB
 * avec l'offset validé : à la réouverture du fichier, l'utilisateur peut
 * reprendre là où le téléchargement s'était arrêté, sans rien re-télécharger.
 *
 * Limites connues (voir aussi le README de l'espace) :
 * - le handle ne survit que si le navigateur conserve l'autorisation sur le
 *   fichier ; si l'utilisateur déplace, renomme ou supprime le fichier, ou
 *   révoque l'accès, la reprise échoue proprement et propose de recommencer ;
 * - le repli Blob (navigateur sans File System Access API) n'a pas de
 *   fichier sur disque : rien ne peut être repris après fermeture ;
 * - IndexedDB peut être vidé par le navigateur (nettoyage, navigation
 *   privée) : la reprise n'est donc pas garantie à 100 %, c'est un confort,
 *   pas un contrat.
 */

export type PendingDownload = {
  /** Identifiant stable : portée + chemin + nom (voir pendingDownloadId). */
  id: string;
  loc: Loc;
  name: string;
  /** Taille totale du fichier (null si inconnue au moment de l'interruption). */
  size: number | null;
  /** Octets validés (dernier morceau entièrement écrit). */
  bytesDone: number;
  savedAt: number;
  /** Handle du fichier partiel sur le disque (stockable dans IndexedDB). */
  handle: FileSystemFileHandle;
};

export type PendingDownloadStore = {
  save(entry: PendingDownload): Promise<void>;
  list(): Promise<PendingDownload[]>;
  remove(id: string): Promise<void>;
};

/** Identifiant stable d'un téléchargement : même fichier = même id. */
export function pendingDownloadId(loc: Loc, name: string): string {
  const scope = loc.share ? `share:${loc.share}` : `${loc.scope || "me"}:${loc.path || ""}`;
  return `dl:${scope}:${name}`;
}

const DB_NAME = "scribe-downloads";
const STORE_NAME = "pending";

/** Stockage en mémoire (secours quand IndexedDB est indisponible, et tests). */
export function createMemoryDownloadStore(): PendingDownloadStore {
  const entries = new Map<string, PendingDownload>();
  return {
    async save(entry: PendingDownload) { entries.set(entry.id, entry); },
    async list() { return [...entries.values()]; },
    async remove(id: string) { entries.delete(id); },
  };
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Ouverture de la base locale impossible"));
  });
}

function runRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Accès à la base locale impossible"));
  });
}

/** Stockage IndexedDB : le handle survit à la fermeture de l'onglet. */
export function createIndexedDBDownloadStore(): PendingDownloadStore {
  const withStore = async <T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await openDb();
    try {
      return await runRequest(run(db.transaction(STORE_NAME, mode).objectStore(STORE_NAME)));
    } finally {
      db.close();
    }
  };
  return {
    save: async (entry: PendingDownload) => { await withStore("readwrite", (store) => store.put(entry)); },
    list: () => withStore("readonly", (store) => store.getAll()),
    remove: async (id: string) => { await withStore("readwrite", (store) => store.delete(id)); },
  };
}

/** Le stockage persistant quand il est disponible, sinon la mémoire (session). */
export function getDownloadStore(): PendingDownloadStore {
  return typeof indexedDB !== "undefined" ? createIndexedDBDownloadStore() : createMemoryDownloadStore();
}
