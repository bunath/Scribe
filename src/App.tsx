import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { A, hasToken, logout, rememberSheetName, type Loc, type Me } from "./api";
import StartupScreen from "./StartupScreen";
import TransferCenter from "./TransferCenter";
import { checkForUpdate } from "./update";
import { getTransferSnapshot, markTransferOffline, useTransferSnapshot } from "./transfer-store";
import { isWordDocument } from "./util";

type Tab = "me" | "shared" | "incoming" | "corrections" | "admin" | "downloads";
type ServerStatus = "checking" | "online" | "offline";
export type Open = { loc: Loc; name: string; canWrite: boolean; ownerName?: string };

/** Budget réseau du démarrage (issue #2) : le premier écran (login ou app)
 *  apparaît au plus 2 s après le lancement, même si la restauration de
 *  session est toujours en cours. La connexion continue en arrière-plan et
 *  bascule vers l'app ou l'état hors ligne quand elle se termine. */
const BOOT_NETWORK_BUDGET_MS = 2_000;

const WordCanvasEditor = lazy(() => import("./WordCanvasEditor"));
const Admin = lazy(() => import("./Admin"));
const Corrections = lazy(() => import("./Corrections"));
const Files = lazy(() => import("./Files"));
const Login = lazy(() => import("./Login"));
const SharedWithMe = lazy(() => import("./SharedWithMe"));
const Viewer = lazy(() => import("./Viewer"));
// Écrans secondaires (issue #2) : chargés à la demande uniquement, comme les
// autres écrans. Seuls StartupScreen et TransferCenter restent synchrones.
const TransferDetails = lazy(() => import("./TransferDetails"));
const ServerOfflineScreen = lazy(() => import("./ServerOfflineScreen"));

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
    // LANCEMENT 2 (filet de sécurité) : la fenêtre doit être visible dès
    // que React est monté. Le plugin window-state ne restaure plus la
    // visibilité (cf. main.rs), mais show() reste sans effet sur une
    // fenêtre déjà visible et couvre tout autre état masqué restauré
    // (ex. fermeture vers le tray sur une ancienne version).
    if (!desktop) return;
    let cancelled = false;
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
      if (!cancelled) void getCurrentWindow().show().catch(() => {});
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [desktop]);
  useEffect(() => {
    void connectServer(true);
    // Let the login screen appear while health checks run in the background.
    const timer = window.setTimeout(() => {
      setBooted(true);
      if (!hasToken()) setInitialConnectionDone(true);
    }, 120);
    // Échéance de démarrage (issue #2) : passé ce délai, le premier écran
    // s'affiche quoi qu'il arrive — connectServer continue en arrière-plan.
    const bootDeadline = window.setTimeout(() => {
      performance.mark("scribe:boot-deadline");
      setInitialConnectionDone(true);
    }, BOOT_NETWORK_BUDGET_MS);
    return () => { window.clearTimeout(timer); window.clearTimeout(bootDeadline); };
  }, [connectServer]);
  useEffect(() => {
    if (!booted) return;
    requestAnimationFrame(() => {
      performance.mark("scribe:app-visible");
      performance.mark("scribe:first-interactive");
      if (performance.getEntriesByName("scribe:preboot-painted").length) {
        performance.measure("scribe:preboot-to-app-visible", "scribe:preboot-painted", "scribe:app-visible");
        performance.measure("scribe:preboot-to-first-interactive", "scribe:preboot-painted", "scribe:first-interactive");
      }
      if (import.meta.env.DEV) {
        console.info("[scribe:startup]", performance.getEntriesByType("measure").filter((m) => m.name.startsWith("scribe:")).map((m) => `${m.name}=${Math.round(m.duration)}ms`).join(" "));
      }
    });
    // Issue #2 : la vérification de mise à jour n'a rien à faire dans les
    // premières secondes — elle attend que le navigateur soit inactif
    // (repli : 10 s) et que la fenêtre soit visible.
    const checkUpdate = () => { if (document.visibilityState === "visible") void checkForUpdate((v) => confirm(`Une nouvelle version (${v}) de Scribe est disponible. L'installer maintenant ?`)); };
    let idleId: number | undefined;
    let fallback: number | undefined;
    if (typeof window.requestIdleCallback === "function") {
      idleId = window.requestIdleCallback(checkUpdate, { timeout: 10_000 });
    } else {
      fallback = window.setTimeout(checkUpdate, 10_000);
    }
    return () => {
      if (idleId !== undefined) window.cancelIdleCallback?.(idleId);
      if (fallback !== undefined) window.clearTimeout(fallback);
    };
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
  if (serverStatus === "offline") return <div className="app"><Suspense fallback={<StartupScreen stage="checking" />}><ServerOfflineScreen error={serverError} onRetry={retryServer} /></Suspense></div>;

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
