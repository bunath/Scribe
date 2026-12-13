# Montage vidéo dans Scribe

Les projets de montage utilisent OpenReel, construit depuis le fork public [`bunath/videoscribe`](https://github.com/bunath/videoscribe). FreeCut et l’ancienne timeline Scribe ne sont pas utilisés pour créer de nouveaux montages.

## Utilisation

Dans un dossier où l’écriture est autorisée, choisis **Créer → Montage vidéo OpenReel**. Le fichier `.videoscribe` garde la timeline et les réglages du montage. Les médias choisis sur l’ordinateur sont téléversés dans le dossier d’assets du projet ; les médias déjà dans Scribe peuvent être ajoutés comme liens, sans recopier leurs octets. À la réouverture, Scribe transmet à OpenReel des liens temporaires vers les médias. L’export MP4 est enregistré à côté du projet.

Le bouton **Versions** affiche les anciennes timelines, leur taille et leur nombre de médias avant restauration. L’API conserve les versions pendant 21 jours.

## Premier démarrage et reconstruction

`pnpm tauri dev`, `pnpm run build` et `pnpm run build:web` vérifient que le build OpenReel correspond au patch Scribe actuel. La vérification est rapide quand il est déjà à jour. Au premier lancement ou après une modification du patch, elle clone le fork à un commit précis, applique le patch et construit l’éditeur. Pour demander explicitement un nouveau build :

```powershell
pnpm video:build
```

Les modifications du fork sont conservées dans `patches/openreel-scribe.patch`. Le clone de travail se trouve dans `work/openreel-video` et les fichiers compilés dans `public/tools/openreel` (ignorés par Git).

## Déploiement de l’API

Le site et l’éditeur vidéo sont livrés avec le client Scribe. Le serveur ne reçoit que les fichiers et leurs métadonnées. `server/src/index.js` reconnaît désormais `.videoscribe` pour les versions et les médias associés : cette modification doit être déployée sur le serveur pour avoir l’historique de 21 jours et les liens de médias dans les projets partagés. Elle ne modifie ni MariaDB ni les ports/Funnel.

La collaboration en temps réel sur un montage vidéo n’est pas activée. Le format conserve un projet personnel et ses médias ; le traitement vidéo à grande échelle dépend aussi des codecs et de la mémoire disponibles dans la WebView.
