/**
 * Erreurs d'accès aux fichiers locaux, traduites en français actionnable.
 *
 * Contexte (issue #3) : l'import d'un document ou d'un dossier dans le cloud
 * échouait avec le message brut du navigateur « A requested file or directory
 * could not be found at the time an operation was processed. », qui est le
 * libellé anglais d'un DOMException NotFoundError de l'API File System Access :
 * le handle enregistré ne pointe plus vers un fichier existant (déplacé,
 * renommé, supprimé, ou accès révoqué après restauration en WebView2/Tauri).
 * L'utilisateur ne peut rien faire d'un message anglais sans piste d'action :
 * on le traduit ici, avec ce qu'il peut faire ensuite.
 */

export type SkippedFile = { path: string; reason: string };
export type CollectedFiles = { files: File[]; skipped: SkippedFile[] };

/**
 * Erreurs réseau HTTP, traduites en français simple (déc. 2026).
 *
 * Constat : les écrans affichaient le message brut du serveur (« Erreur
 * 404 », « Erreur 500 », « HTTP 500 ») et le front décidait sur le texte
 * exact des messages serveur (fragile : reformuler cassait la détection).
 * Désormais, le message affiché vient d'ici, à partir du statut HTTP et du
 * `code` stable renvoyé par le serveur (server/src/index.js) — jamais du
 * texte serveur. Les cas particuliers gardent leur propre message côté
 * serveur (409 : verrou, copie figée, soumission en attente — voir api.ts),
 * mais aucune décision ne se fait plus sur ce texte.
 */
export function describeHttpError(status: number, code?: string): string {
  switch (status) {
    case 400:
      return "La demande n'a pas pu être comprise par le serveur. Réessaie, ou signale le problème.";
    case 401:
      if (code === "invalid_credentials") return "Identifiants incorrects. Vérifie la feuille, l'identifiant et le code.";
      if (code === "wrong_password") return "Le mot de passe actuel est incorrect.";
      if (code === "media_ticket_expired") return "Le lien a expiré. Relance le téléchargement.";
      return "Ta session a expiré. Reconnecte-toi pour continuer.";
    case 403:
      if (code === "must_reset_password") return "Choisis d'abord un nouveau mot de passe.";
      return "Tu n'as pas le droit de faire ça.";
    case 404:
      if (code === "folder_not_found") return "Dossier introuvable : il a peut-être été supprimé.";
      return "Introuvable — le fichier a peut-être été supprimé.";
    case 408:
      return "Le serveur met trop de temps à répondre. Réessaie.";
    case 409:
      return "Le fichier a changé entre-temps. Recharge-le, puis réessaie.";
    case 413:
      return "Le fichier est trop gros pour le serveur.";
    case 429:
      return "Trop de tentatives. Attends quelques minutes, puis réessaie.";
    case 500:
      return "Le serveur a eu un problème, réessaie.";
    case 502:
    case 503:
      return "Le serveur est momentanément indisponible. Réessaie dans quelques instants.";
    case 504:
      return "Le serveur met trop de temps à répondre. Réessaie.";
    default:
      return `Le serveur a répondu une erreur (HTTP ${status}). Réessaie.`;
  }
}

/**
 * Erreur HTTP construite à partir d'une réponse serveur : message français
 * centralisé (describeHttpError), statut et `code` stable attachés pour
 * que l'appelant décide sur `status` / `code` / `details`, jamais sur le
 * texte. Exception (409) : le serveur envoie déjà une explication française
 * précise (verrou, copie figée, soumission en attente) — on la garde pour
 * l'affichage ; `details.code` ("locked" / "conflict") reste le critère
 * de décision (voir WordCanvasEditor).
 */
export function httpError(
  status: number,
  payload: { error?: string; code?: string; details?: unknown } | null,
): Error {
  const code = payload?.code;
  const serverMessage = payload?.error;
  const message = status === 409 && serverMessage ? serverMessage : describeHttpError(status, code);
  return Object.assign(new Error(message), {
    scribeHttpError: true,
    status,
    ...(code ? { code } : {}),
    ...(payload?.details !== undefined ? { details: payload.details } : {}),
  });
}

/** Message français expliquant pourquoi `path` n'a pas pu être lu, et quoi faire. */
export function describeFileAccessError(error: unknown, path: string): string {
  const name = (error as { name?: string } | null)?.name || "";
  const raw = (error as { message?: string } | null)?.message || "";
  const label = `« ${path} »`;
  if (name === "TransferTimeoutError" || /prend trop de temps/i.test(raw)) {
    return `${label} n'a pas répondu dans les temps : le fichier est peut-être sur un support lent ou indisponible. Réessaie, ou choisis-le de nouveau.`;
  }
  if (name === "NotFoundError" || /could not be found at the time an operation was processed/i.test(raw)) {
    return `${label} est introuvable : le fichier a été déplacé, renommé ou supprimé depuis sa sélection. Choisis-le de nouveau pour l'importer.`;
  }
  if (name === "NotAllowedError" || name === "SecurityError") {
    return `L'accès à ${label} a été refusé par le navigateur. Autorise l'accès aux fichiers, puis réessaie.`;
  }
  if (name === "QuotaExceededError") {
    return `Plus assez d'espace de stockage local pour préparer ${label}. Libère de l'espace, puis réessaie.`;
  }
  if (name === "TypeMismatchError") {
    return `${label} n'est plus du type attendu (fichier ou dossier). Choisis-le de nouveau.`;
  }
  if (name === "InvalidStateError") {
    return `L'accès à ${label} a expiré. Choisis le fichier ou le dossier de nouveau pour réactiver la reprise.`;
  }
  if (raw) {
    return `Impossible de lire ${label} (${raw}). Réessaie, ou choisis le fichier de nouveau.`;
  }
  return `Impossible de lire ${label}. Réessaie, ou choisis le fichier de nouveau.`;
}

/** Résumé affiché quand certains fichiers ont été ignorés mais que l'import continue. */
export function formatSkippedNotice(skipped: SkippedFile[]): string | null {
  if (!skipped.length) return null;
  const shown = skipped.slice(0, 3).map((s) => `${s.path} : ${s.reason}`).join(" · ");
  const extra = skipped.length > 3 ? ` · et ${skipped.length - 3} autre(s)` : "";
  const noun = skipped.length > 1 ? `${skipped.length} fichiers ignorés` : "1 fichier ignoré";
  return `${noun} : ${shown}${extra}`;
}

/** Erreur levée quand aucun fichier n'a pu être collecté du tout. */
export function noFileCollectedError(skipped: SkippedFile[]): Error {
  if (!skipped.length) return new Error("Ce dossier ne contient aucun fichier.");
  if (skipped.length === 1) return new Error(`Import impossible : ${skipped[0].reason}`);
  return new Error(`Import impossible : aucun des ${skipped.length} fichiers n'a pu être lu. ${formatSkippedNotice(skipped) || ""}`);
}
