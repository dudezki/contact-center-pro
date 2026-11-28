// v-cards: on phones a data table becomes one card per row, so nothing scrolls sideways (see style.css,
// "Row cards"). The directive copies each column's header text onto its cells as data-label, which the card
// layout shows above the value. Control columns (quick view, quick edit, checkboxes, actions) have visually
// hidden headers, so they get no label and keep their place on the card. It also keeps the header row sticky.
import type { Directive } from 'vue';

// Explicit roles keep the table semantics for screen readers once the card layout changes the display type.
function roles(table: HTMLTableElement) {
  table.setAttribute('role', 'table');
  for (const group of [table.tHead, ...table.tBodies]) group?.setAttribute('role', 'rowgroup');
  for (const row of table.rows) {
    row.setAttribute('role', 'row');
    for (const cell of row.cells) cell.setAttribute('role', cell.tagName === 'TH' ? 'columnheader' : 'cell');
  }
}

function label(table: HTMLTableElement) {
  table.classList.add('row-cards');
  roles(table);
  const heads = [...(table.tHead?.rows[0]?.cells ?? [])].map((cell) => {
    const hidden = [...cell.querySelectorAll('.sr-only')].reduce((text, node) => text + (node.textContent ?? ''), '');
    const text = (cell.textContent ?? '').trim();
    return !text || text === hidden.trim() ? '' : text;
  });
  for (const body of table.tBodies) {
    for (const row of body.rows) {
      [...row.cells].forEach((cell, index) => {
        const text = heads[index] ?? '';
        if (cell.dataset.label !== text) cell.dataset.label = text;
      });
    }
  }
}

// Sticky headers: a table's header row sticks under the top bar while the page scrolls (style.css, "Sticky table
// headers"). That only works when the table's wrapper is not itself a scroll container, so the wrapper scrolls
// sideways only when the table is wider than the page; it then gets the "scrolls" class and its header does not stick.
const watchers = new WeakMap<HTMLTableElement, ResizeObserver>();
function measure(table: HTMLTableElement) {
  const wrap = table.parentElement;
  if (!wrap?.classList.contains('table-wrap')) return;
  const wide = table.offsetWidth > wrap.clientWidth + 1;
  if (wrap.classList.contains('scrolls') !== wide) wrap.classList.toggle('scrolls', wide);
}

export const vCards: Directive<HTMLTableElement> = {
  mounted(table) {
    label(table);
    if (typeof ResizeObserver === 'undefined' || !table.parentElement) return;
    const observer = new ResizeObserver(() => measure(table));
    observer.observe(table);
    observer.observe(table.parentElement);
    watchers.set(table, observer);
  },
  updated: label,
  unmounted(table) { watchers.get(table)?.disconnect(); watchers.delete(table); }
};
