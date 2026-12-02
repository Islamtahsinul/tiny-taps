// Tests for web/js/speech.js voice choice (security advisory A1).
// Run: node --test "tests/*.test.mjs"
//
// A network voice (localService === false) would send every spoken line, family names included,
// to the voice provider. speech.js must never offer or use one.

import { test } from 'node:test';
import assert from 'node:assert/strict';

const voices = [];
globalThis.window = globalThis;
globalThis.speechSynthesis = { getVoices: () => voices, addEventListener() {}, removeEventListener() {}, speaking: false, pending: false };
const sp = await import('../web/js/speech.js');

const NET_GB = { name: 'Google UK English Female', lang: 'en-GB', voiceURI: 'net-gb', localService: false };
const LOC_US = { name: 'English United States', lang: 'en-US', voiceURI: 'loc-us', localService: true, default: true };
const LOC_GB = { name: 'English United Kingdom', lang: 'en-GB', voiceURI: 'loc-gb', localService: true };
const DE = { name: 'Deutsch', lang: 'de-DE', voiceURI: 'de', localService: true };

function useVoices(list, voiceURI = '') {
  voices.splice(0, voices.length, ...list);
  if (sp.initSpeech) sp.initSpeech({ voiceURI });
  sp.setSpeechOptions({ voiceURI });
}

test('network voices are never offered', () => {
  useVoices([NET_GB, LOC_US, LOC_GB, DE]);
  assert.deepEqual(sp.englishVoices().map((v) => v.voiceURI), ['loc-us', 'loc-gb']);
});

test('automatic choice is the on-device British voice, even when a network British voice exists', () => {
  useVoices([NET_GB, LOC_US, LOC_GB, DE]);
  assert.equal(sp.chooseVoice().voiceURI, 'loc-gb');
});

test('a saved network voice is ignored; a saved on-device voice is honoured', () => {
  useVoices([NET_GB, LOC_US, LOC_GB], 'net-gb');
  assert.equal(sp.chooseVoice().voiceURI, 'loc-gb');
  useVoices([NET_GB, LOC_US, LOC_GB], 'loc-us');
  assert.equal(sp.chooseVoice().voiceURI, 'loc-us');
});

test('with only network voices, no voice is picked (the phone default speaks, lang en-GB)', () => {
  useVoices([NET_GB]);
  assert.equal(sp.chooseVoice(), null);
  assert.deepEqual(sp.englishVoices(), []);
});
