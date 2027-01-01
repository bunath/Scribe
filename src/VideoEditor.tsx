import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { ArrowLeft, ArrowUp, Eraser, FileAudio, FileImage, FileVideo, Film, Folder, History, LoaderCircle, LockKeyhole, Package, Save, Upload, Users } from "lucide-react";
import { A, type Entry, type Loc, type Me, type PresenceInfo, type ScribeErrorDetails, type Version } from "./api";
import type { Open } from "./App";
import { useConfirm } from "./confirm-dialog";
import { docTitle, ext, fmtSize } from "./util";
import { copyProjectName, othersPresent, presenceLabel } from "./video-collab";
import { assetDirPath, findMissingMedia, findOrphanAssets, mediaDisplayName, mediaSignature, packageFilename, safeFilePart } from "./video-media";

type OpenReelMedia = { id: string; name?: string; scribeFile?: string; scribeReference?: { scope: "me" | "shared"; path: string }; metadata?: { fileSize?: number }; [key: string]: unknown };
type OpenReelProject = { id: string; mediaLibrary?: { items?: OpenReelMedia[] }; tracks?: { items?: unknown[] }[]; [key: string]: unknown };
type VideoScribeFile = { schemaVersion: 1; editor: "openreel"; project: OpenReelProject | null };
type SaveState = "loading" | "saved" | "dirty" | "saving" | "error";
type VideoConflict = { kind: "locked" | "conflict"; holderName?: string } | null;
type ScribeMessage = { type?: string; project?: OpenReelProject; mediaId?: string; name?: string; path?: string; blob?: Blob; requestId?: string; message?: string; reference?: { scope: "me" | "shared"; path: string }; removed?: { mediaId?: string; name?: string; scribeFile?: string }[] };

const emptyFile = (): VideoScribeFile => ({ schemaVersion: 1, editor: "openreel", project: null });
const assetLoc = (project: Loc, filename: string): Loc => project.share
  ? { share: project.share, asset: filename }
  : { scope: project.scope || "me", path: `${project.path || ""}.assets/${filename}` };
const siblingLoc = (project: Loc, filename: string): Loc => {
  if (project.share) return { share: project.share, asset: filename };
  const path = project.path || "";
  const directory = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
  return { scope: project.scope || "me", path: `${directory}${filename}` };
};

// Copie sur ce PC : après l'enregistrement dans Scribe, la boîte de
// dialogue native propose un emplacement sur le PC. Annuler garde
// seulement la copie Scribe. Le dialogue ajoute le chemin choisi au
// périmètre du plugin fs, donc l'écriture est autorisée sans portée large.
const savePcCopy = async (filename: string, blob: Blob): Promise<string | null> => {
  if (!isTauri()) return null;
  const path = await save({
    defaultPath: filename,
    filters: [{ name: "Vidéo MP4", extensions: ["mp4"] }],
  });
  if (!path) return null;
  await writeFile(path, blob.stream());
  return path;
};
const asVideoFile = (value: unknown): VideoScribeFile => {
  if (!value || typeof value !== "object") throw new Error("Ce fichier n’est pas un projet VideoScribe valide.");
  const file = value as Partial<VideoScribeFile>;
  if (file.schemaVersion !== 1 || file.editor !== "openreel" || (file.project !== null && typeof file.project !== "object")) {
    throw new Error("Format VideoScribe non reconnu. Crée un nouveau projet pour utiliser OpenReel.");
  }
  return file as VideoScribeFile;
};

function projectSummary(project: OpenReelProject | null) {
  if (!project) return { media: 0, clips: 0, size: 0, mediaNames: [] as string[], clipNames: [] as string[] };
  const items = project.mediaLibrary?.items || [];
  const tracks = project.tracks || [];
  const clipItems = tracks.flatMap((track) => track.items || []);
  const labelOf = (item: unknown) => {
    if (!item || typeof item !== "object") return "Clip";
    const value = item as Record<string, unknown>;
    return String(value.label || value.name || value.asset_id || "Clip");
  };
  return {
    media: items.length,
    clips: clipItems.length,
    size: items.reduce((count, media) => count + Number(media.metadata?.fileSize || 0), 0),
    mediaNames: items.map((item) => item.name || item.scribeFile || "Média sans nom"),
    clipNames: clipItems.map(labelOf),
  };
}

export default function VideoEditor({ me, open, onClose }: { me: Me; open: Open; onClose: () => void }) {
  const title = docTitle(open.name);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const fileRef = useRef<VideoScribeFile>(emptyFile());
  const uploadQueue = useRef<Promise<void>>(Promise.resolve());
  const saveQueue = useRef<Promise<boolean>>(Promise.resolve(true));
  const activeUploads = useRef(new Set<string>());
  const autosaveTimer = useRef<number>();
  const loadedFrame = useRef<Window | null>(null);
  const pendingSave = useRef<((saved: boolean) => void) | null>(null);
  const pendingSnapshot = useRef(false);
  const saveTimeout = useRef<number>();
  // Collaboration (issue #4, comme WordScribe) : présence + verrou à tour de
  // rôle. Le verrou est un plus pour l'interface ; la garde dure reste la
  // vérification de version côté serveur (409 locked / conflict).
  const baseMtime = useRef<number | null>(null);
  const holdsLock = useRef(false);
  const lockedByRef = useRef<string | null>(null);
  const [presence, setPresence] = useState<PresenceInfo | null>(null);
  const [lockedBy, setLockedBy] = useState<{ name: string; since: number } | null>(null);
  const [lockLost, setLockLost] = useState(false);
  const [conflict, setConflict] = useState<VideoConflict>(null);
  const [copyBusy, setCopyBusy] = useState(false);
  const [state, setState] = useState<SaveState>("loading");
  const [loaded, setLoaded] = useState(false);
  const [frameReady, setFrameReady] = useState(false);
  const [frameError, setFrameError] = useState("");
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [preview, setPreview] = useState<VideoScribeFile | null>(null);
  const [cloudOpen, setCloudOpen] = useState(false);
  const [cloudScope, setCloudScope] = useState<"me" | "shared">("me");
  const [cloudDir, setCloudDir] = useState("");
  const [cloudEntries, setCloudEntries] = useState<Entry[]>([]);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudError, setCloudError] = useState("");
  const [missing, setMissing] = useState<OpenReelMedia[]>([]);
  const [cleaning, setCleaning] = useState(false);
  const [packageBusy, setPackageBusy] = useState<"export" | "import" | null>(null);
  const packageInputRef = useRef<HTMLInputElement>(null);
  const pendingPackageRef = useRef<{ kind: "export" | "import"; requestId: string } | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const missingRef = useRef<OpenReelMedia[]>([]);
  const checkedSignatureRef = useRef<string | null>(null);

  // Médias manquants : vérifie l'existence de chaque fichier d'asset et de
  // chaque lien Scribe du projet. Un média absent bloque la sauvegarde
  // (voir saveProject) au lieu de laisser le projet s'enregistrer incomplet.
  // Pour un projet partagé, un lien « Mes dossiers » du propriétaire est
  // vérifié via le partage (serveur : route share + ref).
  const checkMedia = useCallback(async (): Promise<OpenReelMedia[]> => {
    const project = fileRef.current.project;
    const items = project?.mediaLibrary?.items || [];
    if (!items.length) {
      setMissing([]);
      missingRef.current = [];
      checkedSignatureRef.current = mediaSignature(project);
      return [];
    }
    const existingAssets = new Set<string>();
    const existingReferences = new Set<string>();
    await Promise.all(items.map(async (item) => {
      try {
        if (item.scribeFile) {
          const info = await A.fileInfo(assetLoc(open.loc, item.scribeFile));
          if (info.exists) existingAssets.add(item.scribeFile);
        } else if (item.scribeReference) {
          const loc: Loc = item.scribeReference.scope === "me" && open.loc.share
            ? { share: open.loc.share, ref: item.scribeReference.path }
            : item.scribeReference;
          const info = await A.fileInfo(loc);
          if (info.exists) existingReferences.add(item.scribeReference.path);
        }
      } catch { /* absent : le média sera listé comme manquant */ }
    }));
    const found = findMissingMedia(project, existingAssets, existingReferences);
    setMissing(found);
    missingRef.current = found;
    checkedSignatureRef.current = mediaSignature(project);
    return found;
  }, [open.loc]);

  // Nettoyage des assets orphelins : fichiers du dossier `<projet>.assets/`
  // que plus aucun média du projet ne référence. Ne supprime jamais un
  // fichier encore référencé (findOrphanAssets).
  const cleanupOrphans = useCallback(async () => {
    if (!open.canWrite || open.loc.share || cleaning) return;
    setCleaning(true);
    try {
      let names: string[] = [];
      try {
        names = (await A.ls({ scope: open.loc.scope || "me", path: assetDirPath(open.loc.path || "") }))
          .entries.filter((entry) => entry.type === "file").map((entry) => entry.name);
      } catch { names = []; /* dossier d'assets absent : rien à nettoyer */ }
      const orphans = findOrphanAssets(fileRef.current.project, names);
      if (!orphans.length) { setMessage("Aucun média inutilisé dans le dossier du projet."); return; }
      const ok = await confirm({
        title: "Nettoyer les médias inutilisés ?",
        message: `Retirer ${orphans.length} fichier(s) du dossier du projet ?\n${orphans.slice(0, 5).join("\n")}${orphans.length > 5 ? `\n… et ${orphans.length - 5} autre(s)` : ""}\nLes médias du montage ne sont pas touchés.`,
        confirmLabel: "Retirer",
        danger: true,
      });
      if (!ok) return;
      let removed = 0;
      for (const name of orphans) {
        try { await A.del(assetLoc(open.loc, name)); removed++; } catch { /* déjà supprimé : on continue les autres */ }
      }
      setMessage(removed
        ? `${removed} fichier(s) inutilisé(s) retiré(s) du dossier du projet.`
        : "Impossible de retirer les fichiers inutilisés.");
    } finally { setCleaning(false); }
  }, [open.canWrite, open.loc, cleaning, confirm]);

  const toolUrl = (() => {
    const base = new URL(import.meta.env.BASE_URL, document.baseURI);
    const url = new URL("tools/openreel/index.html", base);
    url.searchParams.set("embedded", "true");
    url.hash = "/editor";
    return url.toString();
  })();
  const origin = new URL(toolUrl).origin;

  // Export portable (format OREELPACK01, un seul fichier .oreelpack avec
  // tous les médias) : l'iframe construit le paquet, Scribe l'enregistre
  // à côté du projet, comme l'export MP4.
  const exportPackage = useCallback(() => {
    const frame = iframeRef.current?.contentWindow;
    if (!frame || !frameReady || packageBusy !== null) return;
    const requestId = crypto.randomUUID();
    pendingPackageRef.current = { kind: "export", requestId };
    setPackageBusy("export");
    setMessage("Préparation de l'export du projet…");
    frame.postMessage({ type: "SCRIBE_PACKAGE_EXPORT", requestId }, origin);
    window.setTimeout(() => {
      const pending = pendingPackageRef.current;
      if (pending && pending.requestId === requestId) {
        pendingPackageRef.current = null;
        setPackageBusy(null);
        setState("error");
        setMessage("L'éditeur vidéo ne répond pas. Reconstruis-le avec « pnpm video:build », puis réessaie.");
      }
    }, 60_000);
  }, [frameReady, origin, packageBusy]);

  // Import d'un paquet .oreelpack : l'iframe l'ouvre comme une copie
  // indépendante, puis renvoie ses médias à Scribe (SCRIBE_MEDIA).
  const importPackageFile = useCallback(async (file: File) => {
    const frame = iframeRef.current?.contentWindow;
    if (!frame || !frameReady || packageBusy !== null) return;
    const hasContent = (fileRef.current.project?.mediaLibrary?.items?.length || 0) > 0;
    if (hasContent) {
      const ok = await confirm({
        title: "Importer un projet ?",
        message: "Le montage actuel sera remplacé par le projet importé. Les médias du projet importé seront envoyés dans le dossier du projet.",
        confirmLabel: "Importer",
        danger: true,
      });
      if (!ok) return;
    }
    const requestId = crypto.randomUUID();
    pendingPackageRef.current = { kind: "import", requestId };
    setPackageBusy("import");
    setMessage("Import du projet…");
    frame.postMessage({ type: "SCRIBE_PACKAGE_IMPORT", requestId, blob: file }, origin);
    window.setTimeout(() => {
      const pending = pendingPackageRef.current;
      if (pending && pending.requestId === requestId) {
        pendingPackageRef.current = null;
        setPackageBusy(null);
        setState("error");
        setMessage("L'éditeur vidéo ne répond pas. Reconstruis-le avec « pnpm video:build », puis réessaie.");
      }
    }, 60_000);
  }, [frameReady, origin, packageBusy, confirm]);

  const saveProject = useCallback((snapshot = false): Promise<boolean> => {
    if (!open.canWrite || lockedByRef.current) return Promise.resolve(false);
    const task = saveQueue.current.catch(() => false).then(async () => {
      const current = fileRef.current;
      // Un média dont la liste a changé depuis la dernière vérification est
      // revérifié avant d'écrire : pas d'enregistrement silencieux d'un
      // projet incomplet.
      if (mediaSignature(current.project) !== checkedSignatureRef.current) await checkMedia();
      if (missingRef.current.length) {
        const names = missingRef.current.slice(0, 3).map(mediaDisplayName).join(", ");
        setState("error");
        setMessage(`Média manquant : ${names}${missingRef.current.length > 3 ? ` (+${missingRef.current.length - 3} autre(s))` : ""} — réimporte-le dans OpenReel ou retire-le du montage avant d'enregistrer.`);
        return false;
      }
      const missingAssets = (current.project?.mediaLibrary?.items || []).filter((item) => Number(item.metadata?.fileSize || 0) > 0 && !item.scribeFile && !item.scribeReference);
      if (missingAssets.length) {
        setState(activeUploads.current.size ? "saving" : "error");
        setMessage(activeUploads.current.size
          ? `Envoi de ${activeUploads.current.size} média${activeUploads.current.size > 1 ? "s" : ""} dans Scribe…`
          : "Un média n’a pas été enregistré dans Scribe. Réimporte-le dans OpenReel avant de fermer le projet.");
        return false;
      }
      setState("saving");
      try {
        // Sauvegarde conditionnée à la version chargée : le serveur refuse
        // (409) si quelqu'un d'autre a modifié le montage entre-temps.
        const result = await A.write(open.loc, JSON.stringify(current), snapshot, { baseMtime: baseMtime.current ?? undefined });
        baseMtime.current = result.mtime;
        setState("saved");
        setMessage("");
        return true;
      } catch (error) {
        const details = (error as Error & { details?: ScribeErrorDetails }).details;
        if (details?.code === "locked" || details?.code === "conflict") {
          if (details.code === "locked" && details.holder) {
            lockedByRef.current = details.holder.name;
            setLockedBy({ name: details.holder.name, since: details.holder.since });
          }
          holdsLock.current = false;
          setConflict({ kind: details.code, holderName: details.holder?.name });
          setState("error");
          setMessage(details.code === "locked"
            ? `« ${details.holder?.name} » est en train de modifier ce montage`
            : "Ce montage a été modifié par quelqu’un d’autre depuis son ouverture");
          return false;
        }
        setState("error");
        setMessage((error as Error).message || "La sauvegarde du projet a échoué.");
        return false;
      }
    });
    saveQueue.current = task;
    return task;
  }, [open.canWrite, open.loc, checkMedia]);

  useEffect(() => {
    let active = true;
    let beat: number | undefined;
    setLoaded(false);
    setState("loading");
    holdsLock.current = false;
    lockedByRef.current = null;
    setPresence(null); setLockedBy(null); setLockLost(false); setConflict(null);
    fileRef.current = emptyFile();
    void (async () => {
      try {
        const content = await A.read(open.loc);
        const parsed = asVideoFile(JSON.parse(content));
        if (!active) return;
        fileRef.current = parsed;
        setState("saved");
        setLoaded(true);
        // Collaboration : présence et verrou avant d'ouvrir l'éditeur. La
        // présence est un plus, pas un blocage : si le serveur ne répond pas,
        // le montage s'ouvre quand même et la sauvegarde reste gardée par la version.
        try {
          baseMtime.current = (await A.fileInfo(open.loc)).mtime;
          if (open.canWrite) {
            const p = await A.presence(open.loc, "edit", baseMtime.current);
            holdsLock.current = true;
            if (active) setPresence(p);
          } else {
            const p = await A.presence(open.loc, "view").catch(() => null);
            if (active && p) setPresence(p);
          }
        } catch (error) {
          const details = (error as Error & { details?: ScribeErrorDetails }).details;
          if (details?.code === "locked" && details.holder) {
            lockedByRef.current = details.holder.name;
            if (active) {
              setLockedBy({ name: details.holder.name, since: details.holder.since });
              setPresence(await A.getPresence(open.loc).catch(() => null));
            }
          }
        }
      } catch (error) {
        if (!active) return;
        setState("error");
        const reason = (error as Error).message || "Impossible de lire ce projet vidéo.";
        setMessage(reason);
        setFrameError(reason);
      }
    })();
    // Heartbeat : prolonge présence et verrou toutes les 10 s (bail de 30 s côté serveur).
    beat = window.setInterval(() => {
      void A.presenceHeartbeat(open.loc).then((p) => {
        if (!active) return;
        setPresence(p);
        if (holdsLock.current && !p.holdsLock) {
          holdsLock.current = false;
          if (p.lock) {
            lockedByRef.current = p.lock.name;
            setLockedBy({ name: p.lock.name, since: p.lock.since });
          } else setLockLost(true);
        }
      }).catch(() => { /* réseau coupé : le verrou expirera côté serveur, la sauvegarde reste gardée par la version */ });
    }, 10_000);
    return () => {
      active = false;
      window.clearTimeout(autosaveTimer.current);
      window.clearInterval(beat);
      void A.presenceLeave(open.loc).catch(() => undefined);
    };
  }, [open.loc, open.canWrite]);

  useEffect(() => {
    if (loaded) void checkMedia();
  }, [loaded, checkMedia]);

  useEffect(() => {
    if (!loaded) return;
    let active = true;
    let handshake = false;
    loadedFrame.current = null;
    setFrameReady(false);
    setFrameError("");
    const post = (data: Record<string, unknown>) => iframeRef.current?.contentWindow?.postMessage(data, origin);
    const loadProject = () => {
      const frame = iframeRef.current?.contentWindow;
      if (!active || !frame || loadedFrame.current === frame) return;
      loadedFrame.current = frame;
      post({ type: "SCRIBE_LOAD", project: fileRef.current.project, name: title });
    };
    const handshakeTimer = window.setTimeout(() => {
      if (active && !handshake) setFrameError("OpenReel ne répond pas. Reconstruis l’éditeur avec « pnpm video:build », puis relance Scribe.");
    }, 15_000);

    const onMessage = (event: MessageEvent<ScribeMessage>) => {
      if (event.source !== iframeRef.current?.contentWindow || event.origin !== origin) return;
      const data = event.data;
      if (!data || typeof data.type !== "string") return;
      if (data.type === "SCRIBE_READY") {
        handshake = true;
        window.clearTimeout(handshakeTimer);
        setFrameReady(true);
        loadProject();
        return;
      }
      if (data.type === "SCRIBE_OPEN_CLOUD_PICKER") {
        if (open.canWrite) openCloudPicker();
        return;
      }
      if (data.type === "SCRIBE_DIRTY" && data.project && typeof data.project.id === "string") {
        fileRef.current = { schemaVersion: 1, editor: "openreel", project: data.project };
        setState("dirty");
        if (mediaSignature(data.project) !== checkedSignatureRef.current) void checkMedia();
        const missing = (data.project.mediaLibrary?.items || []).filter((item) => Number(item.metadata?.fileSize || 0) > 0 && !item.scribeFile && !item.scribeReference);
        if (missing.length && !activeUploads.current.size) {
          setState("error");
          setMessage("Un média du projet n’a pas encore été envoyé à Scribe. Réimporte-le dans OpenReel.");
          return;
        }
        setMessage(activeUploads.current.size ? `Envoi de ${activeUploads.current.size} média${activeUploads.current.size > 1 ? "s" : ""} dans Scribe…` : "");
        // Verrou détenu par quelqu'un d'autre : les modifications locales ne
        // s'enregistrent pas, le panneau de conflit propose la marche à suivre.
        if (lockedByRef.current) return;
        window.clearTimeout(autosaveTimer.current);
        autosaveTimer.current = window.setTimeout(() => {
          void uploadQueue.current.then(() => saveProject());
        }, 900);
        return;
      }
      if (data.type === "SCRIBE_MEDIA" && data.mediaId) {
        const mediaId = data.mediaId;
        if (!(data.blob instanceof Blob) || !open.canWrite) {
          post({ type: "SCRIBE_MEDIA_ERROR", mediaId, message: open.canWrite ? "Le média reçu est invalide." : "Ce projet est en lecture seule." });
          return;
        }
        if (activeUploads.current.has(mediaId)) return;
        activeUploads.current.add(mediaId);
        const filename = `${safeFilePart(mediaId)}-${safeFilePart(data.name || "media")}`;
        uploadQueue.current = uploadQueue.current.then(async () => {
          if (!active) return;
          setState("saving");
          setMessage(`Import de ${data.name || filename} · préparation…`);
          try {
            const file = new File([data.blob!], filename, { type: data.blob!.type || "application/octet-stream", lastModified: Date.now() });
            await A.uploadFile(assetLoc(open.loc, filename), file, (percent) => {
              setProgress(percent);
              setMessage(`Import de ${file.name} · ${percent}% · ${fmtSize(Math.round(file.size * percent / 100))} / ${fmtSize(file.size)}`);
            });
            const project = fileRef.current.project;
            if (project?.mediaLibrary?.items) {
              fileRef.current = { ...fileRef.current, project: { ...project, mediaLibrary: { ...project.mediaLibrary, items: project.mediaLibrary.items.map((item) => item.id === mediaId ? { ...item, scribeFile: filename } : item) } } };
            }
            post({ type: "SCRIBE_MEDIA_SAVED", mediaId, path: filename });
            setMessage("Média enregistré dans le projet.");
            window.clearTimeout(autosaveTimer.current);
            autosaveTimer.current = window.setTimeout(() => { void saveProject(); }, 250);
          } catch (error) {
            post({ type: "SCRIBE_MEDIA_ERROR", mediaId, message: (error as Error).message });
            setState("error");
            setMessage(`Import du média impossible : ${(error as Error).message}`);
          } finally {
            activeUploads.current.delete(mediaId);
            setProgress(null);
          }
        });
        return;
      }
      if (data.type === "SCRIBE_MEDIA_REQUEST" && data.mediaId && (data.path || data.reference?.path)) {
        // Projet partagé : un lien « Mes dossiers » du propriétaire est
        // résolu via le partage (serveur : route share + ref), pas dans
        // le dossier de l'invité.
        const location: Loc = data.reference
          ? (data.reference.scope === "me" && open.loc.share ? { share: open.loc.share, ref: data.reference.path } : data.reference)
          : assetLoc(open.loc, data.path!);
        void A.fileUrl(location).then((url) => post({ type: "SCRIBE_MEDIA_URL", mediaId: data.mediaId, url })).catch((error) => {
          post({ type: "SCRIBE_MEDIA_ERROR", mediaId: data.mediaId, message: (error as Error).message });
          setState("error");
          setMessage(`Impossible de charger le média « ${data.path || data.reference?.path} » : ${(error as Error).message}`);
          void checkMedia();
        });
        return;
      }
      if (data.type === "SCRIBE_EXPORT" && data.requestId) {
        const requestId = data.requestId;
        if (!(data.blob instanceof Blob) || !data.blob.size || !open.canWrite) {
          post({ type: "SCRIBE_EXPORT_ERROR", requestId, message: !open.canWrite ? "Ce projet est en lecture seule." : "Le fichier MP4 reçu est vide ou invalide." });
          return;
        }
        if (activeUploads.current.has(requestId)) return;
        activeUploads.current.add(requestId);
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const filename = `${safeFilePart(title)}-${stamp}.mp4`;
        // L'export n'attend pas indéfiniment : passé 3 morceaux calés, le
        // shell répond SCRIBE_EXPORT_ERROR au lieu de laisser la barre
        // figée à 0 % pendant des minutes. Chaque reprise est affichée.
        const exportAbort = new AbortController();
        exportAbortRef.current = exportAbort;
        uploadQueue.current = uploadQueue.current.then(async () => {
          try {
            const file = new File([data.blob!], filename, { type: "video/mp4", lastModified: Date.now() });
            await A.uploadFile(siblingLoc(open.loc, filename), file, (percent) => {
              setProgress(percent);
              setMessage(`Enregistrement du MP4 · ${percent}% · ${fmtSize(Math.round(file.size * percent / 100))} / ${fmtSize(file.size)}`);
            }, exportAbort.signal, {
              maxFailures: 3,
              onRetry: (failure) => setMessage(`Enregistrement du MP4 interrompu, reprise de l’envoi (tentative ${failure + 1}/4)…`),
            });
            post({ type: "SCRIBE_EXPORT_SAVED", requestId, path: filename, name: filename });
            setMessage(`Export enregistré : ${filename}`);
            try {
              const pcPath = await savePcCopy(filename, file);
              if (pcPath) setMessage(`Export enregistré : ${filename} — copie sur ce PC : ${pcPath}`);
            } catch {
              setMessage(`Export enregistré : ${filename} — la copie sur ce PC n'a pas pu être écrite.`);
            }
          } catch (error) {
            // Éditeur fermé entre-temps : plus personne n'écoute la réponse.
            if (!exportAbort.signal.aborted) {
              post({ type: "SCRIBE_EXPORT_ERROR", requestId, message: (error as Error).message });
              setMessage(`Enregistrement du MP4 impossible : ${(error as Error).message}`);
            }
          } finally {
            if (exportAbortRef.current === exportAbort) exportAbortRef.current = null;
            activeUploads.current.delete(requestId);
            setProgress(null);
          }
        });
        return;
      }
      if (data.type === "SCRIBE_MEDIA_REMOVED" && Array.isArray(data.removed) && data.removed.length) {
        // Un média vient d'être retiré du montage dans l'iframe : proposer
        // de retirer aussi son fichier du dossier du projet.
        const withFile = data.removed.filter((entry) => entry?.scribeFile);
        if (!withFile.length || !open.canWrite || open.loc.share) return;
        const names = withFile.map((entry) => entry.name || entry.scribeFile!).slice(0, 5);
        void (async () => {
          const ok = await confirm({
            title: "Média retiré du montage",
            message: `Retirer aussi ${withFile.length === 1 ? "son fichier" : "leurs fichiers"} du dossier du projet ?\n${names.join("\n")}${withFile.length > 5 ? `\n… et ${withFile.length - 5} autre(s)` : ""}`,
            confirmLabel: "Retirer aussi",
            danger: true,
          });
          if (!ok) return;
          for (const entry of withFile) {
            try { await A.del(assetLoc(open.loc, entry.scribeFile!)); } catch { /* déjà supprimé */ }
          }
          setMessage("Fichier(s) retiré(s) du dossier du projet.");
        })();
        return;
      }
      if (data.type === "SCRIBE_PACKAGE_EXPORTED" && data.requestId && data.blob instanceof Blob) {
        const pending = pendingPackageRef.current;
        if (!pending || pending.kind !== "export" || pending.requestId !== data.requestId) return;
        pendingPackageRef.current = null;
        setPackageBusy(null);
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const filename = packageFilename(title, stamp);
        const file = new File([data.blob], filename, { type: "application/octet-stream", lastModified: Date.now() });
        setMessage(`Enregistrement du projet portable · ${filename}…`);
        uploadQueue.current = uploadQueue.current.then(async () => {
          try {
            await A.uploadFile(siblingLoc(open.loc, filename), file, (percent) => {
              setProgress(percent);
              setMessage(`Enregistrement du projet portable · ${percent}% · ${fmtSize(Math.round(file.size * percent / 100))} / ${fmtSize(file.size)}`);
            });
            setMessage(`Projet exporté : ${filename} — un seul fichier, avec tous les médias.`);
          } catch (error) {
            setState("error");
            setMessage(`Enregistrement du projet exporté impossible : ${(error as Error).message}`);
          } finally { setProgress(null); }
        });
        return;
      }
      if (data.type === "SCRIBE_PACKAGE_IMPORTED" && data.requestId) {
        const pending = pendingPackageRef.current;
        if (!pending || pending.kind !== "import" || pending.requestId !== data.requestId) return;
        pendingPackageRef.current = null;
        setPackageBusy(null);
        setMessage("Projet importé — les médias sont en cours d'envoi dans Scribe.");
        return;
      }
      if (data.type === "SCRIBE_PACKAGE_ERROR" && data.requestId) {
        const pending = pendingPackageRef.current;
        if (!pending || pending.requestId !== data.requestId) return;
        pendingPackageRef.current = null;
        setPackageBusy(null);
        setState("error");
        setMessage(data.message || "Export ou import du projet impossible.");
        return;
      }
      if (data.type === "SCRIBE_SAVED") {
        window.clearTimeout(saveTimeout.current);
        void uploadQueue.current.then(async () => {
          const saved = await saveProject(pendingSnapshot.current);
          pendingSnapshot.current = false;
          pendingSave.current?.(saved);
          pendingSave.current = null;
        });
      }
    };
    window.addEventListener("message", onMessage);
    const readyTimer = window.setInterval(() => post({ type: "SCRIBE_READY" }), 500);
    return () => {
      active = false;
      exportAbortRef.current?.abort();
      window.clearTimeout(handshakeTimer);
      window.clearTimeout(autosaveTimer.current);
      window.clearTimeout(saveTimeout.current);
      window.clearInterval(readyTimer);
      window.removeEventListener("message", onMessage);
    };
  }, [loaded, open.canWrite, open.loc, origin, saveProject, title, checkMedia, confirm]);

  // ── Résolution des conflits de collaboration ──────────────────────────
  // Reprendre le verrou quand il est libre. L'iframe garde le montage
  // intact derrière le voile de lecture seule : pas besoin de le reconstruire.
  const retryLock = async () => {
    try {
      const p = await A.presence(open.loc, "edit", baseMtime.current ?? undefined);
      holdsLock.current = true;
      lockedByRef.current = null;
      setLockedBy(null); setLockLost(false); setConflict(null); setPresence(p); setMessage("");
    } catch (error) {
      const details = (error as Error & { details?: ScribeErrorDetails }).details;
      if (details?.code === "locked" && details.holder) {
        lockedByRef.current = details.holder.name;
        setLockedBy({ name: details.holder.name, since: details.holder.since });
        setMessage(`« ${details.holder.name} » est en train de modifier ce montage`);
      } else setMessage((error as Error).message);
    }
  };

  const reloadFromServer = async () => {
    const ok = await confirm({
      title: "Recharger la dernière version ?",
      message: "Recharger la dernière version du serveur ? Tes modifications non enregistrées seront perdues.",
      confirmLabel: "Recharger",
    });
    if (!ok) return;
    try {
      const parsed = asVideoFile(JSON.parse(await A.read(open.loc)));
      fileRef.current = parsed;
      baseMtime.current = (await A.fileInfo(open.loc)).mtime;
      iframeRef.current?.contentWindow?.postMessage({ type: "SCRIBE_LOAD", project: parsed.project, name: title }, origin);
      setConflict(null); setLockedBy(null); lockedByRef.current = null;
      setState("saved");
      setMessage("Dernière version rechargée.");
      await checkMedia();
    } catch (error) { setMessage(`Rechargement impossible : ${(error as Error).message}`); }
  };

  const saveCopy = async () => {
    if (copyBusy) return;
    setCopyBusy(true);
    try {
      // La copie va toujours dans l'espace personnel, même pour un montage
      // partagé : on ne suppose aucun droit d'écriture ailleurs.
      const suffix = open.name.toLowerCase().endsWith(".video.json") ? ".video.json" : ".videoscribe";
      const siblings = await A.ls({ scope: "me", path: "" });
      const name = copyProjectName(title, me.name, suffix, siblings.entries.map((entry) => entry.name));
      await A.write({ scope: "me", path: name }, JSON.stringify(fileRef.current), true);
      setConflict(null);
      setMessage(`Copie enregistrée dans ton espace : « ${name} »`);
    } catch (error) { setMessage(`Copie impossible : ${(error as Error).message}`); }
    finally { setCopyBusy(false); }
  };

  const requestSave = useCallback((snapshot = false): Promise<boolean> => {
    const frame = iframeRef.current?.contentWindow;
    if (!frame || !frameReady) return saveProject(snapshot);
    return new Promise((resolve) => {
      pendingSnapshot.current = snapshot;
      pendingSave.current = resolve;
      window.clearTimeout(saveTimeout.current);
      saveTimeout.current = window.setTimeout(() => {
        void uploadQueue.current.then(() => saveProject(snapshot)).then((saved) => {
          pendingSave.current?.(saved);
          pendingSave.current = null;
          pendingSnapshot.current = false;
        });
      }, 8_000);
      frame.postMessage({ type: "SCRIBE_SAVE" }, origin);
    });
  }, [frameReady, origin, saveProject]);

  const loadCloudFolder = async (scope: "me" | "shared", dir: string) => {
    setCloudScope(scope);
    setCloudDir(dir);
    setCloudLoading(true);
    setCloudError("");
    try { setCloudEntries((await A.ls({ scope, path: dir })).entries); }
    catch (error) { setCloudEntries([]); setCloudError((error as Error).message); }
    finally { setCloudLoading(false); }
  };

  const cloudMediaType = (name: string): "video" | "audio" | "image" | null => {
    const extension = ext(name);
    if (["mp4", "webm", "mov", "m4v", "avi", "mkv", "mxf"].includes(extension)) return "video";
    if (["mp3", "wav", "ogg", "m4a", "aac", "flac", "opus"].includes(extension)) return "audio";
    if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"].includes(extension)) return "image";
    return null;
  };

  const openCloudPicker = () => {
    setCloudOpen(true);
    void loadCloudFolder("me", "");
  };

  const addCloudMedia = async (entry: Entry) => {
    const kind = cloudMediaType(entry.name);
    if (!kind || entry.type !== "file") return;
    const path = cloudDir ? `${cloudDir}/${entry.name}` : entry.name;
    const reference = { scope: cloudScope, path };
    setCloudLoading(true);
    setCloudError("");
    try {
      const [info, url] = await Promise.all([A.fileInfo(reference), A.fileUrl(reference)]);
      iframeRef.current?.contentWindow?.postMessage({ type: "SCRIBE_ADD_CLOUD_MEDIA", mediaId: crypto.randomUUID(), name: entry.name, kind, size: info.size, url, reference }, origin);
      setMessage(`${entry.name} ajouté comme lien depuis Scribe.`);
      setCloudOpen(false);
    } catch (error) { setCloudError(`Lien impossible à créer : ${(error as Error).message}`); }
    finally { setCloudLoading(false); }
  };

  const showHistory = async () => {
    try { setVersions(await A.versions(open.loc)); setSelectedVersion(null); setPreview(null); }
    catch (error) { setMessage(`Historique indisponible : ${(error as Error).message}`); }
  };

  const selectVersion = async (at: number) => {
    setSelectedVersion(at);
    try { setPreview(asVideoFile(JSON.parse(await A.version(open.loc, at)))); }
    catch (error) { setMessage(`Aperçu impossible : ${(error as Error).message}`); }
  };

  const restoreVersion = async () => {
    if (selectedVersion === null || !preview) return;
    const saved = await requestSave(true);
    if (!saved) return;
    try {
      const result = await A.write(open.loc, JSON.stringify(preview), true, { baseMtime: baseMtime.current ?? undefined });
      baseMtime.current = result.mtime;
      fileRef.current = preview;
      iframeRef.current?.contentWindow?.postMessage({ type: "SCRIBE_LOAD", project: preview.project, name: title }, origin);
      setVersions(null);
      setPreview(null);
      setSelectedVersion(null);
      setState("saved");
      setMessage("La version sélectionnée a été restaurée.");
    } catch (error) { setMessage(`Restauration impossible : ${(error as Error).message}`); }
  };

  const leave = async () => {
    if (activeUploads.current.size) await uploadQueue.current;
    if (open.canWrite && frameReady && !(await requestSave())) return;
    void A.presenceLeave(open.loc).catch(() => undefined);
    onClose();
  };

  const currentSummary = projectSummary(fileRef.current.project);
  const previewSummary = projectSummary(preview?.project || null);
  const others = othersPresent(presence, me.id);
  return <section className="video-editor" aria-label="Montage vidéo Scribe">
    <header className="video-project-bar">
      <button onClick={() => void leave()}><ArrowLeft size={16} /> Retour aux fichiers</button>
      <span className="video-project-icon"><Film size={19} /></span>
      <div className="video-project-title"><b>{title}</b><small>Montage vidéo · projet enregistré dans Scribe</small></div>
      <span className="video-save-state" data-state={state} role="status" aria-live="polite">
        {state === "loading" ? "Ouverture…" : state === "dirty" ? "Modifications…" : state === "saving" ? "Enregistrement…" : state === "error" ? "À vérifier" : "Enregistré"}
      </span>
      {others.length > 0 && <span className="collab-presence" title={others.map((u) => presenceLabel(u, presence?.lock?.userId)).join("\n")}><Users size={14} /> {others.map((u) => presenceLabel(u, presence?.lock?.userId)).join(" · ")}</span>}
      {open.canWrite && <>
        <button disabled={state === "loading" || !frameReady || !!lockedBy} onClick={openCloudPicker}><Film size={16} /> Depuis Scribe</button>
        <button disabled={state === "loading" || activeUploads.current.size > 0 || !!lockedBy} title="Enregistrer maintenant" onClick={() => void requestSave()}><Save size={16} /> Enregistrer</button>
        <button disabled={state === "loading"} onClick={() => void showHistory()}><History size={16} /> Versions</button>
        <button disabled={state === "loading" || cleaning || !!open.loc.share || !!lockedBy} title="Retirer du dossier du projet les fichiers qu'aucun média n'utilise plus" onClick={() => void cleanupOrphans()}><Eraser size={16} /> Nettoyer les médias inutilisés</button>
        <button disabled={state === "loading" || !frameReady || packageBusy !== null || !!lockedBy} title="Exporter le projet en un seul fichier (.oreelpack), avec tous les médias" onClick={() => void exportPackage()}><Package size={16} /> Exporter le projet</button>
        <button disabled={state === "loading" || packageBusy !== null || !!lockedBy} title="Importer un projet (.oreelpack) — le montage actuel sera remplacé" onClick={() => packageInputRef.current?.click()}><Upload size={16} /> Importer un projet</button>
      </>}
    </header>
    {lockedBy && <div className="collab-banner" role="status">
      <div><b>« {lockedBy.name} » est en train de modifier ce montage</b><span>Tu peux le consulter. Tes modifications ne seront pas enregistrées tant que le montage est verrouillé.</span></div>
      <div className="collab-banner-actions"><button onClick={() => void retryLock()}>Réessayer de modifier</button></div>
    </div>}
    {lockLost && !lockedBy && <div className="collab-banner" role="status">
      <div><b>Ton verrou d’édition a expiré</b><span>La connexion a peut-être été coupée. Tes modifications sont gardées dans cet onglet, mais quelqu’un d’autre peut prendre le montage entre-temps.</span></div>
      <div className="collab-banner-actions"><button onClick={() => void retryLock()}>Reprendre la modification</button></div>
    </div>}
    {conflict && <div className="video-conflict" role="alertdialog" aria-label="Conflit de sauvegarde">
      <div><b>{conflict.kind === "locked" ? "Montage en cours de modification" : "Le montage a changé depuis son ouverture"}</b><span>{conflict.kind === "locked"
        ? `« ${conflict.holderName} » est en train de modifier ce montage. Ton enregistrement a été refusé pour ne pas écraser ses changements.`
        : "Ce montage a été modifié par quelqu’un d’autre depuis son ouverture. Ton enregistrement a été refusé pour ne pas écraser ses changements."}</span></div>
      <div className="video-conflict-actions">
        <button onClick={() => void reloadFromServer()}>Recharger la dernière version</button>
        <button disabled={copyBusy} onClick={() => void saveCopy()}>Enregistrer une copie dans Mes dossiers</button>
        <button onClick={() => setConflict(null)}>Fermer</button>
      </div>
    </div>}
    <input ref={packageInputRef} type="file" accept=".oreelpack,application/octet-stream" hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void importPackageFile(file); }} />
    {(message || progress !== null) && <div className="video-status" role={state === "error" ? "alert" : "status"}>
      <span>{message || "Transfert en cours…"}</span>
      {progress !== null && <><b>{progress}%</b><div className="video-status-track"><i style={{ width: `${progress}%` }} /></div></>}
    </div>}
    {missing.length > 0 && <div className="video-missing" role="alert">
      <b>Média manquant — réimporte-le</b>
      <span>{missing.slice(0, 3).map(mediaDisplayName).join(" · ")}{missing.length > 3 ? ` · +${missing.length - 3} autre(s)` : ""}</span>
      <small>Le projet ne peut pas s'enregistrer tant qu'un média est introuvable. Réimporte-le dans OpenReel ou retire-le du montage.</small>
      <button onClick={() => void checkMedia()}>Vérifier à nouveau</button>
    </div>}
    {!frameReady && !frameError && <div className="video-embed-loading"><LoaderCircle className="spin" size={22} />Ouverture de l’éditeur vidéo…</div>}
    {frameError && <div className="video-embed-error" role="alert"><Film size={24} /><b>OpenReel ne s’est pas chargé</b><span>{frameError}</span></div>}
    {loaded && <iframe ref={iframeRef} title={`OpenReel — ${title}`} src={toolUrl} hidden={!frameReady || !!frameError} allow="autoplay; camera; microphone; display-capture; fullscreen; clipboard-read; clipboard-write" referrerPolicy="no-referrer" />}
    {(!open.canWrite || lockedBy) && frameReady && <div className="video-readonly-cover"><LockKeyhole size={21} /><b>{lockedBy ? `« ${lockedBy.name} » est en train de modifier ce montage` : "Lecture seule"}</b><span>{lockedBy ? "Tu peux le consulter. Réessaie de modifier quand le montage est libre." : "Ce projet est consultable sans droit de modification."}</span></div>}
    {cloudOpen && <div className="video-cloud-backdrop" onClick={() => setCloudOpen(false)}>
      <section className="video-cloud-picker" role="dialog" aria-modal="true" aria-label="Ajouter un média depuis Scribe" onClick={(event) => event.stopPropagation()}>
        <div className="video-cloud-heading"><span className="video-project-icon"><Film size={19} /></span><div><b>Ajouter depuis Scribe</b><small>Le média reste dans son dossier : seul un lien est ajouté au montage.</small></div><button onClick={() => setCloudOpen(false)}>Fermer</button></div>
        <div className="video-cloud-scopes"><button className={cloudScope === "me" ? "selected" : ""} onClick={() => void loadCloudFolder("me", "")}>Mes dossiers</button><button className={cloudScope === "shared" ? "selected" : ""} onClick={() => void loadCloudFolder("shared", "")}>Tronc commun</button></div>
        <div className="video-cloud-breadcrumbs"><button disabled={!cloudDir || cloudLoading} onClick={() => void loadCloudFolder(cloudScope, cloudDir.split("/").slice(0, -1).join("/"))}><ArrowUp size={14} /> Dossier parent</button><span>{cloudScope === "me" ? "Mes dossiers" : "Tronc commun"}{cloudDir && ` / ${cloudDir}`}</span></div>
        {cloudError && <p className="video-cloud-error" role="alert">{cloudError}</p>}
        <div className="video-cloud-list" aria-live="polite">
          {cloudLoading && <div className="video-cloud-empty"><LoaderCircle className="spin" size={18} /> Chargement du dossier…</div>}
          {!cloudLoading && !cloudEntries.length && !cloudError && <div className="video-cloud-empty">Ce dossier ne contient aucun fichier.</div>}
          {!cloudLoading && [...cloudEntries].filter((entry) => entry.type !== "dir" || !entry.name.startsWith(".")).sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name, "fr") : a.type === "dir" ? -1 : 1).map((entry) => {
            const kind = cloudMediaType(entry.name);
            const Icon = entry.type === "dir" ? Folder : kind === "video" ? FileVideo : kind === "audio" ? FileAudio : FileImage;
            return <button key={`${entry.type}:${entry.name}`} className="video-cloud-entry" disabled={cloudLoading || (entry.type === "file" && !kind)} onClick={() => entry.type === "dir" ? void loadCloudFolder(cloudScope, cloudDir ? `${cloudDir}/${entry.name}` : entry.name) : void addCloudMedia(entry)}>
              <span><Icon size={17} /></span><b>{entry.name}</b><small>{entry.type === "dir" ? "Dossier" : kind ? `${kind === "video" ? "Vidéo" : kind === "audio" ? "Audio" : "Image"} · ${fmtSize(entry.size || 0)}` : "Format non pris en charge"}</small>
            </button>;
          })}
        </div>
      </section>
    </div>}
    {versions && <aside className="video-history-panel" aria-label="Historique des versions">
      <div className="video-history-heading"><div><b>Versions du projet</b><small>Conservées pendant 3 semaines</small></div><button onClick={() => { setVersions(null); setPreview(null); }}>Fermer</button></div>
      <div className="video-history-content">
        <div className="video-version-list">
          {!versions.length && <p className="muted">Aucune version enregistrée pour le moment.</p>}
          {versions.map((version) => <button key={version.at} className={selectedVersion === version.at ? "selected" : ""} onClick={() => void selectVersion(version.at)}>
            <b>{new Date(version.at).toLocaleString("fr-FR")}</b><span>{version.by} · {fmtSize(version.size)}</span>
          </button>)}
        </div>
        <div className="video-version-preview">
          {!preview ? <p>Sélectionne une version pour voir son contenu avant restauration.</p> : <>
            <b>Aperçu de la version</b>
            <div className="video-preview-stats"><span><strong>{previewSummary.clips}</strong> éléments sur la timeline</span><span><strong>{previewSummary.media}</strong> médias liés</span><span><strong>{fmtSize(previewSummary.size)}</strong> de médias</span></div>
            <div className="video-preview-lists"><div><b>Éléments du montage</b><span>{previewSummary.clipNames.length ? previewSummary.clipNames.join(" · ") : "Aucun clip"}</span></div><div><b>Médias liés</b><span>{previewSummary.mediaNames.length ? previewSummary.mediaNames.join(" · ") : "Aucun média"}</span></div></div>
            <b>Projet actuel</b>
            <div className="video-preview-stats"><span><strong>{currentSummary.clips}</strong> éléments sur la timeline</span><span><strong>{currentSummary.media}</strong> médias liés</span><span><strong>{fmtSize(currentSummary.size)}</strong> de médias</span></div>
            <div className="video-preview-lists"><div><b>Éléments du montage</b><span>{currentSummary.clipNames.length ? currentSummary.clipNames.join(" · ") : "Aucun clip"}</span></div><div><b>Médias liés</b><span>{currentSummary.mediaNames.length ? currentSummary.mediaNames.join(" · ") : "Aucun média"}</span></div></div>
            <p>La restauration remplace la timeline par la version choisie. Les médias importés restent dans le dossier du projet.</p>
            {open.canWrite && <button className="primary" onClick={() => void restoreVersion()}>Restaurer cette version</button>}
          </>}
        </div>
      </div>
    </aside>}
    {confirmDialog}
  </section>;
}
