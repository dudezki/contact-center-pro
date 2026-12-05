// Answer Markdown (web/markdown.ts): tables carry each column's name on its cells, so a narrow chat can stack rows
// as label and value pairs (style.css, .cc-table), and nothing in a cell or header can inject markup.
import assert from 'node:assert/strict';
import test from 'node:test';
import { render } from '../web/markdown.ts';

test('markdown: table cells carry their column name and keep table roles', () => {
  const html = render('| Agent | **Quality** score |\n| --- | ---: |\n| Leo **Tan** | 86 |');
  assert.match(html, /<table role="table">/);
  assert.match(html, /<th role="columnheader"><strong>Quality<\/strong> score<\/th>/);
  assert.match(html, /<td role="cell" data-label="Agent"><span>Leo <strong>Tan<\/strong><\/span><\/td>/);
  assert.match(html, /<td role="cell" data-label="Quality score"><span>86<\/span><\/td>/, 'labels are plain text');
});

test('markdown: header text is escaped inside data-label', () => {
  const html = render('| a"><img src=x> |\n| --- |\n| 1 |');
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /data-label="a&#34;&#62;&#60;img src=x&#62;"/);
});

test('markdown: a row longer than the header has no label on the extra cell', () => {
  assert.match(render('| A |\n| --- |\n| 1 | 2 |'), /<td role="cell"><span>2<\/span><\/td>/);
});
