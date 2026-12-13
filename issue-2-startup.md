# Issue #2 — Lenteur au démarrage (« L'application mets 1 min à démarrer c bcp trop »)

## Mesures de référence (build production, `main` @ 4164074, 12 déc. 2026)

Build local : `tsc -b` OK, `npm run build` OK en ~34 s (Vite 8 / Rolldown).

Chunks initiaux (chargés au premier écran, `dist/index.html`) :

| Fichier | Taille | gzip |
| --- | --- | --- |
| `assets/index-Dgi1buNY.js` (entrée) | 188 Ko | ~62 Ko |
| `assets/index-CQ02t09d-Bi5cjL6C.js` (partagé : React, API, stores) | 247 Ko | ~62 Ko |
| `assets/rolldown-runtime-*.js` | ~26 Ko | — |
| `assets/index-*.css` | 83 Ko | — |

Vérifié : **WordCanvas / PDF.js / Video.js ne sont PAS dans le chunk initial**.
Ils sont tous en `lazy()` (`WordCanvasEditor`, `Viewer` → `PdfJsViewer` /
`VideoJsPlayer`) et ne se chargent qu'à l'ouverture d'un fichier. Les
occurrences de `wordcanvas` dans le chunk initial ne sont que la table
`__vite__mapDeps` de Vite (métadonnées de preload, rien n'est téléchargé
au démarrage). En revanche les chunks lourds existent et pèsent :
`editorApp` ~59,6 Mo, `worker` ~15,7 Mo (WordCanvas), `PdfJsViewer`
445 Ko, `VideoJsPlayer` 291 Ko, `inlineExport` 773 Ko — ils ne doivent
jamais être préchargés au démarrage.

Autres éléments du chemin critique :
- `public/startup/brag-about-brag.mp4` : 2,6 Mo, montée en `autoplay` 180 ms
  après le montage de l'écran de démarrage (avant : `preload="none"` mais
  l'autoplay déclenche quand même le téléchargement). En local Tauri c'est
  instantané, mais sur GitHub Pages / réseau lent ça concurrence les chunks JS.
- `public/config.js` : ~110 o, synchrone, négligeable.
- `index.html` : écran `preboot` inline, peint avant le JS.

## Comportement actuel du démarrage (code lu le 12 déc. 2026)

- `App.tsx` : `connectServer(true)` restaure la session (`A.me()`,
  timeout 4 s) ou appelle `A.health()` (timeout 4 s). Tant que la première
  connexion n'est pas terminée **et** que le statut est `checking`, l'écran
  de démarrage reste affiché. Sans token, le login apparaît après 120 ms.
  **Avec token et serveur lent/injoignable, le splash peut donc bloquer
  jusqu'à ~4 s** (puis écran hors ligne / login avec erreur).
- `Login.tsx` gère déjà l'état `checking` (« Vérification en cours, cela ne
  bloque pas la fenêtre ») et désactive le bouton tant que le serveur n'est
  pas `online`.
- Updater Tauri : vérification planifiée 2,5 s après `booted`
  (`update.ts` importe déjà `plugin-updater` en dynamique).
- Fenêtre Tauri : `visible` non précisé dans `tauri.conf.json` (défaut :
  visible). Le plugin `window-state` restaure l'état précédent ; la
  fermeture vers le tray masque la fenêtre, donc un état restauré « masqué »
  ne peut pas être exclu sans forcer l'affichage au montage de React.

## Correctifs appliqués sur `fix/scribe-issue-2`

1. **Budget réseau de démarrage 2 s** (`App.tsx`) : une échéance de 2 s
   débloque le premier écran (login ou app) quoi qu'il arrive ; la
   restauration de session continue en arrière-plan et bascule vers l'app
   ou l'état hors ligne quand elle se termine. Le login / l'état hors ligne
   ne sont plus jamais bloqués plus de 2 s sur le réseau.
2. **Journalisation des mesures de démarrage** (`App.tsx`) : marques
   `scribe:boot-deadline`, `scribe:first-interactive` et mesure
   `scribe:preboot-to-first-interactive` (console, devtools
   Performance) pour mesurer avant/après sur la machine de test.
3. **Vidéo de démarrage hors du chemin critique** (`StartupScreen.tsx`) :
   la vidéo ne se monte qu'une fois le navigateur inactif
   (`requestIdleCallback`, repli 3 s) et jamais en économie de données /
   connexion 2G. Le poster et le dégradé CSS restent affichés avant.
4. **Updater à l'idle** (`App.tsx`) : la vérification de mise à jour
   n'est plus planifiée à 2,5 s mais sur `requestIdleCallback` (repli 10 s),
   uniquement si la fenêtre est visible.
5. **Écrans secondaires en lazy** (`App.tsx`) : `TransferDetails` et
   `ServerOfflineScreen` passent en `lazy()` comme les autres écrans ;
   `StartupScreen` et `TransferCenter` restent synchrones (premier écran).
6. **Fenêtre Tauri affichée immédiatement** (`tauri.conf.json` +
   `App.tsx`) : `visible: true` explicite et `getCurrentWindow().show()`
   au montage de React, pour ne pas dépendre de l'état restauré par
   `window-state` (fermeture vers le tray).

## Critères visés

- Premier écran < 1 s en Tauri release local.
- Interactif < 3 s hors ligne.
- Message clair < 5 s si le serveur est arrêté (borne : timeout `me()` 4 s,
  écran débloqué à 2 s, message d'erreur affiché dès la réponse).

## Hypothèses (ordre de probabilité, analyse du 11 déc. 2026)

1. Session restaurée + serveur / Tailscale / Funnel / MariaDB lent ou
   injoignable (le splash attendait jusqu'à 4 s, sans retour avant).
2. Cold start Tauri / WebView2 / antivirus / `window-state` / tray /
   updater, ou compilation Vite en `npm run dev`.
3. Vidéo de démarrage 2,6 Mo en autoplay dès 180 ms.
4. Lenteur serveur / base de données.

## Questions ouvertes — réponses de Nathanaël attendues, ne pas inventer

- La minute a-t-elle été mesurée sur Tauri Windows, sur le site web
  (GitHub Pages) ou en `npm run dev` ?
- Écran bloqué : fenêtre blanche, vidéo splash, login, ou chargement
  des fichiers ?
- Connexion automatique (session restaurée) ou écran de login ?
- PC / réseau / serveur allumé ou non pendant le test ?

## À valider après fusion (sur la machine de Nathanaël)

- Temps réel de démarrage Tauri Windows release (avant/après) avec les
  mesures `performance` ci-dessus (devtools → Performance).
- Même mesure sur GitHub Pages et en `npm run dev`, pour situer la minute
  signalée.
- Comportement serveur arrêté : login visible ≤ 2 s, message « Serveur
  indisponible » ≤ ~4-5 s, bouton Réessayer fonctionnel.
