import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { A } from "./api";
import type { Open } from "./App";
import { download, ext, fmtDate, fmtSize } from "./util";
import { createFileSink, downloadStreamed, pickSaveFile, supportsStreamingDownload, type DownloadProgressInfo } from "./file-download";
import { getDownloadStore, pendingDownloadId, type PendingDownload } from "./download-resume";

const VideoJsPlayerView = lazy(() => import("./VideoJsPlayer"));
const PdfJsViewer = lazy(() => import("./PdfJsViewer"));

// Lecteurs intégrés au navigateur/WebView ; VLC et FFmpeg : voir README (lecture des formats exotiques).
export default function Viewer({ open, onClose }: { open: Open; onClose: () => void }) {
  const e = ext(open.name), locKey = JSON.stringify(open.loc);
  const [url, setUrl] = useState("");
  const [mediaError, setMediaError] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgressInfo | null>(null);
  const [receipt, setReceipt] = useState<{ name: string; size: number; at: number } | null>(null);
  const [downloadError, setDownloadError] = useState("");
  const [downloadNotice, setDownloadNotice] = useState("");
  // Téléchargement interrompu précédemment : son fichier partiel est sur le
  // disque, reprenable là où il s'était arrêté (voir download-resume.ts).
  const [pendingDownload, setPendingDownload] = useState<PendingDownload | null>(null);
  const downloadStore = useRef(getDownloadStore());
  const downloadAbort = useRef<AbortController | null>(null);
  const downloadFile = async (resumeFrom?: PendingDownload) => {
    if (downloadProgress !== null) return;
    setDownloadError(""); setDownloadNotice(""); setReceipt(null);
    // Avant, le téléchargement n'avait ni signal d'annulation ni bouton
    // Annuler : un téléchargement calé ne pouvait pas être arrêté.
    const controller = new AbortController(); downloadAbort.current = controller;
    // Le ticket média (15 min) est demandé frais au départ et renouvelé en
    // cours de route : un téléchargement de 110 Go ne doit pas expirer.
    const refreshUrl = () => A.fileUrl(open.loc);
    let started = false;
    // Les accès à la base locale (reprise) ne doivent jamais casser un téléchargement.
    const ignoreStoreError = (promise: Promise<unknown>) => promise.catch(() => undefined);
    try {
      const startUrl = await refreshUrl();
      setDownloadProgress({ bytesDone: resumeFrom?.bytesDone ?? 0, totalBytes: resumeFrom?.size ?? null, percent: null, bytesPerSecond: null });
      if (supportsStreamingDownload()) {
        // Écriture directe sur le disque, morceau par morceau : la mémoire
        // reste bornée, quelle que soit la taille du fichier.
        const handle = resumeFrom?.handle ?? await pickSaveFile(open.name);
        const writable = await handle.createWritable({ keepExistingData: !!resumeFrom });
        const sink = createFileSink(writable);
        const pendingId = pendingDownloadId(open.loc, open.name);
        let latestBytes = resumeFrom?.bytesDone ?? 0;
        let latestTotal: number | null = resumeFrom?.size ?? null;
        let lastSavedBytes = latestBytes;
        let lastSavedAt = Date.now();
        const savePending = async () => {
          const nowMs = Date.now();
          if (latestBytes - lastSavedBytes < 4 * 1024 * 1024 && nowMs - lastSavedAt < 5000) return;
          lastSavedBytes = latestBytes; lastSavedAt = nowMs;
          await ignoreStoreError(downloadStore.current.save({ id: pendingId, loc: open.loc, name: open.name, size: latestTotal, bytesDone: latestBytes, savedAt: nowMs, handle }));
        };
        try {
          await ignoreStoreError(downloadStore.current.save({ id: pendingId, loc: open.loc, name: open.name, size: latestTotal, bytesDone: latestBytes, savedAt: Date.now(), handle }));
          started = true;
          const result = await downloadStreamed(startUrl, sink, {
            refreshUrl,
            startOffset: resumeFrom?.bytesDone ?? 0,
            signal: controller.signal,
            onProgress: (progress) => {
              setDownloadProgress(progress);
              latestBytes = progress.bytesDone;
              latestTotal = progress.totalBytes;
              void savePending();
            },
          });
          await sink.close();
          await ignoreStoreError(downloadStore.current.remove(pendingId));
          setPendingDownload(null);
          // Accusé de réception : le fichier a été entièrement reçu puis remis au navigateur.
          setReceipt({ name: open.name, size: result.bytesDone, at: Date.now() });
        } catch (err) {
          if ((err as Error).name === "AbortError") {
            // Annulation : on abandonne le fichier partiel.
            try { await sink.abort(); } catch { /* flux déjà fermé */ }
            await ignoreStoreError(downloadStore.current.remove(pendingId));
            setPendingDownload(null);
            setDownloadNotice("Téléchargement annulé — le fichier partiel a été abandonné.");
          } else {
            // Échec réseau ou serveur : on garde le fichier partiel et sa
            // reprise, sauf si le fichier n'existe plus côté serveur.
            try { await sink.close(); } catch { /* flux déjà fermé */ }
            const gone = /404|Introuvable/i.test((err as Error).message);
            if (gone) {
              await ignoreStoreError(downloadStore.current.remove(pendingId));
              setPendingDownload(null);
            } else {
              await ignoreStoreError(downloadStore.current.save({ id: pendingId, loc: open.loc, name: open.name, size: latestTotal, bytesDone: latestBytes, savedAt: Date.now(), handle }));
              setPendingDownload({ id: pendingId, loc: open.loc, name: open.name, size: latestTotal, bytesDone: latestBytes, savedAt: Date.now(), handle });
            }
            throw err;
          }
        }
      } else {
        // Repli : le navigateur ne permet pas l'écriture directe sur le
        // disque — le fichier passe par la mémoire (Blob), comme avant.
        // Pour les très gros fichiers, ça peut échouer par manque de mémoire.
        setDownloadNotice("Ce navigateur ne permet pas l'écriture directe sur le disque : le téléchargement passe par la mémoire — pour un très gros fichier, il peut échouer par manque de mémoire.");
        started = true;
        const blob = await A.downloadResumable(startUrl, (percent) => setDownloadProgress((current) => ({ bytesDone: current?.bytesDone ?? 0, totalBytes: current?.totalBytes ?? null, percent, bytesPerSecond: null })), controller.signal, { refreshUrl });
        download(open.name, blob, "application/octet-stream");
        // Accusé de réception : le fichier a été entièrement reçu puis remis au navigateur.
        setReceipt({ name: open.name, size: blob.size, at: Date.now() });
      }
    } catch (err) {
      // Annulation du sélecteur de fichier avant le départ : silence.
      if ((err as Error).name === "AbortError" && !started) return;
      if ((err as Error).name === "AbortError") { setDownloadNotice("Téléchargement annulé."); return; }
      // Reprise impossible : le fichier partiel a été déplacé ou supprimé.
      if (/introuvable|NotFound|n'existe plus/i.test((err as Error).message) && resumeFrom) {
        await ignoreStoreError(downloadStore.current.remove(pendingDownloadId(open.loc, open.name)));
        setPendingDownload(null);
      }
      setDownloadError((err as Error).message);
    } finally {
      downloadAbort.current = null;
      setDownloadProgress(null);
    }
  };
  const cancelDownload = () => { downloadAbort.current?.abort(); };
  const abandonPendingDownload = async () => {
    if (!pendingDownload) return;
    await downloadStore.current.remove(pendingDownload.id);
    // Supprime le fichier partiel quand le navigateur le permet.
    try { await (pendingDownload.handle as unknown as { remove?: () => Promise<void> }).remove?.(); } catch { /* le fichier partiel reste à supprimer à la main */ }
    setPendingDownload(null);
    setDownloadNotice("Téléchargement abandonné — le fichier partiel a été supprimé quand le navigateur le permet, sinon supprime-le à la main.");
  };
  useEffect(() => {
    let live = true;
    setUrl(""); setMediaError(""); setReceipt(null); setDownloadError("");
    A.fileUrl(open.loc).then((u) => { if (live) setUrl(u); })
      .catch((err) => { if (live) setMediaError((err as Error).message); });
    return () => { live = false; };
  }, [locKey]);
  useEffect(() => {
    let live = true;
    setPendingDownload(null);
    downloadStore.current.list().then((entries) => {
      if (!live) return;
      const found = entries.find((entry) => entry.id === pendingDownloadId(open.loc, open.name));
      if (found) setPendingDownload(found);
    }).catch(() => { /* reprise indisponible : on ignore silencieusement */ });
    return () => { live = false; };
  }, [locKey]);
  useEffect(() => { setText(null); if (["txt", "md", "csv", "json", "log"].includes(e)) A.read(open.loc).then(setText).catch(() => setText("(illisible)")); }, [locKey, e]);
  const body = mediaError ? <p className="err">{mediaError}</p> : !url ? <p className="muted">Chargement de l’aperçu…</p>
    : ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"].includes(e) ? <img src={url} className="media" alt={open.name} />
    : ["mp4", "webm", "mov", "m4v", "ogv", "mkv"].includes(e) ? <Suspense fallback={<p className="muted">Chargement du lecteur Video.js…</p>}><VideoJsPlayerView url={url} name={open.name} audio={false} /></Suspense>
    : ["mp3", "wav", "ogg", "m4a", "aac", "flac", "opus"].includes(e) ? <Suspense fallback={<p className="muted">Chargement du lecteur Video.js…</p>}><VideoJsPlayerView url={url} name={open.name} audio /></Suspense>
    : e === "pdf" ? <Suspense fallback={<p className="muted">Chargement du lecteur PDF.js…</p>}><PdfJsViewer url={url} name={open.name} /></Suspense>
    : text !== null ? <pre className="txt">{text}</pre>
    : <p className="muted">Aperçu indisponible pour ce format. Télécharge le fichier pour l'ouvrir dans une application adaptée, comme VLC.</p>;
  const downloadLabel = downloadProgress === null ? "" : [
    downloadProgress.percent !== null ? `${downloadProgress.percent}%` : "…",
    downloadProgress.totalBytes !== null
      ? `${fmtSize(downloadProgress.bytesDone)} / ${fmtSize(downloadProgress.totalBytes)}`
      : fmtSize(downloadProgress.bytesDone),
    downloadProgress.bytesPerSecond ? `${fmtSize(downloadProgress.bytesPerSecond)}/s` : "",
  ].filter(Boolean).join(" · ");
  return (
    <div className="viewer">
      <div className="bar"><button onClick={onClose}>← Retour</button><b>{open.name}</b><span className="grow" />
        {downloadError && <span className="err">{downloadError}</span>}{downloadProgress !== null
          ? <><button disabled>{`Téléchargement… ${downloadLabel}`}</button><button onClick={cancelDownload}>Annuler</button></>
          : <button onClick={() => void downloadFile()}>Télécharger</button>}</div>
      {pendingDownload && downloadProgress === null && <div className="workspace-alert transfer-recovery-banner" role="status"><span><b>Téléchargement interrompu</b><small>{`« ${pendingDownload.name} » — ${fmtSize(pendingDownload.bytesDone)}${pendingDownload.size !== null ? ` / ${fmtSize(pendingDownload.size)}` : ""} déjà téléchargés. Reprends là où il s'était arrêté, sans rien re-télécharger.`}</small></span><button onClick={() => void downloadFile(pendingDownload)}>Reprendre</button><button aria-label="Abandonner ce téléchargement" title="Abandonner ce téléchargement" onClick={() => void abandonPendingDownload()}><X size={15} /></button></div>}
      {receipt && <div className="workspace-alert success" role="status">Téléchargement terminé ✓ — {receipt.name} · {fmtSize(receipt.size)} · {fmtDate(receipt.at)}<button aria-label="Fermer l’accusé de réception" onClick={() => setReceipt(null)}><X size={15} /></button></div>}
      {downloadNotice && <div className="workspace-alert transfer-recovery-banner" role="status"><span><b>Information</b><small>{downloadNotice}</small></span><button aria-label="Fermer" onClick={() => setDownloadNotice("")}><X size={15} /></button></div>}
      {downloadError && <div className="workspace-alert error" role="alert">{downloadError}<button aria-label="Fermer l’erreur" onClick={() => setDownloadError("")}><X size={15} /></button></div>}

      <div className="stage">{body}</div>
    </div>
  );
}
