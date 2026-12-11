import { AlertCircle, Check, HardDriveDownload, LoaderCircle, Pause, Play, X } from "lucide-react";
import { clearTransfer, pauseTransfer, useTransferSnapshot } from "./transfer-store";
import { fmtSize } from "./util";

export default function TransferCenter({ onResume }: { onResume: (scope: "me" | "shared") => void }) {
  const transfer = useTransferSnapshot();
  if (!transfer) return null;
  const percent = transfer.totalBytes ? Math.min(100, Math.round(transfer.bytesDone / transfer.totalBytes * 100)) : transfer.percent || 0;
  const running = transfer.status === "active";
  const icon = transfer.status === "error" ? <AlertCircle size={17} /> : transfer.status === "complete" ? <Check size={17} /> : transfer.status === "active" ? <LoaderCircle className="spin" size={17} /> : <HardDriveDownload size={17} />;
  const heading = running ? "Transfert en cours" : transfer.status === "complete" ? "Transfert terminé" : transfer.status === "error" ? "Transfert interrompu" : "Transfert à reprendre";

  return <aside className={`transfer-center transfer-${transfer.status}`} aria-live="polite">
    <div className="transfer-center-icon">{icon}</div>
    <div className="transfer-center-body">
      <div className="transfer-center-heading"><b>{heading}</b><span>{transfer.phase}</span></div>
      <div className="transfer-center-detail">{transfer.name} · {transfer.index + 1}/{transfer.total} · {fmtSize(transfer.bytesDone)} / {fmtSize(transfer.totalBytes)}</div>
      <div className="transfer-center-track"><i style={{ width: `${percent}%` }} /></div>
      {!running && transfer.status !== "complete" && <p className="transfer-center-recovery">Les morceaux reçus restent sur le serveur. Reprends en sélectionnant les mêmes fichiers ou le même dossier.</p>}
    </div>
    {running
      ? <button aria-label="Mettre le transfert en pause" title="Mettre en pause" onClick={pauseTransfer}><Pause size={16} /></button>
      : transfer.status === "complete"
        ? <button aria-label="Fermer" onClick={clearTransfer}><X size={16} /></button>
        : <><button className="primary" onClick={() => onResume(transfer.scope)}><Play size={15} /> Reprendre</button><button aria-label="Retirer ce transfert de la liste" title="Retirer" onClick={clearTransfer}><X size={16} /></button></>}
  </aside>;
}
