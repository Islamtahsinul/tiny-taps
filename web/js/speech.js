// The voice. If a recorded voice was made (tools/voice/make_voice.py; this copy ships without one),
// every fixed line the app says plays its clip, cached on the phone with the rest of the app.
// Anything else, and every line when there are no clips, uses the phone's own text-to-speech
// (Web Speech API), British English by default.
//
// Every say() resolves when the line ends, or after a safety timeout if the clip or the engine
// never reports back (some Android engines miss onend). One line at a time: a new line cuts the
// one before it, and that one's say() resolves. stop() cuts the voice and resolves everything
// pending. With no clip and no speech engine, say() still waits a natural pause.
//
// Test hooks (tools/drive.mjs): window.__ttTtsOnly = true skips the clips so the fast speech
// stub can time every line; an array in window.__spoken also logs each clip line played.

import { CLIPS, VOICE } from './voicebank.js';

const synth = typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null;
const opts = { voiceURI: '', rate: 1, pitch: 1.1 };
let voices = [];
let captionFn = null;
const pending = new Set();
let keepAlive = 0;
let current = null; // { audio, finish } while a clip plays
const speakingFns = new Set();

// Spoken spellings for noise words that a speech engine reads out letter by letter ("B, R, R,
// R"). The caption keeps the fun spelling; the recorded clip and the phone's voice both say
// this. Keys are lower case; the first letter's case is kept.
export const SAY_AS = {
  brrr: 'burrr',
};

export function spoken(text) {
  return String(text).replace(/[A-Za-z']+/g, (w) => {
    const r = SAY_AS[w.toLowerCase()];
    if (!r) return w;
    return w[0] === w[0].toUpperCase() ? r[0].toUpperCase() + r.slice(1) : r;
  });
}

export function initSpeech(o = {}) {
  Object.assign(opts, o);
  if (!synth) return;
  loadVoices();
  if (synth.addEventListener) synth.addEventListener('voiceschanged', loadVoices);
  else synth.onvoiceschanged = loadVoices;
}

function loadVoices() {
  try {
    voices = synth.getVoices() || [];
  } catch {
    voices = [];
  }
}

export function setSpeechOptions(o = {}) {
  Object.assign(opts, o);
}

export function speechAvailable() {
  return !!synth;
}

// The recorded voice's name ('' if this build has none), for the grown-ups' area.
export function recordedVoice() {
  return Object.keys(CLIPS).length ? VOICE.name : '';
}

export function hasClip(text) {
  return Object.prototype.hasOwnProperty.call(CLIPS, text);
}

// English voices that run on the phone itself. A voice flagged as a network voice
// (localService === false) would send every spoken line, family names included, to the voice
// provider, so it is never offered or used (security advisory A1). With no usable voice,
// say() sets lang en-GB and the phone's own engine picks its default.
export function englishVoices() {
  return voices.filter((v) => /^en([-_]|$)/i.test(v.lang || '') && v.localService !== false);
}

// Speaking hook: fn(true) when the voice starts after a quiet moment, fn(false) when nothing
// is left to say. music.js uses it to dip the music under the words. Returns an unsubscribe.
export function onSpeaking(fn) {
  speakingFns.add(fn);
  return () => speakingFns.delete(fn);
}

function speaking(on) {
  for (const fn of speakingFns) {
    try {
      fn(on);
    } catch {
      /* a listener's problem never stops the voice */
    }
  }
}

// Caption hook: fn(text) when a line starts, fn(null) when the voice stops.
export function onCaption(fn) {
  captionFn = fn;
}

export function chooseVoice() {
  const en = englishVoices();
  if (opts.voiceURI) {
    const v = en.find((x) => x.voiceURI === opts.voiceURI);
    if (v) return v;
  }
  // a saved voiceURI that is now missing, or is a network voice, falls through to here
  const score = (v) =>
    (/en[-_]GB/i.test(v.lang) ? 8 : 0) +
    (/female/i.test(v.name) ? 1 : 0) +
    (v.default ? 0.5 : 0);
  return en.slice().sort((a, b) => score(b) - score(a))[0] || null;
}

const estimate = (text) => Math.max(500, ((String(text || '').split(/\s+/).length * 360) / (opts.rate || 1)) | 0);

const clipsOn = () =>
  typeof window !== 'undefined' && typeof window.Audio === 'function' && !window.__ttTtsOnly;

// cut whatever is being said now; its say() resolves
function cutCurrent() {
  if (current) {
    const { audio, finish } = current;
    current = null;
    try {
      audio.pause();
    } catch {
      /* ignore */
    }
    finish();
  }
  if (synth && (synth.speaking || synth.pending)) {
    try {
      synth.cancel();
    } catch {
      /* ignore */
    }
  }
}

function speakTts(text, finish) {
  if (!synth) {
    setTimeout(finish, estimate(text));
    return;
  }
  try {
    const u = new SpeechSynthesisUtterance(spoken(text));
    const v = chooseVoice();
    if (v) {
      u.voice = v;
      u.lang = v.lang;
    } else {
      u.lang = 'en-GB';
    }
    u.rate = opts.rate;
    u.pitch = opts.pitch;
    u.volume = 1;
    u.onend = finish;
    u.onerror = finish;
    synth.speak(u);
    // Chrome can stall long queues; a resume() nudge keeps it going
    clearInterval(keepAlive);
    keepAlive = setInterval(() => {
      if (!synth.speaking) clearInterval(keepAlive);
      else if (synth.paused) synth.resume();
    }, 2000);
  } catch {
    finish();
  }
}

// Plays the line's clip. If it can't load or play (say, a broken cache), the line falls back to
// the phone's voice, so nothing is ever skipped silently.
function playClip(text, finish) {
  let fellBack = false;
  const fallBack = () => {
    if (fellBack) return;
    fellBack = true;
    if (current && current.finish === finish) current = null;
    speakTts(text, finish);
  };
  try {
    // relative to this module (web/js/), so any page that imports it finds the clips
    const audio = new window.Audio(new URL(`../${VOICE.dir}${CLIPS[text]}`, import.meta.url).href);
    audio.preservesPitch = true;
    audio.playbackRate = Math.min(2, Math.max(0.5, Number(opts.rate) || 1));
    audio.volume = 1;
    audio.onended = () => {
      if (current && current.audio === audio) current = null;
      finish();
    };
    audio.onerror = fallBack;
    current = { audio, finish };
    const logged = () => {
      if (Array.isArray(window.__spoken)) window.__spoken.push(text);
    };
    const p = audio.play();
    if (p && typeof p.then === 'function') p.then(logged, fallBack);
    else logged();
  } catch {
    fallBack();
  }
}

export function say(text) {
  return new Promise((resolve) => {
    if (!text) {
      resolve();
      return;
    }
    cutCurrent();
    if (captionFn) captionFn(text);
    let done = false;
    let timer = 0;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      pending.delete(finish);
      if (!pending.size) speaking(false);
      resolve();
    };
    if (!pending.size) speaking(true);
    pending.add(finish);
    timer = setTimeout(finish, estimate(text) * 2 + 2500);
    if (clipsOn() && hasClip(text)) playClip(text, finish);
    else speakTts(text, finish);
  });
}

export function stop() {
  cutCurrent();
  if (synth) {
    try {
      synth.cancel();
    } catch {
      /* ignore */
    }
  }
  clearInterval(keepAlive);
  for (const f of [...pending]) f();
  if (captionFn) captionFn(null);
}

export function isSpeaking() {
  return pending.size > 0;
}
