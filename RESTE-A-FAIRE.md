# Martinews Scribe — reste à faire et critères de livraison

**État du document :** 11 décembre 2026
**Dépôt :** `C:\informatique\GitHub\Scribe`
**But :** suivre précisément les travaux nécessaires pour livrer Scribe sur le Web et dans les applications Tauri, avec des espaces privés, un tronc commun, l’import d’un fonds initial d’environ 100 Go et des outils adaptés aux différents formats.

> **Mise à jour de périmètre :** cette liste détaillée a été rédigée avant la décision de ne garder que WordScribe et OpenReel. Les anciens éditeurs Excel/diaporama/dessin mentionnés plus bas ne font plus partie du produit. Le plan actif et l’état du tri sont dans [PLAN-WORD-VIDEO.md](PLAN-WORD-VIDEO.md). OpenReel est temporairement masqué ; ses changements restent locaux et non commités. Le serveur distant a répondu « connexion refusée » après son dernier redémarrage : diagnostiquer le service avant tout nouveau déploiement.

> Ce document distingue le code local de ce qui est déjà déployé. Les changements décrits comme « présents dans le dépôt » ne sont pas encore installés sur `nath.tailffd3b0.ts.net`. Ne pas considérer le serveur distant comme mis à jour tant que le déploiement et les vérifications n’ont pas été effectués.

## 1. Décisions de structure

### Dossiers et comptes

```text
DATA_DIR/Scribe/<feuille>/
├── shared/                         # tronc commun
│   ├── .versions/                  # versions des documents Scribe
│   └── ...
├── <identifiant-personne>/         # un espace privé par personne
│   ├── .versions/
│   └── ...
└── ...
```

- Presence reste la source des noms et des comptes : Scribe crée un compte par personne active de la feuille d’appel à la création de l’espace. Aucun ajout manuel d’élève n’est demandé dans Scribe.
- Chaque personne commence dans son dossier privé. Les personnes peuvent partager un fichier avec les membres de la même feuille ; le partage avec l’enseignant sert à l’onglet Corrections.
- Un nouvel espace ouvre par défaut le tronc commun à l’écriture pour toute la feuille. L’enseignant peut poser des règles sur les sous-dossiers ; la règle du chemin le plus précis l’emporte.
- MariaDB contient les comptes, hachages, partages, droits et réglages. Le contenu des fichiers reste sur disque dans `DATA_DIR`; les médias ne vont pas dans MariaDB.

### État local déjà présent

- **Interface fichiers :** dossier personnel et tronc commun, fil d’Ariane, recherche, import avec progression ; la création active est limitée à WordScribe et aux dossiers. Les fichiers d’autres formats restent importables et téléchargeables.
- **Comptes depuis Presence :** l’onglet Martinews Scribe indique quand l’espace unique de la feuille existe. Le bouton de gestion authentifie l’enseignant, réaffiche les identifiants et l’état des comptes, signale les mots de passe déjà définis et permet de régénérer seulement les codes des comptes en attente. Aucun compte n’est ajouté manuellement ; les anciens codes restent irrécupérables.
- **Correction :** l’action d’envoi à l’enseignant est présente dans la liste et WordScribe ; le serveur accepte les `.word.json`. L’utilisateur a signalé que l’historique et l’envoi à correction ne fonctionnent pas encore correctement dans WordScribe : leur validation reste ouverte.
- **Import de dossier :** le navigateur conserve les chemins relatifs et envoie les fichiers en série. Un fichier est découpé en morceaux de 8 Mio ; le serveur contrôle le SHA-256 de chaque morceau, confirme sa position et garde les transferts partiels pour une reprise après interruption. Le bouton de pause arrête le transfert au morceau courant ; sélectionner de nouveau le même dossier reprend le morceau actif et ignore les fichiers déjà terminés.
- **Sécurité disque des imports :** la limite par fichier par défaut est 200 Gio ; le serveur garde au moins 2 Gio libres sur le volume `DATA_DIR` et tient compte des transferts encore attendus. Ces valeurs sont réglables par `MAX_FILE_BYTES` et `MIN_FREE_BYTES` dans l’environnement serveur.
- **Historique des fichiers natifs :** le serveur versionne plusieurs anciens formats et `.word.json` sur 21 jours. Il reste à valider l’ouverture, l’aperçu et la restauration dans WordScribe avec un compte réel.
- **Éditeurs actifs :** WordScribe pour les nouveaux documents, TipTap pour les anciens `.doc.html`, PDF.js pour les PDF et Video.js pour l’aperçu des médias. Le montage OpenReel est masqué temporairement.
- **Serveur :** selon le terminal fourni, `martinews-scribe` n’a pas écouté sur `127.0.0.1:8787` après le dernier redémarrage. La cause n’est pas encore diagnostiquée ; ne pas relancer un déploiement avant de lire l’état et le journal systemd.
- **Vérifications de ce tri :** `pnpm lint` réussi. Aucun build ni test applicatif exécuté dans cette étape.

## 2. Bloquants avant l’import des 100 Go

### P0 — Préparer le volume et livrer l’API modifiée

1. Vérifier la capacité et l’espace libre du volume qui contient `DATA_DIR`; conserver une marge pour le backup, l’historique et la croissance future.
2. Sauvegarder MariaDB et le répertoire Scribe avant le premier import. La restauration doit couvrir les deux : la base seule ne contient pas les documents.
3. Déployer la version actuelle de `server/` sans toucher à la configuration Funnel déjà utilisée par Presence. Avant tout changement réseau, relever `tailscale funnel status`; ne jamais utiliser une commande qui réinitialise ou désactive toute la configuration existante.
4. Confirmer le service systemd au démarrage et le health check local `http://127.0.0.1:8787/api/health`.
5. Tester une sélection de quelques petits fichiers et sous-dossiers, puis plusieurs fichiers de plusieurs centaines de Mio, une pause, une reprise et un redémarrage du service.
6. Seulement après ces points, importer le fonds complet. Commencer par un lot représentatif, vérifier les chemins et les aperçus, puis poursuivre en plusieurs lots si nécessaire.

**Acceptation P0 :** aucun fichier de l’import n’est chargé intégralement en mémoire par l’interface ; la progression avance fichier par fichier et par octets ; les fichiers gardent leur chemin ; une coupure ne force pas à renvoyer les morceaux déjà confirmés ; l’API refuse proprement un import qui ne laisse pas la réserve disque ; une erreur permet de voir le fichier concerné et de reprendre.

### Limites techniques à traiter

- L’import initial n’est pas encore validé par un véritable essai de 100 Go. La vérification de type n’en prouve pas le comportement sous cette charge.
- L’interface de sélection de dossiers utilise l’attribut `webkitdirectory`; vérifier son comportement dans Chrome/Edge, WebKit de Tauri sur macOS/Linux et WebView2 sous Windows.
- Un fichier Office supérieur à 20 Mio est conservé dans son format original pour éviter de convertir un gros fichier en mémoire. Il n’est donc pas automatiquement éditable par l’éditeur intégré.
- Les fichiers téléchargés sont écrits sous leur chemin final et remplacent un fichier du même nom. Ajouter une confirmation de remplacement et un écran de conflit pour éviter un écrasement accidentel.
- Chaque morceau est vérifié, mais il n’y a pas encore de manifeste final signé par le client pour attester le hash total du fichier. Garder la vérification par morceau ; ajouter éventuellement le hash final calculé en flux côté serveur.
- Les sessions inactives sont conservées jusqu’à 30 jours. Ajouter un écran d’administration indiquant la taille consommée par `.uploads` et permettant de purger uniquement les sessions expirées ou abandonnées.

## 3. Coédition, droits et sauvegardes

### P0 — Éviter les écrasements concurrents

Le tronc commun et les partages permettent à plusieurs personnes d’écrire, mais les sauvegardes actuelles remplacent un document entier. Deux personnes dans le même document au même moment peuvent donc écraser le dernier enregistrement de l’autre. Avant d’annoncer une coédition simultanée, choisir et implémenter l’une de ces stratégies :

1. intégrer un moteur CRDT/OT avec curseurs et fusion de changements ; ou
2. commencer par un verrou d’édition explicite, un bail qui expire et une sauvegarde conditionnée à la version chargée ; si le fichier a changé entre-temps, montrer un conflit avec options de recharger, comparer ou enregistrer une copie.

Ajouter des tests de deux clients qui modifient la même page, le même tableur et le même projet vidéo. La première livraison sûre peut utiliser les verrous ; la coédition en direct sera une étape distincte.

> Première livraison (issue #4, branche `fix/scribe-issue-4`) : stratégie 2 implémentée pour les documents WordScribe — présence + verrou d'édition à bail (30 s, heartbeat), sauvegarde conditionnée à la version chargée (409 conflit), panneau de conflit (recharger / enregistrer une copie / comparer l'historique). La coédition en direct avec curseurs reste une étape distincte, non annoncée.

### Droits sur les dossiers

- Afficher à l’utilisateur s’il est lecteur ou éditeur avant d’ouvrir un fichier.
- Permettre à l’enseignant de créer des règles sur des dossiers existants, choisir « toute la feuille » ou une liste de comptes, voir les règles héritées et le résultat effectif.
- Clarifier dans l’interface l’effet d’une règle enfant qui retire un droit accordé au parent.
- Ajouter un historique des changements de droits : auteur, date, chemin, comptes concernés.
- Vérifier les droits à chaque opération d’upload, de déplacement, de suppression, d’accès média, de version et de restauration ; ne pas se fier à l’interface cliente.

### Historique 21 jours

- Ajouter l’accès aux versions des projets vidéo et aux fichiers partagés, puis tester le bouton de restauration pour tous les formats natifs.
- Lors d’une restauration, créer d’abord une version de sauvegarde de l’état courant et afficher un aperçu de l’état cible avant confirmation.
- Afficher la date locale, le nom, le rôle et la taille de chaque version ; distinguer sauvegarde automatique, sauvegarde manuelle et restauration.
- Protéger les instantanés contre une modification/suppression par les membres ordinaires.
- Les fichiers binaires importés (images, audio, vidéo, archives, DOCX originaux) ne sont pas encore versionnés. Ajouter une corbeille avec délai de récupération ou des sauvegardes incrémentales avant d’autoriser leur remplacement/suppression sans retour.
- Mesurer la consommation des snapshots et définir alertes/seuils. La compression réduit l’espace utilisé, mais les instantanés restent des copies complètes, pas des diffs.
- Prévoir un backup séparé et une procédure de restauration d’essai ; les 21 jours ne remplacent pas un backup contre la panne du disque.

## 4. Matrice réelle des fichiers

| Type | État dans Scribe | Travail restant |
|---|---|---|
| `.doc.html` Scribe | TipTap, auto-save, export HTML/Word/PDF, versions | Garder ce chemin de compatibilité ; prévoir une migration visible et réversible si elle devient nécessaire. |
| `.word.json` | Canvas Word, auto-save, export DOCX/PDF, versions/restauration et envoi en correction | Mesurer la fidélité des imports complexes, vérifier les grosses images, optimiser la charge du bundle, comparer les corrections de manière plus précise qu’un diff de texte aplati. |
| `.docx` | Import canvas-word converti en `.word.json` jusqu’à 20 Mio ; au-delà, format original conservé | Tester styles, images, tableaux, sections, notes et documents abîmés ; annoncer les éléments qui ne sont pas fidèles. |
| `.sheet.json` | Univer, auto-save et versions | Versions/restauration plus visibles ; conflits d’édition ; import/export Excel mieux fidèle. |
| `.xlsx`, `.xls`, `.csv` | Import de fichiers ≤20 Mio converti en tableur Scribe | Au-delà de 20 Mio, conserver le fichier ; améliorer import en flux, styles, dates, tableaux croisés et formules. |
| `.videoscribe` | Nouveau projet OpenReel ; JSON léger sauvegardé dans Scribe, médias dans le sous-dossier du projet, lecture via URL temporaires HTTP Range ; export MP4 préparé sur OPFS puis téléversé par blocs | Vérifier les médias volumineux, les codecs et les quotas OPFS sur Windows/macOS/Linux ; prévenir les conflits d’édition concurrente ; valider export, historique/restauration et accès depuis une autre session. |
| `.video.json` | Ancien format de timeline Scribe/Ektie, conservé pour ouvrir les projets existants | Garder la compatibilité ; corriger/valider le rendu multipiste et l’export FFmpeg de l’ancienne timeline avant de la retirer. |
| Vidéo/audio/image | Téléversement reprenable ; Video.js 10 pour le lecteur ; aperçu images | Vérifier formats/codecs par plateforme ; ajouter sous-titres si besoin, galerie et transcodage optionnel. |
| PDF | PDF.js avec navigation de pages et zoom | Ajouter recherche de texte, sélection/copie, impression et éventuellement annotations ; ce lecteur ne modifie pas le PDF source. |
| `.slides.json` | Création/édition texte, ordre des slides, aperçu Reveal.js et export HTML | Import/export PPTX, notes, thèmes, mise en page riche, image de fond, accessibilité et plein écran dans WebView Tauri. |
| `.canvas.json` | Fabric.js ou Konva, texte, formes, images, sélection, manipulation et export PNG | Ajouter calques, undo/redo, polices, formes libres, import/export de formats connus, limites de taille des images et compatibilité mobile. |
| Autres fichiers | Stockés, listés et téléchargeables | Définir les formats affichables ; les formats non reconnus restent téléchargeables. |

« Modifier quasiment n’importe quel fichier » ne peut pas être garanti par un seul composant. L’interface doit annoncer clairement **Modifier**, **Aperçu** ou **Télécharger avec une autre application** au lieu de promettre une édition universelle.

## 5. Intégrations open source à décider

Chaque ajout doit être évalué en mode Tauri et dans le site GitHub Pages : API de sauvegarde, stockage des médias sur Scribe, droits, offline, poids téléchargé, compatibilité mobile, licence et maintenance.

### Word — canvas-word (intégré, tests de fidélité encore requis)

Source : [Forevka/canvas-word](https://github.com/Forevka/canvas-word) ; paquet npm `@forevka/wordcanvas`, licence MIT déclarée par le projet. L’éditeur donne une interface paginée de type Word et sait importer/exporter DOCX/PDF.

- Les nouveaux fichiers sont `.word.json` et s’ouvrent dans canvas-word ; les anciens `.doc.html` restent sur TipTap afin de préserver les documents existants.
- L’API publique canvas-word expose `openDocx`, `exportDocx`, `exportPdf` et l’état de revue, mais son protocole de coédition intégré n’est pas l’API Scribe.
- Le pont Scribe stocke le modèle JSON, programme une sauvegarde après activité clavier/pointeur, expose versions/restauration et exporte en appelant les API publiques du projet. Il ne faut pas utiliser le serveur de démonstration canvas-word.
- Vérifier l’auto-save après fermeture/crash, les documents multipages, les images volumineuses, et l’import de DOCX de 20 Mio.
- Le paquet embarque un chunk d’éditeur très lourd. Mesurer son transfert initial, le cache Tauri, le délai jusqu’à l’affichage et l’échec/réessai de chargement ; proposer un état de progression clair.

### Tableur — Univer

Source : [dream-num/univer](https://github.com/dream-num/univer), cœur Apache-2.0. La base est déjà intégrée.

- Documenter les limites actuelles d’import/export SheetJS, notamment styles, fusions, filtres, validations, graphiques et formules.
- Vérifier quelles fonctionnalités avancées dépendent d’offres Univer Pro ; garder la première version sur les modules et licences réellement open source.
- Ajouter un conflit explicite lors d’un enregistrement concurrent et un aperçu de restauration.

### Montage vidéo — OpenReel

- [OpenReel](https://github.com/Augani/openreel-video) est compilé depuis son dépôt officiel et apparaît dans le client sous `public/tools/openreel/`. Le site Pages et le bundle Tauri l’embarquent. L’API ne l’héberge ni ne le distribue. Le commit et la licence sont indiqués dans `public/tools/README.md`.
- Vérifier visuellement les versions web et Tauri sur Windows, macOS et Linux, notamment File System Access, codecs/WebCodecs, WebGPU, médias volumineux et permission d’enregistrement.
- Le pont `SCRIBE_LOAD`/`SCRIBE_DIRTY`/`SCRIBE_SAVE` d’OpenReel est présent pour les `.videoscribe` : le JSON s’enregistre dans Scribe et les médias sont téléversés séparément dans le dossier du projet. À la réouverture, l’API émet des URL temporaires HTTP Range ; Scribe ne rapatrie pas tout le média dans la mémoire vive au chargement du projet.
- Avant export, OpenReel copie uniquement les médias référencés par la timeline active vers OPFS en flux, puis écrit le MP4 dans OPFS et le téléverse par blocs avec une progression. Il faut vérifier cette chaîne avec de vrais clips, la capacité disponible du disque, les quotas et WebView des trois plateformes, les tickets temporaires et l’accès depuis une deuxième session. Les conflits d’édition simultanée d’une même timeline et sa restauration restent à traiter.
- Le composant de timeline actuel est une première étape, mais son export n’assemble que la piste vidéo principale et coupe l’audio dans le traitement courant. Son dépôt est sous licence AGPL : faire une revue de licence avant distribution Tauri.
- FFmpeg WebAssembly peut consommer beaucoup de mémoire et télécharger plusieurs dizaines de Mio. Afficher l’avancement, libérer les ressources après export et limiter les exports lourds côté navigateur ; étudier un moteur natif optionnel pour Tauri.
- Critère : exporter une vidéo avec plusieurs pistes vidéo, audio, images, transitions et titres ; le fichier doit avoir le son attendu et ne pas charger tous les médias 100 Go en RAM.

### Présentation, dessin, PDF et lecture média

- [Reveal.js](https://revealjs.com/) est rendu dans un éditeur Scribe `.slides.json`; le contenu actuel est limité à un titre et du texte par diapositive. Import PPTX, notes et édition riche restent à construire.
- [Konva](https://konvajs.org/) et [Fabric.js](https://fabricjs.com/) sont utilisables dans l’atelier `.canvas.json`; ce ne sont pas des produits Canva. Compléter calques, undo/redo, composition et import/export.
- [PDF.js](https://mozilla.github.io/pdf.js/) rend les pages de PDF avec zoom/navigation ; il ne fournit pas une édition PDF complète. Prévoir la recherche/annotation si nécessaire.
- [Video.js](https://videojs.org/) 10 fournit le lecteur vidéo/audio. Les médias non décodés doivent proposer une information utile et rester téléchargeables pour VLC ; Video.js n’est pas le moteur de montage.

## 6. Interface à finir

1. Ajouter des états vides utiles pour le dossier personnel et le tronc commun, avec boutons Créer, Importer un fichier et Importer un dossier.
2. Sur mobile, rendre les raccourcis entre emplacements accessibles même si la barre latérale est masquée.
3. Afficher l’espace courant, le statut privé/partagé, les droits et la personne qui a modifié chaque document.
4. Ajouter une barre de progression agrégée, vitesse, temps estimé, nombre de fichiers réussis/échoués, pause/reprise et détail des erreurs ; permettre de relancer uniquement les fichiers échoués.
5. Prévoir un panneau d’activité récent du dossier commun et des filtres par personne/type/date.
6. Distinguer visuellement les actions destructives, demander confirmation avant suppression/remplacement, offrir une corbeille.
7. Vérifier les contrastes, la navigation clavier, le focus, les messages d’erreur accessibles, le français et la mise en page Web/Tauri sur différentes tailles.

## 7. Compte, corrections et notifications

- Garder l’unicité d’un espace par feuille ; afficher son statut déjà créé et ses informations dans Presence plutôt que proposer un second provisionnement.
- Les comptes Scribe proviennent de la feuille d’appel Presence. L’enseignant peut régénérer les codes de reset, mais ne crée pas les membres à la main.
- Les codes à 6 chiffres sont montrés une seule fois à la création/régénération ; le PDF doit être imprimable et signaler de le garder en lieu sûr.
- Tester le chemin code initial → choix du mot de passe → suppression du code → déconnexion/reconnexion ; test aussi des comptes renommés/désactivés dans Presence.
- Corrections : garder le texte source, afficher clairement ajouts/suppressions, permettre accepter/refuser, conserver versions avant/après, alerter l’enseignant et l’élève.
- Brevo est facultatif. Sans e-mail ou secrets Brevo, les fonctions restent utilisables et aucun mail n’est émis. Tester l’échec du fournisseur sans perdre la correction.

## 8. Sécurité, sauvegardes et exploitation

- Garder MariaDB sur `127.0.0.1`, base et compte distincts de Presence, et limiter leurs privilèges.
- Garder les secrets de service dans `/etc/martinews-scribe.env` avec permissions restrictives ; aucune clé d’administration/création dans `docs/` ni dans Tauri.
- Limiter CORS aux origines de production et de développement réellement utilisées ; retirer les anciennes origines après vérification.
- Ajouter limite de débit aux connexions et aux opérations de codes, rotation/révocation de session, journal d’administration sans mot de passe/code, et procédure de réponse aux incidents.
- Mettre en place backup chiffré et hors volume principal de MariaDB **et** `DATA_DIR`, avec rétention et test de restauration planifié.
- Surveiller espace libre, taille de `.uploads`, taille de `.versions`, sauvegarde et erreurs de service ; envoyer une notification au professeur ou à l’administrateur système sur seuil critique.
- Vérifier `systemd` redémarre automatiquement l’API et qu’une mise à jour n’interrompt pas la DB, Presence, le Funnel `/credits` ni les autres routes.

## 9. CI, livraison et procédure de déploiement

- Le dépôt contient des workflows de vérification, GitHub Pages et builds multi-OS Tauri. Confirmer les noms de dépôt, branches, secrets de signature et paramètres Pages avant de déclencher une release.
- CI à compléter avec scénarios serveur d’upload reprenable, espace disque insuffisant, hash invalide, accès refusé, historique/expiration, permissions imbriquées, collisions MariaDB et double modification.
- Effectuer la build web dans `docs/` pour prévisualisation locale, puis vérifier les assets relatifs GitHub Pages.
- Produire les builds Windows, macOS et Linux ; garder le workflow de signature Tauri et la paire de clés hors dépôt.
- Déploiement serveur en étapes : archive versionnée, arrêt/réinstallation service Scribe seulement, schéma SQL compatible, redémarrage, health check, puis vérification API depuis l’extérieur. Ne pas modifier le service Presence et ne pas remplacer la configuration Funnel entière.
- Vérifier la version GitHub Pages/Tauri et l’API avec un compte existant, sans recréer de feuille ni de comptes.

## 10. Ordre conseillé

| Priorité | Sujet | Livrable de sortie |
|---|---|---|
| P0 | Sécurité de l’import 100 Go, backup, déploiement API, essai par lots | Import reprend, ne dépasse pas le disque, chemins et tailles vérifiés. |
| P0 | Coédition concurrente sûre | Verrou/version avec conflit visible avant d’activer l’édition collective des mêmes documents. |
| P1 | Historique 21 jours, restauration vidéo, corbeille des fichiers binaires | Restauration testée et sauvegardes externes validées. |
| P1 | Partage et règles de dossier | Permissions imbriquées visibles, auditables et vérifiées côté serveur. |
| P1 | Word canvas-word et formats DOCX | Déjà relié aux dossiers, auto-save, versions, correction et export ; le document TipTap vide doit guider l’écriture. Il reste à mesurer le gros bundle et tester les DOCX complexes. |
| P1 | Vidéo OpenReel | OpenReel `.videoscribe` a le pont de sauvegarde, la lecture Range et l’export MP4 par blocs via OPFS ; valider WebView, gros fichiers, quota disque, conflit/restauration et export. |
| P2 | Présentation, visuels, PDF.js/Video.js | Premières interfaces intégrées ; compléter import/export riche, calques, notes, accessibilité et vérification codecs. |
| P3 | CI, monitoring, docs et release Tauri | Livraison multi-plateforme répétable et procédure d’exploitation testée. |

## 11. Définition de « prêt pour Martinews Scribe »

- Les noms et les identifiants de la feuille proviennent uniquement de Presence ; aucune personne n’a été ajoutée manuellement.
- Un membre voit son dossier privé et le tronc commun ; seuls les droits serveur déterminent qui peut écrire.
- Un lot de fichiers et un dossier avec sous-dossiers s’importent avec progression, reprise et erreurs explicites, sans saturation mémoire ni volume.
- Deux modifications simultanées sont fusionnées ou produisent un conflit récupérable ; jamais un écrasement silencieux.
- Le texte, tableur et projet vidéo natifs peuvent être restaurés à une version de moins de 21 jours ; les fichiers binaires sont protégés par corbeille/backup.
- Aucun document ou snapshot ne disparaît après redémarrage ; le service Scribe revient seul, Presence et les routes Funnel déjà présentes restent accessibles.
- Les formats seulement prévisualisés/téléchargés sont signalés comme tels, et chaque dépendance open source distribuée a fait l’objet d’une vérification de licence.
