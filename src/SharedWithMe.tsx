import { useCallback, useEffect, useState } from "react";
import { AlertCircle, ArrowUpRight, Check, Clock3, FileText, Inbox, LoaderCircle, PencilLine, RefreshCw, Send, ShieldCheck, UsersRound } from "lucide-react";
import { A, type Share } from "./api";
import type { Open } from "./App";
import { fmtDate } from "./util";

type SharedState = { incoming: Share[]; outgoing: Share[] };

export default function SharedWithMe({ onOpen }: { onOpen: (o: Open) => void }) {
  const [shares, setShares] = useState<SharedState | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true); setError("");
    try { setShares(await A.shares()); }
    catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const open = (share: Share, canWrite: boolean) => onOpen({
    loc: { share: share.id },
    name: share.path.split("/").pop() || share.name,
    canWrite,
    ownerName: share.ownerName,
  });

  const correctionBadge = (share: Share) => {
    const c = share.correction;
    if (!c) return <span className="shared-date"><Clock3 size={14} />{fmtDate(share.createdAt)}</span>;
    if (c.status === "pending") return <span className="shared-correction pending"><AlertCircle size={14} /> Correction à relire</span>;
    if (c.status === "accepted") return <span className="shared-correction done"><Check size={14} /> Corrigé</span>;
    if (c.status === "rejected") return <span className="shared-correction pending"><AlertCircle size={14} /> Refusé{c.comment ? ` : ${c.comment}` : ""}</span>;
    return <span className="shared-date"><Clock3 size={14} /> Envoyé — en attente</span>;
  };

  return (
    <div className="shared-page">
      <header className="shared-hero">
        <div className="shared-hero-icon"><UsersRound size={23} /></div>
        <div className="shared-hero-copy">
          <span className="shared-eyebrow">ESPACE COLLABORATIF</span>
          <h1>Partagés avec moi</h1>
          <p>Retrouve les documents reçus et ceux que tu as transmis à tes collaborateurs.</p>
        </div>
        <button className="shared-refresh" onClick={() => void refresh()} disabled={loading} title="Actualiser" aria-label="Actualiser les partages">
          <RefreshCw className={loading ? "spin" : ""} size={16} /><span>Actualiser</span>
        </button>
      </header>

      {error && <div className="shared-error" role="alert"><AlertCircle size={17} /><span>{error}</span><button onClick={() => void refresh()}>Réessayer</button></div>}

      <section className="shared-section">
        <div className="shared-section-heading">
          <div className="shared-section-icon received"><Inbox size={18} /></div>
          <div><h2>Reçus</h2><p>Documents partagés avec toi</p></div>
          {!loading && <span className="shared-count">{shares?.incoming.length ?? 0}</span>}
        </div>
        {loading && !shares ? <div className="shared-loading"><LoaderCircle className="spin" size={19} /> Chargement de tes partages…</div>
          : error && !shares ? <div className="shared-empty"><span><AlertCircle size={21} /></span><div><b>Chargement impossible</b><p>Réessaie quand la connexion sera rétablie.</p></div></div>
          : shares?.incoming.length ? <div className="shared-list">
            {shares.incoming.map((share) => <button className="shared-card" key={share.id} onClick={() => open(share, share.mode === "edit")}>
              <span className="shared-file-icon"><FileText size={19} /></span>
              <span className="shared-card-main"><b>{share.name}</b><small>Partagé par <strong>{share.ownerName}</strong>{share.sourceDeleted ? " · source supprimée — copie figée" : ""}</small></span>
              <span className={`shared-permission ${share.mode === "edit" ? "editable" : "readonly"}`}>{share.mode === "edit" ? <><PencilLine size={13} /> Modification</> : <><ShieldCheck size={13} /> Lecture seule</>}</span>
              <span className="shared-date"><Clock3 size={14} />{fmtDate(share.createdAt)}</span>
              <ArrowUpRight className="shared-open-icon" size={17} />
            </button>)}
          </div> : <div className="shared-empty"><span><Inbox size={21} /></span><div><b>Aucun document reçu</b><p>Les documents que l’on partagera avec toi apparaîtront ici.</p></div></div>}
      </section>

      <section className="shared-section outgoing-section">
        <div className="shared-section-heading">
          <div className="shared-section-icon sent"><Send size={17} /></div>
          <div><h2>Envoyés par moi</h2><p>Documents que tu as partagés</p></div>
          {!loading && <span className="shared-count">{shares?.outgoing.length ?? 0}</span>}
        </div>
        {loading && !shares ? <div className="shared-loading"><LoaderCircle className="spin" size={19} /> Chargement…</div>
          : error && !shares ? <div className="shared-empty"><span><AlertCircle size={21} /></span><div><b>Chargement impossible</b><p>Réessaie quand la connexion sera rétablie.</p></div></div>
          : shares?.outgoing.length ? <div className="shared-list">
            {shares.outgoing.map((share) => <button className="shared-card" key={share.id} onClick={() => open(share, !share.sourceDeleted)}>
              <span className="shared-file-icon sent-file"><FileText size={19} /></span>
              <span className="shared-card-main"><b>{share.name}</b><small>{share.with.length} personne{share.with.length !== 1 ? "s" : ""}{share.toTeacher ? " · enseignant" : ""} · {share.mode === "edit" ? "modification autorisée" : "lecture seule"}{share.sourceDeleted ? " · source supprimée — copie figée chez l'enseignant" : ""}</small></span>
              {correctionBadge(share)}
              <ArrowUpRight className="shared-open-icon" size={17} />
            </button>)}
          </div> : <div className="shared-empty"><span><Send size={20} /></span><div><b>Tu n’as encore rien partagé</b><p>Utilise l’action « Partager » sur un document pour collaborer avec ta feuille.</p></div></div>}
      </section>
    </div>
  );
}
