// v-cards: on phones a data table becomes one card per row, so nothing scrolls sideways (see style.css,
// "Row cards"). The directive copies each column's header text onto its cells as data-label, which the card
// layout shows above the value. Control columns (quick view, quick edit, checkboxes, actions) have visually
// hidden headers, so they get no label and keep their place on the card.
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
  table.classList.add('cards');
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

export const vCards: Directive<HTMLTableElement> = { mounted: label, updated: label };
