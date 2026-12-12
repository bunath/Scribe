// Taille des dossiers (issue #8) : distingue le 404 « route absente » du 404 « dossier introuvable ».
//
// Le serveur déployé peut être plus ancien que le front : GET /api/size n'existe pas chez lui
// et répond 404. Selon sa version, ce 404 arrive sous deux formes :
// - ancien serveur : page HTML d'Express (« Cannot GET /api/size »), que l'appel API
//   ne peut traduire que par « Erreur 404 » ;
// - serveur avec le handler 404 JSON (ajouté avec /api/size) mais sans la route elle-même
//   (déploiement partiel) : « Route inconnue : mets à jour le serveur Scribe puis redémarre-le ».
// Tester le message exact (« Erreur 404 ») ne couvrait que le premier cas.
// Le seul 404 que la route /api/size elle-même peut renvoyer est « Dossier introuvable »
// (dossier supprimé entre-temps) : tout autre 404 signifie donc que la route est absente.

export const FOLDER_SIZE_SERVER_TOO_OLD =
  "Le serveur Scribe déployé est trop ancien pour calculer la taille des dossiers. " +
  "Redéploie-le puis redémarre le service (systemctl restart martinews-scribe). " +
  "L'application locale fonctionne normalement.";

/** Message à afficher quand le serveur déployé ne connaît pas /api/size, `null` sinon. */
export function describeFolderSizeError(error: { status?: number; message: string }): string | null {
  if (error.status !== 404) return null;
  if (error.message === "Dossier introuvable") return null;
  return FOLDER_SIZE_SERVER_TOO_OLD;
}
