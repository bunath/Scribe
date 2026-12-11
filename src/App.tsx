import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { A, hasToken, logout, rememberSheetName, type Loc, type Me } from "./api";
import Admin from "./Admin";
import Corrections from "./Corrections";
import Editor from "./Editor";
import Files from "./Files";
import Login from "./Login";
import SharedWithMe from "./SharedWithMe";
import StartupScreen from "./StartupScreen";
import { checkForUpdate } from "./update";
import Viewer from "./Viewer";
import { isDoc, isWordDoc } from "./util";

type Tab = "me" | "shared" | "incoming" | "corrections" | "admin";
type ServerStatus = "checking" | "online" | "offline";
export type Open = { loc: Loc; name: string; canWrite: boolean };

const WordCanvasEditor = lazy(() => import("./WordCanvasEditor"));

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
    if (startup) {
      setStartupStage("splash");
      await new Promise((resolve) => window.setTimeout(resolve, 650));
      setStartupStage("checking");
    }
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
    } finally { setChecking(false); setBooted(true); }
  }, [load]);
  const retryServer = useCallback(() => { void connectServer(); }, [connectServer]);
  useEffect(() => {
    void connectServer(true);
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

  if (!booted || (checking && !me)) return <StartupScreen stage={startupStage} />;
  if (!me) return <Login onDone={load} serverStatus={serverStatus} serverError={serverError} onRetry={retryServer} />;

  const tabs: [Tab, string][] = me.role === "admin"
    ? [["corrections", "Corrections"], ["shared", "Tronc commun"], ["admin", "Administration"]]
    : [["me", "Mes dossiers"], ["incoming", "Partagés avec moi"], ["shared", "Tronc commun"]];
  const go = (t: Tab) => { setTab(t); setOpen(null); };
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
        {open ? (
          <Suspense fallback={<div className="center">Chargement de l’éditeur…</div>}>
            {isWordDoc(open.name)
              ? <WordCanvasEditor key={JSON.stringify(open.loc)} me={me} open={open} onClose={backToFiles} />
              : isDoc(open.name)
              ? <Editor key={JSON.stringify(open.loc)} me={me} open={open} onClose={backToFiles} />
              : <Viewer open={open} onClose={backToFiles} />}
          </Suspense>
        ) : tab === "me" ? <Files key="me" me={me} scope="me" onOpen={openFile} />
          : tab === "shared" ? <Files key="sh" me={me} scope="shared" onOpen={openFile} />
          : tab === "incoming" ? <SharedWithMe onOpen={openFile} />
          : tab === "corrections" ? <Corrections onOpen={openFile} />
          : <Admin />}
      </main>
    </div>
  );
}
