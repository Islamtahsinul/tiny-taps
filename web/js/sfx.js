// Sound effects, synthesised with Web Audio (no audio files). unlockAudio() must run inside
// the first user gesture (the start button). Every effect is a no-op until then.
// Effects are kept quieter than the voice so words stay clear.

let ctx = null;
let master = null;
let noiseBuf = null;
let volume = 0.6;

export function unlockAudio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = volume;
    master.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
}

export function suspendAudio() {
  if (ctx && ctx.state === 'running') ctx.suspend().catch(() => {});
}

export function resumeAudio() {
  if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
}

export function setVolume(v) {
  volume = Math.max(0, Math.min(1, v));
  if (master) master.gain.value = volume;
}

const ready = () => ctx && ctx.state !== 'closed';

// The shared AudioContext once the first tap has unlocked it (music.js plays through it too),
// or null before that.
export function audioContext() {
  return ready() ? ctx : null;
}

function env(g, t0, peak, attack, dur) {
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
}

function tone({ type = 'sine', f = 440, f2 = 0, t = 0, dur = 0.2, gain = 0.3, attack = 0.005, vib = 0, vibRate = 0 }) {
  if (!ready()) return;
  const t0 = ctx.currentTime + t;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f, t0);
  if (f2) o.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
  if (vib) {
    const lfo = ctx.createOscillator();
    const lg = ctx.createGain();
    lfo.frequency.value = vibRate || 6;
    lg.gain.value = vib;
    lfo.connect(lg).connect(o.frequency);
    lfo.start(t0);
    lfo.stop(t0 + dur + 0.05);
  }
  env(g, t0, gain, attack, dur);
  o.connect(g).connect(master);
  o.start(t0);
  o.stop(t0 + dur + 0.05);
}

function noise({ t = 0, dur = 0.2, gain = 0.3, type = 'bandpass', f = 1000, f2 = 0, q = 1, attack = 0.005 }) {
  if (!ready()) return;
  const t0 = ctx.currentTime + t;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const filt = ctx.createBiquadFilter();
  filt.type = type;
  filt.frequency.setValueAtTime(f, t0);
  if (f2) filt.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
  filt.Q.value = q;
  const g = ctx.createGain();
  env(g, t0, gain, attack, dur);
  src.connect(filt).connect(g).connect(master);
  src.start(t0, Math.random() * 0.5);
  src.stop(t0 + dur + 0.05);
}

// A continuous sound (hose spray, engine idle). Returns stop().
function loopSound(build) {
  if (!ready()) return () => {};
  const g = ctx.createGain();
  g.gain.value = 0.0001;
  g.connect(master);
  const nodes = build(g);
  const t0 = ctx.currentTime;
  g.gain.exponentialRampToValueAtTime(1, t0 + 0.05);
  let stopped = false;
  return () => {
    if (stopped || !ready()) return;
    stopped = true;
    const t1 = ctx.currentTime;
    g.gain.cancelScheduledValues(t1);
    g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), t1);
    g.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.12);
    for (const n of nodes) {
      try {
        n.stop(t1 + 0.15);
      } catch {
        /* already stopped */
      }
    }
  };
}

export function sprayLoop() {
  return loopSound((out) => {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const filt = ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.value = 2600;
    filt.Q.value = 0.6;
    const g = ctx.createGain();
    g.gain.value = 0.22;
    src.connect(filt).connect(g).connect(out);
    src.start();
    return [src];
  });
}

export function engineLoop() {
  return loopSound((out) => {
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = 58;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 9;
    const lg = ctx.createGain();
    lg.gain.value = 8;
    lfo.connect(lg).connect(o.frequency);
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 420;
    const g = ctx.createGain();
    g.gain.value = 0.16;
    o.connect(filt).connect(g).connect(out);
    o.start();
    lfo.start();
    return [o, lfo];
  });
}

// Every effect takes no arguments except pop(pitch).
export const sfx = {
  tap: () => tone({ f: 660, dur: 0.07, gain: 0.12 }),
  pop: (p = 1) => {
    tone({ f: 380 * p, f2: 980 * p, dur: 0.09, gain: 0.32 });
    noise({ dur: 0.05, f: 2600, q: 0.8, gain: 0.08 });
  },
  ding: () => {
    tone({ f: 880, dur: 0.5, gain: 0.22 });
    tone({ f: 1318.5, t: 0.08, dur: 0.6, gain: 0.18 });
  },
  tada: () =>
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
      tone({ type: 'triangle', f, t: i * 0.11, dur: i === 3 ? 0.8 : 0.32, gain: 0.22 }),
    ),
  // the gentle "not that one" sound: soft and low, never a buzzer
  boop: () => tone({ f: 330, f2: 262, dur: 0.2, gain: 0.2 }),
  sparkle: () => [1568, 2093, 2637, 3136].forEach((f, i) => tone({ f, t: i * 0.05, dur: 0.22, gain: 0.08 })),
  whoosh: () => noise({ dur: 0.55, f: 300, f2: 2600, q: 1.4, gain: 0.2, attack: 0.15 }),
  splash: () => {
    noise({ dur: 0.4, f: 1400, f2: 400, q: 0.7, gain: 0.25 });
    tone({ f: 600, f2: 200, dur: 0.15, gain: 0.08 });
  },
  scrub: () => noise({ dur: 0.12, f: 1700, f2: 2800, q: 2.2, gain: 0.14 }),
  squeak: () => tone({ type: 'triangle', f: 1800, f2: 2600, dur: 0.12, gain: 0.06 }),
  honk: () =>
    [0, 0.3].forEach((t) => {
      tone({ type: 'square', f: 392, t, dur: 0.22, gain: 0.07 });
      tone({ type: 'square', f: 494, t, dur: 0.22, gain: 0.05 });
    }),
  beep: () => tone({ type: 'square', f: 1040, dur: 0.18, gain: 0.06 }), // reversing beep
  siren: () =>
    [0, 0.42, 0.84].forEach((t, i) => tone({ type: 'triangle', f: i % 2 ? 740 : 960, t, dur: 0.4, gain: 0.12 })),
  choo: () => {
    [0, 0.18].forEach((t) => noise({ t, dur: 0.15, f: 900, q: 0.8, gain: 0.25 }));
    tone({ f: 740, t: 0.4, dur: 0.6, gain: 0.1 });
    tone({ f: 880, t: 0.4, dur: 0.6, gain: 0.08 });
  },
  ring: () => [0, 0.16].forEach((t) => tone({ f: 2400, t, dur: 0.3, gain: 0.08 })),
  bang: () =>
    [0, 0.22, 0.44].forEach((t) => {
      noise({ t, dur: 0.08, f: 2000, q: 0.6, gain: 0.25 });
      tone({ f: 220, f2: 120, t, dur: 0.1, gain: 0.2 });
    }),
  clank: () => {
    tone({ type: 'triangle', f: 1250, t: 0, dur: 0.25, gain: 0.1 });
    tone({ type: 'triangle', f: 1870, t: 0.01, dur: 0.2, gain: 0.07 });
  },
  drill: () => tone({ type: 'sawtooth', f: 150, f2: 230, dur: 0.9, gain: 0.06, vib: 18, vibRate: 30 }),
  saw: () => [0, 0.3].forEach((t) => noise({ t, dur: 0.26, f: 1200, f2: 2400, q: 3, gain: 0.16 })),
  engine: () => tone({ type: 'sawtooth', f: 60, f2: 90, dur: 1.0, gain: 0.08, vib: 7, vibRate: 10 }),
  crunch: () => noise({ dur: 0.32, f: 700, f2: 260, q: 0.7, gain: 0.28 }),
  thud: () => {
    tone({ f: 120, f2: 48, dur: 0.28, gain: 0.35 });
    noise({ dur: 0.2, type: 'lowpass', f: 420, gain: 0.22 });
  },
  snore: () => noise({ dur: 1.2, f: 260, f2: 420, q: 2, gain: 0.08, attack: 0.5 }),
};

export const SFX_NAMES = Object.keys(sfx);
