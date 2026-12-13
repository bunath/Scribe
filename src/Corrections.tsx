import { useCallback, useEffect, useState } from "react";
import { AlertCircle, GraduationCap, Inbox, LoaderCircle, RefreshCw } from "lucide-react";
import { A, type Share } from "./api";
import type { Open } from "./App";
import { fmtDate, isWordDocument } from "./util";
import { useConfirm } from "./confirm-dialog";

const statusLabel = (x: Share) => {
  if (!x.correction) return "à corriger";
  switch (x.correction.status) {
    case "submitted": return "à corriger";
    case "pending": return "corrigé — en attente de l'élève";
    case "accepted": return "✓ corrections acceptées";
    case "rejected": return "refusé — à renvoyer";
    default: return x.correction.status;
  }
};

export default function Corrections({ onOpen }: { onOpen: (o: Open) => void }) {
  const [s, setS] = useState<Share[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);
  const { confirm, dialog, confirming } = useConfirm();

  // Mêmes états que Partagés (SharedWithMe) : chargement avec loader,
  // erreur avec bouton Réessayer, état vide expliqué — la liste ne se
  // mettait à jour qu'en changeant d'onglet, d'où le bouton Actualiser.
  const refresh = useCallback(async () => {
    setLoading(true); setError("");
    try { setS((await A.shares()).incoming.filter((share) => isWordDocument(share.path))); }
    catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const withdraw = async (x: Share) => {
    if (!await confirm({ title: "Retirer cette soumission ?", message: `Retirer la soumission « ${x.name} » ? L'élève pourra ensuite supprimer son fichier, et la copie figée sera effacée.`, confirmLabel: "Retirer", danger: true })) return;
    setWithdrawingId(x.id);
    try {
      await A.withdrawShare(x.id);
      setS((prev) => prev?.filter((y) => y.id !== x.id) ?? null);
    } catch (e) { setError((e as Error).message); }
    finally { setWithdrawingId(null); }
  };
  return (
    <div className="files">
      {dialog}
      <div className="shared-section-heading">
        <div className="shared-section-icon received"><GraduationCap size={18} /></div>
        <div><h2>Documents à corriger</h2><p>Les documents DOCX sont ouverts et corrigés dans WordScribe. Un document reste visible même si l'élève a supprimé sa source : c'est la copie figée envoyée qui est corrigée.</p></div>
        {!loading && s && <span className="shared-count">{s.length}</span>}
        <button className="shared-refresh" onClick={() => void refresh()} disabled={loading} title="Actualiser" aria-label="Actualiser les corrections">
          <RefreshCw className={loading ? "spin" : ""} size={16} /><span>Actualiser</span>
        </button>
      </div>
      {error && <div className="shared-error" role="alert"><AlertCircle size={17} /><span>{error}</span><button onClick={() => void refresh()}>Réessayer</button></div>}
      {loading && !s ? <div className="shared-loading"><LoaderCircle className="spin" size={19} /> Chargement des corrections…</div>
        : error && !s ? <div className="shared-empty"><span><AlertCircle size={21} /></span><div><b>Chargement impossible</b><p>Réessaie quand la connexion sera rétablie.</p></div></div>
        : s && s.length === 0 ? <div className="shared-empty"><span><Inbox size={21} /></span><div><b>Aucun document à corriger</b><p>Les documents que tes élèves enverront en correction apparaîtront ici. Les anciens documents HTML doivent être convertis puis envoyés à nouveau.</p></div></div>
        : <table><tbody>
          {s?.map((x) => (
            <tr key={x.id} tabIndex={0} role="button" onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen({ loc: { share: x.id }, name: x.path.split("/").pop()!, canWrite: true }); } }} onClick={() => onOpen({ loc: { share: x.id }, name: x.path.split("/").pop()!, canWrite: true })}>
              <td>📝 {x.name}</td><td className="muted">{x.ownerName}</td><td className="muted">{fmtDate(x.createdAt)}</td>
              <td>{statusLabel(x)}{x.correction?.status === "rejected" && x.correction.comment ? ` — ${x.correction.comment}` : ""}</td>
              <td className="muted">{x.sourceDeleted ? "source supprimée — copie figée" : ""}</td>
              <td><button disabled={confirming || withdrawingId === x.id} onClick={(event) => { event.stopPropagation(); void withdraw(x); }} title="Retirer cette soumission">{withdrawingId === x.id ? <LoaderCircle className="spin" size={15} /> : "Retirer"}</button></td></tr>))}
        </tbody></table>}
    </div>
  );
}
