import { AlertCircle, ArrowLeft, Check, Clock3, FileArchive, Folder, HardDriveDownload, Pause, Play, RotateCw, Trash2 } from "lucide-react";
import { clearTransfer, pauseTransfer, useTransferSnapshot } from "./transfer-store";
import { supportsPersistentFilePicker, supportsPersistentFolderPicker } from "./transfer-source";
import { fmtDate, fmtSize } from "./util";

type Props = { onBack: () => void; onResume: (scope: "me" | "shared") => void };

export default function TransferDetails({ onBack, onResume }: Props) {
  const transfer = useTransferSnapshot();
  if (!transfer) return <section className="transfer-details empty"><div className="transfer-details-empty-icon"><HardDriveDownload size={25} /></div><h1>Aucun transfert</h1><p>Les imports en cours et les reprises après interruption apparaîtront ici.</p><button onClick={onBack}><ArrowLeft size={16} /> Retour aux dossiers</button></section>;

  const active = transfer.status === "active";
  const complete = transfer.status === "complete";
  const pct = transfer.totalBytes ? Math.min(100, Math.round(transfer.bytesDone / transfer.totalBytes * 100)) : transfer.percent || 0;
  const transferTitle = transfer.sourceName || transfer.name;
  const statusText = active ? "En cours" : complete ? "Terminé" : transfer.status === "paused" ? "En pause" : transfer.status === "interrupted" ? "Interrompu par la fermeture de l’application" : "Arrêté";
  const destination = `${transfer.scope === "shared" ? "Tronc commun" : "Espace personnel"}${transfer.dir ? ` / ${transfer.dir}` : ""}`;

  return <section className="transfer-details">
    <header className="transfer-details-header">
      <button onClick={onBack}><ArrowLeft size={16} /> Retour aux dossiers</button>
      <div><span className="transfer-details-kicker">CENTRE DE TRANSFERTS</span><h1>Téléchargements et imports</h1><p>Avancement détaillé et reprise de tes transferts.</p></div>
    </header>
    <article className={`transfer-job-card transfer-job-${transfer.status}`}>
      <div className="transfer-job-topline">
        <div className="transfer-job-icon">{complete ? <Check size={21} /> : transfer.status === "error" ? <AlertCircle size={21} /> : transfer.mode === "folder" ? <Folder size={21} /> : <FileArchive size={21} />}</div>
        <div className="transfer-job-title"><div><h2 title={transferTitle}>{transferTitle}</h2><span className={`transfer-job-status ${active ? "live" : complete ? "done" : "stopped"}`}>{active && <i />}{statusText}</span></div><p title={destination}>{destination}</p></div>
        <div className="transfer-job-actions">
          {active ? <button onClick={pauseTransfer}><Pause size={16} /> Mettre en pause</button> : !complete ? <button className="primary" onClick={() => onResume(transfer.scope)}><Play size={16} /> Reprendre</button> : <button onClick={() => clearTransfer()}><Trash2 size={15} /> Retirer</button>}
          {!active && !complete && <button aria-label="Supprimer ce transfert" title="Supprimer ce transfert et oublier sa source" onClick={clearTransfer}><Trash2 size={16} /></button>}
        </div>
      </div>
      <div className="transfer-job-progress-heading"><b>{transfer.phase}</b><strong>{pct}%</strong></div>
      <div className="transfer-job-progress"><i style={{ width: `${pct}%` }} /></div>
      <div className="transfer-job-metrics">
        <div><span>Transféré</span><b>{fmtSize(transfer.bytesDone)} <small>sur {fmtSize(transfer.totalBytes)}</small></b></div>
        <div><span>Élément en cours</span><b>{transfer.total ? `${Math.min(transfer.index + 1, transfer.total)} sur ${transfer.total}` : "Préparation"}</b></div>
        <div><span>Source</span><b>{transfer.sourceId ? "Mémorisée pour la reprise" : "Sélection locale non mémorisée"}</b></div>
        <div><span>Dernière activité</span><b><Clock3 size={14} /> {fmtDate(transfer.updatedAt || transfer.startedAt || Date.now())}</b></div>
      </div>
      <div className="transfer-current-file"><span className="transfer-current-file-icon"><FileArchive size={18} /></span><span><small>{active ? "FICHIER EN COURS" : "DERNIER FICHIER TRAITÉ"}</small><b title={transfer.name}>{transfer.name}</b></span><strong>{transfer.percent === null ? transfer.phase : `${transfer.percent}%`}</strong></div>
      {transfer.error && <div className="transfer-job-error-box"><AlertCircle size={17} /><span><b>{transfer.status === "error" ? "Le transfert a été arrêté" : "Détail"}</b><small>{transfer.error}</small></span></div>}
      {!active && !complete && <div className="transfer-resume-note"><RotateCw size={17} /><span>{transfer.sourceId ? "Les fichiers sélectionnés sont conservés dans cette application. « Reprendre » les retrouvera et continuera sans te redemander le dossier — les fichiers déjà envoyés ne sont pas renvoyés. L'envoi continue tant que l'application reste ouverte : dans la version bureau, fermer la fenêtre la range dans la barre d'état sans l'arrêter ; dans le navigateur, fermer l'onglet l'interrompt (la reprise reste possible ensuite)." : (transfer.mode === "folder" ? supportsPersistentFolderPicker() : supportsPersistentFilePicker()) ? "Cette ancienne sélection ne peut pas être retrouvée. Choisis-la une fois pour que Scribe la mémorise lors des prochaines reprises." : "Cette ancienne sélection ne peut pas être retrouvée, et cette version ne peut pas mémoriser la source. Choisis-la de nouveau : les fichiers déjà envoyés ne seront pas renvoyés, et les morceaux déjà reçus seront repris depuis le serveur."}</span></div>}
    </article>
  </section>;
}
