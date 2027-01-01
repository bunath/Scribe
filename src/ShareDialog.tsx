import { useCallback, useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { A } from "./api";
import { isVideoProject, isWordDocument } from "./util";

export default function ShareDialog({ path, onClose }: { path: string; onClose: () => void }) {
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [teacher, setTeacher] = useState(false);
  const [mode, setMode] = useState<"view" | "edit">("view");
  const [err, setErr] = useState("");
  // Chargement des camarades : avant, un échec laissait une liste vide et
  // on pouvait « Enregistrer » un partage vers personne. Désormais,
  // l'échec s'affiche, Enregistrer est désactivé, et la liste vide
  // (feuille sans autre membre) est expliquée au lieu d'être blanche.
  const [usersLoading, setUsersLoading] = useState(true);
  const [usersError, setUsersError] = useState("");
  const [saving, setSaving] = useState(false);
  const canEdit = isWordDocument(path) || isVideoProject(path);
  const canCorrect = isWordDocument(path);
  const isVideo = isVideoProject(path);

  const loadUsers = useCallback(async () => {
    setUsersLoading(true); setUsersError("");
    try { setUsers(await A.users()); }
    catch { setUsersError("Impossible de charger les camarades — réessaie"); }
    finally { setUsersLoading(false); }
  }, []);
  useEffect(() => {
    void loadUsers();
    // Pré-remplissage best-effort : s'il échoue, on part d'une sélection vide.
    A.shares().then((s) => { const x = s.outgoing.find((o) => o.path === path); if (x) { setSel(x.with); setTeacher(x.toTeacher); setMode(x.mode); } })
      .catch(() => { /* pré-remplissage indisponible */ });
  }, [path, loadUsers]);

  const save = () => {
    setSaving(true);
    A.share(path, sel, teacher, mode).then(onClose).catch((e) => { setErr((e as Error).message); setSaving(false); });
  };
  return (
    <div className="modal" onClick={onClose}>
      <div className="box" onClick={(e) => e.stopPropagation()}>
        <h3>Partager « {path.split("/").pop()?.replace(/\.(?:doc\.html|word\.json|docx|sheet\.json|slides\.json|canvas\.json|video\.json|videoscribe)$/i, "")} »</h3>
        <p className="muted">Avec les personnes de ta feuille d’appel uniquement.</p>
        {usersLoading ? <div className="shared-loading"><LoaderCircle className="spin" size={17} /> Chargement des camarades…</div>
          : usersError ? <p className="err">{usersError} <button onClick={() => void loadUsers()}>Réessayer</button></p>
          : users.length === 0 ? <p className="muted">Aucun camarade dans cette feuille d'appel.</p>
          : <div className="list">
            {users.map((u) => (
              <label key={u.id} className="check"><input type="checkbox" checked={sel.includes(u.id)}
                onChange={(e) => setSel(e.target.checked ? [...sel, u.id] : sel.filter((x) => x !== u.id))} /> {u.name}</label>
            ))}
          </div>}
        {canEdit && <label>Droits des personnes choisies
          <select value={mode} onChange={(e) => setMode(e.target.value as "view" | "edit")}>
            <option value="view">Lecture seule</option><option value="edit">Peuvent modifier</option></select></label>}
        {canEdit && mode === "edit" && <p className="muted">En écriture, une seule personne modifie à la fois : les autres voient qui est en train d’écrire, et un enregistrement ne peut pas écraser le travail de quelqu’un d’autre.</p>}
        {!canEdit && <p className="muted">Les fichiers partagés sont accessibles en lecture et au téléchargement.</p>}
        {isVideo && <p className="muted">Le dossier d'assets du projet et les fichiers liés depuis Scribe seront aussi accessibles aux personnes invitées. En écriture, une seule personne modifie le montage à la fois, comme pour un document Word.</p>}
        {canCorrect && <div className="correction-send-box"><div><b>À faire corriger ?</b><small>Envoie directement ce document à l’enseignant. Il le retrouvera dans l’onglet Corrections.</small></div><label className="check"><input type="checkbox" checked={teacher} onChange={(e) => setTeacher(e.target.checked)} /> Envoyer à l’enseignant pour correction</label></div>}
        {err && <p className="err">{err}</p>}
        <div className="row"><button onClick={onClose}>Annuler</button><button className="primary" disabled={usersLoading || !!usersError || saving} onClick={save}>{saving ? <><LoaderCircle className="spin" size={15} /> Enregistrement…</> : "Enregistrer"}</button></div>
      </div>
    </div>
  );
}
