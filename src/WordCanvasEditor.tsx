import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Download, History, LoaderCircle, MoreHorizontal, Send, X } from "lucide-react";
import { WordCanvas, type EditorHandle } from "@forevka/wordcanvas";
import { diffWords } from "diff";
import { A, type Me, type Version } from "./api";
import type { Open } from "./App";
import { docTitle, download, esc, fmtDate, fmtSize } from "./util";

type State = "loading" | "saved" | "dirty" | "saving" | "error";
type Correction = { base: string; html: string; at: number; status: string } | null;

const comicNeueFontUrl = (file: string) => {
  const base = new URL(import.meta.env.BASE_URL, document.baseURI);
  return new URL(`fonts/comic-neue/${file}`, base).toString();
};

const wordCanvasFonts = () => ({
  fonts: [{
    family: "Comic Neue",
    label: "Comic Neue · style Comic Sans",
    faces: {
      regular: comicNeueFontUrl("ComicNeue-Regular.ttf"),
      bold: comicNeueFontUrl("ComicNeue-Bold.ttf"),
      italic: comicNeueFontUrl("ComicNeue-Italic.ttf"),
      boldItalic: comicNeueFontUrl("ComicNeue-BoldItalic.ttf"),
    },
    sizing: { ascent: 0.9, descent: 0.25 },
  }],
});

function documentWords(serialized: string) {
  try {
    const values: string[] = [];
    const visit = (value: unknown) => {
      if (Array.isArray(value)) { value.forEach(visit); return; }
      if (!value || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        if (key === "text" && typeof child === "string") values.push(child);
        else visit(child);
      }
    };
    visit(JSON.parse(serialized));
    return values.join("\n");
  } catch { return serialized; }
}

export default function WordCanvasEditor({ me, open, onClose }: { me: Me; open: Open; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const runtime = useRef<{ editor: WordCanvas; handle: EditorHandle } | null>(null);
  const baseline = useRef("");
  const timer = useRef<number>();
  const busy = useRef(false);
  const editable = open.canWrite || (me.role === "admin" && !!open.loc.share);
  const corrector = me.role === "admin" && !!open.loc.share;
  const [state, setState] = useState<State>("loading");
  const [message, setMessage] = useState("");
  const [loadProgress, setLoadProgress] = useState(0);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [correction, setCorrection] = useState<Correction>(null);
  const [showDiff, setShowDiff] = useState(false);
  const title = docTitle(open.name);
  const locKey = JSON.stringify(open.loc);
  const correctionId = useRef<string | undefined>(open.loc.share);

  const save = useCallback(async (forceSnapshot = false) => {
    const current = runtime.current;
    if (!current || !editable || busy.current) return;
    const serialized = JSON.stringify(current.handle.getDocument());
    if (!forceSnapshot && serialized === baseline.current) { setState("saved"); return; }
    busy.current = true; setState("saving");
    try {
      if (corrector) {
        if (!correctionId.current) throw new Error("Partage de correction introuvable");
        await A.saveCorrection(correctionId.current, serialized);
      } else await A.write(open.loc, serialized, forceSnapshot);
      baseline.current = serialized; setState("saved"); setMessage("");
      if (correctionId.current) setCorrection(await A.correction(correctionId.current).catch(() => null));
    } catch (e) { setState("error"); setMessage((e as Error).message); }
    finally { busy.current = false; }
  }, [corrector, editable, open.loc]);

  useEffect(() => {
    let active = true;
    let mounted: WordCanvas | null = null;
    setState("loading"); setMessage(""); setLoadProgress(0);
    (async () => {
      try {
        let serialized = await A.read(open.loc);
        if (!correctionId.current && me.role === "user" && open.loc.path) {
          correctionId.current = (await A.shares()).outgoing.find((share) => share.path === open.loc.path)?.id;
        }
        const c = correctionId.current ? await A.correction(correctionId.current).catch(() => null) : null;
        if (!active || !host.current) return;
        setCorrection(c);
        if (corrector && c?.status === "pending") serialized = c.html;
        let data: unknown;
        try { data = JSON.parse(serialized); } catch { throw new Error("Ce document Word est illisible. Les anciens fichiers .doc.html restent disponibles avec l’ancien éditeur."); }
        mounted = new WordCanvas({
          container: host.current,
          readonly: !editable,
          fonts: wordCanvasFonts(),
          overrideDefaultStyles: { fontFamily: "Comic Neue", fontSizePx: 16 },
          onLoadProgress: (progress) => { if (active) setLoadProgress(Math.round(progress.percent * 100)); },
          view: { toolbar: true, outline: true, statusBar: true, exportPdf: true, exportDocx: true },
        });
        const handle = await mounted.whenReady();
        await handle.setDocument(data as Parameters<EditorHandle["setDocument"]>[0]);
        if (!active) { mounted.destroy(); return; }
        runtime.current = { editor: mounted, handle };
        baseline.current = JSON.stringify(handle.getDocument());
        setState("saved"); setLoadProgress(100);
        if (editable) {
          const markDirty = () => {
            setState("dirty"); window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => { void save(); }, 1200);
          };
          for (const event of ["input", "keydown", "keyup", "paste", "cut", "pointerup", "blur"]) host.current?.addEventListener(event, markDirty, true);
          (mounted as WordCanvas & { __scribeCleanup?: () => void }).__scribeCleanup = () => {
            for (const event of ["input", "keydown", "keyup", "paste", "cut", "pointerup", "blur"]) host.current?.removeEventListener(event, markDirty, true);
          };
        }
      } catch (e) { if (active) { setState("error"); setMessage((e as Error).message); } }
    })();
    return () => {
      active = false; window.clearTimeout(timer.current);
      (mounted as (WordCanvas & { __scribeCleanup?: () => void }) | null)?.__scribeCleanup?.();
      mounted?.destroy(); runtime.current = null;
      host.current?.replaceChildren();
    };
  }, [locKey, editable, corrector, me.role, save]);

  const exportAs = async (format: "docx" | "pdf") => {
    try {
      const current = runtime.current?.editor;
      if (!current) return;
      const blob = format === "docx" ? await current.exportDocx() : await current.exportPdf();
      download(`${title}.${format}`, blob, format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    } catch (e) { setMessage(`Export impossible : ${(e as Error).message}`); }
  };
  const restore = async () => {
    if (selectedVersion === null || !confirm("Restaurer cette version du document ?")) return;
    try {
      const data = JSON.parse(await A.version(open.loc, selectedVersion));
      await runtime.current?.handle.setDocument(data);
      await save(true); setVersions(null); setSelectedVersion(null); setMessage("Version restaurée et enregistrée");
    } catch (e) { setMessage(`Restauration impossible : ${(e as Error).message}`); }
  };
  const sendForCorrection = async () => {
    try {
      if (!open.loc.path) return;
      const current = (await A.shares()).outgoing.find((share) => share.path === open.loc.path);
      const result = await A.share(open.loc.path, current?.with || [], true, current?.mode || "view");
      correctionId.current = result.id;
      setMessage("Document envoyé à l’enseignant ✓");
    } catch (e) { setMessage((e as Error).message); }
  };
  const correctionDiff = correction ? diffWords(documentWords(correction.base), documentWords(correction.html)).map((part, i) => <span key={i} className={part.added ? "diff-added" : part.removed ? "diff-removed" : ""}>{esc(part.value)}</span>) : null;

  return <section className="canvas-word-editor">
    <div className="canvas-word-topbar">
      <button onClick={async () => { if (state === "dirty" || state === "error") await save(); onClose(); }}><ArrowLeft size={17} /> Retour</button>
      <div className="canvas-word-title"><span className="word-file-mark">W</span><div><b>{title}</b><small>{corrector ? "Correction enseignant" : editable ? "Document WordScribe" : "Lecture seule · WordScribe"}</small></div></div>
      <span className={`save-indicator st-${state}`}>{state === "loading" ? "Ouverture du document…" : state === "dirty" ? "Modifications en cours…" : state === "saving" ? "Enregistrement…" : state === "error" ? "Enregistrement impossible" : "Enregistré"}</span>
      {message && <span className={state === "error" ? "err" : "muted"}>{message}</span>}
      <span className="grow" />
      {editable && me.role === "user" && !open.loc.share && <button className="toolbar-accent" onClick={() => void sendForCorrection()}><Send size={15} /> Envoyer en correction</button>}
      <details className="word-more-menu">
        <summary aria-label="Autres actions du document" title="Historique et exports"><MoreHorizontal size={19} /></summary>
        <div className="word-more-popover">
          <button onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); A.versions(open.loc).then(setVersions).catch((e) => setMessage((e as Error).message)); setSelectedVersion(null); }}><History size={15} />Historique des versions</button>
          {editable && <>
            <button onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); void exportAs("docx"); }}><Download size={15} />Exporter Word</button>
            <button onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); void exportAs("pdf"); }}><Download size={15} />Exporter en PDF</button>
          </>}
        </div>
      </details>
    </div>
    {state === "loading" && <div className="word-load-progress"><i style={{ width: `${loadProgress}%` }} /></div>}
    {correction?.status === "pending" && <div className="word-correction-banner">
      <div><b>{corrector ? "Brouillon de correction" : "Ton enseignant a corrigé ce document"}</b><span>{corrector ? "Tes changements seront proposés à l’élève." : `Correction reçue le ${fmtDate(correction.at)}.`}</span></div>
      <div className="word-correction-actions"><button onClick={() => setShowDiff((value) => !value)}>{showDiff ? "Masquer le détail" : "Voir les changements"}</button>{!corrector && me.role === "user" && correctionId.current && <button className="primary" onClick={async () => { try { await A.acceptCorrection(correctionId.current!); const corrected = JSON.parse(correction.html); await runtime.current?.handle.setDocument(corrected); baseline.current = JSON.stringify(runtime.current?.handle.getDocument()); setCorrection({ ...correction, status: "accepted" }); setShowDiff(false); setMessage("Correction acceptée ✓"); } catch (e) { setMessage((e as Error).message); } }}>Accepter la correction</button>}</div>
    </div>}
    {showDiff && correction && <pre className="word-diff-panel">{correctionDiff}</pre>}
    <div className="canvas-word-stage"><div ref={host} className="canvas-word-host" /></div>
    {versions && <div className="editor-overlay" onClick={() => setVersions(null)}><aside className="editor-history-panel" onClick={(event) => event.stopPropagation()}>
      <div className="history-heading"><div><b>Historique des versions</b><small>Conservé pendant 3 semaines</small></div><button onClick={() => setVersions(null)} aria-label="Fermer"><X size={17} /></button></div>
      {!versions.length && <p className="muted">Aucune version enregistrée pour le moment.</p>}
      {versions.map((version) => <button key={version.at} className={`history-item ${selectedVersion === version.at ? "selected" : ""}`} onClick={() => setSelectedVersion(version.at)}><b>{fmtDate(version.at)}</b><span>{version.by} · {version.role === "admin" ? "enseignant" : "membre"}</span><small>{fmtSize(version.size)}</small></button>)}
      {editable && selectedVersion !== null && <button className="primary history-restore" onClick={() => void restore()}>Restaurer cette version</button>}
    </aside></div>}
    {state === "loading" && <div className="word-loading-cover"><LoaderCircle className="spin" size={20} /> Chargement de WordScribe…</div>}
  </section>;
}
