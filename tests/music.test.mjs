// Tests for the background music (web/js/music.js) and how main.js, parent.js and
// speech.js use it. Run: node --test "tests/*.test.mjs"

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const music = await import('../web/js/music.js');
const speech = await import('../web/js/speech.js');
const { DEFAULT_SETTINGS } = await import('../web/js/store.js');

test('every tune parses, melody and bass loop together in whole bars, notes in a toy range', () => {
  const ids = Object.keys(music.TUNES);
  assert.deepEqual(ids.sort(), ['bubbles', 'carwash', 'digsite', 'home', 'lullaby']);
  for (const [id, t] of Object.entries(music.TUNES)) {
    const mel = music.beatsOf(t.melody);
    assert.equal(music.beatsOf(t.bass), mel, `${id}: bass and melody are the same length`);
    assert.ok([3, 4, 6].includes(t.meter), `${id}: meter`);
    assert.equal(mel % t.meter, 0, `${id}: the loop is whole bars`);
    assert.ok(t.bpm >= 50 && t.bpm <= 200, `${id}: tempo`);
    assert.ok(music.INSTRUMENTS[t.instrument], `${id}: instrument ${t.instrument}`);
    for (const { midi } of [...music.parseLine(t.melody), ...music.parseLine(t.bass)]) {
      if (midi !== null) assert.ok(midi >= 36 && midi <= 96, `${id}: note ${midi} between C2 and C7`);
    }
    const loopSecs = (mel * 60) / t.bpm;
    assert.ok(loopSecs >= 10 && loopSecs <= 60, `${id}: loop ${loopSecs.toFixed(1)} s`);
  }
});

test('parseLine reads notes, sharps, flats and rests, and refuses nonsense', () => {
  assert.deepEqual(music.parseLine('C4:1 | A4:0.5 F#4:2 Bb3:1 r:2'), [
    { midi: 60, beats: 1 },
    { midi: 69, beats: 0.5 },
    { midi: 66, beats: 2 },
    { midi: 58, beats: 1 },
    { midi: null, beats: 2 },
  ]);
  for (const bad of ['H4:1', 'C4', 'C4:0', 'C4:-1', 'Cx4:1']) assert.throws(() => music.parseLine(bad), bad);
  assert.equal(Math.round(music.midiToHz(69)), 440);
});

test('compile() gives one sorted event per sounding note', () => {
  for (const t of Object.values(music.TUNES)) {
    const { events, loopBeats } = music.compile(t);
    const notes = [...music.parseLine(t.melody), ...music.parseLine(t.bass)].filter((n) => n.midi !== null).length;
    assert.equal(events.length, notes);
    for (let i = 1; i < events.length; i++) assert.ok(events[i].at >= events[i - 1].at);
    assert.ok(events.every((e) => e.at < loopBeats));
  }
});

test('music is a no-op before audio is unlocked (no AudioContext in Node)', () => {
  music.playTune('home');
  assert.equal(music.nowPlaying(), '');
  music.duck(true);
  music.duck(false);
  music.stopMusic();
});

test('speech.onSpeaking: true when the voice starts, false once nothing is left to say', async () => {
  const seen = [];
  const off = speech.onSpeaking((on) => seen.push(on));
  const a = speech.say('One!');
  const b = speech.say('Two!');
  assert.deepEqual(seen, [true], 'back-to-back lines are one stretch of speaking');
  await Promise.all([a, b]);
  assert.deepEqual(seen, [true, false]);
  off();
  await speech.say('Three!');
  assert.deepEqual(seen, [true, false], 'unsubscribed');
});

test('main.js: a tune per screen, quiet word games, quiet grown-ups area, ducking under speech', () => {
  const src = read('web/js/main.js');
  assert.match(src, /import \* as music from '\.\/music\.js';/);
  assert.match(src, /speech\.onSpeaking\(music\.duck\)/);
  assert.match(src, /if \(current === 'home'\) return 'home';/);
  assert.match(src, /if \(current === 'sleep'\) return 'lullaby';/);
  assert.match(src, /game\.pack\.kind !== 'find'/, 'the word games stay quiet');
  assert.match(src, /if \(grownUps\) return '';/, "the grown-ups' area is quiet");
  assert.match(src, /const GAME_TUNES = \{ carwash: 'carwash', digsite: 'digsite', bubbles: 'bubbles' \};/);
  const setScreen = src.slice(src.indexOf('function setScreen('), src.indexOf('\n}\n', src.indexOf('function setScreen(')));
  assert.match(setScreen, /syncMusic\(\);/, 'every screen change picks the music');
  assert.match(src, /music\.setMusicEnabled\(st\.music !== false\)/);
});

test('settings: music on by default at 0.35; the grown-ups area has a switch and a volume', () => {
  assert.equal(DEFAULT_SETTINGS.music, true);
  assert.equal(DEFAULT_SETTINGS.musicVolume, 0.35);
  const parent = read('web/js/parent.js');
  assert.match(parent, /toggleRow\('tt-p-music', 'Music'/);
  assert.match(parent, /id: 'tt-p-music-volume'/);
});
