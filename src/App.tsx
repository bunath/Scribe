import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { A, hasToken, logout, rememberSheetName, type Loc, type Me } from "./api";
import TransferCenter from "./TransferCenter";
import SplashScreen from "./SplashScreen";
import { checkForUpdate } from "./update";
import { getTransferSnapshot, markTransferOffline, shouldAutoResumeAfterServerReturn, useTransferSnapshot } from "./transfer-store";
import { downloadManager } from "./download-manager";
import { isWordDocument } from "./util";
import { useConfirm } from "./confirm-dialog";

type Tab = "me" | "shared" | "incoming" | "corrections" | "admin" | "downloads" | "settings";
type ServerStatus = "checking" | "online" | "offline";
export type Open = { loc: Loc; name: string; canWrite: boolean; ownerName?: string };

/** Premier écran utile dès que React est monté (voir Pieride) : ni le
 *  serveur ni la session ne bloquent l'affichage. La vérification du
 *  serveur et la restauration de session continuent en arrière-plan et
 *  basculent vers l'app, le login ou l'état hors ligne quand elles se
 *  terminent. Il n'y a plus d'écran de démarrage bloquant : l'ancien
 *  StartupScreen restait affiché pendant toute la vérification et donnait
 *  l'impression d'un démarrage long, alors que le blocage venait du réseau
 *  derrière lui. Avant React, c'est le pré-démarrage léger de index.html
 *  (sans asset, peint immédiatement) qui s'affiche — jamais un écran noir. */
const BOOT_DELAY_MS = 120;

const WordCanvasEditor = lazy(() => import("./WordCanvasEditor"));
const VideoEditor = lazy(() => import("./VideoEditor"));
const Admin = lazy(() => import("./Admin"));
const Corrections = lazy(() => import("./Corrections"));
const Files = lazy(() => import("./Files"));
const Login = lazy(() => import("./Login"));
const SharedWithMe = lazy(() => import("./SharedWithMe"));
const Settings = lazy(() => import("./Settings"));
const Viewer = lazy(() => import("./Viewer"));
// Écrans secondaires (issue #2) : chargés à la demande uniquement, comme les
// autres écrans. Seul TransferCenter reste synchrone.
const TransferDetails = lazy(() => import("./TransferDetails"));
const ServerOfflineScreen = lazy(() => import("./ServerOfflineScreen"));

export default function App() {
  const desktop = isTauri();
  const [me, setMe] = useState<Me | null>(null);
  const [, setChecking] = useState(hasToken());
  const [booted, setBooted] = useState(false);
  // Splashscreen (v1.1.0) : la vidéo de démarrage joue avant l'app, sans
  // jamais bloquer le démarrage (voir SplashScreen). La vérification du
  // serveur et la restauration de session tournent en parallèle, pendant
  // la vidéo : aucun temps perdu.
  const [splashDone, setSplashDone] = useState(false);
  const [serverStatus, setServerStatus] = useState<ServerStatus>("checking");
  const [serverError, setServerError] = useState("");
  const [tab, setTab] = useState<Tab>("me");
  const [open, setOpen] = useState<Open | null>(null);
  const [resumeTarget, setResumeTarget] = useState<{ scope: "me" | "shared"; dir: string; serial: number; autoResume: boolean } | null>(null);
  const transfer = useTransferSnapshot();
  const meRef = useRef(me);
  meRef.current = me;
  const openFile = useCallback((file: Open) => setOpen(file), []);
  const { confirm, dialog } = useConfirm();
  // Reprise d'un import après coupure serveur (déc. 2026) : le contrôle
  // de santé ci-dessous relance la reprise quand le serveur revient —
  // il faut savoir qu'on sort d'une coupure, et ne pas le faire pendant
  // qu'un document est ouvert (la reprise changerait d'onglet).
  const serverWasOffline = useRef(false);
  const openRef = useRef<Open | null>(null);
  openRef.current = open;
  const resumeTransfer = (scope: "me" | "shared") => {
    const pending = getTransferSnapshot();
    setTab(scope); setOpen(null);
    setResumeTarget({ scope, dir: pending?.scope === scope ? pending.dir : "", serial: Date.now(), autoResume: true });
  };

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
  const connectServer = useCallback(async () => {
    setServerStatus("checking");
    setServerError("");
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
    } finally { setChecking(false); }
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
    void connectServer();
    // Premier écran utile dès que React est monté : on n'attend plus la
    // fin de la vérification serveur/session (elle continue en arrière-plan).
    const timer = window.setTimeout(() => {
      setBooted(true);
    }, BOOT_DELAY_MS);
    return () => { window.clearTimeout(timer); };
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
    const checkUpdate = () => { if (document.visibilityState === "visible") void checkForUpdate(async (v) => confirm({ title: "Nouvelle version disponible", message: `Une nouvelle version (${v}) de Scribe est disponible. L'installer maintenant ?`, confirmLabel: "Installer" })); };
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
  }, [booted, confirm]);

  useEffect(() => {
    if (!booted || !me) return;
    let active = true;
    let inFlight = false;
    const check = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        await A.health();
        if (active) {
          setServerStatus("online"); setServerError("");
          // Reprise auto d'un import arrêté par le serveur (déc. 2026) :
          // comme le ping à la minute pour les téléchargements, l'import
          // reprend tout seul quand le serveur revient, sans rester bloqué
          // en « Arrêté » — mais seulement si aucun document n'est ouvert
          // (la reprise change d'onglet) et si l'import a bien été arrêté
          // par le serveur, pas par une autre erreur (voir
          // shouldAutoResumeAfterServerReturn).
          if (serverWasOffline.current) {
            serverWasOffline.current = false;
            if (!openRef.current && shouldAutoResumeAfterServerReturn(getTransferSnapshot())) {
              const pending = getTransferSnapshot();
              if (pending) resumeTransfer(pending.scope);
            }
          }
        }
      } catch (error) {
        if (active) {
          const message = (error as Error).message || "Le serveur Scribe ne répond pas.";
          serverWasOffline.current = true;
          setServerStatus("offline"); setServerError(message);
          markTransferOffline(message);
        }
      } finally { inFlight = false; }
    };
    const timer = window.setInterval(() => { void check(); }, 5_000);
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    // Reprise réseau (déc. 2026) : au retour du réseau, on revérifie le
    // serveur tout de suite au lieu d'attendre le prochain contrôle (5 s).
    const onOnline = () => { void check(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("online", onOnline); };
  }, [booted, me]);

  if (!splashDone) return <SplashScreen onDone={() => setSplashDone(true)} />;
  if (!booted) return <div className="center">Chargement de Scribe…</div>;
  if (!me) return <Suspense fallback={<div className="center">Chargement de Scribe…</div>}><Login onDone={load} serverStatus={serverStatus} serverError={serverError} onRetry={retryServer} /></Suspense>;
  // Bug d'interface après reprise réseau (déc. 2026) : l'écran hors ligne
  // remplaçait TOUTE l'application, donc démontait le Viewer pendant
  // qu'un téléchargement continuait en arrière-plan — au retour, le Viewer
  // se remontait neuf et un second téléchargement pouvait démarrer sur le
  // même fichier. Tant qu'un téléchargement est en cours, on garde
  // l'application affichée avec un bandeau (voir plus bas) : le
  // téléchargement attend le retour du réseau et reprend tout seul.
  // L'écran hors ligne ne s'affiche que quand aucun téléchargement n'est actif.
  if (serverStatus === "offline" && !downloadManager.hasActiveDownload()) return <div className="app"><Suspense fallback={<div className="center">Chargement de Scribe…</div>}><ServerOfflineScreen error={serverError} onRetry={retryServer} /></Suspense></div>;

  const tabs: [Tab, string][] = me.role === "admin"
    ? [["corrections", "Corrections"], ["shared", "Tronc commun"], ["admin", "Administration"]]
    : [["me", "Mes dossiers"], ["incoming", "Partagés avec moi"], ["shared", "Tronc commun"]];
  if (transfer) tabs.push(["downloads", "Téléchargements"]);
  const go = (t: Tab) => { setTab(t); setOpen(null); setResumeTarget(null); };
  const openDownloads = () => { setTab("downloads"); setOpen(null); setResumeTarget(null); };
  const backToFiles = () => setOpen(null);
  const signOut = () => { if (me?.sheetName) rememberSheetName(me.sheetName); logout(); setMe(null); setOpen(null); };
  const wordFocus = !!open && isWordDocument(open.name);
  const videoFocus = !!open && open.name.toLowerCase().endsWith(".videoscribe");

  return (
    <div className={`${desktop ? "app desktop-app" : "app"}${wordFocus ? " app-word-focus" : ""}${videoFocus ? " app-video-focus" : ""}`}>
      {dialog}
      {serverStatus === "offline" && <div className="workspace-alert transfer-recovery-banner" role="status"><span><b>Serveur indisponible</b><small>La connexion au serveur est coupée — les transferts en cours reprendront automatiquement au retour du réseau.</small></span></div>}
      {!wordFocus && !videoFocus && <header className={desktop ? "app-titlebar desktop-titlebar" : "app-titlebar"}>
        <b className="brand">Martinews <span>Scribe</span></b>
        <nav>{tabs.map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => go(k)}>{l}</button>)}</nav>
        <span className="grow" />
        <span className="muted">{me.name} · {me.sheetName}</span>
        <button className={`settings-gear${tab === "settings" ? " on" : ""}`} onClick={() => go("settings")} aria-label="Paramètres" title="Paramètres">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>
        </button>
        <button onClick={signOut}>Déconnexion</button>
      </header>}
      <main className={wordFocus ? "word-focus-main" : videoFocus ? "video-focus-main" : ""}>
        <Suspense fallback={<div className="center">Chargement de Scribe…</div>}>
          {open ? (
            isWordDocument(open.name)
              ? <WordCanvasEditor key={JSON.stringify(open.loc)} me={me} open={open} onClose={backToFiles} />
              : videoFocus
                ? <VideoEditor key={JSON.stringify(open.loc)} me={me} open={open} onClose={backToFiles} />
              : <Viewer open={open} onClose={backToFiles} />
          ) : tab === "me" ? <Files key={resumeTarget?.scope === "me" ? `me-${resumeTarget.serial}` : "me"} initialDir={resumeTarget?.scope === "me" ? resumeTarget.dir : ""} autoResume={resumeTarget?.scope === "me" ? resumeTarget.autoResume : false} me={me} scope="me" onOpen={openFile} />
          : tab === "shared" ? <Files key={resumeTarget?.scope === "shared" ? `sh-${resumeTarget.serial}` : "sh"} initialDir={resumeTarget?.scope === "shared" ? resumeTarget.dir : ""} autoResume={resumeTarget?.scope === "shared" ? resumeTarget.autoResume : false} me={me} scope="shared" onOpen={openFile} />
          : tab === "incoming" ? <SharedWithMe onOpen={openFile} />
          : tab === "corrections" ? <Corrections onOpen={openFile} />
          : tab === "downloads" ? <TransferDetails onBack={() => go(me.role === "admin" ? "corrections" : "me")} onResume={resumeTransfer} />
          : tab === "settings" ? <Settings />
          : <Admin />}
        </Suspense>
      </main>
      {tab !== "downloads" && !videoFocus && <TransferCenter onResume={resumeTransfer} onDetails={openDownloads} />}
    </div>
  );
}
