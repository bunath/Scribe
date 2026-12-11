import { useState } from "react";
import { CheckCircle2, LoaderCircle, RefreshCw, ShieldAlert } from "lucide-react";
import { A, rememberedSheetName, rememberSheetName, setToken } from "./api";

type ServerStatus = "checking" | "online" | "offline";

export default function Login({ onDone, serverStatus, serverError, onRetry }: { onDone: () => void | Promise<void>; serverStatus: ServerStatus; serverError: string; onRetry: () => void }) {
  const [f, setF] = useState({ sheet: rememberedSheetName(), user: "", secret: "" });
  const [pw, setPw] = useState({ a: "", b: "" });
  const [first, setFirst] = useState(false);
  const [remember, setRemember] = useState(true);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => { setErr(""); setBusy(true); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };

  const login = () => run(async () => {
    localStorage.removeItem("scribe_api");
    const sheet = f.sheet.trim();
    const r = await A.login(sheet, f.user.trim(), f.secret);
    rememberSheetName(sheet);
    setToken(r.token, remember && !r.mustReset);
    if (r.mustReset) setFirst(true); else await onDone();
  });
  const reset = () => run(async () => {
    if (pw.a !== pw.b) throw new Error("Les deux mots de passe sont différents");
    await A.password(pw.a);
    const sheet = f.sheet.trim();
    setToken((await A.login(sheet, f.user.trim(), pw.a)).token, remember);
    rememberSheetName(sheet);
    await onDone();
  });

  return (
    <div className="login">
      <div className="login-brand"><span className="login-mark">S</span><span><h1>Martinews <span>Scribe</span></h1><small>ÉCRIS, CRÉE ET COLLABORE</small></span></div>
      <div className={`login-server-state ${serverStatus}`} role="status" aria-live="polite">
        {serverStatus === "online" ? <CheckCircle2 size={17} /> : serverStatus === "checking" ? <LoaderCircle className="spin" size={17} /> : <ShieldAlert size={17} />}
        <span><b>{serverStatus === "online" ? "Serveur connecté" : serverStatus === "checking" ? "Connexion au serveur…" : "Serveur indisponible"}</b><small>{serverStatus === "offline" ? serverError || "Vérifie ta connexion puis réessaie." : serverStatus === "online" ? "Tes documents sont prêts à être chargés." : "Vérification en cours, cela ne bloque pas la fenêtre."}</small></span>
        {serverStatus === "offline" && <button type="button" aria-label="Réessayer la connexion au serveur" title="Réessayer" onClick={onRetry}><RefreshCw size={15} /> Réessayer</button>}
      </div>
      {!first ? (
        <form onSubmit={(e) => { e.preventDefault(); login(); }}>
          <p className="muted">Première connexion : utilise le code à 6 chiffres remis par ton enseignant.</p>
          <label>Nom de la feuille<input value={f.sheet} onChange={(e) => setF({ ...f, sheet: e.target.value })} autoFocus required /></label>
          <label>Identifiant<input value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })} autoCapitalize="none" required /></label>
          <label>Mot de passe ou code à 6 chiffres<input type="password" value={f.secret} onChange={(e) => setF({ ...f, secret: e.target.value })} required /></label>
          <label className="check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Rester connecté</label>
          {err && <p className="err">{err}</p>}
          <button className="primary login-submit" disabled={busy || serverStatus !== "online"}>{busy ? <><LoaderCircle className="spin" size={16} /> Connexion…</> : "Se connecter"}</button>
        </form>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); reset(); }}>
          <p>Choisis ton mot de passe (8 caractères minimum). Le code à 6 chiffres sera supprimé.</p>
          <label>Nouveau mot de passe<input type="password" minLength={8} maxLength={256} autoComplete="new-password" value={pw.a} onChange={(e) => setPw({ ...pw, a: e.target.value })} required /></label>
          <label>Confirmer<input type="password" minLength={8} maxLength={256} autoComplete="new-password" value={pw.b} onChange={(e) => setPw({ ...pw, b: e.target.value })} required /></label>
          {err && <p className="err">{err}</p>}
          <button className="primary login-submit" disabled={busy || serverStatus !== "online"}>{busy ? <><LoaderCircle className="spin" size={16} /> Enregistrement…</> : "Enregistrer et entrer"}</button>
        </form>
      )}
    </div>
  );
}
