import { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = pdfWorker;

export default function PdfJsViewer({ url, name }: { url: string; name: string }) {
  const canvas = useRef<HTMLCanvasElement>(null), stage = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1), [zoom, setZoom] = useState(1), [error, setError] = useState("");
  useEffect(() => {
    let active = true; setPdf(null); setError(""); setPage(1);
    const loading = getDocument({ url });
    loading.promise.then((document) => { if (active) setPdf(document); }).catch((e) => { if (active) setError(`PDF.js ne peut pas ouvrir ce fichier : ${(e as Error).message}`); });
    return () => { active = false; void loading.destroy(); };
  }, [url]);
  useEffect(() => {
    let active = true, cancelRender: (() => void) | undefined;
    if (!pdf || !canvas.current || !stage.current) return;
    (async () => {
      try {
        const pageData = await pdf.getPage(page); if (!active || !canvas.current || !stage.current) return;
        const base = pageData.getViewport({ scale: 1 });
        const widthFit = Math.max(0.35, (stage.current.clientWidth || 900) / base.width);
        const viewport = pageData.getViewport({ scale: Math.min(widthFit, 1.65) * zoom });
        const ratio = Math.min(window.devicePixelRatio || 1, 2), target = canvas.current;
        target.width = Math.ceil(viewport.width * ratio); target.height = Math.ceil(viewport.height * ratio);
        target.style.width = `${viewport.width}px`; target.style.height = `${viewport.height}px`;
        const renderTask = pageData.render({ canvas: target, canvasContext: target.getContext("2d")!, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined });
        cancelRender = () => renderTask.cancel(); await renderTask.promise;
      } catch (e) { if (active && (e as Error).name !== "RenderingCancelledException") setError((e as Error).message); }
    })();
    return () => { active = false; cancelRender?.(); };
  }, [pdf, page, zoom]);
  return <div className="pdfjs-viewer">
    <div className="pdfjs-toolbar"><b>{pdf ? `${page} / ${pdf.numPages}` : "Chargement du PDF…"}</b><span className="grow" /><button disabled={!pdf || page <= 1} onClick={() => setPage((n) => Math.max(1, n - 1))}>Page précédente</button><button disabled={!pdf || page >= pdf.numPages} onClick={() => setPage((n) => Math.min(pdf!.numPages, n + 1))}>Page suivante</button><button onClick={() => setZoom((z) => Math.max(.5, z - .1))}>−</button><span>{Math.round(zoom * 100)}%</span><button onClick={() => setZoom((z) => Math.min(1.6, z + .1))}>+</button></div>
    <div ref={stage} className="pdfjs-stage" aria-label={`Aperçu de ${name}`}>{error ? <p className="err">{error}</p> : <canvas ref={canvas} />}</div>
  </div>;
}
