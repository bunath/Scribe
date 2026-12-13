// Médias d'un projet .videoscribe : logique pure, testable sans Scribe.
// Utilisé par VideoEditor (médias manquants, nettoyage des orphelins,
// partage des fichiers liés) et couvert par video-media.test.ts.

export type VideoMediaReference = { scope: "me" | "shared"; path: string };
export type VideoMediaItem = {
  id: string;
  name?: string;
  scribeFile?: string;
  scribeReference?: VideoMediaReference;
  metadata?: { fileSize?: number };
  [key: string]: unknown;
};
export type VideoProjectLike = { id: string; mediaLibrary?: { items?: VideoMediaItem[] } };

/** Partie de nom de fichier sûre (même règle que l'upload des assets). */
export const safeFilePart = (value: string) => value.replace(/[\\/<>:"|?*]/g, "-").slice(0, 150) || "media";

/** Médias de la bibliothèque du projet, dans l'ordre. */
export function mediaItems(project: VideoProjectLike | null | undefined): VideoMediaItem[] {
  return project?.mediaLibrary?.items || [];
}

/** Nom affiché d'un média : nom, sinon fichier d'asset, sinon libellé générique. */
export function mediaDisplayName(item: VideoMediaItem): string {
  return item.name || item.scribeFile || "Média sans nom";
}

/** Chemins Scribe référencés par le projet (liens, sans copie des octets). */
export function referencedPaths(project: VideoProjectLike | null | undefined): VideoMediaReference[] {
  const seen = new Set<string>();
  const out: VideoMediaReference[] = [];
  for (const item of mediaItems(project)) {
    const ref = item.scribeReference;
    if (!ref || typeof ref.path !== "string" || !ref.path) continue;
    const key = `${ref.scope}:${ref.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ scope: ref.scope, path: ref.path });
  }
  return out;
}

/** Chemins « Mes dossiers » du propriétaire, référencés par le projet.
 *  Ce sont eux qui doivent être partagés avec le projet (plan §8) : les
 *  liens vers le Tronc commun sont déjà accessibles à tout le monde. */
export function ownerReferencedPaths(project: VideoProjectLike | null | undefined): string[] {
  return referencedPaths(project).filter((ref) => ref.scope === "me").map((ref) => ref.path);
}

/**
 * Médias introuvables : un média est manquant si
 * - il pointe vers un fichier d'asset absent du dossier `<projet>.assets/`
 *   (`existingAssets` = noms des fichiers présents dans le dossier), ou
 * - il pointe vers un fichier Scribe déplacé / supprimé (`existingReferences`
 *   = chemins vérifiés existants), ou
 * - il n'a encore ni fichier ni lien alors qu'il pèse quelque chose
 *   (import depuis l'ordinateur pas encore envoyé dans Scribe).
 * Les médias sans poids et sans lien (titres, formes…) ne sont pas manquants.
 */
export function findMissingMedia(
  project: VideoProjectLike | null | undefined,
  existingAssets: ReadonlySet<string>,
  existingReferences: ReadonlySet<string>,
): VideoMediaItem[] {
  return mediaItems(project).filter((item) => {
    if (item.scribeFile) return !existingAssets.has(item.scribeFile);
    if (item.scribeReference) return !existingReferences.has(item.scribeReference.path);
    return Number(item.metadata?.fileSize || 0) > 0;
  });
}

/**
 * Fichiers du dossier `<projet>.assets/` que plus aucun média du projet ne
 * référence : ils peuvent être retirés sans casser le montage. Ne retire
 * jamais un fichier encore référencé.
 */
export function findOrphanAssets(project: VideoProjectLike | null | undefined, assetFilenames: string[]): string[] {
  const referenced = new Set(mediaItems(project).map((item) => item.scribeFile).filter((name): name is string => !!name));
  return assetFilenames.filter((name) => !referenced.has(name));
}

/** Signature de la liste des médias (id + lien) : change quand un média est
 *  ajouté, retiré ou relocalisé — sert à ne vérifier l'existence des médias
 *  que quand la liste a changé. */
export function mediaSignature(project: VideoProjectLike | null | undefined): string {
  return mediaItems(project).map((item) => `${item.id}|${item.scribeFile || ""}|${item.scribeReference?.scope || ""}:${item.scribeReference?.path || ""}`).join(";");
}

/** Dossier d'assets d'un projet, dans Scribe. */
export function assetDirPath(projectPath: string): string {
  return `${projectPath}.assets`;
}

/** Nom du fichier d'export portable (format OREELPACK01, extension amont). */
export function packageFilename(title: string, stamp: string): string {
  return `${safeFilePart(title)}-${stamp}.oreelpack`;
}
