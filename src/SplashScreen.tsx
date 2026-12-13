import { useEffect, useRef } from "react";
import { SPLASH_MAX_MS, SPLASH_START_TIMEOUT_MS, splashShouldFinish, splashVideoUrl } from "./splash";

// Splashscreen (v1.1.0) : la vidéo de démarrage joue en plein écran, puis
// l'app s'affiche. Elle ne bloque jamais le démarrage :
// - fin de la vidéo → app ;
// - clic n'importe où, bouton « Passer » ou Échap → app tout de suite ;
// - erreur de chargement (fichier absent, codec non lu) → app comme avant ;
// - vidéo qui ne démarre pas ou lecture bloquée → app après le délai
//   maximal (voir splash.ts).
// La vidéo seule fait office de splashscreen : aucun texte n'est ajouté
// en surimpression. Dans le navigateur web, même comportement : si la
// vidéo ne peut pas jouer, l'app démarre normalement.
export default function SplashScreen({ onDone }: { onDone: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const startedRef = useRef(false);
  const doneRef = useRef(false);
  const finish = () => { if (!doneRef.current) { doneRef.current = true; onDone(); } };

  useEffect(() => {
    const t0 = Date.now();
    const timer = window.setInterval(() => {
      if (splashShouldFinish({ started: startedRef.current, elapsedMs: Date.now() - t0 })) finish();
    }, 250);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") finish(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Le minuteur de fin est borné par SPLASH_MAX_MS ; ce garde-fou couvre
  // le cas où l'événement `ended` ne se déclencherait pas.
  useEffect(() => {
    const timer = window.setTimeout(finish, SPLASH_MAX_MS + 500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="splash" onClick={finish} role="button" aria-label="Passer l'introduction" tabIndex={0}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") finish(); }}>
      <video
        ref={videoRef}
        className="splash-video"
        src={splashVideoUrl()}
        autoPlay
        muted
        playsInline
        onPlaying={() => { startedRef.current = true; }}
        onEnded={finish}
        onError={finish}
      />
      <button type="button" className="splash-skip" onClick={(e) => { e.stopPropagation(); finish(); }}>Passer</button>
    </div>
  );
}
