import { createRoot } from "react-dom/client";
import App from "./App";
import "./style.css";
import "./style-redesign.css";

performance.mark("scribe:react-entry");
createRoot(document.getElementById("root")!).render(<App />);
