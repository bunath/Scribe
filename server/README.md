# Serveur Martinews Scribe

L’API Scribe est un service indépendant de Presence. MariaDB ne reçoit que les comptes et les métadonnées ; les documents et médias sont stockés sur le disque indiqué par `DATA_DIR`.

Le client Scribe et ses éditeurs sont distribués avec le site et l’application Tauri. Le service `server/` n’héberge aucun HTML d’éditeur : il gère l’authentification, les comptes créés par Presence, les partages, les corrections, les notifications facultatives et les routes `/api/`. Les documents et médias sont écrits sur disque dans `DATA_DIR`; les comptes et métadonnées sont dans MariaDB.

## Arborescence et espace disque

```text
DATA_DIR/
├── .jwt-secret
├── .uploads/                         # morceaux en cours et reçus de fin, 30 jours
└── Scribe/<feuille>/
    ├── shared/                       # tronc commun collaboratif
    │   ├── .versions/                # historique des documents natifs
    │   └── <dossiers et fichiers>/
    ├── <identifiant-personne>/       # espace personnel privé
    │   ├── .versions/
    │   └── <dossiers et fichiers>/
    └── ...
```

La création de l’espace par Presence crée automatiquement le dossier partagé et un dossier par personne active de la feuille d’appel. Les comptes sont issus de Presence ; on ne les ajoute pas manuellement dans Scribe.

Un dossier partagé neuf est modifiable par tous les membres de la feuille. L’enseignant peut poser des règles sur des sous-dossiers ; la règle la plus précise l’emporte. Les partages privés restent limités aux membres de cette même feuille.

## Import de dossiers volumineux

Le navigateur envoie les fichiers **un par un**, sans charger le dossier complet en mémoire. Chaque fichier est découpé en morceaux de 8 Mio ; le serveur confirme chaque morceau avant de passer au suivant. Si la connexion tombe ou si l’on met l’import en pause, sélectionner à nouveau le même fichier ou le même dossier reprend à l’offset confirmé. Les reçus des fichiers terminés évitent de les renvoyer si l’on reprend le dossier dans les 30 jours. Les chemins relatifs du dossier choisi sont conservés.

- Limite par fichier par défaut : `MAX_FILE_BYTES=214748364800` (200 Gio).
- Réserve minimale par défaut : `MIN_FREE_BYTES=2147483648` (2 Gio) libres sur le volume `DATA_DIR`.
- L’API vérifie l’espace libre et la somme des transferts encore attendus avant d’accepter une nouvelle session, puis à chaque morceau. Si le volume se remplit, elle répond avec une erreur explicite et conserve le transfert partiel.
- Les sessions inactives sont supprimées après 30 jours. L’API doit être redémarrée avec accès en écriture à `DATA_DIR`; ne pas placer `.uploads` sur un autre volume que `Scribe`, car la finalisation utilise un renommage atomique.
- Prévoir suffisamment d’espace libre pour le contenu importé, la réserve de 2 Gio, la sauvegarde externe et les éventuels historiques. Une sélection de 100 Gio ne signifie pas que le serveur a 100 Gio libres.
- Ne pas importer simultanément plusieurs copies du même dossier. Les gros fichiers Office sont conservés tels quels ; les conversions vers les formats Scribe ne sont faites que sur les petits fichiers.

## Historique et restauration

## Collaboration : présence et verrou d'édition (issue #4)

Pas de coédition en direct : une seule personne modifie un document WordScribe à la fois.

- `POST /api/presence` avec `{ mode: "edit" | "view" | "correction" }` : enregistre la présence et, en mode `edit`, prend le verrou d'édition. Si le verrou est détenu par un autre utilisateur vivant, la réponse est `409` avec le détenteur (`details.code = "locked"`) et l'appelant reste présent en consultation.
- `POST /api/presence/heartbeat` : prolonge la présence et le verrou détenu (toutes les 10 s côté client). Un verrou expire après 30 s sans heartbeat (`LOCK_TTL_MS`) ; une présence après 60 s (`PRESENCE_TTL_MS`). Un verrou perdu ne se reprend jamais tout seul.
- `POST /api/presence/leave` : quitte la présence et libère le verrou détenu.
- `GET /api/presence` : verrou actuel, éditeurs, spectateurs et correcteurs du document.
- `GET /api/file-info` : `mtime` et taille du fichier, lues par l'éditeur à l'ouverture.
- `PUT /api/file?baseMtime=<mtime chargée>` : refuse avec `409` si le verrou est détenu par un autre utilisateur (`details.code = "locked"`) ou si le fichier a changé depuis la version chargée (`details.code = "conflict"`, avec `currentMtime`). La réponse de succès contient la `mtime` réelle du fichier, qui devient la nouvelle version de référence. Les événements (prise, refus, expiration, libération, conflit) sont journalisés avec le préfixe `[collab]`.
- La correction de l'enseignant reste séparée : elle passe par `/api/correction`, sans verrou, et apparaît seulement comme présence `correction`.


Les documents texte, tableurs et projets vidéo Scribe sont versionnés avant remplacement. Les instantanés sont compressés avec gzip, accompagnés de la date, de l’auteur, du rôle et de la taille originale. Ils sont conservés 21 jours : l’intervalle est rapproché au début, puis s’allonge pour limiter l’espace consommé. L’API nettoie les versions expirées au démarrage puis toutes les six heures.

À ce stade, les fichiers binaires importés (images, audio, vidéo, archives, DOCX laissés tels quels, etc.) n’ont pas encore de restauration par version. Leur sauvegarde dépend donc du mécanisme de backup du volume. Les historiques sont des instantanés complets compressés, pas encore un journal de différences ; prévoir un budget disque en conséquence.

## MariaDB dédiée

Créer une base et un compte local `scribe_app`@`127.0.0.1` avec uniquement les droits `SELECT, INSERT, UPDATE, DELETE` sur cette base. Ne pas réutiliser la base ni le compte Presence. Exemple à exécuter dans `sudo mariadb` (remplacer le mot de passe par une valeur aléatoire générée avec `openssl rand -hex 32`) :

```sql
CREATE DATABASE IF NOT EXISTS martinews_scribe
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'scribe_app'@'127.0.0.1' IDENTIFIED BY 'COLLER_LE_MOT_DE_PASSE_ALEATOIRE';
GRANT SELECT, INSERT, UPDATE, DELETE ON martinews_scribe.* TO 'scribe_app'@'127.0.0.1';
FLUSH PRIVILEGES;
```

Puis appliquer le schéma :

```sh
sudo mariadb martinews_scribe < /opt/martinews-scribe/server/sql/schema.sql
```

Si la base ou le compte SQL existent déjà, vérifier leur état avant toute modification ; ne pas supprimer ni altérer les éléments de Presence.

## Installation du service

1. Installer Node.js 20.6 ou plus récent, MariaDB et le client `mariadb`.
2. Créer la base dédiée et appliquer `sql/schema.sql`.
3. Créer `/etc/martinews-scribe.env` depuis `.env.example`, renseigner les identifiants MariaDB, `PRESENCE_API_URL`, `CORS_ORIGINS` et éventuellement Brevo. Garder `DB_HOST=127.0.0.1`. Protéger ce fichier (`root:scribe`, mode `640`).
4. Installer les dépendances de production avec `npm ci --omit=dev` dans ce dossier.
5. Installer `deploy/martinews-scribe.service` dans `/etc/systemd/system/`, puis `systemctl daemon-reload` et `systemctl enable --now martinews-scribe`.
6. Vérifier `curl http://127.0.0.1:8787/api/health` et lire `journalctl -u martinews-scribe -n 100 --no-pager`.
7. L’API écoute par défaut uniquement sur `127.0.0.1:8787`. Le Funnel Presence sur `:443` vers `127.0.0.1:5100` et le service `/credits` sur `5051` sont indépendants. Avant d’exposer Scribe sur `:10000`, inspecter `tailscale funnel status` et ajouter uniquement une route libre vers `127.0.0.1:8787`. Ne pas exécuter `tailscale funnel reset`, `tailscale funnel off` ou une commande remplaçant toute la configuration existante.

Presence autorise la création en transmettant sa session déjà ouverte ; le serveur Scribe vérifie cette session auprès de l’API Presence locale et reçoit les noms de la feuille côté serveur. Aucune clé de création n’est envoyée au navigateur. L’URL de l’API est configurée dans les clients. L’adresse de notification est facultative ; sans les paramètres Brevo et sans adresse professeur, aucun mail n’est envoyé.

## Migration des comptes JSON vers MariaDB

La version MariaDB ne lit plus les anciens fichiers `Scribe/<feuille>/_meta.json`. Avant d’activer cette API sur un serveur qui possède déjà des espaces, il faut migrer ces métadonnées. Le script ci-dessous démarre toujours en simulation ; il n’écrase jamais une feuille déjà présente en base. Les fichiers JSON originaux ne sont pas supprimés.

1. Construire et transférer le paquet code seul avec `scripts/package-server.ps1`. Il exclut `.env`, les données et `node_modules`. Ne pas remplacer le fichier `/etc/martinews-scribe.env`.
2. Sur le serveur, vérifier le service actif, son `EnvironmentFile`, les valeurs non secrètes `DATA_DIR`, `DB_NAME`, `HOST` et `PORT`, puis la route existante avec `tailscale funnel status`. Ne pas modifier le Funnel.
3. Créer une sauvegarde hors du dossier de données : archiver **le `DATA_DIR` réellement configuré** et, si la base existe déjà, exporter la base Scribe avec `mariadb-dump`. Ne pas inclure ni afficher le mot de passe SQL dans le terminal partagé.
4. Installer les dépendances dans la nouvelle copie, créer la base Scribe dédiée si nécessaire, puis appliquer `sql/schema.sql`. Ne pas utiliser la base ni le compte MariaDB de Presence.
5. Avec le même `DATA_DIR` que l’ancien service et les variables DB de `/etc/martinews-scribe.env`, lancer la simulation :

   ```sh
   node --env-file=/etc/martinews-scribe.env scripts/migrate-workspaces.js
   ```

   Contrôler le nombre d’espaces et de comptes annoncé et résoudre tout conflit avant l’import. La commande d’écriture est explicite :

   ```sh
   node --env-file=/etc/martinews-scribe.env scripts/migrate-workspaces.js --apply
   ```

   L’import est transactionnel ; en cas d’erreur, les insertions sont annulées. Les espaces déjà présents en MariaDB bloquent l’opération sans être écrasés.
6. Installer la nouvelle version au chemin du service, conserver l’environnement, `DATA_DIR`, `JWT_SECRET`, les ports et les routes existantes, puis redémarrer **uniquement** `martinews-scribe`. Vérifier `curl http://127.0.0.1:<PORT>/api/health`, les journaux du service et la connexion avec un compte existant.
7. Pendant un retour arrière, arrêter Scribe avant d’exporter les métadonnées MariaDB vers les JSON :

   ```sh
   node --env-file=/etc/martinews-scribe.env scripts/migrate-workspaces.js --export-json
   ```

   Tout `_meta.json` remplacé est d’abord copié sous un nom horodaté `*.before-mariadb-*`. Réinstaller ensuite l’ancienne API. Garder la sauvegarde SQL et l’archive de données jusqu’à validation de la nouvelle version.

Pour cette instance, ne pas lancer `tailscale funnel reset`, `tailscale funnel off` ni recopier une configuration Funnel complète. Si le port cible actuel diffère de `PORT`, arrêter avant le redémarrage et établir le mapping sans remplacer les autres routes.
