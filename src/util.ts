export const isDoc = (n: string) => n.endsWith(".doc.html");
export const isWordDoc = (n: string) => n.endsWith(".word.json");
export const isWordDocx = (n: string) => n.toLowerCase().endsWith(".docx");
export const isWordDocument = (n: string) => isWordDoc(n) || isWordDocx(n);
export const isVideoProject = (n: string) => /\.(?:video\.json|videoscribe)$/i.test(n);
export const docTitle = (n: string) => n.replace(/\.(?:doc\.html|word\.json|docx|sheet\.json|video\.json|videoscribe|slides\.json|canvas\.json)$/i, "");
export const ext = (n: string) => n.split(".").pop()!.toLowerCase();
export const join = (a: string, b: string) => (a ? `${a}/${b}` : b);
export const parent = (p: string) => p.split("/").slice(0, -1).join("/");
export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function download(name: string, data: BlobPart, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
export function exportPdf(title: string, html: string) {
  const w = window.open("", "_blank"); if (!w) return;
  w.document.write(`<title>${esc(title)}</title><body style="font:12pt Georgia,serif;max-width:170mm;margin:auto">${html}</body>`);
  w.document.close(); w.focus(); setTimeout(() => w.print(), 300);
}

export const fmtDate = (t: number) => new Date(t).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
/**
 * Taille en binaire, avec Go (déc. 2026) : l'ancien formateur décimal sans
 * branche Go affichait 110 Go comme « 110000.0 Mo ». Formateur unique,
 * partagé avec la vérification de téléchargement (download-verification.ts).
 */
export const fmtSize = (n: number) => {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} Go`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} Mo`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} Ko`;
  return `${n} o`;
};
