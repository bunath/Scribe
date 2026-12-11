export async function createBlankWordDocument(): Promise<string> {
  const { DocumentBuilder } = await import("@forevka/wordcanvas/builder");
  return JSON.stringify(DocumentBuilder.create().paragraph("", { fontFamily: "Comic Sans MS" }).build());
}

/** Convertit un ancien document HTML en document natif WordScribe. */
export async function importHtmlToWordDocument(html: string): Promise<string> {
  const { DocumentBuilder } = await import("@forevka/wordcanvas/builder");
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
    await editor.openDocx(file);
    return JSON.stringify(handle.getDocument());
  } finally {
    editor.destroy();
    host.remove();
  }
}

/** Produit le véritable fichier DOCX de travail à partir du modèle WordScribe. */
export async function wordDocumentToDocx(serialized: string): Promise<Blob> {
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
    await handle.setDocument(JSON.parse(serialized));
    return await editor.exportDocx();
  } finally {
    editor.destroy();
    host.remove();
  }
}
