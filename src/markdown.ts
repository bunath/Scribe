// Petit rendu markdown maison, pour les notes de version (CHANGELOG.md).
// Ne rend que ce qui est prévu : titres (#, ##, ###), gras (**…**),
// code (`…`), listes à puces (- …). Tout le reste du texte est échappé,
// donc le contenu du CHANGELOG ne peut pas injecter de HTML.
// Pas de dépendance ajoutée : le CHANGELOG n'a besoin de rien de plus.
export function markdownToHtml(md: string): string {
  const escapeHtml = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  // Inline : d'abord le code (son contenu ne doit pas être interprété
  // comme du gras), puis le gras. Le texte est déjà échappé ici.
  const inline = (s: string): string => {
    const parts: string[] = [];
    let rest = escapeHtml(s);
    // Découpe sur les `code` : les morceaux pairs sont du texte, les
    // impairs du code.
    const codeSplit = rest.split(/`([^`]+)`/g);
    return codeSplit.map((part, i) => {
      if (i % 2 === 1) return `<code>${part}</code>`;
      return part.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    }).join("");
  };

  const out: string[] = [];
  let list: string[] = [];
  const flushList = () => {
    if (list.length) { out.push(`<ul>${list.map((li) => `<li>${inline(li)}</li>`).join("")}</ul>`); list = []; }
  };
  for (const rawLine of md.split("\n")) {
    const line = rawLine.trimEnd();
    if (/^#{1,3}\s/.test(line)) {
      flushList();
      const level = line.match(/^#+/)![0].length;
      const tag = level === 1 ? "h1" : level === 2 ? "h2" : "h3";
      out.push(`<${tag}>${inline(line.replace(/^#{1,3}\s+/, ""))}</${tag}>`);
    } else if (/^\s*[-*]\s+/.test(line)) {
      list.push(line.replace(/^\s*[-*]\s+/, ""));
    } else if (line.trim() === "") {
      flushList();
    } else {
      flushList();
      out.push(`<p>${inline(line.trim())}</p>`);
    }
  }
  flushList();
  return out.join("\n");
}
