import { AlertCircle, Check, HardDriveDownload, Info, LoaderCircle, Pause, Play, X } from "lucide-react";
import { clearTransfer, pauseTransfer, useTransferSnapshot } from "./transfer-store";
import { supportsPersistentFilePicker, supportsPersistentFolderPicker } from "./transfer-source";
import { fmtSize } from "./util";

export default function TransferCenter({ onResume, onDetails }: { onResume: (scope: "me" | "shared") => void; onDetails: () => void }) {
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
      {!running && transfer.status !== "complete" && <p className="transfer-center-recovery">{transfer.sourceId ? "Source mémorisée : reprise possible sans rechoisir les fichiers." : (transfer.mode === "folder" ? supportsPersistentFolderPicker() : supportsPersistentFilePicker()) ? "Choisis une fois la même source pour activer la reprise automatique." : "Dans cette version, la source ne peut pas être mémorisée : rechoisis-la, les morceaux déjà envoyés seront repris depuis le serveur."}</p>}
    </div>
    <button className="transfer-details-button" onClick={onDetails} title="Ouvrir les détails du transfert"><Info size={15} /><span>Détails</span></button>
    {running
      ? <button aria-label="Mettre le transfert en pause" title="Mettre en pause" onClick={pauseTransfer}><Pause size={16} /></button>
      : transfer.status === "complete"
        ? <button aria-label="Fermer" onClick={clearTransfer}><X size={16} /></button>
        : <><button className="primary" onClick={() => onResume(transfer.scope)}><Play size={15} /> Reprendre</button><button aria-label="Retirer ce transfert de la liste" title="Retirer" onClick={clearTransfer}><X size={16} /></button></>}
  </aside>;
}
