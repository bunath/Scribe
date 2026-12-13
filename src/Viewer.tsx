import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { A, apiBase } from "./api";
import type { Open } from "./App";
import { download, ext, fmtDate, fmtSize } from "./util";
import { createFileSink, downloadStreamed, isOffline, pickSaveFile, supportsStreamingDownload, type DownloadProgressInfo } from "./file-download";
import { getDownloadStore, pendingDownloadId, type PendingDownload } from "./download-resume";
import { downloadManager } from "./download-manager";
import { verifyDownloadSize } from "./download-verification";

const VideoJsPlayerView = lazy(() => import("./VideoJsPlayer"));
const PdfJsViewer = lazy(() => import("./PdfJsViewer"));

// Lecteurs intégrés au navigateur/WebView ; VLC et FFmpeg : voir README (lecture des formats exotiques).
export default function Viewer({ open, onClose }: { open: Open; onClose: () => void }) {
  const e = ext(open.name), locKey = JSON.stringify(open.loc);
  const [url, setUrl] = useState("");
  const [mediaError, setMediaError] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgressInfo | null>(null);
  const [receipt, setReceipt] = useState<{ name: string; size: number; at: number; verification: string } | null>(null);
  const [downloadError, setDownloadError] = useState("");
  const [downloadNotice, setDownloadNotice] = useState("");
  // Reprise réseau (déc. 2026) : l'interface affichait une progression
  // figée sans dire que le réseau était coupé. On l'indique explicitement.
  const [networkOffline, setNetworkOffline] = useState(() => isOffline());
  // Coupure serveur (déc. 2026) : secondes restantes jusqu'au prochain
  // ping du serveur — null quand le serveur répond. Le compte à rebours
  // vit aussi dans la session (download-manager) pour survivre au
  // remontage du Viewer pendant la coupure.
  const [serverWaitSeconds, setServerWaitSeconds] = useState<number | null>(null);
  // Téléchargement interrompu précédemment : son fichier partiel est sur le
  // disque, reprenable là où il s'était arrêté (voir download-resume.ts).
  const [pendingDownload, setPendingDownload] = useState<PendingDownload | null>(null);
  const downloadStore = useRef(getDownloadStore());
  const downloadAbort = useRef<AbortController | null>(null);
  const downloadFile = async (resumeFrom?: PendingDownload) => {
    if (downloadProgress !== null) return;
    // Bug d'interface après reprise réseau (déc. 2026) : le Viewer démonté
    // par l'écran hors ligne se remontait neuf pendant que l'ancien
    // téléchargement écrivait toujours dans le même fichier — deux
    // écrivains, progression qui se bat. Le gestionnaire (download-manager)
    // survit au démontage : si une session est déjà active pour ce fichier,
    // on s'y réattache au lieu de relancer un second téléchargement.
    const downloadId = pendingDownloadId(open.loc, open.name);
    if (downloadManager.isActive(downloadId)) {
      const existing = downloadManager.get(downloadId);
      if (existing) {
        setDownloadProgress({ bytesDone: existing.bytesDone, totalBytes: existing.totalBytes, percent: existing.percent, bytesPerSecond: existing.bytesPerSecond });
        setServerWaitSeconds(existing.serverWaitSeconds);
        if (existing.error) setDownloadError(existing.error);
      }
      return;
    }
    const session = downloadManager.start(downloadId, open.name);
    setDownloadError(""); setDownloadNotice(""); setReceipt(null); setServerWaitSeconds(null);
    // Avant, le téléchargement n'avait ni signal d'annulation ni bouton
    // Annuler : un téléchargement calé ne pouvait pas être arrêté.
    const controller = new AbortController(); downloadAbort.current = controller;
    session.registerController(controller);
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
            // Coupure serveur (déc. 2026, voir server-ping.ts) : au lieu
            // de retenter le morceau en boucle, le téléchargement attend
            // le retour du serveur en le pinguant (HEAD /health, une fois
            // par minute) et reprend tout seul dès le premier ping réussi.
            healthUrl: `${apiBase()}/health`,
            onServerUnreachable: (secondsLeft) => {
              session.setServerWait(secondsLeft);
              setServerWaitSeconds(secondsLeft);
            },
            onServerBack: () => {
              session.setServerWait(null);
              setServerWaitSeconds(null);
            },
            onProgress: (progress) => {
              setDownloadProgress(progress);
              session.setProgress({ bytesDone: progress.bytesDone, totalBytes: progress.totalBytes, bytesPerSecond: progress.bytesPerSecond });
              latestBytes = progress.bytesDone;
              latestTotal = progress.totalBytes;
              void savePending();
            },
          });
          await sink.close();
          // Vérification finale de taille (déc. 2026) : les morceaux reçus
          // étaient contrôlés, mais pas le fichier écrit sur le disque.
          // On mesure le fichier final et on le compare à la taille
          // attendue : en cas d'écart, PAS d'accusé de réception — le
          // fichier partiel est conservé et la reprise ne redemande que
          // les octets manquants.
          const finalFile = await handle.getFile();
          const verification = verifyDownloadSize(result.totalBytes, finalFile.size);
          if (verification.verified && !verification.ok) {
            await ignoreStoreError(downloadStore.current.save({ id: pendingId, loc: open.loc, name: open.name, size: latestTotal, bytesDone: finalFile.size, savedAt: Date.now(), handle }));
            setPendingDownload({ id: pendingId, loc: open.loc, name: open.name, size: latestTotal, bytesDone: finalFile.size, savedAt: Date.now(), handle });
            session.fail(verification.message);
            throw new Error(verification.message);
          }
          await ignoreStoreError(downloadStore.current.remove(pendingId));
          setPendingDownload(null);
          // Accusé de réception : le fichier a été entièrement reçu puis remis au navigateur.
          session.complete({ size: result.bytesDone, verified: verification.verified, expectedSize: verification.expectedSize, actualSize: verification.actualSize });
          setReceipt({ name: open.name, size: result.bytesDone, at: Date.now(), verification: verification.message });
        } catch (err) {
          if ((err as Error).name === "AbortError") {
            // Annulation : on abandonne le fichier partiel.
            try { await sink.abort(); } catch { /* flux déjà fermé */ }
            await ignoreStoreError(downloadStore.current.remove(pendingId));
            setPendingDownload(null);
            session.cancel();
            setDownloadNotice("Téléchargement annulé — le fichier partiel a été abandonné.");
          } else {
            // Échec réseau ou serveur : on garde le fichier partiel et sa
            // reprise, sauf si le fichier n'existe plus côté serveur.
            try { await sink.close(); } catch { /* flux déjà fermé */ }
            // Le fichier n'existe plus côté serveur : on jette la reprise.
            // Décision sur le statut HTTP, pas sur le texte (le message ne
            // reste qu'en repli pour les erreurs sans statut).
            const gone = (err as { status?: number }).status === 404 || /404|Introuvable/i.test((err as Error).message);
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
        const blob = await A.downloadResumable(startUrl, (percent) => setDownloadProgress((current) => ({ bytesDone: current?.bytesDone ?? 0, totalBytes: current?.totalBytes ?? null, percent, bytesPerSecond: null })), controller.signal, {
          refreshUrl,
          onServerUnreachable: (secondsLeft) => { session.setServerWait(secondsLeft); setServerWaitSeconds(secondsLeft); },
          onServerBack: () => { session.setServerWait(null); setServerWaitSeconds(null); },
        });
        // Vérification finale aussi dans le repli mémoire : la taille du
        // Blob est comparée à la taille attendue (file-info du serveur),
        // quand elle est connue.
        let blobTotal: number | null = null;
        try { blobTotal = (await A.fileInfo(open.loc)).size ?? null; } catch { /* taille inconnue : pas de vérification */ }
        const blobVerification = verifyDownloadSize(blobTotal, blob.size);
        if (blobVerification.verified && !blobVerification.ok) {
          session.fail(blobVerification.message);
          throw new Error(blobVerification.message);
        }
        download(open.name, blob, "application/octet-stream");
        // Accusé de réception : le fichier a été entièrement reçu puis remis au navigateur.
        session.complete({ size: blob.size, verified: blobVerification.verified, expectedSize: blobVerification.expectedSize, actualSize: blobVerification.actualSize });
        setReceipt({ name: open.name, size: blob.size, at: Date.now(), verification: blobVerification.message });
      }
    } catch (err) {
      // Annulation du sélecteur de fichier avant le départ : silence.
      if ((err as Error).name === "AbortError" && !started) return;
      if ((err as Error).name === "AbortError") { setDownloadNotice("Téléchargement annulé."); return; }
      // Reprise impossible : le fichier partiel a été déplacé ou supprimé.
      // Décision sur le statut HTTP d'abord, texte en repli seulement.
      if (((err as { status?: number }).status === 404 || /introuvable|NotFound|n'existe plus/i.test((err as Error).message)) && resumeFrom) {
        await ignoreStoreError(downloadStore.current.remove(pendingDownloadId(open.loc, open.name)));
        setPendingDownload(null);
      }
      // L'erreur est conservée dans la session : un remontage du Viewer
      // (après reprise réseau) la retrouve au lieu d'un état vide.
      downloadManager.get(downloadId)?.status === "downloading" && session.fail((err as Error).message);
      setDownloadError((err as Error).message);
    } finally {
      downloadAbort.current = null;
      setDownloadProgress(null);
    }
  };
  const cancelDownload = () => {
    downloadManager.cancel(pendingDownloadId(open.loc, open.name));
    downloadAbort.current?.abort();
  };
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
    const loadUrl = () => A.fileUrl(open.loc).then((u) => { if (live) { setUrl(u); setMediaError(""); } })
      .catch((err) => { if (live) setMediaError((err as Error).message); });
    void loadUrl();
    // Après une reprise réseau, le ticket d'aperçu (15 min) peut être
    // périmé : on redemande une URL fraîche au retour du réseau, sinon
    // l'aperçu restait en erreur alors que le téléchargement, lui, avait
    // un ticket renouvelé.
    const onOnline = () => { setNetworkOffline(false); void loadUrl(); };
    const onOffline = () => setNetworkOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => { live = false; window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); };
  }, [locKey]);
  // Réattachement à une session en cours (déc. 2026) : si le Viewer a été
  // démonté pendant une coupure réseau puis remonté, on retrouve la
  // progression, l'erreur ou l'accusé de la session — pas un état vide.
  useEffect(() => {
    const id = pendingDownloadId(open.loc, open.name);
    const unsubscribe = downloadManager.subscribe(id, (state) => {
      if (state.status === "downloading") {
        setDownloadProgress({ bytesDone: state.bytesDone, totalBytes: state.totalBytes, percent: state.percent, bytesPerSecond: state.bytesPerSecond });
        setServerWaitSeconds(state.serverWaitSeconds);
      } else if (state.status === "complete" && state.receipt) {
        setDownloadProgress(null);
        setReceipt({ name: state.receipt.name, size: state.receipt.size, at: state.receipt.at, verification: state.receipt.verified ? `Taille vérifiée : ${state.receipt.actualSize} octets, exactement la taille attendue.` : "Taille attendue inconnue : vérification impossible." });
      } else if (state.status === "error") {
        setDownloadProgress(null);
        if (state.error) setDownloadError(state.error);
      } else {
        setDownloadProgress(null);
      }
    });
    return unsubscribe;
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
          ? <><button disabled>{serverWaitSeconds !== null ? `Serveur injoignable — nouvelle tentative dans ${serverWaitSeconds} s` : networkOffline ? "Connexion perdue — reprise automatique…" : `Téléchargement… ${downloadLabel}`}</button><button onClick={cancelDownload}>Annuler</button></>
          : <button onClick={() => void downloadFile()}>Télécharger</button>}</div>
      {networkOffline && <div className="workspace-alert transfer-recovery-banner" role="status"><span><b>Connexion perdue</b><small>Le réseau est coupé — le téléchargement attend son retour et reprendra automatiquement là où il s'était arrêté, sans rien re-télécharger. Ne ferme pas l'onglet si tu peux l'éviter.</small></span></div>}
      {serverWaitSeconds !== null && <div className="workspace-alert transfer-recovery-banner" role="status"><span><b>Serveur injoignable</b><small>{`Le serveur Scribe ne répond plus — le téléchargement attend son retour et reprendra automatiquement là où il s'était arrêté, sans rien re-télécharger. Nouvelle tentative dans ${serverWaitSeconds} s.`}</small></span></div>}
      {pendingDownload && downloadProgress === null && <div className="workspace-alert transfer-recovery-banner" role="status"><span><b>Téléchargement interrompu</b><small>{`« ${pendingDownload.name} » — ${fmtSize(pendingDownload.bytesDone)}${pendingDownload.size !== null ? ` / ${fmtSize(pendingDownload.size)}` : ""} déjà téléchargés. Reprends là où il s'était arrêté, sans rien re-télécharger.`}</small></span><button onClick={() => void downloadFile(pendingDownload)}>Reprendre</button><button aria-label="Abandonner ce téléchargement" title="Abandonner ce téléchargement" onClick={() => void abandonPendingDownload()}><X size={15} /></button></div>}
      {receipt && <div className="workspace-alert success" role="status">Téléchargement terminé ✓ — {receipt.name} · {fmtSize(receipt.size)} · {fmtDate(receipt.at)}<small>{receipt.verification}</small><button aria-label="Fermer l’accusé de réception" onClick={() => setReceipt(null)}><X size={15} /></button></div>}
      {downloadNotice && <div className="workspace-alert transfer-recovery-banner" role="status"><span><b>Information</b><small>{downloadNotice}</small></span><button aria-label="Fermer" onClick={() => setDownloadNotice("")}><X size={15} /></button></div>}
      {downloadError && <div className="workspace-alert error" role="alert">{downloadError}<button aria-label="Fermer l’erreur" onClick={() => setDownloadError("")}><X size={15} /></button></div>}

      <div className="stage">{body}</div>
    </div>
  );
}
