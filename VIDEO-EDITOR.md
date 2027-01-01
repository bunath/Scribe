# Montage vidéo dans Scribe

Les projets de montage utilisent OpenReel, construit depuis le fork public [`bunath/videoscribe`](https://github.com/bunath/videoscribe). FreeCut et l’ancienne timeline Scribe ne sont pas utilisés pour créer de nouveaux montages.

## Utilisation

Dans un dossier où l’écriture est autorisée, choisis **Créer → Montage vidéo OpenReel**. Le fichier `.videoscribe` garde la timeline et les réglages du montage. Les médias choisis sur l’ordinateur sont téléversés dans le dossier d’assets du projet ; les médias déjà dans Scribe peuvent être ajoutés comme liens, sans recopier leurs octets. À la réouverture, Scribe transmet à OpenReel des liens temporaires vers les médias. L’export MP4 est enregistré à côté du projet.

Le bouton **Versions** affiche les anciennes timelines, leur taille et leur nombre de médias avant restauration. L’API conserve les versions pendant 21 jours.

## Récupération

En mode intégré Scribe, OpenReel ne propose jamais de récupérer un ancien projet : la fenêtre « Récupérer votre travail » est désactivée (`useProjectRecovery(false)` dans le patch, commit `aa706a8` du fork porté dans `bunath/videoscribe`). Scribe est la source de vérité et possède déjà les versions serveur (21 jours). L'autosave local d'OpenReel continue d'écrire en arrière-plan mais n'est plus proposé. En mode OpenReel autonome, la récupération fonctionne comme avant.

## Médias manquants et nettoyage

À l'ouverture et avant chaque enregistrement, Scribe vérifie que chaque média du projet existe encore : fichier présent dans le dossier `<projet>.videoscribe.assets/` pour les imports depuis l'ordinateur, fichier Scribe présent pour les liens. Si un média est introuvable, un bandeau « Média manquant — réimporte-le » liste les noms et l'enregistrement est bloqué tant qu'il n'est pas réimporté ou retiré du montage — le projet ne s'enregistre jamais silencieusement incomplet.

Le bouton **Nettoyer les médias inutilisés** liste les fichiers du dossier d'assets que plus aucun média ne référence et propose de les retirer (confirmation in-app). Quand un média est retiré du montage dans OpenReel, Scribe propose aussi de retirer son fichier du dossier du projet.

## Export et import portable

Le bouton **Exporter le projet** crée un seul fichier `<titre>-<horodatage>.oreelpack` à côté du projet : c'est le format `OREELPACK01` d'OpenReel (en-tête + manifeste JSON + médias + polices), avec tous les médias du projet dedans. Le bouton **Importer un projet** ouvre un fichier `.oreelpack` comme une copie indépendante (nouveaux identifiants, jamais d'écrasement de l'original) ; ses médias sont ensuite envoyés dans le dossier d'assets du projet, comme un import depuis l'ordinateur. Pour les très gros médias, l'export passe par le pont `postMessage` : au-delà de quelques Go, préfère l'export MP4 ou le partage Scribe.

## Partage et collaboration

Partager un projet `.videoscribe` partage en bloc le projet, son dossier d'assets et les fichiers liés depuis Scribe : un invité qui ouvre le projet voit tous ses médias, sans « média manquant ». Techniquement, les assets sont accessibles via le partage (`share` + `asset`, déjà prévu côté serveur) et les liens « Mes dossiers » du propriétaire via la route `share` + `ref`, qui ne sert que les chemins listés dans le projet — aucun autre fichier du propriétaire n'est accessible par ce biais.

Limite actuelle : le montage partagé se modifie à tour de rôle, comme un document WordScribe : une seule personne détient le verrou d'édition à la fois (bail de 30 s, prolongé toutes les 10 s), les autres voient qui modifie et qui regarde, et la sauvegarde est refusée (409) si le montage a changé depuis son ouverture — le panneau de conflit propose alors de recharger la dernière version ou d'enregistrer une copie dans « Mes dossiers ». Pas de coédition simultanée : deux personnes ne modifient jamais la même timeline en même temps, et il n'y a pas de fusion des modifications.

## Premier démarrage et reconstruction

`pnpm tauri dev`, `pnpm run build` et `pnpm run build:web` vérifient que le build OpenReel correspond au patch Scribe actuel. La vérification est rapide quand il est déjà à jour. Au premier lancement ou après une modification du patch, elle clone le fork à un commit précis, applique le patch et construit l’éditeur. Pour demander explicitement un nouveau build :

```powershell
pnpm video:build
```

Les modifications du fork sont conservées dans `patches/openreel-scribe.patch`. Le clone de travail se trouve dans `work/openreel-video` et les fichiers compilés dans `public/tools/openreel` (ignorés par Git).

## Déploiement de l’API

Le site et l’éditeur vidéo sont livrés avec le client Scribe. Le serveur ne reçoit que les fichiers et leurs métadonnées. `server/src/index.js` reconnaît désormais `.videoscribe` pour les versions et les médias associés, et sert les fichiers liés d'un projet partagé (route `share` + `ref`) : ces modifications doivent être déployées sur le serveur pour avoir l’historique de 21 jours, les liens de médias dans les projets partagés et la vérification des médias manquants sur un projet partagé. Elles ne modifient ni MariaDB ni les ports/Funnel.

La collaboration sur un montage vidéo reprend le mécanisme des documents WordScribe (présence + verrou à bail + sauvegarde conditionnée, `server/src/collab.js`) : le partage en écriture est conservé pour les projets `.videoscribe`, l'invité peut écrire le projet et ses assets, et la correction reste réservée aux documents Word. Il n'y a pas de coédition simultanée : une seule personne modifie à la fois.
