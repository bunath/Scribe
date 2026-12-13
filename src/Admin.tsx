import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Inbox, LoaderCircle } from "lucide-react";
import { A, type Code, type Rule } from "./api";
import { esc, exportPdf } from "./util";
import { useConfirm } from "./confirm-dialog";

const printCodes = (codes: Code[]) =>
  exportPdf("Codes Scribe", `<h2>Martinews Scribe — codes de première connexion</h2><table border="1" cellpadding="6" style="border-collapse:collapse;width:100%"><tr><th>Nom</th><th>Identifiant</th><th>Code</th></tr>${codes.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.user)}</td><td><b>${c.code}</b></td></tr>`).join("")}</table><p>À la première connexion : nom de la feuille + identifiant + code, puis choisis ton mot de passe.</p>`);

export default function Admin() {
  const [users, setUsers] = useState<{ id: string; name: string; pending: boolean }[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [codes, setCodes] = useState<Code[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [email, setEmail] = useState("");
  const [msg, setMsg] = useState("");
  // Mêmes états que Partagés (SharedWithMe) : avant, load() n'avait ni
  // chargement ni erreur — un échec laissait des tableaux vides sans
  // explication. `loaded` distingue le premier chargement des suivants.
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { confirm, dialog, confirming } = useConfirm();

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [u, r, s] = await Promise.all([A.adminUsers(), A.rules(), A.settings()]);
      setUsers(u); setRules(r); setEmail(s.teacherEmail); setLoaded(true);
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // Une action qui attend le serveur désactive les boutons le temps de
  // l'appel, pour éviter les doubles clics ; le rechargement suit.
  const run = (fn: () => Promise<unknown>, ok = "Fait ✓") => {
    setBusy(true); setMsg("");
    return fn()
      .then(async () => { setMsg(ok); await load(); })
      .catch((e) => setMsg((e as Error).message))
      .finally(() => setBusy(false));
  };

  if (loading && !loaded) return (
    <div className="admin">
      {dialog}
      <div className="shared-loading"><LoaderCircle className="spin" size={19} /> Chargement de l'administration…</div>
    </div>
  );
  if (error && !loaded) return (
    <div className="admin">
      {dialog}
      <div className="shared-error" role="alert"><AlertCircle size={17} /><span>{error}</span><button onClick={() => void load()}>Réessayer</button></div>
      <div className="shared-empty"><span><AlertCircle size={21} /></span><div><b>Chargement impossible</b><p>Réessaie quand la connexion sera rétablie.</p></div></div>
    </div>
  );

  return (
    <div className="admin">
      {dialog}
      {error && <div className="shared-error" role="alert"><AlertCircle size={17} /><span>{error}</span><button onClick={() => void load()}>Réessayer</button></div>}
      {busy && <p className="banner"><LoaderCircle className="spin" size={15} /> En cours…</p>}
      {msg && !busy && <p className="banner">{msg}</p>}
      <section>
        <h3>Comptes</h3>
        <p className="muted">Réinitialiser = nouveau code à 6 chiffres ; la personne devra choisir un nouveau mot de passe.</p>
        {users.length === 0
          ? <div className="shared-empty"><span><Inbox size={21} /></span><div><b>Aucun compte</b><p>Les comptes apparaîtront ici une fois la feuille d'appel créée.</p></div></div>
          : <table><tbody>
            {users.map((u) => (
              <tr key={u.id}><td><input type="checkbox" checked={sel.includes(u.id)} onChange={(e) => setSel(e.target.checked ? [...sel, u.id] : sel.filter((x) => x !== u.id))} /></td>
                <td>{u.name}</td><td className="muted">{u.id}</td><td className="muted">{u.pending ? "n'a pas encore choisi son mot de passe" : "actif"}</td></tr>))}
          </tbody></table>}
        <div className="row">
          <button disabled={busy || !sel.length} onClick={() => run(async () => setCodes((await A.regenerate(sel)).users), "Nouveaux codes générés")}>Régénérer le code ({sel.length})</button>
          <button disabled={busy || confirming} onClick={async () => { if (await confirm({ title: "Tout régénérer ?", message: "Régénérer le code de TOUTES les personnes ?", confirmLabel: "Tout régénérer", danger: true })) run(async () => setCodes((await A.regenerate([])).users), "Codes générés"); }}>Tout régénérer</button>
        </div>
        {codes.length > 0 && <div className="codes"><b>Codes (affichés une seule fois) :</b>
          <ul>{codes.map((c) => <li key={c.id}>{c.name} — <code>{c.user}</code> — <code>{c.code}</code></li>)}</ul>
          <button className="primary" onClick={() => printCodes(codes)}>Imprimer / enregistrer en PDF</button></div>}
      </section>
      <section>
        <h3>Dossier partagé principal</h3>
        <p className="muted">Au départ, tout le monde peut collaborer dans le tronc commun. Ajoute une règle plus précise pour limiter un sous-dossier à certaines personnes ; elle remplace la règle générale dans ce sous-dossier.</p>
        {rules.length === 0 && <p className="muted">Aucune règle précise : tout le monde peut collaborer dans le tronc commun.</p>}
        {rules.map((r, i) => (
          <div className="rule" key={i}>
            <input value={r.path} onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, path: e.target.value } : x)))} />
            <label className="check"><input type="checkbox" checked={r.editors.includes("*")} onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, editors: e.target.checked ? ["*"] : [] } : x)))} /> Tout le monde</label>
            {!r.editors.includes("*") && <div className="list">{users.map((u) => (
              <label key={u.id} className="check"><input type="checkbox" checked={r.editors.includes(u.id)}
                onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, editors: e.target.checked ? [...x.editors, u.id] : x.editors.filter((y) => y !== u.id) } : x)))} /> {u.name}</label>))}</div>}
            <button className="danger" onClick={() => setRules(rules.filter((_, j) => j !== i))}>Retirer</button>
          </div>))}
        <div className="row"><button disabled={busy} onClick={() => setRules([...rules, { path: "/", editors: [] }])}>+ Dossier modifiable</button>
          <button className="primary" disabled={busy} onClick={() => run(() => A.saveRules(rules), "Règles enregistrées")}>Enregistrer</button></div>
      </section>
      <section>
        <h3>Notifications</h3>
        <p className="muted">Adresse qui reçoit un mail (Brevo) quand un élève envoie un document.</p>
        <div className="row"><input type="email" placeholder="prof@exemple.fr" value={email} onChange={(e) => setEmail(e.target.value)} />
          <button disabled={busy} onClick={() => run(() => A.saveSettings(email), "Adresse enregistrée")}>Enregistrer</button></div>
      </section>
    </div>
  );
}
