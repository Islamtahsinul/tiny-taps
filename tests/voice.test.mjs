// Tests for the recorded voice (web/js/voicebank.js, web/voice/, tools/voice/).
// Run: node --test "tests/*.test.mjs"

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { CLIPS, VOICE } = await import('../web/js/voicebank.js');
const { lines } = await import('../tools/voice/lines.mjs');
const VOICE_DIR = join(ROOT, 'web', 'voice');
const clipFiles = existsSync(VOICE_DIR) ? readdirSync(VOICE_DIR) : [];
const recorded = Object.keys(CLIPS).length > 0;

test('every clip in voicebank.js exists, and every file in web/voice/ is used', () => {
  const used = new Set(Object.values(CLIPS));
  assert.equal(used.size, Object.keys(CLIPS).length, 'no two lines share a clip');
  for (const f of used) assert.ok(clipFiles.includes(f), `web/voice/${f} is missing`);
  assert.deepEqual(clipFiles.filter((f) => !used.has(f)), [], 'files in web/voice/ that no line uses');
});

test('clip names are the first 10 hex of sha1(line), as make_voice.py writes them', () => {
  for (const [line, file] of Object.entries(CLIPS)) {
    assert.equal(file, createHash('sha1').update(line, 'utf8').digest('hex').slice(0, 10) + '.ogg', line);
  }
});

test('every fixed line the app can say has a clip', { skip: recorded ? false : 'no recorded voice in this build' }, () => {
  assert.ok(VOICE.name, 'VOICE.name is set');
  const missing = lines().filter((l) => !(l in CLIPS));
  assert.deepEqual(missing, [], 're-run tools/voice/make_voice.py');
});

test('each clip is a real Ogg file', { skip: recorded ? false : 'no recorded voice in this build' }, () => {
  for (const f of clipFiles) {
    const b = readFileSync(join(VOICE_DIR, f));
    assert.equal(b.subarray(0, 4).toString('latin1'), 'OggS', f);
    assert.ok(b.length > 1000 && b.length < 60000, `${f}: ${b.length} bytes`);
  }
});
