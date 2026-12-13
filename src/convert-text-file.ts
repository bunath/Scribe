/**
 * Conversion d'un fichier texte/HTML en DOCX de travail, avec bornes de temps.
 *
 * Constat (déc. 2026) : dans Files.tsx, la conversion `.txt` / `.html` →
 * DOCX (lecture du fichier, import HTML, création du DOCX via un éditeur
 * WordCanvas caché) n'avait ni délai maximal ni vérification d'annulation.
 * Sur certains fichiers, l'étape ne se terminait jamais : l'import restait
 * bloqué en « Préparation » (progression nulle), sans erreur, et le bouton
 * « Mettre en pause » ne pouvait rien y faire.
 *
 * Ce module extrait la conversion pour la rendre testable et bornée : chaque
 * étape a un délai (60 s par défaut), l'annulation est vérifiée entre les
 * étapes, et un dépassement devient une erreur par fichier — l'import
 * continue alors avec le fichier suivant au lieu de rester bloqué.
 */
import { esc } from "./util";
import { importHtmlToWordDocument, wordDocumentToDocx } from "./word-document";
import { throwIfAborted, withTimeout } from "./transfer-timeout";

export type ConvertTextFileDeps = {
  /** Injection pour les tests (par défaut : les vraies fonctions word-document). */
  importHtml?: (html: string) => Promise<string>;
  toDocx?: (model: string) => Promise<Blob>;
};

export type ConvertTextFileOptions = ConvertTextFileDeps & {
  signal?: AbortSignal | null;
  /** Délai maximal par étape (lecture, conversion, création du DOCX). */
  timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 60_000;

/** Construit le HTML intermédiaire à partir du texte brut du fichier. */
function htmlFromFileText(text: string, extension: string): string {
  if (extension === "txt") {
    return text.split(/\r?\n+/).map((line) => `<p>${esc(line)}</p>`).join("");
  }
  return text.replace(/^[\s\S]*?<body[^>]*>|<\/body>[\s\S]*$/gi, "");
}

export async function convertTextFileToDocx(
  file: File,
  options: ConvertTextFileOptions = {},
): Promise<{ docx: Blob; name: string }> {
  const { signal, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  const importHtml = options.importHtml ?? importHtmlToWordDocument;
  const toDocx = options.toDocx ?? wordDocumentToDocx;
  const extension = file.name.split(".").pop()?.toLowerCase() || "";
  const baseName = file.name.replace(/\.[^.]+$/, "");

  throwIfAborted(signal, "Conversion interrompue");
  const text = await withTimeout(
    file.text(),
    timeoutMs,
    `La lecture de « ${file.name} » prend trop de temps : le fichier est peut-être sur un support lent ou indisponible.`,
    signal,
  );
  throwIfAborted(signal, "Conversion interrompue");
  const html = htmlFromFileText(text, extension);
  const model = await withTimeout(
    importHtml(html),
    timeoutMs,
    `La conversion de « ${file.name} » prend trop de temps : le document est peut-être trop gros ou trop complexe pour être converti.`,
    signal,
  );
  throwIfAborted(signal, "Conversion interrompue");
  const docx = await withTimeout(
    toDocx(model),
    timeoutMs,
    `La création du DOCX pour « ${file.name} » prend trop de temps.`,
    signal,
  );
  return { docx, name: `${baseName}.docx` };
}
