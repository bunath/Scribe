import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { A, hasToken, logout, rememberSheetName, type Loc, type Me } from "./api";
import StartupScreen from "./StartupScreen";
import TransferCenter from "./TransferCenter";
import TransferDetails from "./TransferDetails";
import ServerOfflineScreen from "./ServerOfflineScreen";
import { checkForUpdate } from "./update";
import { getTransferSnapshot, markTransferOffline, useTransferSnapshot } from "./transfer-store";
import { isWordDocument } from "./util";

type Tab = "me" | "shared" | "incoming" | "corrections" | "admin" | "downloads";
type ServerStatus = "checking" | "online" | "offline";
export type Open = { loc: Loc; name: string; canWrite: boolean };

const WordCanvasEditor = lazy(() => import("./WordCanvasEditor"));
const Admin = lazy(() => import("./Admin"));
const Corrections = lazy(() => import("./Corrections"));
const Files = lazy(() => import("./Files"));
const Login = lazy(() => import("./Login"));
const SharedWithMe = lazy(() => import("./SharedWithMe"));
const Viewer = lazy(() => import("./Viewer"));

export default function App() {
  const desktop = isTauri();
  const [me, setMe] = useState<Me | null>(null);
  const [checking, setChecking] = useState(hasToken());
  const [booted, setBooted] = useState(false);
  const [initialConnectionDone, setInitialConnectionDone] = useState(false);
  const [startupStage, setStartupStage] = useState<"splash" | "checking">("splash");
  const [serverStatus, setServerStatus] = useState<ServerStatus>("checking");
  const [serverError, setServerError] = useState("");
  const [tab, setTab] = useState<Tab>("me");
  const [open, setOpen] = useState<Open | null>(null);
  const [resumeTarget, setResumeTarget] = useState<{ scope: "me" | "shared"; dir: string; serial: number; autoResume: boolean } | null>(null);
  const transfer = useTransferSnapshot();
  const meRef = useRef(me);
  meRef.current = me;
  const openFile = useCallback((file: Open) => setOpen(file), []);

  const load = useCallback(async () => {
    setChecking(true);
    try {
      const m = await A.me();
      if (m.mustReset) throw new Error("Une réinitialisation du mot de passe est nécessaire.");
      rememberSheetName(m.sheetName); setMe(m); setTab(m.role === "admin" ? "corrections" : "me");
    } catch (error) {
      const status = (error as Error & { status?: number }).status;
      const message = (error as Error).message;
      if (status === 401 || status === 403 || /réinitialisation du mot de passe/i.test(message)) { logout(); setMe(null); }
      throw error;
    }
    finally { setChecking(false); }
  }, []);
  const connectServer = useCallback(async (startup = false) => {
    setServerStatus("checking");
    setServerError("");
    if (startup) setStartupStage("checking");
    let restoredSession = false;
    try {
      if (hasToken() && !meRef.current) {
        try { await load(); }
        catch (error) {
          const message = (error as Error).message;
          const status = (error as Error & { status?: number }).status;
          if ((status ?? 0) >= 500 || /injoignable|ne répond pas|connexion/i.test(message)) {
            setServerStatus("offline"); setServerError(message);
            return;
          }
          // A 401/403 still proves the server is reachable; show the login form.
          restoredSession = true;
        }
      }
      if (!restoredSession && !hasToken()) await A.health();
      setServerStatus("online");
    } catch (error) {
      setServerStatus("offline"); setServerError((error as Error).message);
    } finally { setChecking(false); if (startup) setInitialConnectionDone(true); }
  }, [load]);
  const retryServer = useCallback(() => { void connectServer(); }, [connectServer]);
  useEffect(() => {
    void connectServer(true);
    // Let the login screen appear while health checks run in the background.
    const timer = window.setTimeout(() => {
      setBooted(true);
      if (!hasToken()) setInitialConnectionDone(true);
    }, 120);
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

  useEffect(() => {
    if (!booted || !me) return;
    let active = true;
    let inFlight = false;
    const check = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        await A.health();
        if (active) { setServerStatus("online"); setServerError(""); }
      } catch (error) {
        if (active) {
          const message = (error as Error).message || "Le serveur Scribe ne répond pas.";
          setServerStatus("offline"); setServerError(message);
          markTransferOffline(message);
        }
      } finally { inFlight = false; }
    };
    const timer = window.setInterval(() => { void check(); }, 5_000);
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [booted, me]);

  if (!booted || (!initialConnectionDone && serverStatus === "checking")) return <StartupScreen stage={startupStage} />;
  if (!me) return <Suspense fallback={<StartupScreen stage="checking" />}><Login onDone={load} serverStatus={serverStatus} serverError={serverError} onRetry={retryServer} /></Suspense>;
  if (serverStatus === "offline") return <div className="app"><ServerOfflineScreen error={serverError} onRetry={retryServer} /></div>;

  const tabs: [Tab, string][] = me.role === "admin"
    ? [["corrections", "Corrections"], ["shared", "Tronc commun"], ["admin", "Administration"]]
    : [["me", "Mes dossiers"], ["incoming", "Partagés avec moi"], ["shared", "Tronc commun"]];
  if (transfer) tabs.push(["downloads", "Téléchargements"]);
  const go = (t: Tab) => { setTab(t); setOpen(null); setResumeTarget(null); };
  const resumeTransfer = (scope: "me" | "shared") => {
    const pending = getTransferSnapshot();
    setTab(scope); setOpen(null);
    setResumeTarget({ scope, dir: pending?.scope === scope ? pending.dir : "", serial: Date.now(), autoResume: true });
  };
  const openDownloads = () => { setTab("downloads"); setOpen(null); setResumeTarget(null); };
  const backToFiles = () => setOpen(null);
  const signOut = () => { if (me?.sheetName) rememberSheetName(me.sheetName); logout(); setMe(null); setOpen(null); };
  const wordFocus = !!open && isWordDocument(open.name);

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
            isWordDocument(open.name)
              ? <WordCanvasEditor key={JSON.stringify(open.loc)} me={me} open={open} onClose={backToFiles} />
              : <Viewer open={open} onClose={backToFiles} />
          ) : tab === "me" ? <Files key={resumeTarget?.scope === "me" ? `me-${resumeTarget.serial}` : "me"} initialDir={resumeTarget?.scope === "me" ? resumeTarget.dir : ""} autoResume={resumeTarget?.scope === "me" ? resumeTarget.autoResume : false} me={me} scope="me" onOpen={openFile} />
          : tab === "shared" ? <Files key={resumeTarget?.scope === "shared" ? `sh-${resumeTarget.serial}` : "sh"} initialDir={resumeTarget?.scope === "shared" ? resumeTarget.dir : ""} autoResume={resumeTarget?.scope === "shared" ? resumeTarget.autoResume : false} me={me} scope="shared" onOpen={openFile} />
          : tab === "incoming" ? <SharedWithMe onOpen={openFile} />
          : tab === "corrections" ? <Corrections onOpen={openFile} />
          : tab === "downloads" ? <TransferDetails onBack={() => go(me.role === "admin" ? "corrections" : "me")} onResume={resumeTransfer} />
          : <Admin />}
        </Suspense>
      </main>
      {tab !== "downloads" && <TransferCenter onResume={resumeTransfer} onDetails={openDownloads} />}
    </div>
  );
}
