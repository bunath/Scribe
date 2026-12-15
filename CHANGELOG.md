# Notes de version — Martinews Scribe

## 1.1.1

- **Éditeur Word** : créer ou ouvrir un document Word ne reste plus bloqué sur « Chargement de WordScribe… » — la politique de sécurité de l'appli bloquait le chargement des polices et les styles de l'éditeur.
- **Message clair si le démarrage de Word cale** : après 25 s, l'app dit où le chargement a calé au lieu de rester bloquée sans message.

## 1.1.0

- **Paramètres** (roue dentée à côté de ton nom, en haut à droite) : changer son mot de passe (avec vérification de l'ancien), vérifier les mises à jour, et lire ces notes de version.
- **Téléchargement en flux disque avec reprise** : les très gros fichiers (jusqu'à 110 Go) se téléchargent par morceaux de 4 Mo, avec reprise au même endroit après une coupure, sans remplir la mémoire.
- **Ping léger du serveur** (une fois par minute) pendant une coupure : le téléchargement attend le retour du serveur au lieu d'échouer.
- **Vérification de la taille finale** : un fichier incomplet reprend les octets manquants au lieu d'être déclaré terminé.
- **Interface stable après une reprise réseau** : plus de démontage de l'écran en cours, plus de double démarrage d'un même téléchargement.
- **Carte de transfert corrigée** : le chemin long et le pourcentage ne débordent plus quand un transfert est en erreur.
- **Fin des popups natifs** : toutes les confirmations et saisies passent par des fenêtres intégrées à l'app.
- **Splashscreen vidéo** au démarrage de l'app bureau (10 s maximum, « Passer » pour l'ignorer) ; si la vidéo ne charge pas, l'app démarre comme avant.
- **Correctif pnpm** : l'installation n'échoue plus sur le build d'esbuild.
- **Erreurs en français simple**, avec un code stable côté serveur.
- **Tailles affichées correctement** : 110 Go s'affiche « 110.00 Go », plus jamais « 110000.0 Mo ».
- **Corrections et Administration** : chargement, erreurs avec bouton Réessayer, état vide expliqué, bouton Actualiser ; le partage signale ses erreurs de chargement.
- **Permission de reprise expliquée** : le navigateur redemande l'accès au dossier « webradio » à chaque reprise sauf si tu choisis « Autoriser à chaque visite » — l'app le dit désormais dans son bandeau.
- **Dev Windows** : `tauri dev` ne surveille plus `src-tauri/target/` — fin des erreurs rouges « file watcher error: EBUSY » en console (elles n'empêchaient pas l'app de marcher, c'était du bruit).

## 0.1.0

- Première version : écriture, import/export, collaboration, corrections par l'enseignant, envoi en correction, accusé de réception à la fin du téléchargement, tailles de dossier, partie en ligne.
