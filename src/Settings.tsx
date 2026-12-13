import { useState } from "react";
import { AlertCircle, CheckCircle2, LoaderCircle, RefreshCw } from "lucide-react";
import { A, setToken } from "./api";
import { validatePasswordChange, PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH } from "./password-change";
import { appVersion, checkForUpdate, checkUpdateStatus, inTauri, type UpdateStatus } from "./update";
import { useConfirm } from "./confirm-dialog";
import { markdownToHtml } from "./markdown";
import changelog from "../CHANGELOG.md?raw";

// Écran Paramètres (v1.1.0) : changer son mot de passe, vérifier les mises
// à jour, lire les notes de version. Ouvert par la roue dentée à côté du
// nom de l'utilisateur, visible pour tous les rôles.
// Les notes de version sont lues depuis CHANGELOG.md (versionné), pas
// codées en dur dans le composant ; elles sont rendues en markdown
// (markdownToHtml), pas affichées en texte brut.
export default function Settings() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [pwMsg, setPwMsg] = useState("");
  const [pwOk, setPwOk] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);

  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateError, setUpdateError] = useState("");
  const [installing, setInstalling] = useState(false);
  const { confirm, dialog } = useConfirm();

  const changePassword = async () => {
    const validation = validatePasswordChange(current, next, confirmPw);
    if (validation) { setPwOk(false); setPwMsg(validation); return; }
    setPwBusy(true); setPwMsg(""); setPwOk(false);
    try {
      const r = await A.changePassword(current, next);
      // Le changement invalide le token courant : le serveur renvoie un
      // nouveau token, à stocker aussitôt (même « Rester connecté » qu'avant).
      setToken(r.token, localStorage.getItem("scribe_token") !== null);
      setCurrent(""); setNext(""); setConfirmPw("");
      setPwOk(true); setPwMsg("Mot de passe changé ✓");
    } catch (e) { setPwMsg((e as Error).message); }
    finally { setPwBusy(false); }
  };

  const checkUpdate = async () => {
    setUpdateBusy(true); setUpdateError("");
    try { setUpdate(await checkUpdateStatus()); }
    catch (e) { setUpdateError((e as Error).message); }
    finally { setUpdateBusy(false); }
  };

  const installUpdate = async (latest: string) => {
    setInstalling(true);
    try {
      // Le clic manuel contourne la limite d'une vérification par 24 h ;
      // la confirmation passe par la modale in-app, jamais par confirm().
      await checkForUpdate(async (v) => confirm({
        title: "Installer la mise à jour",
        message: `Installer la version ${v} de Scribe maintenant ? L'app redémarrera.`,
        confirmLabel: "Installer",
      }), { force: true });
    } finally { setInstalling(false); }
  };

  return (
    <div className="settings">
      {dialog}
      <div className="workspace-heading"><div><h1>Paramètres</h1><p>Mot de passe, mises à jour et notes de version — Scribe {appVersion}</p></div></div>

      <section>
        <h3>Changer mon mot de passe</h3>
        <p className="muted">Entre {PASSWORD_MIN_LENGTH} et {PASSWORD_MAX_LENGTH} caractères. Ta session reste connectée après le changement.</p>
        <form onSubmit={(e) => { e.preventDefault(); void changePassword(); }}>
          <label>Mot de passe actuel<input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></label>
          <label>Nouveau mot de passe<input type="password" minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required /></label>
          <label>Confirmer le nouveau mot de passe<input type="password" minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} autoComplete="new-password" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} required /></label>
          {pwMsg && <p className={pwOk ? "ok-msg" : "err"} role={pwOk ? "status" : "alert"}>{pwOk ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />} {pwMsg}</p>}
          <button className="primary" disabled={pwBusy}>{pwBusy ? <><LoaderCircle className="spin" size={16} /> Changement…</> : "Changer le mot de passe"}</button>
        </form>
      </section>

      <section>
        <h3>Mises à jour</h3>
        <p className="muted">Version installée : {appVersion}.</p>
        {!inTauri() && <p className="muted">Tu utilises Scribe dans le navigateur : les mises à jour automatiques passent par l'app bureau. Télécharge la dernière version depuis la page des releases GitHub (bunath/Scribe).</p>}
        {update?.status === "up-to-date" && <p className="ok-msg" role="status"><CheckCircle2 size={15} /> Tu as la dernière version ({update.version}).</p>}
        {update?.status === "available" && (
          <p className="ok-msg" role="status"><CheckCircle2 size={15} /> Nouvelle version disponible : {update.latest} (tu as la {update.version}).
            <button className="primary" disabled={installing} onClick={() => void installUpdate(update.latest)}>{installing ? <><LoaderCircle className="spin" size={16} /> Installation…</> : "Installer"}</button></p>
        )}
        {update?.status === "unavailable" && update.reason === "dev" && <p className="muted">Vérification désactivée en développement.</p>}
        {update?.status === "unavailable" && update.reason === "disabled" && <p className="muted">Les mises à jour automatiques sont désactivées sur cet appareil.</p>}
        {update?.status === "unavailable" && update.reason === "error" && <p className="err" role="alert"><AlertCircle size={15} /> La vérification a échoué. Réessaie dans quelques instants.</p>}
        {updateError && <p className="err" role="alert"><AlertCircle size={15} /> {updateError}</p>}
        <button disabled={updateBusy || !inTauri()} onClick={() => void checkUpdate()}>
          {updateBusy ? <><LoaderCircle className="spin" size={16} /> Vérification…</> : <><RefreshCw size={15} /> Vérifier les mises à jour</>}
        </button>
      </section>

      <section>
        <h3>Notes de version</h3>
        <div className="changelog" dangerouslySetInnerHTML={{ __html: markdownToHtml(changelog) }} />
      </section>
    </div>
  );
}
