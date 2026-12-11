import { CloudOff, RefreshCw, ShieldAlert } from "lucide-react";

export default function ServerOfflineScreen({ error, onRetry }: { error: string; onRetry: () => void }) {
  return <main className="server-offline-screen" role="alert" aria-live="assertive">
    <div className="server-offline-orbit server-offline-orbit-one" /><div className="server-offline-orbit server-offline-orbit-two" />
    <section className="server-offline-card">
      <div className="server-offline-symbol"><CloudOff size={28} /></div>
      <span className="server-offline-eyebrow"><i /> CONNEXION AU SERVEUR</span>
      <h1>Le serveur ne répond pas</h1>
      <p>Scribe a mis les transferts en pause pour protéger tes fichiers. Ton compte reste connecté sur cet appareil.</p>
      <div className="server-offline-detail"><ShieldAlert size={17} /><span>{error || "La connexion au serveur Scribe a été interrompue."}</span></div>
      <button className="primary" onClick={onRetry}><RefreshCw size={16} /> Réessayer la connexion</button>
      <small>Cette page se rétablira dès que le serveur sera de nouveau joignable.</small>
    </section>
  </main>;
}
