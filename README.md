# Martinews Scribe

Espace d’écriture lié à **Presence** : un compte par personne de la feuille d’appel,
un dossier privé par personne, un tronc commun collaboratif, corrections de l’enseignant,
import de dossiers par morceaux reprenables et historique compressé des documents natifs.

```
docs/        sortie générée du site web ; publiée par GitHub Pages Actions
src/         front React + TypeScript (partagé web + Tauri)
src-tauri/   app Windows / macOS / Linux (Tauri 2, mises à jour signées via GitHub Releases)
server/      serveur Node : comptes, fichiers, partages, corrections, mails Brevo
.github/     CI + Release (repris de Pieride, sans Discord)
```

## Serveur

Voir [server/README.md](server/README.md). L’URL configurée est `https://nath.tailffd3b0.ts.net:10000/api`; le Funnel existant de Presence sur le port `443` reste indépendant.
Les données sont rangées dans `DATA_DIR/Scribe/<feuille>/<personne>/…` avec un dossier `shared/` par feuille.
Le tronc commun est collaboratif par défaut ; l’enseignant peut restreindre des sous-dossiers. Les documents WordScribe s’ouvrent avec un verrou d’édition à bail (une seule personne modifie à la fois, les autres voient qui modifie) et une sauvegarde conditionnée à la version chargée : en cas de conflit, l’éditeur propose de recharger, d’enregistrer une copie ou de comparer l’historique. La coédition en direct avec curseurs n’existe pas encore.

## Site web
`npm ci && npm run build:web` régénère `docs/` depuis `public/` et `src/`. L’adresse de l’API est configurée dans `public/config.js`.
Le workflow Pages construit puis publie le site à chaque push sur `main` (dans GitHub, choisir **Settings > Pages > GitHub Actions**). Les bundles compilés ne sont pas conservés comme sources Git.

## App Tauri
Avec pnpm, `pnpm install` puis `pnpm tauri dev` fonctionne aussi ; les scripts de compilation de `esbuild` (binaire indispensable à Vite, installé par son `postinstall`) et de `protobufjs` sont autorisés dans `pnpm-workspace.yaml`. N'utiliser qu'un seul gestionnaire de paquets (pnpm) pour ce dépôt : ne pas mélanger `npm install` et `pnpm install` dans le même `node_modules`, sinon pnpm déplace les paquets installés par npm vers `node_modules/.ignored`.
`npm ci && npm run tauri dev` / `npm run tauri build`. La clé publique est déjà configurée dans `src-tauri/tauri.conf.json`.
La clé privée de signature existe uniquement dans `.tauri/scribe.key` sur la machine de développement ; ce dossier est ignoré par Git et exclu du ZIP. Avant une release, ajoute son contenu comme secret GitHub Actions `TAURI_SIGNING_PRIVATE_KEY`. Si tu remplaces cette paire, mets à jour `plugins.updater.pubkey` avec la nouvelle clé publique. Le secret de mot de passe est facultatif.

Le dépôt configuré pour l'updater est `nathbu92/Scribe` ; change cette URL si le dépôt est déplacé. Pour publier, crée un brouillon `v0.1.0` sur GitHub, utilise une branche `release/0.1.0`, puis lance Actions > Release.

## Flux
Presence > Admin > « Martinews Scribe » (identifiant + mot de passe admin, e-mail facultatif)
→ comptes + **PDF des codes**. 1re connexion : nom de la feuille + identifiant + code → choix du mot de passe
(le code est supprimé). L'enseignant peut régénérer un/plusieurs/tous les codes (Administration).
Presence autorise la création via la session de l’enseignant déjà ouverte; aucune clé de serveur n’est embarquée dans la page publique.

## Éditeurs et médias

- **WordScribe :** basé sur `@forevka/wordcanvas`, pour les documents `.word.json`, avec import DOCX, export DOCX/PDF, sauvegarde automatique, historique et envoi en correction. Les anciens `.doc.html` restent ouvrables avec TipTap.
- **Aperçus :** PDF.js pour les PDF et Video.js pour les fichiers audio/vidéo importés.
- **Montage :** l’intégration OpenReel est temporairement retirée de l’interface pendant son nettoyage. Le dépôt serveur reste limité à l’API, MariaDB et aux fichiers Scribe.

## Développement

```sh
npm ci
npm run dev
```

Le dépôt source et les éditeurs sont distribués séparément de l’API. Les forks visibles dans le compte personnel `nathbu92` ne sont pas dans l’organisation `bunath` affichée dans GitHub Desktop ; le fork WordScribe attendu sous `bunath/wordscribe` reste à établir. Les limites de livraison sont suivies dans [RESTE-A-FAIRE.md](RESTE-A-FAIRE.md).
