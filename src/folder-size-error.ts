// Taille des dossiers (issue #8) : distingue le 404 « route absente » du 404 « dossier introuvable ».
//
// Le serveur déployé peut être plus ancien que le front : GET /api/size n'existe pas chez lui
// et répond 404. Selon sa version, ce 404 arrive sous deux formes :
// - ancien serveur : page HTML d'Express (« Cannot GET /api/size »), que l'appel API
//   ne peut traduire que par « Erreur 404 » ;
// - serveur avec le handler 404 JSON (ajouté avec /api/size) mais sans la route elle-même
//   (déploiement partiel) : « Route inconnue : mets à jour le serveur Scribe puis redémarre-le ».
// Le seul 404 que la route /api/size elle-même peut renvoyer est « Dossier introuvable »
// (dossier supprimé entre-temps) : tout autre 404 signifie donc que la route est absente.
//
// Depuis déc. 2026, le serveur renvoie un `code` stable (`folder_not_found`
// ou `unknown_route`) : la décision se fait sur le code. Le test sur le
// message ne reste que pour les serveurs anciens, qui n'envoient pas de code.

export const FOLDER_SIZE_SERVER_TOO_OLD =
  "Le serveur Scribe déployé est trop ancien pour calculer la taille des dossiers. " +
  "Redéploie-le puis redémarre le service (systemctl restart martinews-scribe). " +
  "L'application locale fonctionne normalement.";

/** Message à afficher quand le serveur déployé ne connaît pas /api/size, `null` sinon. */
export function describeFolderSizeError(error: { status?: number; code?: string; message: string }): string | null {
  if (error.status !== 404) return null;
  if (error.code === "folder_not_found") return null;
  if (error.code === "unknown_route") return FOLDER_SIZE_SERVER_TOO_OLD;
  // Serveur ancien, sans `code` : le message est le seul indice disponible.
  if (error.message === "Dossier introuvable") return null;
  return FOLDER_SIZE_SERVER_TOO_OLD;
}
