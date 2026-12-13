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

export const isAbortError = (error: unknown) =>
  (error as { name?: string } | null)?.name === "AbortError";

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
