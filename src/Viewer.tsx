import { lazy, Suspense, useEffect, useState } from "react";
import { A } from "./api";
import type { Open } from "./App";
import { download, ext } from "./util";

const VideoJsPlayerView = lazy(() => import("./VideoJsPlayer"));
const PdfJsViewer = lazy(() => import("./PdfJsViewer"));

// Lecteurs intégrés au navigateur/WebView ; VLC et FFmpeg : voir README (lecture des formats exotiques).
export default function Viewer({ open, onClose }: { open: Open; onClose: () => void }) {
  const e = ext(open.name), locKey = JSON.stringify(open.loc);
  const [url, setUrl] = useState("");
  const [mediaError, setMediaError] = useState("");
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setUrl(""); setMediaError("");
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
        <button disabled={!url} onClick={async () => { const r = await fetch(url); download(open.name, await r.blob(), "application/octet-stream"); }}>Télécharger</button></div>
      <div className="stage">{body}</div>
    </div>
  );
}
