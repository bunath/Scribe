# Plan de travail Scribe — WordScribe et OpenReel

**État au 11 décembre 2026.** Ce document décrit l’état local du dépôt et les prochaines étapes. Il ne signifie pas que les changements locaux sont installés sur le serveur.

## Périmètre décidé

- Les seuls éditeurs à garder sont **WordScribe** (basé sur Forevka Canvas Word) et **OpenReel** pour le montage vidéo.
- **FreeCut est retiré** du produit. Aucun autre éditeur de tableur, diaporama ou dessin ne doit être ajouté à l’application.
- Le serveur Scribe ne sert que l’API, MariaDB et les fichiers. Les éditeurs et le site restent côté client.
- Le montage OpenReel est temporairement masqué dans l’application pendant le tri. Son code adapté est conservé localement, sans être commité ni compilé dans l’app actuelle.

## État après le tri

- L’explorateur, les comptes, les partages, les corrections, WordScribe, l’aperçu PDF.js et les lecteurs audio/vidéo restent dans le client.
- Les anciens éditeurs Excel, diaporama et affiche ont été retirés de la navigation et des dépendances du client. Les fichiers existants restent importables et téléchargeables.
- Le code vidéo en cours est rangé dans `work/scribe-video-pending/`; les bundles OpenReel locaux sont exclus de Git. Ils ne sont pas inclus dans le client livré tant que l’éditeur reste désactivé.
- Les sorties `docs/assets`, `docs/tools` et les autres bundles générés ne sont plus suivis comme sources. Le workflow GitHub Pages reconstruit le site depuis le code source.
- Les clones locaux `work/canvas-word` et `work/openreel-video` ont des remotes de fork sous le compte personnel `nathbu92`. Ils ne sont pas dans l’organisation `bunath` montrée dans la capture. Le dépôt demandé par l’utilisateur s’appelle **`bunath/wordscribe`** ; il reste à créer/vérifier dans cette organisation. Aucun dépôt n’a été poussé pendant ce tri.
- Après le dernier redémarrage serveur montré dans le terminal, `curl http://127.0.0.1:8787/api/health` a échoué avec « connexion refusée ». Il faut d’abord lire l’état et le journal systemd à distance ; aucune nouvelle copie serveur ne doit être déployée avant d’avoir trouvé la cause.
- Vérification faite pour ce tri : `pnpm lint` réussit. Aucune compilation Tauri ni aucun test applicatif n’a été lancé.

## 1. Stabiliser WordScribe

1. Vérifier l’auto-enregistrement, la lecture après réouverture et l’export DOCX/PDF sur un document neuf et un DOCX importé.
2. Corriger puis valider l’historique de 21 jours : lister les versions, prévisualiser une version et restaurer sans écraser silencieusement le document courant.
3. Corriger puis valider l’envoi à l’enseignant, l’affichage du diff, l’acceptation/refus et le retour à l’élève.
4. Remplacer les dernières mentions visibles de « Canvas Word » par « WordScribe » sans renommer la dépendance source.
5. Valider le sélecteur de polices et la police Comic Neue, avec une sélection complète et un rendu cohérent entre le document, l’export et la réouverture.
6. Garder l’éditeur chargé à la demande ; mesurer le premier affichage et l’ouverture du document après la compilation locale de l’utilisateur.

## 2. Créer les bons dépôts satellites

1. Vérifier l’accès GitHub à l’organisation `bunath` et créer le fork **`bunath/wordscribe`** depuis `Forevka/canvas-word`.
2. Déterminer le nom du fork OpenReel dans la même organisation, puis le créer depuis `Augani/openreel-video`.
3. Transférer les adaptations propres à chaque éditeur dans son fork, avec licence, commit source, documentation du protocole Scribe et CI de build.
4. Pousser uniquement les changements relus dans ces dépôts ; garder l’API, les comptes, les fichiers et les autorisations dans le dépôt Scribe.
5. Épingler une version stable de chaque éditeur dans le client. Les clients doivent utiliser leurs bundles locaux ; l’API ne doit pas servir de site d’éditeur.

## 3. Reprendre le montage OpenReel

1. Ne réactiver le bouton de création/ouverture qu’après validation de l’intégration.
2. Stabiliser `.videoscribe` comme projet léger : timeline et réglages dans le document, médias référencés séparément dans Scribe.
3. À l’import depuis un éditeur, proposer **Cet appareil** ou **Cloud Scribe** : l’élément déjà dans Scribe est lié, un fichier local est envoyé au cloud avec confirmation et progression.
4. Vérifier l’enregistrement automatique, l’historique/restauration, l’export MP4, la reprise après coupure et l’absence de fenêtre de récupération OpenReel en double.
5. Garder les transferts en flux/blocs et éviter de charger en mémoire le fonds partagé de 100 Go.
6. Ajouter une détection de conflit avant d’écraser la timeline modifiée par un autre utilisateur.

## 4. Terminer l’API et son déploiement

1. Diagnostiquer en lecture seule le service distant après le démarrage échoué : `systemctl status`, `journalctl`, endpoint local et configuration Funnel existante.
2. Garder une migration vérifiable des métadonnées JSON existantes vers MariaDB, avec sauvegarde des deux côtés et procédure de retour arrière.
3. Valider les routes de santé, connexion, historique, correction et import par morceaux avec les comptes existants.
4. Préparer une archive ne contenant ni secrets, ni données, ni `node_modules`; conserver le fichier d’environnement, les ports et les règles Funnel existantes.
5. Ne redémarrer que `martinews-scribe`, après résolution de l’erreur de démarrage et contrôle de la migration.

## 5. Livraison

- Garder des commits lisibles pour l’API, le client et la documentation ; laisser les changements OpenReel hors commits tant que la vidéo reste en pause.
- Utiliser `pnpm lint` comme vérification front de base. L’utilisateur compile Tauri et vérifie l’interface localement.
- Quand WordScribe est validé, construire le client Tauri Windows/macOS/Linux et le site GitHub Pages depuis les mêmes versions épinglées.
- Vérifier les archives : aucun secret, aucune donnée utilisateur, aucun bundle FreeCut et aucune copie compilée superflue.
- Publier le serveur séparément du client ; préserver Presence, MariaDB et Funnel.

## Critères de fin

- WordScribe sauvegarde, restaure, exporte et transmet une correction sans perte de contenu.
- Les forks attendus sont visibles dans l’organisation prévue et identifient la source et la licence.
- OpenReel ne revient dans l’interface qu’avec un format `.videoscribe` récupérable et des imports média fiables.
- L’API distante redémarre avec les comptes existants et sans modifier les routes Presence/Funnel.
- Les bundles générés restent hors commits source, et les versions livrées sont reproductibles.
