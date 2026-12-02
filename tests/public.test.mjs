// Public-copy checks (node --test "tests/*.test.mjs"):
// - the CSP meta tag in web/index.html (for static hosts that can't send headers) is the same policy
//   serve.py sends, minus frame-ancestors (which a meta tag can't set);
// - with no recorded voice there are no clips to ship.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const cspMap = (v) => Object.fromEntries(v.split(';').map((s) => s.trim()).filter(Boolean)
  .map((d) => { const [k, ...rest] = d.split(/\s+/); return [k.toLowerCase(), rest.join(' ')]; }));

test('index.html carries the serve.py CSP as a meta tag (minus frame-ancestors)', () => {
  const py = read('serve.py').match(/CSP = \(\n([\s\S]*?)\n\)/);
  assert.ok(py, 'serve.py defines CSP = ( ... )');
  const servePolicy = [...py[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]).join('');
  const meta = read('web/index.html').match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  assert.ok(meta, 'web/index.html has a CSP meta tag');
  const want = cspMap(servePolicy);
  delete want['frame-ancestors'];
  assert.deepEqual(cspMap(meta[1]), want);
});

test('no recorded voice: the voice bank is empty and web/voice/ has no clips', async () => {
  const { CLIPS } = await import(new URL('../web/js/voicebank.js', import.meta.url));
  if (Object.keys(CLIPS).length) return; // someone recorded a voice: voice.test.mjs checks it
  const dir = join(ROOT, 'web', 'voice');
  assert.ok(!existsSync(dir) || readdirSync(dir).length === 0, 'web/voice/ is empty');
});
