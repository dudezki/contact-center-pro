import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { waveformStyleHash, WAVESURFER_VERSION } from '../server/csp.ts';

// server/csp.ts allows wavesurfer.js's one shadow-root <style> block by hash. Recompute it from the installed copy.
test('csp: the waveform style hash matches the installed wavesurfer.js', () => {
  const pkg = JSON.parse(readFileSync('node_modules/wavesurfer.js/package.json', 'utf8')) as { version: string };
  assert.equal(pkg.version, WAVESURFER_VERSION, 'wavesurfer.js changed: recompute the hash in server/csp.ts');
  const source = readFileSync('node_modules/wavesurfer.js/dist/wavesurfer.esm.js', 'utf8');
  const open = source.indexOf('<style${');
  assert.ok(open > 0, 'wavesurfer.js no longer writes its style block the expected way');
  const start = source.indexOf('>', source.indexOf(':""}', open)) + 1;
  const css = source.slice(start, source.indexOf('</style>', start)).replace(/\\n/g, '\n');
  assert.equal(`'sha256-${createHash('sha256').update(css).digest('base64')}'`, waveformStyleHash);
});
