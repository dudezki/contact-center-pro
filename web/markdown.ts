// A small Markdown subset for answers: paragraphs, lists, tables, bold and inline code.
// Everything is escaped first, so the answer can never inject markup.
const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const inline = (value: string) => escape(value).replace(
  /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*/g,
  (_, code, bold, italic) => code ? `<code>${code}</code>` : bold ? `<strong>${bold}</strong>` : `<em>${italic}</em>`,
);
export function render(markdown: string) {
  const out: string[] = [];
  const lines = markdown.replace(/\r/g, '').split('\n');
  for (let index = 0; index < lines.length;) {
    const line = lines[index]!;
    if (!line.trim()) { index++; continue; }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index]!)) {
        const cells = lines[index]!.trim().slice(1, -1).split('|').map((cell) => cell.trim());
        if (!cells.every((cell) => /^:?-{2,}:?$/.test(cell))) rows.push(cells);
        index++;
      }
      const [head, ...body] = rows;
      out.push(`<div class="cc-table"><table><thead><tr>${(head ?? []).map((cell) => `<th>${inline(cell)}</th>`).join('')}</tr></thead><tbody>${
        body.map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    } else if (/^\s*([-*]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: string[] = [];
      while (index < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[index]!)) {
        items.push(`<li>${inline(lines[index]!.replace(/^\s*([-*]|\d+[.)])\s+/, ''))}</li>`);
        index++;
      }
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
    } else if (/^#{1,6}\s/.test(line)) {
      out.push(`<p class="cc-heading">${inline(line.replace(/^#+\s*/, ''))}</p>`);
      index++;
    } else {
      const block: string[] = [];
      do {
        block.push(lines[index++]!);
      } while (index < lines.length && lines[index]!.trim() && !/^\s*([-*]|\d+[.)])\s+|^\s*\||^#{1,6}\s/.test(lines[index]!));
      out.push(`<p>${block.map(inline).join('<br>')}</p>`);
    }
  }
  return out.join('');
}
