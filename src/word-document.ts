/** Délai d'attente de l'éditeur Word : en production (Tauri), le démarrage de
 * l'éditeur peut rester bloqué sans jamais répondre ni échouer (imports
 * dynamiques en chaîne sans délai côté @forevka/wordcanvas). Sans ce délai,
 * la création d'un document Word reste silencieusement figée : aucun message
 * d'erreur, rien ne se passe. Chaque étape ci-dessous est donc bornée, et le
 * dépassement lève une erreur en français qui nomme l'étape qui cale. */
export const WORD_TIMEOUT_MS = 25_000;

export type WordStep = "import" | "demarrage" | "document" | "export";

export const WORD_TIMEOUT_MESSAGES: Record<WordStep, string> = {
  import: "Le module Word n'a pas pu se charger, vérifie ta connexion puis réessaie.",
  demarrage: "L'éditeur Word n'a pas démarré, réessaie ou relance l'application.",
  document: "Le document Word n'a pas pu s'ouvrir, réessaie.",
  export: "L'export du document Word a pris trop de temps, réessaie.",
};

export class WordTimeoutError extends Error {
  step: WordStep;
  constructor(step: WordStep) {
    super(WORD_TIMEOUT_MESSAGES[step]);
    this.name = "WordTimeoutError";
    this.step = step;
  }
}

/** Borne une étape Word par un délai : si la promesse ne se résout pas à
 * temps, elle rejette avec un WordTimeoutError qui nomme l'étape. */
export function withWordTimeout<T>(promise: Promise<T>, step: WordStep, ms: number = WORD_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new WordTimeoutError(step)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Précise où le démarrage a calé, à partir de la progression rapportée par
 * l'éditeur (0 % : le fichier de l'éditeur n'a pas pu se charger ; 15 % : le
 * fichier est chargé, le montage n'a pas abouti ; au-delà : les polices). */
export function demarrageTimeoutMessage(progressPercent: number): string {
  const detail = progressPercent <= 0
    ? "le fichier de l'éditeur n'a pas pu se charger"
    : progressPercent <= 15
      ? "le fichier de l'éditeur est chargé, mais il ne finit pas de démarrer"
      : "le chargement des polices de l'éditeur n'a pas abouti";
  return `${WORD_TIMEOUT_MESSAGES.demarrage} (Chargement bloqué à ${progressPercent} % : ${detail}.)`;
}

/** Enrichit un délai de démarrage dépassé avec la progression atteinte ; les
 * autres erreurs passent telles quelles. */
export function enrichDemarrageTimeout(error: unknown, progressPercent: number): Error {
  if (error instanceof WordTimeoutError && error.step === "demarrage") {
    return new Error(demarrageTimeoutMessage(progressPercent));
  }
  return error as Error;
}

export async function createBlankWordDocument(): Promise<string> {
  const { DocumentBuilder } = await withWordTimeout(import("@forevka/wordcanvas/builder"), "import");
  return JSON.stringify(DocumentBuilder.create().paragraph("", { fontFamily: "Comic Sans MS" }).build());
}

/** Convertit un ancien document HTML en document natif WordScribe. */
export async function importHtmlToWordDocument(html: string): Promise<string> {
  const { DocumentBuilder } = await withWordTimeout(import("@forevka/wordcanvas/builder"), "import");
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const blockSelector = "h1,h2,h3,h4,h5,h6,p,li,blockquote,pre";
  const elements = [...parsed.body.querySelectorAll<HTMLElement>(blockSelector)]
    .filter((element) => !element.parentElement?.closest(blockSelector));
  const paragraphs = elements.length
    ? elements.map((element) => ({
      text: (element.innerText || element.textContent || "").trim(),
      heading: /^H[1-6]$/.test(element.tagName) ? Number(element.tagName.slice(1)) : 0,
    }))
    : (parsed.body.textContent || html).split(/\r?\n+/).map((text) => ({ text: text.trim(), heading: 0 }));
  const builder = DocumentBuilder.create();
  let added = false;
  for (const paragraph of paragraphs) {
    if (!paragraph.text) continue;
    const block = builder.paragraph(paragraph.text, { fontFamily: "Comic Sans MS" });
    if (paragraph.heading) block.withStyle(`Heading${paragraph.heading}`);
    added = true;
  }
  if (!added) builder.paragraph("", { fontFamily: "Comic Sans MS" });
  return JSON.stringify(builder.build());
}

/** Convertit un DOCX en modèle WordScribe pour l’afficher ou le comparer. */
export async function docxToWordDocument(file: File | ArrayBuffer): Promise<string> {
  const { WordCanvas } = await withWordTimeout(import("@forevka/wordcanvas"), "import");
  const host = document.createElement("div");
  Object.assign(host.style, {
    position: "fixed", left: "-12000px", top: "0", width: "1200px", height: "900px",
    overflow: "hidden", opacity: "0", pointerEvents: "none",
  });
  document.body.append(host);
  let progress = 0;
  const editor = new WordCanvas({
    container: host,
    view: { toolbar: false, outline: false, statusBar: false },
    onLoadProgress: (p) => { progress = Math.round(p.percent * 100); },
  });
  try {
    let handle;
    try {
      handle = await withWordTimeout(editor.whenReady(), "demarrage");
    } catch (e) {
      throw enrichDemarrageTimeout(e, progress);
    }
    await withWordTimeout(editor.openDocx(file), "document");
    return JSON.stringify(handle.getDocument());
  } finally {
    editor.destroy();
    host.remove();
  }
}

/** Produit le véritable fichier DOCX de travail à partir du modèle WordScribe. */
export async function wordDocumentToDocx(serialized: string): Promise<Blob> {
  const { WordCanvas } = await withWordTimeout(import("@forevka/wordcanvas"), "import");
  const host = document.createElement("div");
  Object.assign(host.style, {
    position: "fixed", left: "-12000px", top: "0", width: "1200px", height: "900px",
    overflow: "hidden", opacity: "0", pointerEvents: "none",
  });
  document.body.append(host);
  let progress = 0;
  const editor = new WordCanvas({
    container: host,
    view: { toolbar: false, outline: false, statusBar: false },
    onLoadProgress: (p) => { progress = Math.round(p.percent * 100); },
  });
  try {
    let handle;
    try {
      handle = await withWordTimeout(editor.whenReady(), "demarrage");
    } catch (e) {
      throw enrichDemarrageTimeout(e, progress);
    }
    // Le type déclare setDocument(): void, mais l'implémentation est async :
    // on adopte la promesse renvoyée quand il y en a une, sinon le délai
    // ne peut pas borner cette étape (elle se résout alors aussitôt).
    await withWordTimeout(Promise.resolve(handle.setDocument(JSON.parse(serialized)) as unknown as Promise<void>), "document");
    return await withWordTimeout(editor.exportDocx(), "export");
  } finally {
    editor.destroy();
    host.remove();
  }
}
