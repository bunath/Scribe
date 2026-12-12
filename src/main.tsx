import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import App from "./App";
import "./style.css";
import "./style-redesign.css";

// Démarrage (version bureau) : la fenêtre doit être visible dès que
// possible, sans attendre le montage de React — l'effet de App.tsx ne fait
// que confirmer l'affichage (filet de sécurité si la fenêtre a été
// restaurée masquée par une ancienne version).
if (isTauri()) {
  void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
    void getCurrentWindow().show().catch(() => {});
  }).catch(() => {});
}

performance.mark("scribe:react-entry");
createRoot(document.getElementById("root")!).render(<App />);
