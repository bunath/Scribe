import { useCallback, useEffect, useState } from "react";
import { AlertCircle, ArrowUpRight, Check, Clock3, FileText, GraduationCap, Inbox, LoaderCircle, PencilLine, RefreshCw, Send, ShieldCheck, UsersRound } from "lucide-react";
import { A, type Share } from "./api";
import type { Open } from "./App";
import { fmtDate } from "./util";

type SharedState = { incoming: Share[]; outgoing: Share[] };

/** Un partage peut servir deux usages à la fois : un même document peut être
 *  partagé en collaboration avec des camarades ET envoyé en correction à
 *  l'enseignant. Les deux usages sont affichés séparément : la carte
 *  « Collaboration » ne montre que les collaborateurs et leurs droits, la
 *  carte « Correction » ne montre que l'enseignant et l'état de la correction. */
const collabOutgoing = (s: Share) => s.with.length > 0 || !s.toTeacher;
const correctionOutgoing = (s: Share) => s.toTeacher;

const modeLabel = (share: Share) => share.mode === "edit" ? "modification autorisée" : "lecture seule";

/** Destinataires d'un partage en collaboration : les vrais noms, jamais un
 *  compteur (« 0 personnes » venait de with.length sur un envoi en correction,
 *  qui n'a aucun collaborateur). */
const recipientsLabel = (share: Share) =>
  share.withNames.length
    ? `Avec ${share.withNames.join(", ")}`
    : "Aucun destinataire";

const correctionBadge = (share: Share) => {
  const c = share.correction;
  if (!c) return <span className="shared-date"><Clock3 size={14} />{fmtDate(share.createdAt)}</span>;
  if (c.status === "submitted") return <span className="shared-correction pending"><Clock3 size={14} /> Envoyé — en attente du professeur</span>;
  if (c.status === "pending") return <span className="shared-correction pending"><AlertCircle size={14} /> Corrigé — à relire</span>;
  if (c.status === "accepted") return <span className="shared-correction done"><Check size={14} /> Correction acceptée</span>;
  if (c.status === "rejected") return <span className="shared-correction pending"><AlertCircle size={14} /> Refusé{c.comment ? ` : ${c.comment}` : ""}</span>;
  return <span className="shared-date"><Clock3 size={14} />{fmtDate(share.createdAt)}</span>;
};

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

  const incoming = shares?.incoming ?? [];
  const collabSent = shares?.outgoing.filter(collabOutgoing) ?? [];
  const correctionSent = shares?.outgoing.filter(correctionOutgoing) ?? [];

  return (
    <div className="shared-page">
      <header className="shared-hero">
        <div className="shared-hero-icon"><UsersRound size={23} /></div>
        <div className="shared-hero-copy">
          <span className="shared-eyebrow">ESPACE COLLABORATIF</span>
          <h1>Partagés avec moi</h1>
          <p>Collaboration et corrections sont séparées : retrouve les documents reçus, ceux que tu as partagés pour collaborer, et ceux que tu as envoyés en correction.</p>
        </div>
        <button className="shared-refresh" onClick={() => void refresh()} disabled={loading} title="Actualiser" aria-label="Actualiser les partages">
          <RefreshCw className={loading ? "spin" : ""} size={16} /><span>Actualiser</span>
        </button>
      </header>

      {error && <div className="shared-error" role="alert"><AlertCircle size={17} /><span>{error}</span><button onClick={() => void refresh()}>Réessayer</button></div>}

      <section className="shared-section">
        <div className="shared-section-heading">
          <div className="shared-section-icon collab"><UsersRound size={18} /></div>
          <div><h2>Collaboration</h2><p>Documents partagés pour travailler ensemble</p></div>
          <span className="shared-kind collab">Collaboration</span>
          {!loading && <span className="shared-count">{incoming.length + collabSent.length}</span>}
        </div>

        <h3 className="shared-subheading"><Inbox size={15} /> Reçus</h3>
        {loading && !shares ? <div className="shared-loading"><LoaderCircle className="spin" size={19} /> Chargement de tes partages…</div>
          : error && !shares ? <div className="shared-empty"><span><AlertCircle size={21} /></span><div><b>Chargement impossible</b><p>Réessaie quand la connexion sera rétablie.</p></div></div>
          : incoming.length ? <div className="shared-list">
            {incoming.map((share) => <button className="shared-card" key={share.id} onClick={() => open(share, share.mode === "edit")}>
              <span className="shared-file-icon"><FileText size={19} /></span>
              <span className="shared-card-main"><b>{share.name}</b><small>Partagé par <strong>{share.ownerName}</strong>{share.sourceDeleted ? " · source supprimée" : ""}</small></span>
              <span className={`shared-permission ${share.mode === "edit" ? "editable" : "readonly"}`}>{share.mode === "edit" ? <><PencilLine size={13} /> Modification</> : <><ShieldCheck size={13} /> Lecture seule</>}</span>
              <span className="shared-date"><Clock3 size={14} />{fmtDate(share.createdAt)}</span>
              <ArrowUpRight className="shared-open-icon" size={17} />
            </button>)}
          </div> : <div className="shared-empty"><span><Inbox size={21} /></span><div><b>Aucun document reçu en collaboration</b><p>Les documents que tes camarades partageront avec toi apparaîtront ici.</p></div></div>}

        <h3 className="shared-subheading"><Send size={15} /> Partagés par moi</h3>
        {loading && !shares ? <div className="shared-loading"><LoaderCircle className="spin" size={19} /> Chargement…</div>
          : error && !shares ? <div className="shared-empty"><span><AlertCircle size={21} /></span><div><b>Chargement impossible</b><p>Réessaie quand la connexion sera rétablie.</p></div></div>
          : collabSent.length ? <div className="shared-list">
            {collabSent.map((share) => <button className="shared-card" key={share.id} onClick={() => open(share, !share.sourceDeleted)}>
              <span className="shared-file-icon sent-file"><FileText size={19} /></span>
              <span className="shared-card-main"><b>{share.name}</b><small>{recipientsLabel(share)} · {modeLabel(share)}{share.sourceDeleted ? " · source supprimée" : ""}</small></span>
              <span className={`shared-permission ${share.mode === "edit" ? "editable" : "readonly"}`}>{share.mode === "edit" ? <><PencilLine size={13} /> Modification</> : <><ShieldCheck size={13} /> Lecture seule</>}</span>
              <span className="shared-date"><Clock3 size={14} />{fmtDate(share.createdAt)}</span>
              <ArrowUpRight className="shared-open-icon" size={17} />
            </button>)}
          </div> : <div className="shared-empty"><span><Send size={20} /></span><div><b>Tu n’as encore rien partagé en collaboration</b><p>Utilise l’action « Partager » sur un document pour collaborer avec tes camarades.</p></div></div>}
      </section>

      <section className="shared-section">
        <div className="shared-section-heading">
          <div className="shared-section-icon correction"><GraduationCap size={18} /></div>
          <div><h2>Correction</h2><p>Documents envoyés à l’enseignant pour être corrigés</p></div>
          <span className="shared-kind correction">Correction</span>
          {!loading && <span className="shared-count">{correctionSent.length}</span>}
        </div>
        {loading && !shares ? <div className="shared-loading"><LoaderCircle className="spin" size={19} /> Chargement…</div>
          : error && !shares ? <div className="shared-empty"><span><AlertCircle size={21} /></span><div><b>Chargement impossible</b><p>Réessaie quand la connexion sera rétablie.</p></div></div>
          : correctionSent.length ? <div className="shared-list">
            {correctionSent.map((share) => <button className="shared-card" key={share.id} onClick={() => open(share, !share.sourceDeleted)}>
              <span className="shared-file-icon correction-file"><FileText size={19} /></span>
              <span className="shared-card-main"><b>{share.name}</b><small>Envoyé à {share.teacherName ?? "l’enseignant"} · {modeLabel(share)}{share.sourceDeleted ? " · source supprimée — copie figée chez l'enseignant" : ""}</small></span>
              {correctionBadge(share)}
              <ArrowUpRight className="shared-open-icon" size={17} />
            </button>)}
          </div> : <div className="shared-empty"><span><GraduationCap size={20} /></span><div><b>Tu n’as encore rien envoyé en correction</b><p>Utilise l’action « Partager » puis « Envoyer à l’enseignant pour correction » sur un document WordScribe.</p></div></div>}
      </section>
    </div>
  );
}
