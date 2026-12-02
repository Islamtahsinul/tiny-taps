// Test: serve.py's own self-test (path mapping, traversal refusals, headers, methods) must pass.
// Run: node --test "tests/*.test.mjs"   (security advisory A3)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('python serve.py --self-test exits 0', () => {
  const r = spawnSync('python', ['-I', '-B', 'serve.py', '--self-test'], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  assert.equal(r.error, undefined, `could not run python: ${r.error}`);
  const tail = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n').slice(-15).join('\n');
  assert.equal(r.status, 0, `self-test failed:\n${tail}`);
});
