// Chemins « Mes dossiers » du propriétaire, référencés par un projet .videoscribe.
// Pur, sans accès disque : testé par server/test/video-project-refs.test.js.
//
// Miroir côté client : `referencedPaths` / `ownerReferencedPaths` dans
// src/video-media.ts — garder les deux synchronisés : un lien n'est servi à
// un invité que s'il figure dans cette liste (route `share` + `ref`).
export function referencedScribePaths(project) {
  const items = project?.mediaLibrary?.items;
  if (!Array.isArray(items)) return [];
  const out = [];
  const seen = new Set();
  for (const item of items) {
    const ref = item?.scribeReference;
    if (!ref || ref.scope !== "me" || typeof ref.path !== "string" || !ref.path) continue;
    if (seen.has(ref.path)) continue;
    seen.add(ref.path);
    out.push(ref.path);
  }
  return out;
}
