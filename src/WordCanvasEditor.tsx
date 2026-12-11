import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Download, History, LoaderCircle, MoreHorizontal, Send, X } from "lucide-react";
import { WordCanvas, type EditorHandle } from "@forevka/wordcanvas";
import { diffWords } from "diff";
import { A, type Me, type Version } from "./api";
import type { Open } from "./App";
import { docTitle, download, esc, fmtDate, fmtSize, isWordDocx } from "./util";
import { docxToWordDocument } from "./word-document";

type State = "loading" | "saved" | "dirty" | "saving" | "error";
type Correction = { base: string; html: string; at: number; status: string } | null;

const comicNeueFontUrl = (file: string) => {
  const base = new URL(import.meta.env.BASE_URL, document.baseURI);
  return new URL(`fonts/comic-neue/${file}`, base).toString();
};

const wordCanvasFonts = () => {
  const faces = {
    regular: comicNeueFontUrl("ComicNeue-Regular.ttf"),
    bold: comicNeueFontUrl("ComicNeue-Bold.ttf"),
    italic: comicNeueFontUrl("ComicNeue-Italic.ttf"),
    boldItalic: comicNeueFontUrl("ComicNeue-BoldItalic.ttf"),
  };
  return { fonts: [
    { family: "Comic Sans MS", label: "Comic Sans", faces, sizing: { ascent: 0.9, descent: 0.25 } },
    // Keep documents made before the default-font change rendering correctly.
    { family: "Comic Neue", label: "Comic Neue · ancien document", faces, sizing: { ascent: 0.9, descent: 0.25 } },
  ] };
};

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

function WordPreview({ serialized, label }: { serialized: string; label: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const hasText = documentWords(serialized).trim().length > 0;
  useEffect(() => {
    let active = true;
    let editor: WordCanvas | null = null;
    setStatus("loading");
    try {
      const data = JSON.parse(serialized);
      if (!host.current) return;
      editor = new WordCanvas({
        container: host.current,
        readonly: true,
        fonts: wordCanvasFonts(),
        overrideDefaultStyles: { fontFamily: "Comic Sans MS", fontSizePx: 16 },
        view: { toolbar: false, outline: false, statusBar: false, ruler: false, verticalRuler: false, zoom: 0.62 },
      });
      const instance = editor;
      void instance.whenReady().then((handle) => handle.setDocument(data as Parameters<EditorHandle["setDocument"]>[0]))
        .then(() => { if (active) setStatus("ready"); })
        .catch(() => { if (active) setStatus("error"); });
    } catch { setStatus("error"); }
    return () => {
      active = false;
      editor?.destroy();
      host.current?.replaceChildren();
    };
  }, [serialized]);
  return <section className="history-preview-pane">
    <header><span className="history-preview-marker" />{label}</header>
    <div className="history-preview-canvas"><div ref={host} />{status !== "ready" && <span>{status === "error" ? "Aperçu impossible" : "Préparation de l’aperçu…"}</span>}</div>
    {status === "error" && hasText && <pre className="history-preview-text-fallback">{documentWords(serialized)}</pre>}
    {status === "ready" && !hasText && <p className="history-preview-empty">Aucun texte dans cette version. Vérifie le résumé des changements ci-dessus.</p>}
  </section>;
}

export default function WordCanvasEditor({ me, open, onClose }: { me: Me; open: Open; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const runtime = useRef<{ editor: WordCanvas; handle: EditorHandle } | null>(null);
  const baseline = useRef("");
  const correctionBase = useRef("");
  const timer = useRef<number>();
  const busy = useRef(false);
  const editable = open.canWrite || (me.role === "admin" && !!open.loc.share);
  const corrector = me.role === "admin" && !!open.loc.share;
  const [state, setState] = useState<State>("loading");
  const [message, setMessage] = useState("");
  const [loadProgress, setLoadProgress] = useState(0);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [historyCurrent, setHistoryCurrent] = useState("");
  const [historyValue, setHistoryValue] = useState("");
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [correction, setCorrection] = useState<Correction>(null);
  const [sentToTeacher, setSentToTeacher] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  const title = docTitle(open.name);
  const locKey = JSON.stringify(open.loc);
  const correctionId = useRef<string | undefined>(open.loc.share);

  const save = useCallback(async (forceSnapshot = false) => {
    if (!editable) return false;
    // Plusieurs actions peuvent demander une sauvegarde simultanément (autosave,
    // envoi à l’enseignant, ouverture de l’historique). Attendre l’écriture en
    // cours évite de partager ou restaurer un état périmé.
    const deadline = Date.now() + 15_000;
    while (busy.current && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 25));
    }
    if (busy.current) {
      setState("error"); setMessage("L’enregistrement prend trop de temps. Réessaie avant de continuer.");
      return false;
    }
    const current = runtime.current;
    if (!current) return false;
    const serialized = JSON.stringify(current.handle.getDocument());
    if (!forceSnapshot && serialized === baseline.current) { setState("saved"); return true; }
    busy.current = true; setState("saving");
    try {
      if (corrector) {
        if (!correctionId.current) throw new Error("Partage de correction introuvable");
        await A.saveCorrection(correctionId.current, serialized, correctionBase.current || serialized);
      } else if (isWordDocx(open.name)) {
        await A.write(open.loc, await current.editor.exportDocx(), forceSnapshot);
      } else await A.write(open.loc, serialized, forceSnapshot);
      baseline.current = serialized; setState("saved"); setMessage("");
      if (correctionId.current) setCorrection(await A.correction(correctionId.current).catch(() => null));
      return true;
    } catch (e) { setState("error"); setMessage((e as Error).message); return false; }
    finally { busy.current = false; }
  }, [corrector, editable, open.loc, open.name]);

  useEffect(() => {
    let active = true;
    let mounted: WordCanvas | null = null;
    setState("loading"); setMessage(""); setLoadProgress(0);
    (async () => {
      try {
        let serialized = isWordDocx(open.name) ? "" : await A.read(open.loc);
        if (me.role === "user" && open.loc.path && !open.loc.share) {
          const currentShare = (await A.shares()).outgoing.find((share) => share.path === open.loc.path);
          correctionId.current = currentShare?.id;
          setSentToTeacher(!!currentShare?.toTeacher);
        }
        const c = correctionId.current ? await A.correction(correctionId.current).catch(() => null) : null;
        if (!active || !host.current) return;
        setCorrection(c);
        const correctionPending = corrector && c?.status === "pending";
        if (correctionPending) serialized = c.html;
        mounted = new WordCanvas({
          container: host.current,
          readonly: !editable,
          fonts: wordCanvasFonts(),
          overrideDefaultStyles: { fontFamily: "Comic Sans MS", fontSizePx: 16 },
          onLoadProgress: (progress) => { if (active) setLoadProgress(Math.round(progress.percent * 100)); },
          view: { toolbar: true, outline: true, statusBar: true, exportPdf: true, exportDocx: true },
        });
        const handle = await mounted.whenReady();
        if (isWordDocx(open.name) && !correctionPending) {
          await mounted.openDocx(await A.readBytes(open.loc));
        } else {
          let data: unknown;
          try { data = JSON.parse(serialized); }
          catch { throw new Error("Ce document Word est illisible. Réimporte-le dans WordScribe pour le convertir au format DOCX."); }
          await handle.setDocument(data as Parameters<EditorHandle["setDocument"]>[0]);
        }
        if (!active) { mounted.destroy(); return; }
        runtime.current = { editor: mounted, handle };
        const initialDocument = JSON.stringify(handle.getDocument());
        correctionBase.current = c?.base || initialDocument;
        baseline.current = initialDocument;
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
  }, [locKey, editable, corrector, me.role, open.name, save]);

  const exportAs = async (format: "docx" | "pdf") => {
    try {
      const current = runtime.current?.editor;
      if (!current) return;
      const blob = format === "docx" ? await current.exportDocx() : await current.exportPdf();
      download(`${title}.${format}`, blob, format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    } catch (e) { setMessage(`Export impossible : ${(e as Error).message}`); }
  };
  const previewVersion = async (at: number) => {
    setSelectedVersion(at); setHistoryLoading(true); setHistoryValue(""); setHistoryError("");
    try {
      setHistoryValue(isWordDocx(open.name)
        ? await docxToWordDocument(await A.versionBytes(open.loc, at))
        : await A.version(open.loc, at));
    }
    catch (e) { const message = (e as Error).message; setHistoryError(message); setMessage(`Aperçu impossible : ${message}`); }
    finally { setHistoryLoading(false); }
  };
  const openHistory = async () => {
    setVersions([]); setSelectedVersion(null); setHistoryValue("");
    setHistoryLoading(true);
    try {
      if (editable && !corrector && !await save(true)) return;
      setHistoryCurrent(runtime.current ? JSON.stringify(runtime.current.handle.getDocument()) : "{}");
      const items = await A.versions(open.loc);
      setVersions(items);
      if (items.length) await previewVersion(items[0].at);
    } catch (e) { setMessage(`Historique impossible : ${(e as Error).message}`); }
    finally { setHistoryLoading(false); }
  };
  const restore = async () => {
    if (selectedVersion === null || !confirm("Restaurer cette version du document ?")) return;
    try {
      // Checkpoint the current editor state first so restoring never discards unsaved work.
      if (!await save(true)) return;
      const serialized = isWordDocx(open.name)
        ? await docxToWordDocument(await A.versionBytes(open.loc, selectedVersion))
        : await A.version(open.loc, selectedVersion);
      const data = JSON.parse(serialized);
      await runtime.current?.handle.setDocument(data);
      if (!await save(true)) return;
      setHistoryCurrent(JSON.stringify(runtime.current?.handle.getDocument() ?? data));
      setVersions(null); setSelectedVersion(null); setHistoryValue(""); setMessage("Version restaurée et enregistrée");
    } catch (e) { setMessage(`Restauration impossible : ${(e as Error).message}`); }
  };
  const sendForCorrection = async () => {
    try {
      if (!open.loc.path) return;
      if (!await save(true)) return;
      correctionBase.current = baseline.current;
      const current = (await A.shares()).outgoing.find((share) => share.path === open.loc.path);
      const result = await A.share(open.loc.path, current?.with || [], true, current?.mode || "view");
      correctionId.current = result.id;
      setSentToTeacher(true);
      setCorrection(await A.correction(result.id).catch(() => null));
      setMessage("Document envoyé à l’enseignant ✓");
    } catch (e) { setMessage((e as Error).message); }
  };
  const correctionDiff = correction ? diffWords(documentWords(correction.base), documentWords(correction.html)).map((part, i) => <span key={i} className={part.added ? "diff-added" : part.removed ? "diff-removed" : ""}>{esc(part.value)}</span>) : null;

  return <section className="canvas-word-editor">
    <div className="canvas-word-topbar">
      <button onClick={async () => { if (editable && state !== "saved" && state !== "loading" && !await save()) return; onClose(); }}><ArrowLeft size={17} /> Retour</button>
      <div className="canvas-word-title"><span className="word-file-mark">W</span><div><b>{title}</b><small>{corrector ? "Correction enseignant · DOCX" : editable ? "Document DOCX · WordScribe" : "Lecture seule · DOCX"}</small></div></div>
      <span className={`save-indicator st-${state}`}>{state === "loading" ? "Ouverture du document…" : state === "dirty" ? "Modifications en cours…" : state === "saving" ? "Enregistrement…" : state === "error" ? "Enregistrement impossible" : "Enregistré"}</span>
      {message && <span className={state === "error" ? "err" : "muted"}>{message}</span>}
      <span className="grow" />
      {editable && me.role === "user" && !open.loc.share && (sentToTeacher
        ? <span className="toolbar-sent"><Send size={14} /> Envoyé à l’enseignant</span>
        : <button className="toolbar-accent" onClick={() => void sendForCorrection()}><Send size={15} /> Envoyer en correction</button>)}
      {editable && <button title="Télécharger une copie Word au format DOCX" onClick={() => void exportAs("docx")}><Download size={15} /> Exporter .docx</button>}
      <details className="word-more-menu">
        <summary aria-label="Autres actions du document" title="Historique et exports"><MoreHorizontal size={19} /></summary>
        <div className="word-more-popover">
          <button onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); void openHistory(); }}><History size={15} />Historique des versions</button>
          {editable && <>
            <button onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); void exportAs("pdf"); }}><Download size={15} />Exporter en PDF</button>
          </>}
        </div>
      </details>
    </div>
    {state === "loading" && <div className="word-load-progress"><i style={{ width: `${loadProgress}%` }} /></div>}
    {correction?.status === "pending" && <div className="word-correction-banner">
      <div><b>{corrector ? "Brouillon de correction" : "Ton enseignant a corrigé ce document"}</b><span>{corrector ? "Tes changements seront proposés à l’élève." : `Correction reçue le ${fmtDate(correction.at)}.`}</span></div>
      <div className="word-correction-actions"><button onClick={() => setShowDiff((value) => !value)}>{showDiff ? "Masquer le détail" : "Voir les changements"}</button>{!corrector && me.role === "user" && correctionId.current && <button className="primary" onClick={async () => { try { const corrected = JSON.parse(correction.html); await runtime.current?.handle.setDocument(corrected); const current = runtime.current; if (!current) throw new Error("Éditeur indisponible"); if (isWordDocx(open.name)) await A.acceptCorrection(correctionId.current!, await current.editor.exportDocx()); else await A.acceptCorrection(correctionId.current!); baseline.current = JSON.stringify(current.handle.getDocument()); setCorrection({ ...correction, status: "accepted" }); setShowDiff(false); setMessage("Correction acceptée ✓"); } catch (e) { setMessage((e as Error).message); } }}>Accepter la correction</button>}</div>
    </div>}
    {showDiff && correction && <pre className="word-diff-panel">{correctionDiff}</pre>}
    <div className="canvas-word-stage"><div ref={host} className="canvas-word-host" /></div>
    {versions && <div className="editor-overlay history-overlay" onClick={() => setVersions(null)}><aside className="editor-history-panel history-window" onClick={(event) => event.stopPropagation()}>
      <header className="history-shell-header">
        <div className="history-title-mark"><History size={20} /></div>
        <div className="history-title-copy"><small>RESTAURATION DU DOCUMENT</small><b>Historique des versions</b><span>Versions conservées pendant 21 jours</span></div>
        <div className="history-title-actions"><span>{versions.length} version{versions.length === 1 ? "" : "s"}</span><button onClick={() => setVersions(null)} aria-label="Fermer l’historique"><X size={17} /></button></div>
      </header>
      <div className="history-content">
        <nav className="history-version-list" aria-label="Versions enregistrées">
          <div className="history-list-heading"><div><b>Points de restauration</b><small>Choisis une version pour la comparer</small></div><span>{versions.length}</span></div>
          {historyLoading && !versions.length && <p className="history-list-empty">Chargement des versions…</p>}
          {!historyLoading && !versions.length && <p className="history-list-empty">Aucune version n’est disponible pour ce document.</p>}
          {versions.map((version) => <button key={version.at} className={`history-item ${selectedVersion === version.at ? "selected" : ""}`} aria-pressed={selectedVersion === version.at} onClick={() => void previewVersion(version.at)}>
            <span className="history-item-timeline"><i /></span>
            <span className="history-item-body"><b>{fmtDate(version.at)}</b><span>{version.by}</span><small>{version.role === "admin" ? "Enseignant" : "Membre"}<i />{fmtSize(version.size)}</small></span>
            <span className="history-item-state">{selectedVersion === version.at ? "Sélectionnée" : "Restaurable"}</span>
          </button>)}
          <div className="history-list-footnote">La restauration crée une nouvelle version ; elle ne supprime pas l’historique.</div>
        </nav>
        <div className="history-compare">
          {selectedVersion === null ? <div className="history-empty-preview">Sélectionne une version pour la prévisualiser avant restauration.</div> : <>
            <div className="history-compare-heading"><div><small>COMPARAISON</small><b>{versions.find((version) => version.at === selectedVersion)?.by || "Version sélectionnée"}</b><span>{fmtDate(selectedVersion)}</span></div>{editable && <button className="primary history-restore" onClick={() => void restore()}><History size={15} /> Restaurer cette version</button>}</div>
            <p className="history-preview-note">Compare les deux aperçus avant de restaurer. Les ajouts sont en vert et les suppressions en rouge.</p>
            {historyError && <div className="history-preview-error">Aperçu indisponible : {historyError}</div>}
            {historyValue && historyCurrent && <div className="history-diff-card"><b>Différences textuelles</b><pre className="history-text-diff">{diffWords(documentWords(historyValue), documentWords(historyCurrent)).map((part, i) => <span key={i} className={part.added ? "diff-added" : part.removed ? "diff-removed" : ""}>{esc(part.value)}</span>)}{!documentWords(historyValue).trim() && !documentWords(historyCurrent).trim() && <span className="history-no-diff">Aucun texte détecté dans ces versions. Consulte les aperçus ci-dessous.</span>}</pre></div>}
            <div className="history-preview-panes">
              {historyValue && <WordPreview serialized={historyValue} label="Version à restaurer" />}
              {historyCurrent && <WordPreview serialized={historyCurrent} label="Version actuelle" />}
            </div>
            {historyLoading && <div className="history-loading"><LoaderCircle className="spin" size={17} /> Chargement de l’aperçu…</div>}
          </>}
        </div>
      </div>
    </aside></div>}
    {state === "loading" && <div className="word-loading-cover"><LoaderCircle className="spin" size={20} /> Chargement de WordScribe…</div>}
  </section>;
}
