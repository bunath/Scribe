import { LoaderCircle, ShieldCheck } from "lucide-react";

type Props = {
  stage: "splash" | "checking";
};

// Retour de test (point 1) : le splash vidéo (brag-about-brag.mp4, 2,6 Mo)
// a été supprimé — Nathanaël le trouvait moche et il n'avait rien à faire
// dans le chemin critique du démarrage. Le nouvel écran est un simple
// panneau centré, assorti au fond sombre de l'app (même langage visuel que
// le pré-démarrage dans index.html), sans aucun asset à charger : il
// s'affiche instantanément et disparaît dès que l'app est prête (max 2 s,
// voir BOOT_NETWORK_BUDGET_MS dans App.tsx).
export default function StartupScreen({ stage }: Props) {
  return (
    <main className="startup-screen" aria-live="polite">
      <div className="startup-glow startup-glow-a" />
      <div className="startup-glow startup-glow-b" />
      <section className="startup-card startup-card-simple">
        <div className="startup-brandmark startup-brandmark-lg" aria-hidden="true"><span>S</span><i /></div>
        <div className="startup-brandname"><b>Martinews <span>Scribe</span></b><small>ESPACE DE TRAVAIL</small></div>

        <span className="startup-eyebrow">{stage === "splash" ? "VOTRE ESPACE DE TRAVAIL" : "CONNEXION AU SERVEUR"}</span>
        <h1>{stage === "splash" ? "Vos projets, prêts à reprendre." : "Nous préparons votre espace."}</h1>
        <p>{stage === "splash" ? "Retrouve tes documents, tes idées et ton équipe au même endroit." : "Vérification du serveur Martinews Scribe et de votre session."}</p>

        <div className="startup-status"><LoaderCircle className="spin" size={17} /><span>{stage === "splash" ? "Démarrage de Scribe…" : "Recherche du serveur…"}</span></div>

        <div className="startup-progress"><i /></div>
        <small className="startup-footnote">Tes identifiants et tes documents restent dans ton espace Scribe.</small>
        <span className="startup-local-pill"><ShieldCheck size={14} /> Connexion sécurisée</span>
      </section>
      <footer className="startup-footer"><span>Martinews Scribe</span><span>Initialisation</span></footer>
    </main>
  );
}
