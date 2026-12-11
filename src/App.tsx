import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { A, hasToken, logout, rememberSheetName, type Loc, type Me } from "./api";
import StartupScreen from "./StartupScreen";
import TransferCenter from "./TransferCenter";
import { checkForUpdate } from "./update";
import { getTransferSnapshot } from "./transfer-store";
import { isDoc, isWordDoc } from "./util";

type Tab = "me" | "shared" | "incoming" | "corrections" | "admin";
type ServerStatus = "checking" | "online" | "offline";
export type Open = { loc: Loc; name: string; canWrite: boolean };

const WordCanvasEditor = lazy(() => import("./WordCanvasEditor"));
const Admin = lazy(() => import("./Admin"));
const Corrections = lazy(() => import("./Corrections"));
const Editor = lazy(() => import("./Editor"));
const Files = lazy(() => import("./Files"));
const Login = lazy(() => import("./Login"));
const SharedWithMe = lazy(() => import("./SharedWithMe"));
const Viewer = lazy(() => import("./Viewer"));

export default function App() {
  const desktop = isTauri();
  const [me, setMe] = useState<Me | null>(null);
  const [checking, setChecking] = useState(hasToken());
  const [booted, setBooted] = useState(false);
  const [startupStage, setStartupStage] = useState<"splash" | "checking">("splash");
  const [serverStatus, setServerStatus] = useState<ServerStatus>("checking");
  const [serverError, setServerError] = useState("");
  const [tab, setTab] = useState<Tab>("me");
  const [open, setOpen] = useState<Open | null>(null);
  const [resumeTarget, setResumeTarget] = useState<{ scope: "me" | "shared"; dir: string; serial: number } | null>(null);
  const openFile = useCallback((file: Open) => setOpen(file), []);

  const load = useCallback(async () => {
    setChecking(true);
    try {
      const m = await A.me();
      if (m.mustReset) throw new Error("Une réinitialisation du mot de passe est nécessaire.");
      rememberSheetName(m.sheetName); setMe(m); setTab(m.role === "admin" ? "corrections" : "me");
    } catch (error) { logout(); setMe(null); throw error; }
    finally { setChecking(false); }
  }, []);
  const connectServer = useCallback(async (startup = false) => {
    setServerStatus("checking"); setServerError("");
    if (startup) setStartupStage("checking");
    try {
      await A.health();
      setServerStatus("online");
      if (hasToken()) {
        try { await load(); }
        catch (error) {
          const message = (error as Error).message;
          if (/injoignable|ne répond pas/i.test(message)) { setServerStatus("offline"); setServerError(message); }
        }
      }
    } catch (error) {
      setServerStatus("offline"); setServerError((error as Error).message);
      if (hasToken()) { logout(); setMe(null); }
    } finally { setChecking(false); }
  }, [load]);
  const retryServer = useCallback(() => { void connectServer(); }, [connectServer]);
  useEffect(() => {
    void connectServer(true);
    const timer = window.setTimeout(() => setBooted(true), 650);
    return () => window.clearTimeout(timer);
  }, [connectServer]);
  useEffect(() => {
    if (!booted) return;
    requestAnimationFrame(() => {
      performance.mark("scribe:app-visible");
      if (performance.getEntriesByName("scribe:preboot-painted").length) {
        performance.measure("scribe:preboot-to-app-visible", "scribe:preboot-painted", "scribe:app-visible");
      }
    });
    const timer = window.setTimeout(() => { void checkForUpdate((v) => confirm(`Une nouvelle version (${v}) de Scribe est disponible. L'installer maintenant ?`)); }, 2_500);
    return () => window.clearTimeout(timer);
  }, [booted]);

  if (!booted) return <StartupScreen stage={startupStage} />;
  if (!me) return <Suspense fallback={<StartupScreen stage="checking" />}><Login onDone={load} serverStatus={serverStatus} serverError={serverError} onRetry={retryServer} /></Suspense>;

  const tabs: [Tab, string][] = me.role === "admin"
    ? [["corrections", "Corrections"], ["shared", "Tronc commun"], ["admin", "Administration"]]
    : [["me", "Mes dossiers"], ["incoming", "Partagés avec moi"], ["shared", "Tronc commun"]];
  const go = (t: Tab) => { setTab(t); setOpen(null); setResumeTarget(null); };
  const resumeTransfer = (scope: "me" | "shared") => {
    const pending = getTransferSnapshot();
    setTab(scope); setOpen(null);
    setResumeTarget({ scope, dir: pending?.scope === scope ? pending.dir : "", serial: Date.now() });
  };
  const backToFiles = () => setOpen(null);
  const signOut = () => { if (me?.sheetName) rememberSheetName(me.sheetName); logout(); setMe(null); setOpen(null); };
  const wordFocus = !!open && isWordDoc(open.name);

  return (
    <div className={`${desktop ? "app desktop-app" : "app"}${wordFocus ? " app-word-focus" : ""}`}>
      {!wordFocus && <header className={desktop ? "app-titlebar desktop-titlebar" : "app-titlebar"}>
        <b className="brand">Martinews <span>Scribe</span></b>
        <nav>{tabs.map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => go(k)}>{l}</button>)}</nav>
        <span className="grow" />
        <span className="muted">{me.name} · {me.sheetName}</span>
        <button onClick={signOut}>Déconnexion</button>
      </header>}
      <main className={wordFocus ? "word-focus-main" : ""}>
        <Suspense fallback={<div className="center">Chargement de Scribe…</div>}>
          {open ? (
            isWordDoc(open.name)
              ? <WordCanvasEditor key={JSON.stringify(open.loc)} me={me} open={open} onClose={backToFiles} />
              : isDoc(open.name)
              ? <Editor key={JSON.stringify(open.loc)} me={me} open={open} onClose={backToFiles} />
              : <Viewer open={open} onClose={backToFiles} />
          ) : tab === "me" ? <Files key={resumeTarget?.scope === "me" ? `me-${resumeTarget.serial}` : "me"} initialDir={resumeTarget?.scope === "me" ? resumeTarget.dir : ""} me={me} scope="me" onOpen={openFile} />
          : tab === "shared" ? <Files key={resumeTarget?.scope === "shared" ? `sh-${resumeTarget.serial}` : "sh"} initialDir={resumeTarget?.scope === "shared" ? resumeTarget.dir : ""} me={me} scope="shared" onOpen={openFile} />
          : tab === "incoming" ? <SharedWithMe onOpen={openFile} />
          : tab === "corrections" ? <Corrections onOpen={openFile} />
          : <Admin />}
        </Suspense>
      </main>
      <TransferCenter onResume={resumeTransfer} />
    </div>
  );
}
