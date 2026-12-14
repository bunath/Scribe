import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Download, History, LoaderCircle, MoreHorizontal, Send, Users, X } from "lucide-react";
import { WordCanvas, type EditorHandle } from "@forevka/wordcanvas";
import { diffWords } from "diff";
import { A, type Correction, type Me, type PresenceInfo, type PresenceUser, type ScribeErrorDetails, type Version } from "./api";
import ShareDialog from "./ShareDialog";
import { useConfirm, usePrompt } from "./confirm-dialog";
import type { Open } from "./App";
import { docTitle, download, esc, fmtDate, fmtSize, isWordDocx } from "./util";
import { docxToWordDocument, enrichDemarrageTimeout, withWordTimeout } from "./word-document";

type State = "loading" | "saved" | "dirty" | "saving" | "error";
type SaveConflict = { kind: "locked" | "conflict"; holderName?: string; currentMtime?: number } | null;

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
      void withWordTimeout(instance.whenReady(), "demarrage").then((handle) => handle.setDocument(data as Parameters<EditorHandle["setDocument"]>[0]))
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
  // Dernière progression rapportée par l'éditeur : la fermeture de l'effet
  // voit un état périmé, la ref garde la valeur à jour pour le message d'erreur.
  const loadProgressRef = useRef(0);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [historyCurrent, setHistoryCurrent] = useState("");
  const [historyValue, setHistoryValue] = useState("");
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [correction, setCorrection] = useState<Correction | null>(null);
  const [sentToTeacher, setSentToTeacher] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  const { confirm, dialog, confirming } = useConfirm();
  // Modale de saisie in-app (remplace window.prompt, déc. 2026) : le
  // bouton « Refuser » est désactivé tant qu'elle est ouverte.
  const { prompt, dialog: promptDialog, prompting } = usePrompt();
  // Collaboration (issue #4) : verrou d'édition à bail, présence, conflit explicite.
  const baseMtime = useRef<number | null>(null);
  const holdsLock = useRef(false);
  const conflictRef = useRef(false);
  // Rechargement interne (reprise du verrou, rechargement serveur) : le nouvel
  // effet reprend le même verrou, il ne faut pas le libérer entre les deux.
  const skipLeave = useRef(false);
  const [presence, setPresence] = useState<PresenceInfo | null>(null);
  const [lockedBy, setLockedBy] = useState<{ name: string; since: number } | null>(null);
  const [lockLost, setLockLost] = useState(false);
  const [conflict, setConflict] = useState<SaveConflict>(null);
  const [showShare, setShowShare] = useState(false);
  const [sharePath, setSharePath] = useState<string | null>(null);
  const [copyBusy, setCopyBusy] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const applyConflict = (next: SaveConflict) => { conflictRef.current = !!next; setConflict(next); };
  const othersPresent = presence
    ? [...presence.editors, ...presence.viewers, ...presence.correctors].filter((u) => u.userId !== me.id)
    : [];
  const presenceLabel = (u: PresenceUser) =>
    `${u.name} ${u.mode === "correction" ? "corrige" : presence?.lock?.userId === u.userId ? "modifie" : "regarde"}`;
  const title = docTitle(open.name);
  const locKey = JSON.stringify(open.loc);
  const correctionId = useRef<string | undefined>(open.loc.share);

  const save = useCallback(async (forceSnapshot = false) => {
    if (!editable) return false;
    // Un conflit affiché bloque toute nouvelle tentative : c'est le panneau de
    // conflit qui décide (recharger, copie, historique), pas l'autosave.
    if (conflictRef.current) return false;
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
        // Sauvegarde conditionnée à la version chargée : le serveur refuse (409)
        // si le document a changé depuis, au lieu d'écraser silencieusement.
        const result = await A.write(open.loc, await current.editor.exportDocx(), forceSnapshot, { baseMtime: baseMtime.current ?? undefined });
        baseMtime.current = result.mtime;
      } else {
        const result = await A.write(open.loc, serialized, forceSnapshot, { baseMtime: baseMtime.current ?? undefined });
        baseMtime.current = result.mtime;
      }
      baseline.current = serialized; setState("saved"); setMessage("");
      if (correctionId.current) setCorrection(await A.correction(correctionId.current).catch(() => null));
      return true;
    } catch (e) {
      const details = (e as Error & { details?: ScribeErrorDetails }).details;
      if (details?.code === "locked" || details?.code === "conflict") {
        if (details.code === "locked" && details.holder) setLockedBy({ name: details.holder.name, since: details.holder.since });
        applyConflict({ kind: details.code, holderName: details.holder?.name, currentMtime: details.currentMtime });
        setState("error");
        setMessage(details.code === "locked" ? `« ${details.holder?.name} » est en train de modifier ce document` : "Ce document a changé depuis son ouverture");
        return false;
      }
      setState("error"); setMessage((e as Error).message); return false;
    }
    finally { busy.current = false; }
  }, [corrector, editable, open.loc, open.name]);

  useEffect(() => {
    let active = true;
    let mounted: WordCanvas | null = null;
    let beat: number | undefined;
    let lockedByName: string | null = null;
    setState("loading"); setMessage(""); setLoadProgress(0);
    holdsLock.current = false; setLockedBy(null); setLockLost(false); applyConflict(null); setPresence(null);
    (async () => {
      try {
        let serialized = isWordDocx(open.name) ? "" : await A.read(open.loc);
        if (me.role === "user" && open.loc.path && !open.loc.share) {
          const currentShare = (await A.shares()).outgoing.find((share) => share.path === open.loc.path);
          correctionId.current = currentShare?.id;
          setSentToTeacher(!!currentShare?.toTeacher);
          // Le partage ne se gère que pour mes propres documents (pas le tronc commun).
          if (open.loc.scope !== "shared") setSharePath(open.loc.path);
        } else if (open.loc.share) {
          const owned = (await A.shares()).outgoing.find((share) => share.id === open.loc.share);
          if (owned) setSharePath(owned.path);
        }
        const c = correctionId.current ? await A.correction(correctionId.current).catch(() => null) : null;
        if (!active || !host.current) return;
        setCorrection(c);
        const correctionPending = corrector && c?.status === "pending";
        if (correctionPending) serialized = c.corrected;
        // Collaboration (issue #4) : présence et verrou avant d'ouvrir l'éditeur.
        // La présence est un plus, pas un blocage : si le serveur ne répond pas,
        // le document s'ouvre quand même et la sauvegarde reste gardée par la version.
        if (!corrector && editable) {
          try {
            baseMtime.current = (await A.fileInfo(open.loc)).mtime;
            const p = await A.presence(open.loc, "edit", baseMtime.current);
            holdsLock.current = true;
            if (active) setPresence(p);
          } catch (e) {
            const details = (e as Error & { details?: ScribeErrorDetails }).details;
            if (details?.code === "locked" && details.holder) {
              lockedByName = details.holder.name;
              if (active) { setLockedBy({ name: details.holder.name, since: details.holder.since }); setPresence(await A.getPresence(open.loc).catch(() => null)); }
            }
          }
        } else if (corrector) {
          try { const p = await A.presence(open.loc, "correction"); if (active) setPresence(p); } catch { /* présence indisponible */ }
        } else {
          try { const p = await A.presence(open.loc, "view"); if (active) setPresence(p); } catch { /* présence indisponible */ }
        }
        if (!active || !host.current) return;
        mounted = new WordCanvas({
          container: host.current,
          readonly: !editable || !!lockedByName,
          fonts: wordCanvasFonts(),
          overrideDefaultStyles: { fontFamily: "Comic Sans MS", fontSizePx: 16 },
          onLoadProgress: (progress) => {
            if (active) {
              loadProgressRef.current = Math.round(progress.percent * 100);
              setLoadProgress(loadProgressRef.current);
            }
          },
          view: { toolbar: true, outline: true, statusBar: true, exportPdf: true, exportDocx: true },
        });
        const handle = await withWordTimeout(mounted.whenReady(), "demarrage");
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
        correctionBase.current = c?.submitted || initialDocument;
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
        // Heartbeat : prolonge présence et verrou toutes les 10 s (bail de 30 s côté serveur).
        beat = window.setInterval(() => {
          void A.presenceHeartbeat(open.loc).then((p) => {
            if (!active) return;
            setPresence(p);
            if (holdsLock.current && !p.holdsLock) {
              holdsLock.current = false;
              if (p.lock) setLockedBy({ name: p.lock.name, since: p.lock.since });
              else setLockLost(true);
            }
          }).catch(() => { /* réseau coupé : le verrou expirera côté serveur, la sauvegarde reste gardée par la version */ });
        }, 10_000);
      } catch (e) { if (active) { setState("error"); setMessage(enrichDemarrageTimeout(e, loadProgressRef.current).message); } }
    })();
    return () => {
      active = false; window.clearTimeout(timer.current); window.clearInterval(beat);
      holdsLock.current = false;
      // Un rechargement interne reprend le verrou dans le nouvel effet : ne pas le libérer ici.
      if (!skipLeave.current) void A.presenceLeave(open.loc).catch(() => undefined);
      skipLeave.current = false;
      (mounted as (WordCanvas & { __scribeCleanup?: () => void }) | null)?.__scribeCleanup?.();
      mounted?.destroy(); runtime.current = null;
      host.current?.replaceChildren();
    };
  }, [locKey, editable, corrector, me.role, open.name, save, reloadToken]);

  const exportAs = async (format: "docx" | "pdf") => {
    try {
      const current = runtime.current?.editor;
      if (!current) return;
      const blob = format === "docx" ? await current.exportDocx() : await current.exportPdf();
      download(`${title}.${format}`, blob, format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      // Accusé de réception : l'export a été entièrement généré puis remis au navigateur.
      setMessage(`Téléchargement terminé ✓ — ${title}.${format} (${fmtSize(blob.size)}) · ${fmtDate(Date.now())}`);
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
  const openHistory = async (skipSave = false) => {
    setVersions([]); setSelectedVersion(null); setHistoryValue("");
    setHistoryLoading(true);
    try {
      if (editable && !corrector && !skipSave && !await save(true)) return;
      setHistoryCurrent(runtime.current ? JSON.stringify(runtime.current.handle.getDocument()) : "{}");
      const items = await A.versions(open.loc);
      setVersions(items);
      if (items.length) await previewVersion(items[0].at);
    } catch (e) { setMessage(`Historique impossible : ${(e as Error).message}`); }
    finally { setHistoryLoading(false); }
  };
  const restore = async () => {
    if (selectedVersion === null || !await confirm({ title: "Restaurer cette version ?", message: "Restaurer cette version du document ?", confirmLabel: "Restaurer" })) return;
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
      const result = await A.share(open.loc.path, current?.with || [], true, current?.mode || "view", true);
      correctionId.current = result.id;
      setSentToTeacher(true);
      setCorrection(await A.correction(result.id).catch(() => null));
      setMessage("Document envoyé à l’enseignant ✓");
    } catch (e) { setMessage((e as Error).message); }
  };
  const rejectSubmission = async () => {
    try {
      if (!correctionId.current || !correction) return;
      const comment = await prompt({ title: "Refuser cette soumission ?", message: "Motif du refus (facultatif, renvoyé à l’élève) :", initialValue: "", confirmLabel: "Refuser", allowEmpty: true, multiline: true });
      if (comment === null) return;
      await A.rejectCorrection(correctionId.current, comment);
      setCorrection({ ...correction, status: "rejected", ...(comment ? { comment } : {}) });
      setMessage("Soumission refusée");
    } catch (e) { setMessage((e as Error).message); }
  };
  const correctionDiff = correction ? diffWords(documentWords(correction.submitted), documentWords(correction.corrected)).map((part, i) => <span key={i} className={part.added ? "diff-added" : part.removed ? "diff-removed" : ""}>{esc(part.value)}</span>) : null;

  // ── Résolution des conflits de collaboration (issue #4) ────────────────
  const retryLock = async (rebuild: boolean) => {
    try {
      const p = await A.presence(open.loc, "edit", baseMtime.current ?? undefined);
      holdsLock.current = true; setLockedBy(null); setLockLost(false); setPresence(p); setMessage("");
      // L'éditeur a été construit en lecture seule quand le verrou était pris :
      // il faut le reconstruire pour écrire (le document n'a pas été modifié, il est intact).
      if (rebuild) { skipLeave.current = true; setReloadToken((t) => t + 1); }
    } catch (e) {
      const details = (e as Error & { details?: ScribeErrorDetails }).details;
      if (details?.code === "locked" && details.holder) { setLockedBy({ name: details.holder.name, since: details.holder.since }); setMessage(`« ${details.holder.name} » est en train de modifier ce document`); }
      else setMessage((e as Error).message);
    }
  };
  const reloadFromServer = async () => {
    if (!await confirm({ title: "Recharger la dernière version ?", message: "Recharger la dernière version du serveur ? Tes modifications non enregistrées seront perdues.", confirmLabel: "Recharger" })) return;
    applyConflict(null); setLockedBy(null); setLockLost(false); holdsLock.current = false;
    skipLeave.current = true; setReloadToken((t) => t + 1);
  };
  const saveCopy = async () => {
    const current = runtime.current;
    if (!current || copyBusy) return;
    setCopyBusy(true);
    try {
      // La copie va toujours dans l'espace personnel, même pour un document
      // partagé ou du tronc commun : on ne suppose aucun droit d'écriture ailleurs.
      const suffix = isWordDocx(open.name) ? ".docx" : ".word.json";
      const base = `${title} (copie de ${me.name})`;
      const siblings = await A.ls({ scope: "me", path: "" });
      let name = `${base}${suffix}`, n = 2;
      while (siblings.entries.some((e) => e.name === name)) name = `${base} (${n++})${suffix}`;
      if (isWordDocx(open.name)) await A.write({ scope: "me", path: name }, await current.editor.exportDocx(), true);
      else await A.write({ scope: "me", path: name }, JSON.stringify(current.handle.getDocument()), true);
      setMessage(`Copie enregistrée dans ton espace : « ${name} » ✓`);
    } catch (e) { setMessage(`Copie impossible : ${(e as Error).message}`); }
    finally { setCopyBusy(false); }
  };

  return <section className="canvas-word-editor">
    {dialog}
    {promptDialog}
    <div className="canvas-word-topbar">
      <button onClick={async () => { if (editable && !conflictRef.current && state !== "saved" && state !== "loading" && !await save()) return; onClose(); }}><ArrowLeft size={17} /> Retour</button>
      <div className="canvas-word-title"><span className="word-file-mark">W</span><div><b>{title}</b><small>{corrector ? "Correction enseignant · DOCX" : editable ? "Document DOCX · WordScribe" : "Lecture seule · DOCX"}{open.ownerName ? ` · partagé par ${open.ownerName}` : ""}</small></div></div>
      <span className={`save-indicator st-${state}`}>{state === "loading" ? "Ouverture du document…" : state === "dirty" ? "Modifications en cours…" : state === "saving" ? "Enregistrement…" : state === "error" ? "Enregistrement impossible" : "Enregistré"}</span>
      {message && <span className={state === "error" ? "err" : "muted"}>{message}</span>}
      {othersPresent.length > 0 && <span className="collab-presence" title={othersPresent.map(presenceLabel).join("\n")}><Users size={14} /> {othersPresent.map(presenceLabel).join(" · ")}</span>}
      <span className="grow" />
      {me.role === "user" && sharePath && <button title="Inviter des personnes de ta feuille à collaborer sur ce document" onClick={() => setShowShare(true)}><Users size={15} /> Collaborer</button>}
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
    {lockedBy && <div className="collab-banner" role="status">
      <div><b>« {lockedBy.name} » est en train de modifier ce document</b><span>Tu peux le consulter. Tes modifications ne seront pas enregistrées tant que le document est verrouillé.</span></div>
      <div className="collab-banner-actions"><button onClick={() => void retryLock(true)}>Réessayer de modifier</button></div>
    </div>}
    {lockLost && !lockedBy && <div className="collab-banner" role="status">
      <div><b>Ton verrou d’édition a expiré</b><span>La connexion a peut-être été coupée. Tes modifications sont gardées dans cet onglet, mais quelqu’un d’autre peut prendre le document entre-temps.</span></div>
      <div className="collab-banner-actions"><button onClick={() => void retryLock(false)}>Reprendre la modification</button></div>
    </div>}
    {state === "loading" && <div className="word-load-progress"><i style={{ width: `${loadProgress}%` }} /></div>}
    {(correction?.status === "pending" || correction?.status === "rejected" || (corrector && correction?.status === "submitted")) && correction && <div className="word-correction-banner">
      <div><b>{corrector ? (correction.status === "submitted" ? "Soumission à corriger" : "Brouillon de correction") : correction.status === "rejected" ? "Correction refusée par l'enseignant" : "Ton enseignant a corrigé ce document"}</b><span>{corrector ? (correction.status === "submitted" ? "Modifie le document pour proposer une correction, ou refuse la soumission." : "Tes changements seront proposés à l’élève.") : correction.status === "rejected" ? (correction.comment ? `Motif : ${correction.comment}` : "Tu peux modifier le document puis le renvoyer.") : `Correction reçue le ${fmtDate(correction.at)}.`}</span></div>
      <div className="word-correction-actions">
        {correction.status === "pending" && <button onClick={() => setShowDiff((value) => !value)}>{showDiff ? "Masquer le détail" : "Voir les changements"}</button>}
        {!corrector && me.role === "user" && correction.status === "pending" && correctionId.current && <button className="primary" onClick={async () => { try { const corrected = JSON.parse(correction.corrected); await runtime.current?.handle.setDocument(corrected); const current = runtime.current; if (!current) throw new Error("Éditeur indisponible"); if (isWordDocx(open.name)) await A.acceptCorrection(correctionId.current!, await current.editor.exportDocx()); else await A.acceptCorrection(correctionId.current!); baseline.current = JSON.stringify(current.handle.getDocument()); setCorrection({ ...correction, status: "accepted" }); setShowDiff(false); setMessage("Correction acceptée ✓"); } catch (e) { setMessage((e as Error).message); } }}>Accepter la correction</button>}
        {!corrector && me.role === "user" && correction.status === "rejected" && <button className="primary" onClick={() => void sendForCorrection()}>Renvoyer en correction</button>}
        {corrector && (correction.status === "submitted" || correction.status === "pending") && <button disabled={prompting} onClick={() => void rejectSubmission()}>Refuser</button>}
      </div>
    </div>}
    {showDiff && correction?.status === "pending" && <pre className="word-diff-panel">{correctionDiff}</pre>}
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
            <div className="history-compare-heading"><div><small>COMPARAISON</small><b>{versions.find((version) => version.at === selectedVersion)?.by || "Version sélectionnée"}</b><span>{fmtDate(selectedVersion)}</span></div>{editable && <button className="primary history-restore" disabled={confirming} onClick={() => void restore()}><History size={15} /> Restaurer cette version</button>}</div>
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
    {conflict && <div className="editor-overlay collab-conflict-overlay"><aside className="editor-history-panel collab-conflict-panel" role="alertdialog" aria-label="Conflit de sauvegarde">
      <header className="collab-conflict-header">
        <div><small>{conflict.kind === "locked" ? "DOCUMENT VERROUILLÉ" : "CONFLIT DE SAUVEGARDE"}</small><b>{conflict.kind === "locked" ? "Document en cours de modification" : "Le document a changé depuis son ouverture"}</b></div>
        <button onClick={() => applyConflict(null)} aria-label="Fermer le panneau de conflit"><X size={17} /></button>
      </header>
      <p>{conflict.kind === "locked"
        ? `« ${conflict.holderName} » est en train de modifier ce document. Ton enregistrement a été refusé pour ne pas écraser ses changements.`
        : "Ce document a été modifié par quelqu’un d’autre depuis son ouverture. Ton enregistrement a été refusé pour ne pas écraser ses changements."}</p>
      <p className="muted">Tes modifications sont toujours dans cet onglet. Choisis comment continuer :</p>
      <div className="collab-conflict-actions">
        <button className="primary" disabled={confirming} onClick={() => void reloadFromServer()}>Recharger la dernière version</button>
        <button disabled={copyBusy} onClick={() => void saveCopy()}>{copyBusy ? "Enregistrement…" : "Enregistrer une copie dans mon espace"}</button>
        <button onClick={() => { applyConflict(null); void openHistory(true); }}>Comparer avec l’historique</button>
      </div>
      <p className="muted"><small>Recharger abandonne tes modifications non enregistrées. La copie garde ton travail dans ton espace personnel.</small></p>
    </aside></div>}
    {showShare && sharePath && <ShareDialog path={sharePath} onClose={() => setShowShare(false)} />}
    {state === "loading" && <div className="word-loading-cover"><LoaderCircle className="spin" size={20} /> Chargement de WordScribe…</div>}
  </section>;
}
