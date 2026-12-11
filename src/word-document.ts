export async function createBlankWordDocument(): Promise<string> {
  const { DocumentBuilder } = await import("@forevka/wordcanvas/builder");
  return JSON.stringify(DocumentBuilder.create().paragraph("", { fontFamily: "Comic Sans MS" }).build());
}

/** Importe un vrai DOCX dans le modèle de document WordScribe. */
export async function importDocxToWordDocument(file: File): Promise<string> {
  const { WordCanvas } = await import("@forevka/wordcanvas");
  const host = document.createElement("div");
  Object.assign(host.style, {
    position: "fixed", left: "-12000px", top: "0", width: "1200px", height: "900px",
    overflow: "hidden", opacity: "0", pointerEvents: "none",
  });
  document.body.append(host);
  const editor = new WordCanvas({ container: host, view: { toolbar: false, outline: false, statusBar: false } });
  try {
    const handle = await editor.whenReady();
    await editor.openDocx(await file.arrayBuffer());
    return JSON.stringify(handle.getDocument());
  } finally {
    editor.destroy();
    host.remove();
  }
}
