// A small Markdown subset for answers: paragraphs, lists, tables, bold and inline code.
// Everything is escaped first, so the answer can never inject markup.
const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const inline = (value: string) => escape(value).replace(
  /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*/g,
  (_, code, bold, italic) => code ? `<code>${code}</code>` : bold ? `<strong>${bold}</strong>` : `<em>${italic}</em>`,
);
// A header cell as plain escaped text, for the data-label attribute (no markup inside an attribute).
const plain = (value: string) => escape(value.replace(/`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*/g, (_, code, bold, italic) => code ?? bold ?? italic));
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
      // Each cell carries its column name (data-label), so a narrow chat can show rows as stacked label and value
      // pairs instead of scrolling sideways (style.css, .cc-table). The roles keep table semantics for screen
      // readers when CSS changes the display of these elements.
      const labels = (head ?? []).map(plain);
      out.push(`<div class="cc-table"><table role="table"><thead role="rowgroup"><tr role="row">${(head ?? []).map((cell) => `<th role="columnheader">${inline(cell)}</th>`).join('')}</tr></thead><tbody role="rowgroup">${
        body.map((row) => `<tr role="row">${row.map((cell, column) => `<td role="cell"${labels[column] ? ` data-label="${labels[column]}"` : ''}><span>${inline(cell)}</span></td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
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
