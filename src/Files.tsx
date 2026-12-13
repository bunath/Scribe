import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileText, Film, Folder, FolderPlus, HardDrive, Image as ImageIcon, LoaderCircle, MoreHorizontal, Music2, Plus, Search, Send, Share2, Trash2, Upload, X } from "lucide-react";
import { A, type Entry, type Me } from "./api";
import type { Open } from "./App";
import ShareDialog from "./ShareDialog";
import { docTitle, ext, fmtDate, fmtSize, isDoc, isVideoProject, isWordDoc, isWordDocument, join, parent } from "./util";
import { createBlankWordDocument, importHtmlToWordDocument, wordDocumentToDocx } from "./word-document";
import { convertTextFileToDocx } from "./convert-text-file";
import { beginTransfer, clearTransfer, getTransferSnapshot, isTransferFileComplete, markTransfer, markTransferFileComplete, pauseTransfer, setTransferController, touchTransfer, updateTransfer, useTransferSnapshot } from "./transfer-store";
import { filesFromSavedSource, forgetSavedSource, getSavedSource, pickFiles, pickFolder, sourcePermission, supportsPersistentFilePicker, supportsPersistentFolderPicker, PERSISTENT_PERMISSION_HINT, type SavedSource } from "./transfer-source";
import { formatSkippedNotice } from "./transfer-errors";
import { describeFolderSizeError } from "./folder-size-error";
import { useConfirm, usePrompt } from "./confirm-dialog";

type ImportProgress = { index: number; total: number; name: string; phase: string; percent: number | null; bytesDone: number; totalBytes: number; error?: string };
type CreateKind = "document" | "folder" | null;
type CreateFormat = "word" | "video";

const safeName = (name: string) => name.trim().replace(/[\\/]/g, "-").replace(/^\.+/, "").replace(/[<>:"|?*]/g, "-");
const prettyName = (name: string) => docTitle(name);
function FileIcon({ entry }: { entry: Entry }) {
  if (entry.type === "dir") return <span className="file-icon folder"><Folder size={19} /></span>;
  const e = ext(entry.name);
  if (isDoc(entry.name) || isWordDocument(entry.name)) return <span className="file-icon text"><FileText size={19} /></span>;
  if (isVideoProject(entry.name) || ["mp4", "webm", "mov", "m4v", "avi", "mkv"].includes(e)) return <span className="file-icon video"><Film size={19} /></span>;
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"].includes(e)) return <span className="file-icon image"><ImageIcon size={19} /></span>;
  if (["mp3", "wav", "ogg", "m4a", "aac", "flac", "opus"].includes(e)) return <span className="file-icon audio"><Music2 size={19} /></span>;
  return <span className="file-icon text"><FileText size={19} /></span>;
}

export default function Files({ me, scope, onOpen, initialDir = "", autoResume = false }: { me: Me; scope: "me" | "shared"; onOpen: (o: Open) => void; initialDir?: string; autoResume?: boolean }) {
  const [dir, setDir] = useState(initialDir);
  const [list, setList] = useState<Entry[]>([]);
  const [canWrite, setCanWrite] = useState(false);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const [sharing, setSharing] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [query, setQuery] = useState("");
  const [createKind, setCreateKind] = useState<CreateKind>(null);
  const [createFormat, setCreateFormat] = useState<CreateFormat>("word");
  const [createName, setCreateName] = useState("");
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  // Modale de confirmation in-app (remplace window.confirm, déc. 2026) et
  // état d'envoi : tant que la modale est ouverte ou qu'un import tourne,
  // les boutons d'import et de reprise sont désactivés, avec un loader —
  // plus de double-clic pendant que la confirmation s'ouvre.
  const { confirm, dialog, confirming } = useConfirm();
  // Modale de saisie in-app (remplace window.prompt, déc. 2026) : le
  // bouton « Renommer » est désactivé tant qu'elle est ouverte.
  const { prompt, dialog: promptDialog, prompting } = usePrompt();
  const [uploading, setUploading] = useState(false);
  const [folderSizes, setFolderSizes] = useState<Record<string, { size: number; files: number }>>({});
  const [folderSizeLoading, setFolderSizeLoading] = useState<Record<string, boolean>>({});
  // Bandeau d'information (pas une erreur de l'app locale) quand le serveur déployé
  // est trop ancien pour connaître la taille des dossiers (issue #8).
  const [sizeNotice, setSizeNotice] = useState("");
  const transfer = useTransferSnapshot();
  const [savedSource, setSavedSource] = useState<SavedSource | null>(null);
  // État initial cohérent avec l'instantané : si une source est mémorisée,
  // elle est en cours de recherche, pas « absente » — sinon l'effet de
  // reprise automatique afficherait un message de re-sélection à tort
  // pendant le chargement.
  const [savedSourcePermission, setSavedSourcePermission] = useState<"loading" | "granted" | "prompt" | "denied" | "missing">(transfer?.sourceId ? "loading" : "missing");
  // La source mémorisée est inutilisable (accès refusé, fichiers déplacés) :
  // le bandeau propose alors de rechoisir la source au lieu de « Reprendre ».
  const [resumeNeedsReselect, setResumeNeedsReselect] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const uploadAbort = useRef<AbortController | null>(null);
  const autoResumeStarted = useRef(false);

  useEffect(() => {
    folderInput.current?.setAttribute("webkitdirectory", "");
    folderInput.current?.setAttribute("directory", "");
  }, []);
  useEffect(() => { setDir(initialDir); }, [initialDir]);
  useEffect(() => {
    let active = true;
    const id = transfer?.sourceId;
    if (!id) { setSavedSource(null); setSavedSourcePermission("missing"); return; }
    setSavedSourcePermission("loading");
    void getSavedSource(id).then(async (source) => {
      if (!active) return;
      setSavedSource(source);
      if (!source) { setSavedSourcePermission("missing"); return; }
      const permission = await sourcePermission(source);
      if (active) setSavedSourcePermission(permission);
    }).catch(() => { if (active) { setSavedSource(null); setSavedSourcePermission("missing"); } });
    return () => { active = false; };
  }, [transfer?.sourceId]);

  const refresh = useCallback(async () => {
    try { const r = await A.ls({ scope, path: dir }); setList(r.entries); setCanWrite(r.canWrite); setErr(""); setSizeNotice(""); }
    catch (e) { setErr((e as Error).message); }
  }, [scope, dir]);
  useEffect(() => { void refresh(); }, [refresh]);
  const run = (fn: () => Promise<unknown>) => fn().then(() => { setNotice(""); setFolderSizes({}); return refresh(); }).catch((e) => setErr((e as Error).message));
  const openEntry = async (entry: Entry, path: string) => {
    if (entry.type === "dir") { setDir(path); return; }
    if (!isDoc(entry.name) && !isWordDoc(entry.name)) { onOpen({ loc: { scope, path }, name: entry.name, canWrite }); return; }
    if (!canWrite) { setErr("Cet ancien document n’est pas modifiable ici. Demande à son propriétaire de le convertir dans WordScribe."); return; }
    try {
      setErr(""); setNotice("Conversion vers le document de travail DOCX…");
      const source = await A.read({ scope, path });
      const model = isDoc(entry.name) ? await importHtmlToWordDocument(source) : source;
      const docx = await wordDocumentToDocx(model);
      const wordPath = path.replace(/\.doc\.html$/i, ".docx").replace(/\.word\.json$/i, ".docx");
      const targetName = wordPath.split("/").pop() || "document.docx";
      const siblings = await A.ls({ scope, path: parent(path) });
      if (siblings.entries.some((item) => item.name === targetName)) {
        if (isWordDoc(entry.name)) { onOpen({ loc: { scope, path: wordPath }, name: targetName, canWrite }); return; }
        throw new Error("Un document DOCX du même nom existe déjà. Renomme-le avant de convertir cet ancien fichier.");
      }
      await A.write({ scope, path: wordPath }, docx, true);
      await refresh();
      setNotice("Document converti en DOCX. Le fichier d’origine est conservé comme sauvegarde.");
      onOpen({ loc: { scope, path: wordPath }, name: targetName, canWrite });
    } catch (e) { setNotice(""); setErr((e as Error).message); }
  };
  const calculateFolderSize = async (path: string) => {
    const key = `${scope}:${path}`;
    setFolderSizeLoading((current) => ({ ...current, [key]: true }));
    try { const result = await A.size({ scope, path }); setFolderSizes((current) => ({ ...current, [key]: result })); setSizeNotice(""); }
    catch (e) {
      const err = e as Error & { status?: number };
      // 404 « route absente » = serveur déployé trop ancien : bandeau d'information,
      // pas une erreur de l'app locale. « Dossier introuvable » (dossier supprimé
      // entre-temps) et les autres erreurs gardent le bandeau rouge.
      const outdated = describeFolderSizeError(err);
      if (outdated) setSizeNotice(outdated);
      else setErr(err.message);
    }
    finally { setFolderSizeLoading((current) => ({ ...current, [key]: false })); }
  };

  const upload = async (files: FileList | File[], sourceId?: string) => {
    const selected = Array.from(files);
    if (!selected.length) return;
    if (uploadAbort.current) { setNotice("Un import est déjà en cours. Termine-le ou mets-le en pause avant d’en démarrer un autre."); return; }
    // Garde anti-double-démarrage (déc. 2026) : après un remontage du
    // composant, uploadAbort est un nouveau ref — seul l'instantané du
    // store, partagé par toutes les instances, dit si un import tourne.
    if (getTransferSnapshot()?.status === "active") { setNotice("Un import est déjà en cours. Termine-le ou mets-le en pause avant d’en démarrer un autre."); return; }
    const totalBytes = selected.reduce((total, file) => total + file.size, 0);
    const gib = 1024 ** 3;
    if (totalBytes >= 10 * gib && !await confirm({ title: "Importer ces fichiers ?", message: `Tu vas importer ${selected.length} fichier${selected.length > 1 ? "s" : ""} (${fmtSize(totalBytes)}). L’envoi se fera fichier par fichier, par morceaux de 8 Mo, avec reprise possible après une coupure. Continuer ?`, confirmLabel: "Importer" })) return;
    setUploading(true);
    setErr(""); setNotice("");
    const mode = selected.some((file) => !!(file as File & { webkitRelativePath?: string }).webkitRelativePath) ? "folder" : "files";
    beginTransfer({ scope, dir, mode, total: selected.length, totalBytes, name: selected.length > 1 ? `${selected.length} fichiers` : selected[0].name, sourceId });
    const controller = new AbortController(); uploadAbort.current = controller; setTransferController(controller);
    // Filet de sécurité (déc. 2026) : toute erreur inattendue hors de la
    // boucle par fichier (rafraîchissement de la liste, marquage, …) faisait
    // sortir de upload() sans toucher au transfert, qui restait alors en
    // « Préparation » pour toujours. Désormais, elle bascule le transfert
    // en erreur avec un message clair au lieu de le laisser bloqué.
    try {
    let completedBytes = 0, succeeded = 0, alreadyDone = 0, paused = false;
    // Fichier déjà entièrement envoyé : reconnu par empreinte (chemin +
    // taille + date) même quand la source a été rechoisie sans accès
    // persistant, et par chemin seul quand la source mémorisée correspond.
    const sourceMatches = !!sourceId && getTransferSnapshot()?.sourceId === sourceId;
    const failures: string[] = [];
    const conversionLimit = 20 * 1024 * 1024;
    for (let index = 0; index < selected.length; index++) {
      const f = selected[index];
      if (controller.signal.aborted) { paused = true; break; }
      const relative = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      const segments = relative.split(/[\\/]+/).filter(Boolean).map(safeName).filter(Boolean);
      const original = segments.pop() || safeName(f.name) || `fichier-${Date.now()}`;
      const relativePath = [...segments, original].join("/");
      const e = ext(original);
      let path = join(dir, relativePath);
      let source: File = f;
      let phase = "Envoi par morceaux";
      const setFileProgress = (pct: number | null, label = phase) => {
        const next = { index, total: selected.length, name: relativePath, phase: label, percent: pct, bytesDone: Math.min(totalBytes, completedBytes + f.size * (pct || 0) / 100), totalBytes };
        setProgress(next); updateTransfer(next);
      };
      // Fichier déjà entièrement envoyé avant l'interruption : la reprise
      // l'ignore au lieu de le renvoyer (voir transfer-store, completedPaths
      // et empreintes completedFiles). Les morceaux d'un fichier partiel
      // sont repris côté serveur (offset de /api/upload/start).
      if (isTransferFileComplete({ path: relativePath, size: f.size, lastModified: f.lastModified }, sourceMatches)) {
        setFileProgress(100, "Déjà envoyé");
        completedBytes += f.size; succeeded++; alreadyDone++;
        continue;
      }
      // Conversion .txt/.html → DOCX : bornée (60 s par étape) et
      // interruptible (voir convert-text-file.ts). Avant, une conversion
      // qui ne se terminait jamais laissait le fichier bloqué en
      // « Préparation » sans erreur, et « Mettre en pause » ne pouvait
      // rien y faire. Le battement de cœur affiche le temps écoulé et
      // prouve au minuteur de blocage que le transfert est vivant.
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      try {
        if ((["html", "htm"].includes(e) || e === "txt") && f.size <= conversionLimit) {
          setFileProgress(null, "Lecture du texte…");
          const conversionStartedAt = Date.now();
          heartbeat = setInterval(() => {
            const seconds = Math.max(1, Math.round((Date.now() - conversionStartedAt) / 1000));
            setFileProgress(null, `Lecture du texte… ${seconds} s`);
            touchTransfer(`Lecture du texte… ${seconds} s`);
          }, 5000);
          const { docx, name: docxName } = await convertTextFileToDocx(f, { signal: controller.signal });
          clearInterval(heartbeat); heartbeat = undefined;
          path = join(dir, `${[...segments, original.replace(/\.[^.]+$/, "")].join("/")}.docx`);
          source = new File([docx], docxName, { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", lastModified: f.lastModified });
          phase = "Enregistrement du document DOCX";
        }
        setFileProgress(0);
        await A.uploadFile({ scope, path }, source, (percent) => setFileProgress(percent), controller.signal);
        markTransferFileComplete(relativePath, f.size, f.lastModified);
        succeeded++;
      } catch (e) {
        if (controller.signal.aborted) { paused = true; break; }
        failures.push(`${relativePath} : ${(e as Error).message}`);
      } finally {
        if (heartbeat !== undefined) clearInterval(heartbeat);
        if (!paused) completedBytes += f.size;
      }
      if (paused) break;
    }
    uploadAbort.current = null; setTransferController(null);
    setFolderSizes({});
    await refresh();
    if (paused) {
      const current = getTransferSnapshot();
      if (current?.status === "error") {
        setProgress(current); setErr(current.error || "Le serveur ne répond plus. Le transfert est arrêté."); setNotice("");
      } else {
        if (current) { const pauseMessage = "Import mis en pause. Les morceaux reçus restent sur le serveur."; setProgress({ ...current, error: pauseMessage, phase: "En pause" }); markTransfer("paused", "En pause", pauseMessage); }
        setNotice("Import en pause. Les morceaux déjà reçus sont conservés pour une reprise.");
      }
    } else {
      const remaining = selected.length - succeeded - failures.length;
      if (succeeded) setNotice(`${succeeded} fichier${succeeded > 1 ? "s" : ""} importé${succeeded > 1 ? "s" : ""} ✓${alreadyDone ? ` · ${alreadyDone} déjà importé${alreadyDone > 1 ? "s" : ""} avant l'interruption` : ""}${remaining ? ` · ${remaining} non commencé(s)` : ""}`);
      if (failures.length) setErr(`Import incomplet : ${failures.slice(0, 3).join(" · ")}${failures.length > 3 ? ` · et ${failures.length - 3} autre(s)` : ""}`);
      const current = getTransferSnapshot();
      if (current) {
        const complete = { ...current, phase: failures.length ? "Import terminé avec des erreurs" : "Import terminé", percent: current.error ? current.percent : 100, bytesDone: completedBytes };
        setProgress(complete);
        if (failures.length) markTransfer("error", complete.phase, failures[0]);
        else markTransfer("complete", complete.phase);
      }
      window.setTimeout(() => setProgress(null), 8000);
    }
    } catch (e) {
      // Voir le filet de sécurité en tête de upload() : on ne laisse jamais
      // un transfert « actif » en « Préparation » après une erreur inattendue.
      const current = getTransferSnapshot();
      if (current?.status === "active") {
        const message = (e as Error).message || "Une erreur inattendue a arrêté l'import.";
        markTransfer("error", "Import arrêté", message);
        setErr(message);
      }
    } finally {
      uploadAbort.current = null; setTransferController(null); setUploading(false);
    }
  };

  const chooseFiles = async () => {
    if (!supportsPersistentFilePicker()) { input.current?.click(); return; }
    try {
      const picked = await pickFiles();
      setSavedSource(picked.source);
      setResumeNeedsReselect(false);
      await upload(picked.files, picked.source.id);
      if (picked.skipped.length) setNotice((prev) => [prev, formatSkippedNotice(picked.skipped)].filter(Boolean).join(" · "));
    }
    catch (e) { if ((e as Error).name !== "AbortError") setErr(`Sélection impossible : ${(e as Error).message}`); }
  };

  const chooseFolder = async () => {
    if (!supportsPersistentFolderPicker()) { folderInput.current?.click(); return; }
    try {
      const picked = await pickFolder();
      setSavedSource(picked.source);
      setResumeNeedsReselect(false);
      await upload(picked.files, picked.source.id);
      if (picked.skipped.length) setNotice((prev) => [prev, formatSkippedNotice(picked.skipped)].filter(Boolean).join(" · "));
    }
    catch (e) { if ((e as Error).name !== "AbortError") setErr(`Sélection impossible : ${(e as Error).message}`); }
  };

  /** Ouvre le sélecteur classique pour rechoisir la source : les fichiers
   *  déjà entièrement envoyés sont reconnus par empreinte et les morceaux
   *  d'un fichier partiel sont repris depuis le serveur (offset). */
  const reselectSource = (mode: "files" | "folder") => {
    setResumeNeedsReselect(false);
    setNotice("Choisis la même source : les fichiers déjà envoyés ne seront pas renvoyés, et les morceaux déjà reçus par le serveur seront repris là où ils s'étaient arrêtés.");
    (mode === "folder" ? folderInput.current : input.current)?.click();
  };

  const resumeSavedTransfer = async (requestAccess = false) => {
    autoResumeStarted.current = true;
    const pending = getTransferSnapshot();
    if (!pending) return;
    if (!pending.sourceId) {
      reselectSource(pending.mode);
      return;
    }
    const source = savedSource;
    if (!source) {
      // La source mémorisée n'est plus retrouvée (stockage effacé, autre
      // navigateur) : proposer de rechoisir au lieu d'une impasse.
      setResumeNeedsReselect(true);
      setErr("Les accès enregistrés ne sont plus disponibles. Choisis à nouveau les fichiers : les morceaux déjà envoyés seront repris depuis le serveur.");
      return;
    }
    // Sans sélecteur persistant (Tauri, Safari) la source mémorisée ne
    // peut pas être relue par ses handles : on rechoisit la source avec
    // le sélecteur classique, les morceaux déjà envoyés sont repris
    // depuis le serveur — on ne déclenche pas la fenêtre de permission
    // du navigateur, qui n'a pas de sens dans l'app bureau.
    if (!(source.kind === "folder" ? supportsPersistentFolderPicker() : supportsPersistentFilePicker())) {
      reselectSource(source.kind);
      return;
    }
    try {
      const permission = await sourcePermission(source, requestAccess);
      setSavedSourcePermission(permission);
      if (permission === "prompt") {
        // La fenêtre du navigateur a été fermée sans choisir (ou
        // « Autoriser cette fois » d'une visite précédente a expiré) :
        // ce n'est pas un refus, on garde le bandeau de reprise et on
        // dit de choisir « Autoriser à chaque visite » — sans basculer
        // vers « rechoisir la source » ni boucler sur les fenêtres.
        setNotice(`${PERSISTENT_PERMISSION_HINT} Tu peux cliquer à nouveau sur « Autoriser et reprendre ».`);
        return;
      }
      if (permission !== "granted") {
        setResumeNeedsReselect(true);
        setErr("L'accès aux fichiers a été refusé. Choisis à nouveau la source : les morceaux déjà envoyés seront repris depuis le serveur.");
        return;
      }
      const files = await filesFromSavedSource(source);
      if (!files.files.length) {
        if (files.allDead) {
          // Plus aucun handle ne pointe vers un fichier existant : on oublie
          // cette source morte pour que la bannière propose de rechoisir les
          // fichiers une fois, au lieu d'afficher l'erreur brute du navigateur.
          await forgetSavedSource(source.id);
          setSavedSource(null); setSavedSourcePermission("missing");
          setResumeNeedsReselect(true);
          setErr("Les fichiers choisis ont été déplacés, renommés ou supprimés depuis la sélection. Choisis-les de nouveau : les morceaux déjà envoyés seront repris depuis le serveur.");
          return;
        }
        throw new Error("Les fichiers choisis ne sont plus disponibles.");
      }
      await upload(files.files, source.id);
      if (files.skipped.length) setNotice((prev) => [prev, formatSkippedNotice(files.skipped)].filter(Boolean).join(" · "));
    } catch (e) { setErr(`Reprise impossible : ${(e as Error).message}`); }
  };

  useEffect(() => {
    // Reprise automatique demandée depuis le centre de transferts : elle ne
    // doit jamais rester silencieuse. Si l'accès n'est pas déjà accordé, on
    // l'explique et on laisse le bouton du bandeau demander l'autorisation
    // (geste utilisateur requis par le navigateur) ou rechoisir la source.
    if (!autoResume || autoResumeStarted.current) return;
    if (savedSourcePermission === "loading") return;
    if (!savedSource || savedSourcePermission === "missing") {
      setNotice("Cette reprise date d’une sélection sans accès persistant. Choisis la même source : les fichiers déjà envoyés ne seront pas renvoyés, et les morceaux déjà reçus par le serveur seront repris là où ils s’étaient arrêtés.");
      return;
    }
    if (savedSourcePermission === "granted") {
      autoResumeStarted.current = true;
      void resumeSavedTransfer(false);
      return;
    }
    if (savedSourcePermission === "prompt") {
      setNotice(`Pour reprendre l’envoi sans rechoisir les fichiers, clique sur « Autoriser et reprendre ». ${PERSISTENT_PERMISSION_HINT}`);
      return;
    }
    setResumeNeedsReselect(true);
    setErr("L’accès aux fichiers a été refusé. Choisis à nouveau la source : les morceaux déjà envoyés seront repris depuis le serveur.");
  }, [autoResume, savedSource, savedSourcePermission]);

  const create = async () => {
    const name = safeName(createName);
    if (!name) { setErr("Choisis un nom valide."); return; }
    const extension = createFormat === "video" ? ".videoscribe" : ".docx";
    const path = createKind === "folder" ? join(dir, name) : join(dir, `${name}${extension}`);
    await run(async () => {
      if (createKind === "folder") await A.mkdir({ scope, path });
      else if (createFormat === "video") await A.write({ scope, path }, JSON.stringify({ schemaVersion: 1, editor: "openreel", project: null }));
      else await A.write({ scope, path }, await wordDocumentToDocx(await createBlankWordDocument()));
      setCreateKind(null); setCreateName("");
      onOpen({ loc: { scope, path }, name: path.split("/").pop()!, canWrite });
    });
  };

  const sendCorrection = async (path: string) => {
    try {
      const previous = (await A.shares()).outgoing.find((s) => s.path === path);
      await A.share(path, previous?.with || [], true, previous?.mode || "view", true);
      setNotice("Document envoyé à l’enseignant pour correction ✓");
      await refresh();
    } catch (e) { setErr((e as Error).message); }
  };

  const removeEntry = async (entry: Entry, path: string) => {
    // Supprimer un fichier envoyé en correction ou partagé en collaboration
    // retire aussi la soumission / le partage côté serveur : on le dit
    // clairement avant de confirmer, au lieu de bloquer la suppression.
    if (me.role === "user" && scope === "me") {
      try {
        const outgoing = (await A.shares()).outgoing;
        const affected = outgoing.filter((s) => s.path === path || s.path.startsWith(`${path}/`));
        const teacher = affected.some((s) => s.toTeacher);
        const collabNames = [...new Set(affected.flatMap((s) => s.withNames || []))];
        const lines = [`Supprimer « ${entry.name} » ?`];
        if (teacher) lines.push("La soumission en correction sera aussi retirée : l’enseignant ne verra plus ce document.");
        if (collabNames.length) lines.push(`Le partage en collaboration avec ${collabNames.join(", ")} sera aussi retiré : ces personnes ne verront plus ce document.`);
        if (!await confirm({ title: "Supprimer ce fichier ?", message: lines.join("\n\n"), confirmLabel: "Supprimer", danger: true })) return;
      } catch {
        // Si la vérification échoue, on demande la confirmation simple :
        // le serveur reste le garde-fou.
        if (!await confirm({ title: "Supprimer ce fichier ?", message: `Supprimer « ${entry.name} » ?`, confirmLabel: "Supprimer", danger: true })) return;
      }
      let withdrawn = 0;
      await run(async () => { withdrawn = (await A.del({ scope, path })).withdrawnShares || 0; });
      if (withdrawn) setNotice(`« ${entry.name} » supprimé. La soumission en correction et/ou le partage en collaboration ${withdrawn > 1 ? "ont aussi été retirés" : "a aussi été retiré"}.`);
      return;
    }
    if (await confirm({ title: "Supprimer ce fichier ?", message: `Supprimer « ${entry.name} » ?`, confirmLabel: "Supprimer", danger: true })) void run(() => A.del({ scope, path }));
  };

  const filtered = useMemo(() => list.filter((e) => e.name.toLocaleLowerCase("fr").includes(query.toLocaleLowerCase("fr"))), [list, query]);
  const crumbs = dir ? dir.split("/") : [];
  const place = scope === "shared" ? "Tronc commun" : "Mon espace personnel";
  const overallProgress = progress?.totalBytes ? Math.min(100, Math.round(progress.bytesDone / progress.totalBytes * 100)) : progress?.percent || 0;
  const resumableTransfer = transfer && transfer.status !== "active" && transfer.status !== "complete" && transfer.scope === scope && transfer.dir === dir ? transfer : null;
  // Sans sélecteur persistant (version bureau Tauri, Safari),
  // la source ne peut pas être mémorisée : le bandeau doit le dire et
  // proposer la re-sélection avec reprise des morceaux serveur. Dans
  // Tauri, le sélecteur persistant est désactivé exprès (voir
  // transfer-source.ts) : la WebView Chromium y afficherait la fenêtre
  // native de permission du navigateur, sans réglage « à chaque visite ».
  const resumablePersistentPicker = resumableTransfer?.mode === "folder" ? supportsPersistentFolderPicker() : supportsPersistentFilePicker();
  // La source mémorisée n'est utilisable que si le sélecteur persistant
  // existe dans cette fenêtre : sinon, même mémorisée, elle ne peut pas
  // être relue par ses handles et le bandeau doit proposer de rechoisir.
  const savedSourceUsable = !!savedSource && !resumeNeedsReselect && resumablePersistentPicker;
  const recoveryText = savedSourceUsable
    ? savedSourcePermission === "prompt"
      ? `« ${savedSource?.name} » est mémorisé. Reprends l’envoi sans rechoisir les fichiers. ${PERSISTENT_PERMISSION_HINT}`
      : `« ${savedSource?.name} » est mémorisé. Reprends l’envoi sans rechoisir les fichiers.`
    : resumablePersistentPicker
      ? "Cette ancienne sélection ne peut pas être retrouvée. Choisis la source une dernière fois pour activer la reprise automatique."
      : "Dans cette version, la source ne peut pas être mémorisée. Rechoisis le dossier ou les fichiers : les morceaux déjà envoyés seront repris depuis le serveur, sans tout renvoyer.";
  const subtitle = scope === "shared"
    ? "Espace commun de la feuille d’appel · les droits dépendent des réglages de l’enseignant."
    : "Tes fichiers restent privés tant que tu ne les partages pas.";

  return <div className={`workspace ${drag ? "drag" : ""}`} onDragOver={(e) => { if (canWrite) { e.preventDefault(); setDrag(true); } }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); if (canWrite) void upload(e.dataTransfer.files); }}>
    <section className="workspace-main">
      <div className="workspace-heading">
        <div><div className="eyebrow">{me.sheetName} <span>›</span> {place}</div><h1>{place}</h1><p>{subtitle}</p></div>
        <div className="workspace-actions">
          {canWrite && <button disabled={confirming || uploading} onClick={() => { setCreateKind("folder"); setCreateName(""); }}><FolderPlus size={16} /> Nouveau dossier</button>}
          {canWrite && <button disabled={confirming || uploading} onClick={() => void chooseFolder()}>{uploading ? <LoaderCircle className="spin" size={16} /> : <Folder size={16} />} Importer un dossier</button>}
          {canWrite && <button disabled={confirming || uploading} onClick={() => void chooseFiles()}>{uploading ? <LoaderCircle className="spin" size={16} /> : <Upload size={16} />} Importer</button>}
          {canWrite && <button className="primary" onClick={() => { setCreateFormat("word"); setCreateKind("document"); setCreateName(""); }}><Plus size={17} /> Créer</button>}
          <input ref={input} type="file" multiple hidden onChange={(e) => { if (e.target.files) { setResumeNeedsReselect(false); void upload(e.target.files).then(() => { e.target.value = ""; }); } }} />
          <input ref={folderInput} type="file" multiple hidden onChange={(e) => { if (e.target.files) { setResumeNeedsReselect(false); void upload(e.target.files).then(() => { e.target.value = ""; }); } }} />
        </div>
      </div>
      <div className="workspace-location">
        <div className="breadcrumbs"><button onClick={() => setDir("")}>{scope === "shared" ? "Tronc commun" : "Mon espace"}</button>
          {crumbs.map((c, i) => <span key={i}><span className="crumb-sep">/</span><button onClick={() => setDir(crumbs.slice(0, i + 1).join("/"))}>{c}</button></span>)}</div>
        <label className="search-box"><Search size={16} /><input aria-label="Rechercher dans ce dossier" placeholder="Rechercher dans ce dossier…" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
      </div>
      {resumableTransfer && <div className="workspace-alert transfer-recovery-banner"><span><b>Transfert à reprendre</b><small>{recoveryText}</small></span><button disabled={savedSourcePermission === "loading" || confirming || uploading} onClick={() => savedSourceUsable ? void resumeSavedTransfer(true) : resumableTransfer.mode === "folder" ? void chooseFolder() : void chooseFiles()}>{uploading ? "Import en cours…" : savedSourcePermission === "loading" ? "Recherche des fichiers…" : savedSourceUsable ? savedSourcePermission === "granted" ? "Reprendre" : "Autoriser et reprendre" : resumableTransfer.mode === "folder" ? "Choisir le dossier" : "Choisir les fichiers"}</button><button aria-label="Ne plus proposer cette reprise" title="Ne plus proposer cette reprise" onClick={clearTransfer}><X size={15} /></button></div>}
      {progress && <div className={`upload-progress ${progress.error ? "has-error" : ""}`}>
        <div className="upload-progress-icon">{progress.error ? <X size={17} /> : progress.percent === null ? <LoaderCircle className="spin" size={17} /> : <Upload size={17} />}</div>
        <div className="upload-progress-body"><div><b>{progress.error || progress.name}</b><span>{progress.phase} · {progress.index + 1}/{progress.total}</span></div><div className="progress-track"><i className={progress.percent === null ? "indeterminate" : ""} style={progress.percent === null ? undefined : { width: `${overallProgress}%` }} /></div></div>
        <span className="progress-percent">{progress.percent === null ? "…" : `${overallProgress}%`}<small>{fmtSize(progress.bytesDone)} / {fmtSize(progress.totalBytes)}</small></span>
        {uploadAbort.current ? <button className="pause-upload" onClick={pauseTransfer}>Mettre en pause</button> : <button aria-label="Fermer l’avancement" onClick={() => { setProgress(null); clearTransfer(); }}><X size={16} /></button>}
      </div>}
      {sizeNotice && <div className="workspace-alert transfer-recovery-banner" role="status"><span><b>Taille des dossiers indisponible</b><small>{sizeNotice}</small></span><button aria-label="Fermer" onClick={() => setSizeNotice("")}><X size={15} /></button></div>}
      {err && <div className="workspace-alert error">{err}<button onClick={() => setErr("")}><X size={15} /></button></div>}
      {notice && <div className="workspace-alert success">{notice}<button onClick={() => setNotice("")}><X size={15} /></button></div>}
      <div className="file-list-head"><div><b>Fichiers et dossiers</b><span>{filtered.length} élément{filtered.length !== 1 ? "s" : ""}</span></div><span className="muted">{canWrite ? "Modification autorisée" : "Lecture seule"}</span></div>
      <div className="file-list-columns" aria-hidden="true"><div><span>Nom</span><span>Taille</span><span>Modifié</span><span /></div><span>Actions</span></div>
      <div className="file-list">
        {dir && <div className="file-row-wrap parent-row-wrap"><button className="file-row parent-row" onClick={() => setDir(parent(dir))}><span className="file-name"><span className="file-icon folder"><Folder size={19} /></span><b>Dossier parent</b></span><span className="muted">—</span><span className="muted">Revenir</span><span className="row-chevron">‹</span></button><div className="file-row-actions" aria-hidden="true" /></div>}
        {filtered.map((entry) => {
          const path = join(dir, entry.name);
          const sizeKey = `${scope}:${path}`;
          const folderSize = folderSizes[sizeKey];
          const openable = entry.type === "file";
          const documentFile = isDoc(entry.name) || isWordDocument(entry.name);
          const shareable = scope === "me" && entry.type === "file" && (documentFile || isVideoProject(entry.name));
          return <div key={entry.name} className="file-row-wrap">
            <button className="file-row" onClick={() => void openEntry(entry, path)}>
              <span className="file-name"><FileIcon entry={entry} /><span><b>{prettyName(entry.name)}</b><small>{entry.type === "dir" ? "Dossier" : isWordDocument(entry.name) ? "WordScribe · DOCX éditable" : ext(entry.name).toUpperCase()}</small></span></span>
              <span className="muted file-size-value">{entry.type === "file" ? fmtSize(entry.size || 0) : folderSize ? <>{fmtSize(folderSize.size)}<small>{folderSize.files} fichier{folderSize.files === 1 ? "" : "s"}</small></> : folderSizeLoading[sizeKey] ? "Calcul…" : "—"}</span>
              <span className="muted">{fmtDate(entry.mtime)}</span><span className="row-chevron">›</span>
            </button>
            <div className="file-row-actions" onClick={(e) => e.stopPropagation()}>
              {entry.type === "dir" && <button className="folder-size-action" disabled={folderSizeLoading[sizeKey]} title={folderSize ? "Recalculer la taille du dossier" : "Calculer la taille du dossier"} aria-label={`${folderSize ? "Recalculer" : "Calculer"} la taille de ${prettyName(entry.name)}`} onClick={() => void calculateFolderSize(path)}><HardDrive size={16} /></button>}
              {isWordDocument(entry.name) && me.role === "user" && scope === "me" && <button className="send-correction" title="Envoyer à l’enseignant pour correction" aria-label={`Envoyer ${prettyName(entry.name)} à l’enseignant pour correction`} onClick={() => void sendCorrection(path)}><Send size={15} /><span>Envoyer à correction</span></button>}
              {(shareable || canWrite) && <details className="file-action-menu">
                <summary aria-label={`Actions pour ${prettyName(entry.name)}`} title="Autres actions"><MoreHorizontal size={19} /></summary>
                <div className="file-action-popover">
                  {shareable && <button onClick={(e) => { e.currentTarget.closest("details")?.removeAttribute("open"); setSharing(path); }}><Share2 size={15} />Partager</button>}
                  {canWrite && <button disabled={prompting} onClick={async (e) => { e.currentTarget.closest("details")?.removeAttribute("open"); const n = await prompt({ title: "Renommer", message: "Nouveau nom ou chemin", initialValue: path, confirmLabel: "Renommer" }); if (n && n !== path) void run(() => A.move({ scope, path }, n)); }}>↗ Renommer</button>}
                  {canWrite && <button className="delete-action" onClick={(e) => { e.currentTarget.closest("details")?.removeAttribute("open"); void removeEntry(entry, path); }}><Trash2 size={15} />Supprimer</button>}
                </div>
              </details>}
            </div>
          </div>;
        })}
        {!filtered.length && <div className="empty-files"><div className="empty-illustration"><Folder size={30} /></div><b>{query ? "Aucun résultat" : "Ce dossier est encore vide"}</b><p>{query ? "Essaie un autre nom de fichier." : canWrite ? "Ajoute des fichiers ou crée un document pour commencer." : "Les éléments ajoutés au tronc commun apparaîtront ici."}</p>{canWrite && !query && <div><button onClick={() => { setCreateFormat("word"); setCreateKind("document"); setCreateName(""); }}><Plus size={16} /> Créer un document</button><button onClick={() => void chooseFiles()}><Upload size={16} /> Importer des fichiers</button><button onClick={() => void chooseFolder()}><Folder size={16} /> Importer un dossier</button></div>}</div>}
      </div>
      {!canWrite && scope === "shared" && <p className="workspace-footnote">Cet emplacement est en lecture seule. L’enseignant peut ouvrir l’écriture sur des dossiers précis.</p>}
      {sharing && <ShareDialog path={sharing} onClose={() => setSharing(null)} />}
      {createKind && <div className="modal" onClick={() => setCreateKind(null)}><div className="box create-box" onClick={(e) => e.stopPropagation()}>
        <div className="create-modal-heading"><div className="create-modal-icon">{createKind === "folder" ? <FolderPlus size={21} /> : <Plus size={21} />}</div><div><h2>{createKind === "folder" ? "Créer un dossier" : "Nouveau contenu"}</h2><p>{createKind === "folder" ? "Range tes fichiers dans un dossier." : "Choisis le format adapté à ton travail."}</p></div><button aria-label="Fermer" onClick={() => setCreateKind(null)}><X size={17} /></button></div>
        <label className="create-name-label">Nom<input autoFocus value={createName} placeholder={createKind === "folder" ? "Ex. recherches" : createFormat === "video" ? "Ex. reportage" : "Ex. Article sur le climat"} onChange={(e) => setCreateName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void create(); }} /></label>
        {createKind === "document" && <div className="doc-type-options">
          <button type="button" className={`doc-type-option ${createFormat === "word" ? "selected" : ""}`} aria-pressed={createFormat === "word"} onClick={() => setCreateFormat("word")}><span className="type-option-icon text"><FileText size={22} /></span><span><b>Document WordScribe</b><small>DOCX · sauvegarde et historique</small></span><span className="type-radio" /></button>
          <button type="button" className={`doc-type-option ${createFormat === "video" ? "selected" : ""}`} aria-pressed={createFormat === "video"} onClick={() => setCreateFormat("video")}><span className="type-option-icon video"><Film size={22} /></span><span><b>Montage vidéo OpenReel</b><small>Vidéo, audio et images · projet .videoscribe</small></span><span className="type-radio" /></button>
        </div>}
        <div className="create-modal-actions"><button onClick={() => setCreateKind(null)}>Annuler</button><button className="primary" disabled={!createName.trim()} onClick={() => void create()}>{createKind === "folder" ? "Créer le dossier" : "Créer et ouvrir"}</button></div>
      </div></div>}
      {dialog}
      {promptDialog}
    </section>
  </div>;
}
