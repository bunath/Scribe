import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // Ne pas surveiller le code Rust : c'est le watcher de Tauri qui s'en
    // charge. Sans ça, Vite regarde aussi dans src-tauri/target/ et peut
    // tomber sur les .exe / .pdb / .dll verrouillés par Windows.
    watch: { ignored: ["**/src-tauri/**"] },
  },
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
});
