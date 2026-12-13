import { useEffect, useState } from "react";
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
  const { confirm, dialog, confirming } = useConfirm();
  useEffect(() => {
    let active = true;
    A.shares().then((r) => { if (active) setS(r.incoming.filter((share) => isWordDocument(share.path))); })
      .catch((e) => { if (active) setError((e as Error).message); });
    return () => { active = false; };
  }, []);
  const withdraw = async (x: Share) => {
    if (!await confirm({ title: "Retirer cette soumission ?", message: `Retirer la soumission « ${x.name} » ? L'élève pourra ensuite supprimer son fichier, et la copie figée sera effacée.`, confirmLabel: "Retirer", danger: true })) return;
    try {
      await A.withdrawShare(x.id);
      setS((prev) => prev?.filter((y) => y.id !== x.id) ?? null);
    } catch (e) { setError((e as Error).message); }
  };
  if (!s) return error ? <p className="err">Chargement des corrections impossible : {error}</p> : <p className="muted">Chargement…</p>;
  return (
    <div className="files">
      {dialog}
      <h3>Documents à corriger</h3>
      <p className="muted">Les documents DOCX sont ouverts et corrigés dans WordScribe. Un document reste visible même si l'élève a supprimé sa source : c'est la copie figée envoyée qui est corrigée.</p>
      {error && <p className="err">{error}</p>}
      <table><tbody>
        {s.map((x) => (
          <tr key={x.id} tabIndex={0} role="button" onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen({ loc: { share: x.id }, name: x.path.split("/").pop()!, canWrite: true }); } }} onClick={() => onOpen({ loc: { share: x.id }, name: x.path.split("/").pop()!, canWrite: true })}>
            <td>📝 {x.name}</td><td className="muted">{x.ownerName}</td><td className="muted">{fmtDate(x.createdAt)}</td>
            <td>{statusLabel(x)}{x.correction?.status === "rejected" && x.correction.comment ? ` — ${x.correction.comment}` : ""}</td>
            <td className="muted">{x.sourceDeleted ? "source supprimée — copie figée" : ""}</td>
            <td><button disabled={confirming} onClick={(event) => { event.stopPropagation(); void withdraw(x); }} title="Retirer cette soumission">Retirer</button></td></tr>))}
        {!s.length && <tr><td className="muted">Aucun document WordScribe à corriger. Les anciens documents HTML doivent être convertis puis envoyés à nouveau.</td></tr>}
      </tbody></table>
    </div>
  );
}
