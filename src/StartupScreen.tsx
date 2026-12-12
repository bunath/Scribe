import { useEffect, useState } from "react";
import { ArrowRight, LoaderCircle, ShieldCheck } from "lucide-react";

type Props = {
  stage: "splash" | "checking";
};

const videoUrl = `${import.meta.env.BASE_URL}startup/brag-about-brag.mp4`;
const posterUrl = `${import.meta.env.BASE_URL}startup/brag-poster.jpg`;

export default function StartupScreen({ stage }: Props) {
  const [videoFailed, setVideoFailed] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  useEffect(() => {
    // Issue #2 : la vidéo (2,6 Mo) ne fait pas partie du chemin critique.
    // Elle ne se monte qu'une fois le navigateur inactif (repli : 3 s),
    // jamais en économie de données ou sur une connexion 2G. En attendant,
    // le dégradé CSS et le poster restent affichés — et sur un démarrage
    // rapide, l'écran disparaît avant même que la vidéo ne soit demandée.
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (connection?.saveData || (connection?.effectiveType && ["slow-2g", "2g"].includes(connection.effectiveType))) return;
    let idleId: number | undefined;
    let fallback: number | undefined;
    if (typeof window.requestIdleCallback === "function") {
      idleId = window.requestIdleCallback(() => setVideoReady(true), { timeout: 3_000 });
    } else {
      fallback = window.setTimeout(() => setVideoReady(true), 3_000);
    }
    return () => {
      if (idleId !== undefined) window.cancelIdleCallback?.(idleId);
      if (fallback !== undefined) window.clearTimeout(fallback);
    };
  }, []);
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

  return (
    <main className="startup-screen" aria-live="polite">
      <div className="startup-glow startup-glow-a" />
      <div className="startup-glow startup-glow-b" />
      <section className="startup-card">
        <div className="startup-brandbar">
          <div className="startup-brandmark" aria-hidden="true"><span>S</span><i /></div>
          <div className="startup-brandname"><b>Martinews <span>Scribe</span></b><small>ESPACE DE TRAVAIL</small></div>
          <span className="startup-local-pill"><ShieldCheck size={14} /> Connexion sécurisée</span>
        </div>

        <div className="startup-layout">
          <div className={`startup-reel ${videoFailed ? "video-failed" : ""}`}>
            {!videoFailed && videoReady && !reducedMotion && <video
              src={videoUrl}
              poster={posterUrl}
              autoPlay
              muted
              loop
              playsInline
              preload="none"
              aria-hidden="true"
              onError={() => setVideoFailed(true)}
            />}
            <div className="startup-reel-shade" />
            <div className="startup-reel-caption"><span className="startup-reel-dot" /> Un espace pour créer, écrire et collaborer</div>
            <span className="startup-reel-label">MARTINEWS · SCRIBE</span>
            <span className="startup-reel-credit">Vidéo de démonstration · /brag</span>
          </div>

          <div className="startup-copy">
            <span className="startup-eyebrow">{stage === "splash" ? "VOTRE ESPACE DE TRAVAIL" : "CONNEXION AU SERVEUR"}</span>
            <h1>{stage === "splash" ? "Vos projets, prêts à reprendre." : "Nous préparons votre espace."}</h1>
            <p>{stage === "splash" ? "Retrouve tes documents, tes idées et ton équipe au même endroit." : "Vérification du serveur Martinews Scribe et de votre session."}</p>

            <div className="startup-status"><LoaderCircle className="spin" size={17} /><span>{stage === "splash" ? "Démarrage de Scribe…" : "Recherche du serveur…"}</span><ArrowRight size={15} /></div>

            <div className="startup-progress"><i /></div>
            <small className="startup-footnote">Tes identifiants et tes documents restent dans ton espace Scribe.</small>
          </div>
        </div>
      </section>
      <footer className="startup-footer"><span>Martinews Scribe</span><span>Initialisation</span></footer>
    </main>
  );
}
