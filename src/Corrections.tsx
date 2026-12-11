import { useEffect, useState } from "react";
import { A, type Share } from "./api";
import type { Open } from "./App";
import { fmtDate, isWordDocument } from "./util";

export default function Corrections({ onOpen }: { onOpen: (o: Open) => void }) {
  const [s, setS] = useState<Share[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    A.shares().then((r) => { if (active) setS(r.incoming.filter((share) => isWordDocument(share.path))); })
      .catch((e) => { if (active) setError((e as Error).message); });
    return () => { active = false; };
  }, []);
  if (!s) return error ? <p className="err">Chargement des corrections impossible : {error}</p> : <p className="muted">Chargement…</p>;
  return (
    <div className="files">
      <h3>Documents à corriger</h3>
      <p className="muted">Les documents DOCX sont ouverts et corrigés dans WordScribe.</p>
      <table><tbody>
        {s.map((x) => (
          <tr key={x.id} tabIndex={0} role="button" onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen({ loc: { share: x.id }, name: x.path.split("/").pop()!, canWrite: true }); } }} onClick={() => onOpen({ loc: { share: x.id }, name: x.path.split("/").pop()!, canWrite: true })}>
            <td>📝 {x.name}</td><td className="muted">{x.ownerName}</td><td className="muted">{fmtDate(x.createdAt)}</td>
            <td>{x.correction ? (x.correction.status === "accepted" ? "✓ corrections acceptées" : "corrigé — en attente de l'élève") : "à corriger"}</td></tr>))}
        {!s.length && <tr><td className="muted">Aucun document WordScribe à corriger. Les anciens documents HTML doivent être convertis puis envoyés à nouveau.</td></tr>}
      </tbody></table>
    </div>
  );
}
