import { lazy, Suspense, useEffect, useState } from "react";
import { X } from "lucide-react";
import { A } from "./api";
import type { Open } from "./App";
import { download, ext, fmtDate, fmtSize } from "./util";

const VideoJsPlayerView = lazy(() => import("./VideoJsPlayer"));
const PdfJsViewer = lazy(() => import("./PdfJsViewer"));

// Lecteurs intégrés au navigateur/WebView ; VLC et FFmpeg : voir README (lecture des formats exotiques).
export default function Viewer({ open, onClose }: { open: Open; onClose: () => void }) {
  const e = ext(open.name), locKey = JSON.stringify(open.loc);
  const [url, setUrl] = useState("");
  const [mediaError, setMediaError] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [receipt, setReceipt] = useState<{ name: string; size: number; at: number } | null>(null);
  const [downloadError, setDownloadError] = useState("");
  const downloadFile = async () => {
    if (!url || downloadProgress !== null) return;
    setDownloadError(""); setReceipt(null); setDownloadProgress(0);
    try {
      // Téléchargement par morceaux avec reprise (Range) : une coupure ne
      // fait plus repartir le fichier de zéro.
      const blob = await A.downloadResumable(url, (percent) => setDownloadProgress(percent));
      download(open.name, blob, "application/octet-stream");
      // Accusé de réception : le fichier a été entièrement reçu puis remis au navigateur.
      setReceipt({ name: open.name, size: blob.size, at: Date.now() });
    } catch (err) {
      if ((err as Error).name !== "AbortError") setDownloadError((err as Error).message);
    } finally {
      setDownloadProgress(null);
    }
  };
  useEffect(() => {
    let live = true;
    setUrl(""); setMediaError(""); setReceipt(null); setDownloadError("");
    A.fileUrl(open.loc).then((u) => { if (live) setUrl(u); })
      .catch((err) => { if (live) setMediaError((err as Error).message); });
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
  return (
    <div className="viewer">
      <div className="bar"><button onClick={onClose}>← Retour</button><b>{open.name}</b><span className="grow" />
        {downloadError && <span className="err">{downloadError}</span>}<button disabled={!url || downloadProgress !== null} onClick={() => void downloadFile()}>{downloadProgress !== null ? `Téléchargement… ${downloadProgress}%` : "Télécharger"}</button></div>
      {receipt && <div className="workspace-alert success" role="status">Téléchargement terminé ✓ — {receipt.name} · {fmtSize(receipt.size)} · {fmtDate(receipt.at)}<button aria-label="Fermer l’accusé de réception" onClick={() => setReceipt(null)}><X size={15} /></button></div>}
      {downloadError && <div className="workspace-alert error" role="alert">{downloadError}<button aria-label="Fermer l’erreur" onClick={() => setDownloadError("")}><X size={15} /></button></div>}

      <div className="stage">{body}</div>
    </div>
  );
}
