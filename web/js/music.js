// Background music, synthesised with Web Audio like the sound effects (no audio files).
// Soft toy instruments (music box, xylophone, kalimba, ocarina) with a touch of reverb play
// gentle looping tunes: nursery melodies that are free to use (Twinkle Twinkle Little Star,
// Row, Row, Row Your Boat) and short original tunes.
//
// Words come first: while the voice speaks, the music dips (duck) and comes back gently after a
// short pause, so every word stays clear. main.js picks the tune per screen and keeps the word
// games quiet. The music has its own volume and on/off switch in the grown-ups' area.
//
//   playTune(id)       start a tune (or keep it, if it is already playing); a different tune
//                      fades the old one out first
//   stopMusic()        fade out and stop
//   duck(on)           lower the music while the voice speaks
//   setMusicVolume(v)  0..1;  setMusicEnabled(on)
//
// Everything is a no-op until sfx.js has unlocked audio inside the first tap.

import { audioContext } from './sfx.js';

const NOTE = /^([A-G])(#|b)?(-?\d)$/;
const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// "C5:1 r:2 F#4:0.5" -> [{ midi, beats }] (midi null for a rest)
export function parseLine(src) {
  return src
    .trim()
    .split(/\s+/)
    .filter((tok) => tok !== '|')
    .map((tok) => {
      const [name, len] = tok.split(':');
      const beats = Number(len);
      if (!(beats > 0)) throw new Error(`bad length in "${tok}"`);
      if (name === 'r') return { midi: null, beats };
      const m = NOTE.exec(name);
      if (!m) throw new Error(`bad note "${tok}"`);
      const midi = 12 * (Number(m[3]) + 1) + PC[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
      return { midi, beats };
    });
}

export const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

// Each tune: beats per minute, beats per bar (meter), the melody and a bass line (both loop
// together, so their lengths in beats match; tests/music.test.mjs checks), and its instrument.
export const TUNES = {
  // Home: Twinkle Twinkle Little Star (traditional)
  home: {
    name: 'Twinkle Twinkle',
    bpm: 96,
    meter: 4,
    instrument: 'musicbox',
    melody: `C5:1 C5:1 G5:1 G5:1 A5:1 A5:1 G5:2 | F5:1 F5:1 E5:1 E5:1 D5:1 D5:1 C5:2 |
             G5:1 G5:1 F5:1 F5:1 E5:1 E5:1 D5:2 | G5:1 G5:1 F5:1 F5:1 E5:1 E5:1 D5:2 |
             C5:1 C5:1 G5:1 G5:1 A5:1 A5:1 G5:2 | F5:1 F5:1 E5:1 E5:1 D5:1 D5:1 C5:2 | r:4`,
    bass: `C3:2 C3:2 F3:2 C3:2 | F3:2 C3:2 G3:2 C3:2 | C3:2 F3:2 C3:2 G3:2 | C3:2 F3:2 C3:2 G3:2 |
           C3:2 C3:2 F3:2 C3:2 | F3:2 C3:2 G3:2 C3:2 | r:4`,
  },
  // Car Wash: Row, Row, Row Your Boat (traditional), counted in quavers, bouncy
  carwash: {
    name: 'Row, Row, Row Your Boat',
    bpm: 176,
    meter: 6,
    instrument: 'xylophone',
    melody: `C5:3 C5:3 | C5:2 D5:1 E5:3 | E5:2 D5:1 E5:2 F5:1 | G5:6 |
             C6:1 C6:1 C6:1 G5:1 G5:1 G5:1 | E5:1 E5:1 E5:1 C5:1 C5:1 C5:1 | G5:2 F5:1 E5:2 D5:1 | C5:6 | r:6`,
    bass: `C3:3 G2:3 | C3:3 G2:3 | C3:3 G2:3 | C3:3 G2:3 | C3:3 G2:3 | C3:3 G2:3 | G2:3 D3:3 | C3:3 G2:3 | r:6`,
  },
  // Dig Site: "Digger March" (original), chunky oom-pah
  digsite: {
    name: 'Digger March',
    bpm: 108,
    meter: 4,
    instrument: 'marimba',
    melody: `G4:1 G4:1 B4:1 D5:1 | E5:1 D5:1 B4:2 | C5:1 C5:1 A4:1 C5:1 | B4:1 A4:1 G4:2 |
             G4:1 B4:1 D5:1 G5:1 | E5:1 D5:1 B4:1 G4:1 | A4:1 B4:1 C5:1 A4:1 | G4:2 r:2`,
    bass: `G2:1 r:1 D3:1 r:1 | G2:1 r:1 D3:1 r:1 | C3:1 r:1 G2:1 r:1 | D3:1 r:1 A2:1 r:1 |
           G2:1 r:1 D3:1 r:1 | G2:1 r:1 D3:1 r:1 | D3:1 r:1 A2:1 r:1 | G2:1 r:1 D3:1 r:1`,
  },
  // Bubbles: "Floating Bubbles" (original), a slow waltz on five notes
  bubbles: {
    name: 'Floating Bubbles',
    bpm: 126,
    meter: 3,
    instrument: 'kalimba',
    melody: `E5:2 G5:1 | A5:2 G5:1 | E5:3 | D5:3 | C5:2 D5:1 | E5:2 G5:1 | D5:3 | r:3 |
             E5:2 G5:1 | A5:2 C6:1 | A5:2 G5:1 | E5:3 | D5:2 E5:1 | D5:2 C5:1 | C5:3 | r:3`,
    bass: `C3:3 C3:3 C3:3 G2:3 | C3:3 C3:3 G2:3 G2:3 | C3:3 F2:3 F2:3 C3:3 | G2:3 G2:3 C3:3 C3:3`,
  },
  // Sleep: "Sleepy Stars" (original lullaby); main.js plays it twice and lets it fade
  lullaby: {
    name: 'Sleepy Stars',
    bpm: 72,
    meter: 3,
    instrument: 'ocarina',
    melody: `G5:2 E5:1 | G5:2 E5:1 | F5:1 E5:1 D5:1 | C5:3 | A4:2 C5:1 | E5:2 D5:1 | C5:3 | r:3 |
             G5:2 E5:1 | A5:2 G5:1 | F5:1 E5:1 D5:1 | E5:3 | D5:2 C5:1 | D5:2 B4:1 | C5:3 | r:3`,
    bass: `C3:3 C3:3 G2:3 C3:3 | F2:3 C3:3 C3:3 C3:3 | C3:3 F2:3 G2:3 C3:3 | G2:3 G2:3 C3:3 C3:3`,
  },
};

export const beatsOf = (src) => parseLine(src).reduce((n, x) => n + x.beats, 0);

// Toy instruments: partials as [frequency ratio, level], plus the envelope.
export const INSTRUMENTS = {
  musicbox: { name: 'Music box', partials: [[1, 1], [2, 0.16], [3.01, 0.07], [5.4, 0.04]], attack: 0.004, decay: 1.6, gain: 0.16 },
  xylophone: { name: 'Xylophone', partials: [[1, 1], [3.93, 0.22], [9.4, 0.05]], attack: 0.003, decay: 0.55, gain: 0.2 },
  marimba: { name: 'Marimba', partials: [[1, 1], [3.99, 0.28], [9.9, 0.06]], attack: 0.005, decay: 0.9, gain: 0.22 },
  kalimba: { name: 'Kalimba', partials: [[1, 1], [5.95, 0.12], [2, 0.08]], attack: 0.003, decay: 1.2, gain: 0.18 },
  ocarina: { name: 'Ocarina', partials: [[1, 1], [2, 0.08], [3, 0.03]], attack: 0.07, decay: 0, gain: 0.12, sustain: true, vibrato: 5 },
};

const BASS = { partials: [[1, 1], [2, 0.12]], attack: 0.012, decay: 1.1, gain: 0.1 };
const LOOKAHEAD = 0.35; // seconds of notes scheduled ahead
const TICK_MS = 60;

let out = null; // { ctx, volume: GainNode, duckNode: GainNode, input: GainNode }
let enabled = true;
let volume = 0.35;
let current = null; // { id, tune, voice, events, loopBeats, start, next, gain, loops, timer }
let ducked = false;
let unduckTimer = 0;

function graph() {
  const ctx = audioContext();
  if (!ctx) return null;
  if (out && out.ctx === ctx) return out;
  const vol = ctx.createGain();
  vol.gain.value = enabled ? volume : 0;
  const duckNode = ctx.createGain();
  duckNode.gain.value = 1;
  const input = ctx.createGain();
  // a short soft room, made here from decaying noise (no impulse file)
  const len = Math.floor(ctx.sampleRate * 1.6);
  const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
  }
  const verb = ctx.createConvolver();
  verb.buffer = ir;
  const wet = ctx.createGain();
  wet.gain.value = 0.22;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -20;
  comp.ratio.value = 3;
  input.connect(comp);
  input.connect(verb);
  verb.connect(wet);
  wet.connect(comp);
  comp.connect(duckNode);
  duckNode.connect(vol);
  vol.connect(ctx.destination);
  out = { ctx, vol, duckNode, input };
  return out;
}

function note(o, dest, voice, midi, t, dur, level) {
  const { ctx } = o;
  const f = midiToHz(midi);
  const g = ctx.createGain();
  const peak = voice.gain * level;
  const end = voice.sustain ? t + dur + 0.18 : t + voice.decay;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + voice.attack);
  if (voice.sustain) {
    g.gain.setValueAtTime(peak, t + Math.max(voice.attack, dur - 0.04));
    g.gain.exponentialRampToValueAtTime(0.0001, end);
  } else {
    g.gain.exponentialRampToValueAtTime(0.0001, end);
  }
  g.connect(dest);
  // a tiny random detune per note keeps toy instruments from sounding mechanical
  const detune = (Math.random() - 0.5) * 6;
  for (const [ratio, lvl] of voice.partials) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = f * ratio;
    osc.detune.value = detune;
    let node = osc;
    if (lvl !== 1) {
      const pg = ctx.createGain();
      pg.gain.value = lvl;
      osc.connect(pg);
      node = pg;
    }
    node.connect(g);
    if (voice.vibrato && ratio === 1) {
      const lfo = ctx.createOscillator();
      const lg = ctx.createGain();
      lfo.frequency.value = voice.vibrato;
      lg.gain.value = 4; // cents
      lfo.connect(lg);
      lg.connect(osc.detune);
      lfo.start(t + 0.15);
      lfo.stop(end + 0.05);
    }
    osc.start(t);
    osc.stop(end + 0.05);
  }
}

// melody + bass as one sorted event list, in beats from the start of the loop
export function compile(tune) {
  const events = [];
  for (const [part, src] of [['melody', tune.melody], ['bass', tune.bass]]) {
    let at = 0;
    for (const { midi, beats } of parseLine(src)) {
      if (midi !== null) events.push({ part, midi, at, beats });
      at += beats;
    }
  }
  events.sort((a, b) => a.at - b.at);
  return { events, loopBeats: beatsOf(tune.melody) };
}

function schedule() {
  const o = graph();
  const c = current;
  if (!o || !c) return;
  const spb = 60 / c.tune.bpm;
  const horizon = o.ctx.currentTime + LOOKAHEAD;
  while (true) {
    const ev = c.events[c.next % c.events.length];
    const loop = Math.floor(c.next / c.events.length);
    if (c.loops && loop >= c.loops) {
      if (!c.ending) {
        c.ending = true;
        const endAt = c.start + c.loops * c.loopBeats * spb;
        setTimeout(() => {
          if (current === c) stopMusic(2.5);
        }, Math.max(0, (endAt - o.ctx.currentTime) * 1000));
      }
      return;
    }
    const t = c.start + (loop * c.loopBeats + ev.at) * spb;
    if (t > horizon) return;
    if (t >= o.ctx.currentTime - 0.02) {
      const voice = ev.part === 'bass' ? BASS : c.voice;
      // a gentle lilt: the first beat of each bar a touch louder
      const level = ev.part === 'melody' && ev.at % c.tune.meter === 0 ? 1 : 0.85;
      note(o, c.gain, voice, ev.midi, t, ev.beats * spb, level);
    }
    c.next++;
  }
}

export function playTune(id, { instrument = '', loops = 0 } = {}) {
  const tune = TUNES[id];
  const o = graph();
  if (!tune || !o) return;
  if (current && current.id === id && (!instrument || current.voiceId === instrument) && !current.ending) return;
  if (current) fadeOut(current, 0.5);
  const voiceId = instrument || tune.instrument;
  const { events, loopBeats } = compile(tune);
  const gain = o.ctx.createGain();
  gain.gain.value = 1;
  gain.connect(o.input);
  current = { id, tune, voiceId, voice: INSTRUMENTS[voiceId] || INSTRUMENTS.musicbox, events, loopBeats, gain, loops, next: 0, start: o.ctx.currentTime + 0.12, ending: false };
  current.timer = setInterval(schedule, TICK_MS);
  schedule();
}

function fadeOut(c, secs) {
  clearInterval(c.timer);
  const ctx = c.gain.context;
  const t = ctx.currentTime;
  try {
    c.gain.gain.cancelScheduledValues(t);
    c.gain.gain.setValueAtTime(Math.max(0.0001, c.gain.gain.value), t);
    c.gain.gain.exponentialRampToValueAtTime(0.0001, t + secs);
  } catch {
    /* context closed */
  }
  setTimeout(() => {
    try {
      c.gain.disconnect();
    } catch {
      /* already gone */
    }
  }, secs * 1000 + 3000);
}

export function stopMusic(secs = 0.8) {
  if (!current) return;
  const c = current;
  current = null;
  fadeOut(c, secs);
}

export function nowPlaying() {
  return current ? current.id : '';
}

// While the voice speaks the music sits at 15%. It comes back over about a second once the
// voice has been quiet for a moment, so back-to-back lines don't make it bob up and down.
export function duck(on) {
  const o = out;
  clearTimeout(unduckTimer);
  if (on) {
    if (!ducked && o) ramp(o.duckNode.gain, 0.15, 0.12);
    ducked = true;
    return;
  }
  unduckTimer = setTimeout(() => {
    ducked = false;
    if (out) ramp(out.duckNode.gain, 1, 1.2);
  }, 700);
}

function ramp(param, value, secs) {
  try {
    const t = out.ctx.currentTime;
    param.cancelScheduledValues(t);
    param.setValueAtTime(param.value, t);
    param.linearRampToValueAtTime(value, t + secs);
  } catch {
    /* context closed */
  }
}

export function setMusicVolume(v) {
  volume = Math.max(0, Math.min(1, Number(v) || 0));
  if (out && enabled) ramp(out.vol.gain, volume, 0.2);
}

export function setMusicEnabled(on) {
  enabled = !!on;
  if (out) ramp(out.vol.gain, enabled ? volume : 0, 0.3);
  if (!enabled) stopMusic(0.3);
}

export function musicEnabled() {
  return enabled;
}
