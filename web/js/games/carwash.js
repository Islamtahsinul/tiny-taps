// Car Wash (CONTRACT 8.1). Pick a vehicle, scrub off the mud, rinse off the foam, tap the
// sparkles and wave it goodbye. Taps alone finish every step; rubbing and spraying are a bonus.
//
// Coordinates: the scene is one SVG. Its logical box (x 40..360, y 60..280, ground at y 250)
// always fits inside the safe part of the screen (below the top bar, above the captions) and
// the rest of the screen shows more of the bay. "Vehicle units" are the art's own coordinates
// inside .cw-vehicle; mud, foam and sparkles live in that group, so they drive off with it.
//
// QA hooks: .cw-game[data-phase] (choose | arrive | scrub | rinse | shine | leave),
// [data-left] (targets left in this step), [data-hints] (idle hints since the last touch; only
// the first VOICED_HINTS talk), .cw-next marks the target a hint points at, and .cw-wheel
// marks the mud splats on the wheels.

import { h, svgEl, lerp, ease, shuffle, fitViewBox, svgPoint, bestCols, centerOf, Cancelled } from '../util.js';
import { svg as artSvg, inner, bubble } from '../art.js';
import { packById } from '../packs.js';

// ---------------------------------------------------------------- tuning (exported for tests)

export const BOX = { x: 40, y: 60, w: 320, h: 220 }; // must stay visible
export const GROUND = 250;
export const SLOT = { cx: 200, ground: GROUND, maxW: 236, maxH: 150, maxS: 1.25 }; // parking space
export const HIT_R = 34; // a tap or rub this close to a mud blob scrubs it (vehicle units)
export const HITS_PER_BLOB = 3; // rubbing: three rub steps take a blob off
export const HITS_PER_TAP = 2; // a tap is a firm scrub: two taps take a blob off (fix2)
export const RINSE_R = 54; // the hose washes foam this close to where it points
export const SPARK_R = 46; // tap reach of a sparkle
export const SPARKLES = 5;
const TAP_GAP = 250; // one accepted tap per element per 250 ms (palm and multi-touch storms)
const RUB_STEP = 22; // rubbing this far over a blob counts as one more hit...
const RUB_GAP = 140; // ...but no faster than this
const MAX_FOAM = 170;
const IDLE_MS = 8000;
const IDLE_AGAIN_MS = 11000;
export const VOICED_HINTS = 3; // after this many unanswered hints, hints point but stay quiet
const CHOOSE_NUDGE_MS = 6000;
const CHOOSE_IDLE_MS = 10000;
const CAPTION_PX = 64;

// ---------------------------------------------------------------- vehicles

// Same colours as the Colours pack, so "the red car" here looks like red there.
export const CAR_COLOURS = [
  { word: 'red', color: '#e53935' },
  { word: 'blue', color: '#1e88e5' },
  { word: 'yellow', color: '#fdd835' },
  { word: 'green', color: '#43a047' },
  { word: 'orange', color: '#fb8c00' },
  { word: 'purple', color: '#8e24aa' },
  { word: 'pink', color: '#f06292' },
];

// art: art.js drawing; pack: the find pack whose word we use, so the car wash and "Where's
// the ...?" call it the same thing; word: fallback name; thanks: its goodbye; sfx: its noise;
// opts: art options.
export const VEHICLES = {
  car: { art: 'car', word: 'car', thanks: 'Beep beep! Thank you!', sfx: 'honk' },
  // arm folded so the digger is compact and big in the bay
  digger: { art: 'digger', pack: 'diggers', word: 'digger', thanks: 'Dig, dig! Thank you!', sfx: 'engine', opts: { a1: 4, a2: 40, a3: 38 } },
  tractor: { art: 'tractor', pack: 'diggers', word: 'tractor', thanks: 'Brum, brum! Thank you!', sfx: 'engine' },
  fireengine: { art: 'fireengine', pack: 'go', word: 'fire engine', thanks: 'Nee naw! Thank you!', sfx: 'siren' },
  dumptruck: { art: 'dumptruck', pack: 'diggers', word: 'dumper truck', thanks: 'Honk honk! Thank you!', sfx: 'honk' },
  bulldozer: { art: 'bulldozer', pack: 'diggers', word: 'bulldozer', thanks: 'Push, push! Thank you!', sfx: 'engine' },
  mixer: { art: 'mixer', pack: 'diggers', word: 'cement mixer', thanks: 'Round and round! Thank you!', sfx: 'engine' },
};
export const OTHER_KINDS = Object.keys(VEHICLES).filter((k) => k !== 'car');

// What we call a vehicle out loud: the find pack's word for it when there is one.
export function vehicleWord(kind, get = packById) {
  const def = VEHICLES[kind];
  const pack = def.pack && get(def.pack);
  const item = pack && pack.items && pack.items.find((it) => it.id === kind);
  return (item && item.word) || def.word;
}

export const artOpts = (spec) => (spec.kind === 'car' ? { color: spec.color } : VEHICLES[spec.kind].opts || {});

// The three cards: always one car (a fresh colour) plus two others, avoiding the last wash.
export function chooseThree(rng = Math.random, last = null) {
  const others = shuffle(OTHER_KINDS.filter((k) => !last || k !== last.kind), rng).slice(0, 2);
  const colours = CAR_COLOURS.filter((c) => !last || c.color !== last.color);
  const c = colours[Math.floor(rng() * colours.length)];
  const car = { kind: 'car', word: `${c.word} car`, color: c.color };
  return shuffle([car, ...others.map((kind) => ({ kind, word: vehicleWord(kind) }))], rng);
}

const NUMBERS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
export const countWord = (n) => `${NUMBERS[n - 1] || n}!`;

// ---------------------------------------------------------------- voice and hints (pure)

/**
 * Lines that must never cut each other off: the sparkle counts and the "well done" chatter
 * while scrubbing. ctx.say() cancels whatever is playing, so at a toddler's tapping pace
 * "One!" was cut by "Two!" (fix2). Here each line waits for the one before it and they are
 * said in order; the taps' bursts and sounds stay instant, only the voice follows behind.
 *   say(item)  speaks one line (a string, or whatever the game pushes), resolving when it
 *              ends; it throws Cancelled once the game ends
 *   spawn(fn)  runs the loop; the game passes scope.run, which swallows Cancelled
 * push(item, maxWaiting) drops the line when that many are already waiting to start.
 * drained() resolves once everything pushed so far has been said (or the game has ended).
 */
export function makeLineQueue(say, spawn = (fn) => Promise.resolve().then(fn)) {
  const waiting = [];
  let running = null;
  async function loop() {
    try {
      while (waiting.length) await say(waiting.shift());
    } catch (e) {
      waiting.length = 0; // the game ended: nothing more to say
      throw e;
    }
  }
  function pump() {
    const p = Promise.resolve(spawn(loop)).finally(() => {
      if (running !== p) return;
      // a line pushed in the same moment the loop ran dry still gets said
      running = waiting.length ? pump() : null;
    });
    return p;
  }
  return {
    push(item, maxWaiting = Infinity) {
      if (item == null || item === '' || waiting.length >= maxWaiting) return false;
      waiting.push(item);
      if (!running) running = pump();
      return true;
    },
    get busy() {
      return running !== null;
    },
    async drained() {
      while (running) await running;
    },
  };
}

/**
 * What idle hint number n (counted since the last touch) does. The first VOICED_HINTS talk;
 * from the second on, the tool also shows how by doing one scrub or spray itself. After that
 * nobody seems to be there, so the tool still glides, bounces and rings the target, but says
 * nothing and does nothing until the next touch (like find.js's quiet rounds). (fix2)
 */
export const hintPlan = (n) => ({ talk: n <= VOICED_HINTS, demo: n >= 2 && n <= VOICED_HINTS });

// The wheels in an art.js vehicle drawing: each is a dark tyre circle (fill #37474f, r >= 15).
// Tracked vehicles (digger, bulldozer) have rollers instead and get none.
export function wheelsOf(markup) {
  const out = [];
  for (const m of String(markup).matchAll(/<circle cx="(-?[\d.]+)" cy="(-?[\d.]+)" r="([\d.]+)" fill="#37474f"/g)) {
    if (+m[3] >= 15) out.push({ x: +m[1], y: +m[2], r: +m[3] });
  }
  return out;
}

// Where the wheel mud goes: one splat on the back wheel and one on the front (at most two),
// a little above each hub, small enough to sit on the tyre.
export function wheelSpots(wheels) {
  const byX = wheels.slice().sort((a, b) => a.x - b.x);
  const two = byX.length > 2 ? [byX[0], byX[byX.length - 1]] : byX;
  return two.map((w) => ({ x: w.x, y: w.y - w.r * 0.15, rMax: w.r * 0.8 }));
}

// Taps it takes to scrub one blob off by tapping alone.
export const tapsPerBlob = () => Math.ceil(HITS_PER_BLOB / HITS_PER_TAP);

// ---------------------------------------------------------------- pure geometry

const f1 = (n) => (Math.round(n * 10) / 10).toString();

/**
 * The viewBox for a full-screen scene: `box` (scene units) is as big as possible inside the
 * safe rectangle of a viewW x viewH px screen (insets in px: top bar, captions, notch),
 * centred across and placed `biasY` of the way down; the rest of the screen shows more scene.
 */
export function safeViewBox(viewW, viewH, box, inset = {}, biasY = 0.6) {
  const t = inset.top || 0, b = inset.bottom || 0, l = inset.left || 0, r = inset.right || 0;
  const sw = Math.max(1, viewW - l - r), sh = Math.max(1, viewH - t - b);
  const s = Math.min(sw / box.w, sh / box.h); // px per scene unit
  return {
    x: box.x - (l + (sw - box.w * s) / 2) / s,
    y: box.y - (t + (sh - box.h * s) * biasY) / s,
    w: viewW / s,
    h: viewH / s,
  };
}

// Scale and offset that park a vehicle (its art bbox) in the bay: centred, wheels on the ground.
export function placeVehicle(bb, slot = SLOT) {
  const s = Math.min(slot.maxW / bb.width, slot.maxH / bb.height, slot.maxS);
  return { s, tx: slot.cx - (bb.x + bb.width / 2) * s, ty: slot.ground - (bb.y + bb.height) * s };
}

// A wobbly closed blob (mud splat) around (cx, cy): the radius wanders smoothly with angle
// and quadratic curves pass through the midpoints, so it is round-ish but never a circle.
export function blobPath(cx, cy, r, rng = Math.random, points = 12) {
  const ph1 = rng() * Math.PI * 2, ph2 = rng() * Math.PI * 2;
  const pts = [];
  for (let i = 0; i < points; i++) {
    const a = (i / points) * Math.PI * 2;
    const k = 1 + 0.15 * Math.sin(3 * a + ph1) + 0.08 * Math.sin(5 * a + ph2) + (rng() - 0.5) * 0.12;
    pts.push([cx + Math.cos(a) * r * k, cy + Math.sin(a) * r * k]);
  }
  const mid = (p, q) => `${f1((p[0] + q[0]) / 2)} ${f1((p[1] + q[1]) / 2)}`;
  let d = `M${mid(pts[points - 1], pts[0])}`;
  for (let i = 0; i < points; i++) d += ` Q${f1(pts[i][0])} ${f1(pts[i][1])} ${mid(pts[i], pts[(i + 1) % points])}`;
  return `${d} Z`;
}

// Up to n points from `cands`, spread out: greedy in random order, each at least minDist from
// the others; if that can't find n, the spacing relaxes a little and it tries again.
export function pickSpots(cands, n, minDist, rng = Math.random) {
  const pool = shuffle(cands, rng);
  let best = [];
  for (let d = minDist; d >= 3; d *= 0.85) {
    const out = [];
    for (const c of pool) {
      if (out.every((o) => (o.x - c.x) ** 2 + (o.y - c.y) ** 2 >= d * d)) out.push(c);
      if (out.length === n) return out;
    }
    if (out.length > best.length) best = out;
  }
  return best;
}

// Index of the point nearest (x, y) within maxDist that passes ok(), or -1.
export function nearestIndex(points, x, y, maxDist = Infinity, ok = () => true) {
  let best = -1, bd = maxDist * maxDist;
  points.forEach((p, i) => {
    if (!ok(p)) return;
    const d = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (d <= bd) {
      bd = d;
      best = i;
    }
  });
  return best;
}

// Tap reach in vehicle units: `units` as specified, but never less than MIN_REACH_PX on the
// screen (so every target is at least 96 px across for small fingers, CONTRACT 0.4).
export const MIN_REACH_PX = 48;
export const reachUnits = (units, pxPerUnit) => Math.max(units, MIN_REACH_PX / Math.max(1e-6, pxPerUnit));

// How shrunk a blob looks after `hits` (1 = untouched); it pops away on the last hit.
export const blobScale = (hits) => 0.38 + 0.62 * Math.max(0, 1 - hits / HITS_PER_BLOB);

// ---------------------------------------------------------------- scenery (markup, no styles)

const O = '#263238';
const BR = { l: 40, r: 316, y: 96, w: 44, h: 148 }; // the two brush rollers

function bayDefs(P) {
  const clip = (id, x) => `<clipPath id="${P}-${id}"><rect x="${x}" y="${BR.y}" width="${BR.w}" height="${BR.h}" rx="21"/></clipPath>`;
  return (
    `<pattern id="${P}-tile" width="24" height="24" patternUnits="userSpaceOnUse">` +
    `<rect width="24" height="24" fill="#c8ebfb"/><rect x="1.5" y="1.5" width="21" height="21" rx="3" fill="#eaf8ff"/></pattern>` +
    `<linearGradient id="${P}-floor" gradientUnits="userSpaceOnUse" x1="0" y1="250" x2="0" y2="560">` +
    `<stop offset="0" stop-color="#9fb4bf"/><stop offset=".15" stop-color="#b9c9d1"/><stop offset="1" stop-color="#e2e9ec"/></linearGradient>` +
    `<linearGradient id="${P}-roll" x1="0" y1="0" x2="1" y2="0">` +
    `<stop offset="0" stop-color="#01579b" stop-opacity=".5"/><stop offset=".3" stop-color="#fff" stop-opacity=".4"/>` +
    `<stop offset=".55" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#01579b" stop-opacity=".55"/></linearGradient>` +
    // road grime over a muddy vehicle: light on the roof, thick by the wheels
    `<linearGradient id="${P}-grime" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="#6d4c41" stop-opacity=".16"/><stop offset=".5" stop-color="#6d4c41" stop-opacity=".3"/>` +
    `<stop offset="1" stop-color="#4e342e" stop-opacity=".68"/></linearGradient>` +
    clip('bl', BR.l) +
    clip('br', BR.r)
  );
}

function brushMarkup(P, id, x) {
  let stripes = '';
  for (let i = 0; i < 12; i++) stripes += `<rect x="${x - 36 + i * 9}" y="${BR.y}" width="9" height="${BR.h}" fill="${i % 2 ? '#0398dc' : '#4fc3f7'}"/>`;
  return (
    `<path d="M${x + BR.w / 2} 70 V96" stroke="#546e7a" stroke-width="7"/>` +
    `<g clip-path="url(#${P}-${id})"><g class="cw-bristles">${stripes}</g>` +
    `<rect x="${x}" y="${BR.y}" width="${BR.w}" height="${BR.h}" fill="url(#${P}-roll)"/></g>` +
    `<rect x="${x}" y="${BR.y}" width="${BR.w}" height="${BR.h}" rx="21" fill="none" stroke="${O}" stroke-width="4"/>` +
    `<rect x="${x + 6}" y="88" width="${BR.w - 12}" height="12" rx="4" fill="#546e7a" stroke="${O}" stroke-width="3"/>`
  );
}

const puddle = (cx, cy, rx, ry) =>
  `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="#a9def6" opacity=".9"/>` +
  `<ellipse cx="${f1(cx - rx * 0.28)}" cy="${f1(cy - ry * 0.25)}" rx="${f1(rx * 0.42)}" ry="${f1(ry * 0.34)}" fill="#e6f7ff"/>`;

function bayMarkup(P) {
  let s =
    `<rect x="-1600" y="-2400" width="3600" height="2650" fill="url(#${P}-tile)"/>` +
    // hanging sign (seen in portrait, where there is wall to spare above the gantry)
    `<path d="M168 -420 V-90 M232 -420 V-90" stroke="#90a4ae" stroke-width="4"/>` +
    `<rect x="116" y="-96" width="168" height="120" rx="28" fill="#fff" stroke="${O}" stroke-width="6"/>` +
    `<rect x="127" y="-85" width="146" height="98" rx="19" fill="#5bc0eb"/>` +
    `<g transform="translate(200 -36) scale(.5) translate(-120 -102)">${inner('carwash')}</g>` +
    // a low band of colour behind the vehicle, then the floor
    `<rect x="-1600" y="200" width="3600" height="50" fill="#bfe8fa"/>` +
    `<rect x="-1600" y="196" width="3600" height="6" fill="#8fd3f4"/>` +
    `<rect x="-1600" y="250" width="3600" height="2400" fill="url(#${P}-floor)"/>` +
    `<rect x="-1600" y="246" width="3600" height="8" fill="#5bc0eb"/>`;
  for (const [y, o] of [[286, 0.4], [334, 0.3], [398, 0.22], [480, 0.15], [590, 0.1]]) {
    s += `<path d="M-1600 ${y} H2000" stroke="#78909c" stroke-width="2" opacity="${o}"/>`;
  }
  s +=
    puddle(92, 272, 34, 6) + puddle(306, 279, 44, 7) + puddle(150, 336, 62, 9) + puddle(310, 380, 54, 8) +
    puddle(60, 430, 70, 10) + puddle(250, 500, 90, 12) + puddle(-90, 270, 46, 7) + puddle(500, 274, 50, 7) +
    // drain grate
    `<rect x="172" y="288" width="56" height="14" rx="5" fill="#607d8b" stroke="${O}" stroke-width="3"/>` +
    `<path d="M184 291 V299 M195 291 V299 M206 291 V299 M217 291 V299" stroke="${O}" stroke-width="3" stroke-linecap="round"/>` +
    // spray bar under the gantry beam, then the brushes
    `<rect x="98" y="78" width="204" height="9" rx="4.5" fill="#b0bec5" stroke="${O}" stroke-width="3"/>`;
  for (let i = 0; i < 7; i++) s += `<rect x="${109 + i * 29}" y="85" width="6" height="6" rx="1.5" fill="#78909c"/>`;
  s += brushMarkup(P, 'bl', BR.l) + brushMarkup(P, 'br', BR.r);
  for (const [x, y, r] of [[66, -150, 18], [338, -122, 26], [52, 8, 12], [350, 18, 15], [-50, 120, 22], [458, 96, 26], [-120, -60, 16], [530, -40, 18]]) {
    s += `<g class="cw-wallbub">${bubble(x, y, r)}</g>`;
  }
  return s;
}

function frontMarkup() {
  const pillar = (x) =>
    `<rect x="${x}" y="66" width="26" height="186" rx="6" fill="#ffc93c" stroke="${O}" stroke-width="5"/>` +
    `<path d="M${x + 3} 236 L${x + 23} 220 M${x + 3} 250 L${x + 24} 233" stroke="${O}" stroke-width="5" stroke-linecap="round"/>` +
    `<path d="M${x + 7} 82 V200" stroke="#fff" stroke-opacity=".6" stroke-width="4" stroke-linecap="round"/>`;
  const lamps = ['#ff6b5b', '#5bc0eb', '#7bd389']
    .map((c, i) => `<circle class="cw-lamp" cx="${176 + i * 24}" cy="63" r="7" fill="${c}" stroke="${O}" stroke-width="3"/>`)
    .join('');
  return (
    pillar(12) +
    pillar(362) +
    `<rect x="4" y="48" width="392" height="30" rx="9" fill="#ffc93c" stroke="${O}" stroke-width="5"/>` +
    `<path d="M20 57 H150 M250 57 H380" stroke="#fff" stroke-opacity=".6" stroke-width="4" stroke-linecap="round"/>` +
    `<rect x="160" y="53" width="80" height="20" rx="10" fill="#37474f" stroke="${O}" stroke-width="3"/>` +
    lamps
  );
}

// The hose nozzle cursor: our own little spray gun, tip (.cw-tip) at the bottom left.
const HOSE_SVG =
  `<svg class="cw-hose-art" viewBox="0 0 100 100" aria-hidden="true" focusable="false">` +
  `<path d="M70 44 Q92 34 104 -6" fill="none" stroke="${O}" stroke-width="16" stroke-linecap="round"/>` +
  `<path d="M70 44 Q92 34 104 -6" fill="none" stroke="#43a047" stroke-width="8" stroke-linecap="round"/>` +
  `<g transform="translate(16 84) rotate(-35)">` +
  `<path d="M54 9 L62 44 Q63 50 69 49 L74 48 Q79 47 78 41 L70 7 Z" fill="#43a047" stroke="${O}" stroke-width="4" stroke-linejoin="round"/>` +
  `<path d="M46 10 Q45 26 57 29" fill="none" stroke="${O}" stroke-width="4" stroke-linecap="round"/>` +
  `<rect x="8" y="-8" width="50" height="16" rx="6" fill="#ffc107" stroke="${O}" stroke-width="4"/>` +
  `<rect x="46" y="-12" width="26" height="24" rx="7" fill="#43a047" stroke="${O}" stroke-width="4"/>` +
  `<path d="M16 -3 H44" stroke="#fff" stroke-opacity=".7" stroke-width="3" stroke-linecap="round"/>` +
  `<rect class="cw-tip" x="-4" y="-7" width="14" height="14" rx="3" fill="#ff7043" stroke="${O}" stroke-width="4"/>` +
  `</g></svg>`;

const POP = [{ transform: 'scale(0)' }, { transform: 'scale(1.15)', offset: 0.6 }, { transform: 'scale(1)' }];
const JIGGLE = [{ transform: 'scale(1, 1)' }, { transform: 'scale(1.035, .955)' }, { transform: 'scale(.985, 1.025)' }, { transform: 'scale(1, 1)' }];
const NUDGE = [{ transform: 'translateY(0)' }, { transform: 'translateY(-14px)' }, { transform: 'translateY(0)' }, { transform: 'translateY(-6px)' }, { transform: 'translateY(0)' }];
const BACK = 'cubic-bezier(.34, 1.56, .64, 1)';
const RING4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// ---------------------------------------------------------------- the game

export function start(ctx) {
  const { scope, sfx } = ctx;
  const rng = Math.random;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const P = `cw${Math.floor(rng() * 1e9).toString(36)}`; // unique ids for this visit's <defs>
  let uid = 0;

  // ---- scene
  const game = h('div', { class: 'cw-game', dataset: { phase: 'start', left: '0', hints: '0' } });
  const svg = svgEl('svg', { class: 'cw-svg', viewBox: `${BOX.x} ${BOX.y} ${BOX.w} ${BOX.h}`, 'aria-label': 'Car wash' });
  const defs = svgEl('defs');
  const bay = svgEl('g');
  const lane = svgEl('g');
  const fxL = svgEl('g');
  const front = svgEl('g');
  defs.innerHTML = bayDefs(P);
  bay.innerHTML = bayMarkup(P);
  front.innerHTML = frontMarkup();
  svg.append(defs, bay, lane, fxL, front);
  game.append(svg);
  ctx.root.append(game);

  for (let i = 0; i < 7; i++) {
    const d = svgEl('circle', { class: 'cw-drip', cx: 112 + i * 29, cy: 93, r: 2.6, fill: '#81d4fa' });
    d.style.animationDelay = `${(-i * 0.61 - rng()).toFixed(2)}s`;
    d.style.animationDuration = `${(2.4 + rng() * 1.2).toFixed(2)}s`;
    bay.append(d);
  }
  // brush rollers spin (their stripes scroll) while a vehicle drives through
  const brushes = [...bay.querySelectorAll('.cw-bristles')].map((g) => {
    const a = g.animate([{ transform: 'translateX(0px)' }, { transform: 'translateX(18px)' }], { duration: 360, iterations: Infinity });
    a.pause();
    return a;
  });
  const spin = (on) => brushes.forEach((a) => (on && !reduced ? a.play() : a.pause()));
  scope.onEnd(() => brushes.forEach((a) => a.cancel()));
  const lamps = [...front.querySelectorAll('.cw-lamp')];

  // ---- voice: one line at a time, and three kinds of line.
  //  chat:   the child's progress ("One!", "Scrub, scrub, scrub!", "Wash the wheels!"). These
  //          queue and are said in order, so every count is heard in full. A chat line may
  //          cut an instruction or hint short (the child is busy doing it), never another chat.
  //  line:   instructions and hints. Each waits for the chat to finish, then replaces whatever
  //          instruction is still playing.
  //  praise: the finale ("So shiny!" and the thank-you), never cut off.
  let praising = false;
  let instr = null; // the instruction or hint being said right now, if any
  // Chat items are { text, patient }. A patient one (the scrubbing chatter) lets the
  // instruction finish first; the counts are not patient, so "One!" follows its tap at once.
  const chat = makeLineQueue(
    async ({ text, patient }) => {
      if (patient && instr) await instr;
      await ctx.say(text);
    },
    (fn) => scope.run(fn),
  );
  const count = (n) => chat.push({ text: countWord(n) });
  const cheer = (text) => chat.push({ text, patient: true }, 2); // dropped if two already wait
  const line = (text) =>
    praising || !scope.alive
      ? Promise.resolve()
      : scope.run(async () => {
          await chat.drained();
          if (praising) return;
          const p = ctx.say(text);
          instr = p;
          try {
            await p;
          } finally {
            if (instr === p) instr = null;
          }
        });
  // an idle hint: quiet after VOICED_HINTS, and never over the chat (it would only cut it)
  const hint = (text, talk) => talk && !chat.busy && line(text);
  async function praise(fn) {
    praising = true;
    try {
      await fn();
    } finally {
      praising = false;
    }
  }

  // A promise for one step of the wash; leaving the game rejects it so the flow stops.
  const until = (setup) =>
    new Promise((resolve, reject) => {
      if (!scope.alive) return reject(new Cancelled());
      scope.onEnd(() => reject(new Cancelled()));
      setup(resolve);
    });

  // ---- the tool cursor (sponge, hose or pointing hand), a DOM element over the scene
  const tool = (() => {
    const el = h('div', { class: 'cw-tool', hidden: true });
    const box = h('div', { class: 'cw-tool-in' });
    el.append(box);
    game.append(el);
    const t = {
      kind: '',
      x: 200,
      y: 200, // scene position of the working point (where the finger is)
      gen: 0, // bumps when a finger takes over, so hint glides stop
      set(kind) {
        if (t.kind === kind && !el.hidden) return;
        t.kind = kind;
        el.className = `cw-tool cw-tool-${kind}`;
        if (kind === 'hose') box.innerHTML = HOSE_SVG;
        else box.replaceChildren(h('span', { class: 'cw-emo', text: kind === 'sponge' ? '\u{1F9FD}' : '\u{1F446}' }));
        el.hidden = false;
        if (!reduced) box.animate(POP, { duration: 360, easing: 'ease-out' });
      },
      hide() {
        el.hidden = true;
      },
      at(x, y) {
        t.x = x;
        t.y = y;
        t.render();
      },
      follow(p) {
        t.gen++;
        const s = svgPoint(svg, p.cx, p.cy);
        t.at(s.x, s.y);
      },
      render() {
        const m = svg.getScreenCTM();
        if (!m) return;
        const r = game.getBoundingClientRect();
        const q = new DOMPoint(t.x, t.y).matrixTransform(m);
        el.style.transform = `translate(${(q.x - r.left).toFixed(1)}px, ${(q.y - r.top).toFixed(1)}px)`;
      },
      // glide to a scene point; resolves false if a finger took over on the way
      async glide(x, y, ms = 480) {
        const g = ++t.gen, x0 = t.x, y0 = t.y;
        await scope.tween(ms, (k) => g === t.gen && t.at(lerp(x0, x, k), lerp(y0, y, k)), ease.inOut);
        return g === t.gen;
      },
      bounce() {
        if (!reduced) {
          box.animate(
            [{ transform: 'translateY(0)' }, { transform: 'translateY(-24px)' }, { transform: 'translateY(0)' }, { transform: 'translateY(-14px)' }, { transform: 'translateY(0)' }, { transform: 'translateY(-6px)' }, { transform: 'translateY(0)' }],
            { duration: 1000, easing: 'ease-in-out' },
          );
        }
      },
      wiggle() {
        if (!reduced) box.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(-16deg)' }, { transform: 'rotate(14deg)' }, { transform: 'rotate(0deg)' }], { duration: 240 });
      },
      // scene position of the hose nozzle's tip, where the water comes out
      tip() {
        const r = (box.querySelector('.cw-tip') || box).getBoundingClientRect();
        return svgPoint(svg, r.left + r.width / 2, r.top + r.height / 2);
      },
    };
    return t;
  })();

  // ---- fitting the scene to the screen
  let vb = { ...BOX };
  let pxScene = 1; // screen px per scene unit
  // tap reach in vehicle units: as specified, but never under 96 px across on the screen
  const reach = (v, units) => reachUnits(units, v.s * pxScene);
  let ins = { top: ctx.topInset(), bottom: CAPTION_PX, left: 0, right: 0 };
  let chooser = null; // { grid, n } while the vehicle cards are up
  function readInsets() {
    const probe = h('div', { class: 'cw-probe' });
    game.append(probe);
    const cs = getComputedStyle(probe);
    const px = (v) => parseFloat(v) || 0;
    ins = {
      top: ctx.topInset(),
      bottom: (ctx.settings.captions === false ? 12 : CAPTION_PX) + px(cs.paddingBottom),
      left: px(cs.paddingLeft),
      right: px(cs.paddingRight),
    };
    probe.remove();
  }
  function layoutChoose() {
    if (!chooser) return;
    const r = game.getBoundingClientRect();
    const top = ins.top + 10, bottom = ins.bottom + 6, left = ins.left + 14, right = ins.right + 14;
    const cols = bestCols(chooser.n, r.width - left - right, r.height - top - bottom);
    const st = chooser.grid.style;
    st.top = `${top}px`;
    st.bottom = `${bottom}px`;
    st.left = `${left}px`;
    st.right = `${right}px`;
    st.setProperty('--cw-cols', String(cols));
    st.setProperty('--cw-rows', String(Math.ceil(chooser.n / cols)));
  }
  function fit() {
    const r = game.getBoundingClientRect();
    if (!r.width || !r.height) return;
    readInsets();
    vb = safeViewBox(r.width, r.height, BOX, ins);
    pxScene = r.width / vb.w;
    fitViewBox(svg, vb); // same aspect as the screen, so this applies vb as it is
    layoutChoose();
    tool.render();
  }
  fit();
  const ro = new ResizeObserver(() => fit());
  ro.observe(game);
  scope.onEnd(() => ro.disconnect());

  // ---- steps, idle hints and QA marks
  let handler = null; // { down, move, up, idle(n, plan) } of the interactive step, if any
  let current = null; // the vehicle in the bay
  // Idle hints: the first IDLE_MS after the last touch (or the step starting), then every
  // IDLE_AGAIN_MS. `hints` counts them since the last touch, and only a touch resets it, so
  // a wash left alone goes quiet after VOICED_HINTS (see hintPlan) and stays quiet.
  let idleT = 0;
  let hints = 0;
  function armIdle(ms = IDLE_MS) {
    scope.clear(idleT);
    idleT = scope.timeout(() => {
      if (handler && handler.idle) {
        game.dataset.hints = String(++hints);
        handler.idle(hints, hintPlan(hints));
      }
      armIdle(IDLE_AGAIN_MS);
    }, ms);
  }
  // someone is there: hints start counting (and talking) afresh
  const touched = () => {
    hints = 0;
    game.dataset.hints = '0';
    armIdle();
  };
  function setPhase(name, lampsOn) {
    game.dataset.phase = name;
    lamps.forEach((l, i) => l.classList.toggle('cw-on', i < lampsOn));
  }
  let nextEl = null;
  function markNext(el) {
    if (nextEl === el) return;
    if (nextEl) nextEl.classList.remove('cw-next');
    nextEl = el || null;
    if (nextEl) nextEl.classList.add('cw-next');
  }

  // ---- pointers: tracked per pointerId on the svg
  const ptrs = new Map();
  const pt = (e) => ({ id: e.pointerId, cx: e.clientX, cy: e.clientY });
  scope.on(svg, 'pointerdown', (e) => {
    e.preventDefault();
    try {
      svg.setPointerCapture(e.pointerId);
    } catch {
      /* pointer already gone */
    }
    const p = pt(e);
    ptrs.set(p.id, p);
    touched();
    if (handler) handler.down(p);
    else bystanderTap(p);
  });
  scope.on(svg, 'pointermove', (e) => {
    const prev = ptrs.get(e.pointerId);
    if (!prev) return;
    const p = pt(e);
    ptrs.set(p.id, p);
    if (handler && handler.move) handler.move(p, prev);
  });
  const lift = (e) => {
    if (!ptrs.delete(e.pointerId)) return;
    if (handler && handler.up) handler.up(pt(e));
  };
  scope.on(svg, 'pointerup', lift);
  scope.on(svg, 'pointercancel', lift);

  // the vehicle cards: one listener for every wash's cards (they come and go)
  let onPick = null;
  scope.on(game, 'pointerdown', (e) => {
    if (!onPick || !(e.target instanceof Element) || !e.target.closest('.cw-choose')) return;
    e.preventDefault();
    hints = 0; // a touch on the cards counts as someone being there too
    game.dataset.hints = '0';
    const card = e.target.closest('.cw-pick');
    if (card) {
      onPick(card);
      return;
    }
    // between the cards: a little sound, and the nearest card bobs to say "pick me"
    sfx.tap();
    let best = null, bd = Infinity;
    for (const c of game.querySelectorAll('.cw-pick')) {
      const r = c.getBoundingClientRect();
      const d = Math.hypot(r.left + r.width / 2 - e.clientX, r.top + r.height / 2 - e.clientY);
      if (d < bd) {
        bd = d;
        best = c;
      }
    }
    if (best && !reduced) best.animate(NUDGE, { duration: 600, easing: 'ease-in-out' });
  });

  // Taps while nothing is asked of the child (driving in or out): the vehicle toots back.
  let lastToot = 0;
  function bystanderTap(p) {
    const v = current, now = performance.now();
    if (v && now - lastToot > 1400) {
      const q = svgPoint(v.g, p.cx, p.cy);
      if (v.inside(q.x, q.y)) {
        lastToot = now;
        sfx[v.def.sfx]();
        v.jiggle();
        return;
      }
    }
    sfx.tap();
  }

  // ---- effects
  function puff(x, y) {
    if (reduced) return;
    const c = svgEl('circle', { class: 'cw-puff', cx: f1(x), cy: f1(y), r: 6, fill: '#eceff1', stroke: '#b0bec5', 'stroke-width': 1.5 });
    fxL.append(c);
    const a = c.animate(
      [{ transform: 'translate(0px, 0px) scale(.6)', opacity: 0.9 }, { transform: `translate(${f1(-16 - rng() * 14)}px, ${f1(-8 - rng() * 12)}px) scale(2.1)`, opacity: 0 }],
      { duration: 720, easing: 'ease-out', fill: 'forwards' },
    );
    a.onfinish = () => c.remove();
  }
  function ring(layer, x, y, r, color = '#ffc93c') {
    const c = svgEl('circle', { class: 'cw-ring', cx: f1(x), cy: f1(y), r: f1(r), fill: 'none', stroke: color, 'stroke-width': 4 });
    layer.append(c);
    const a = c.animate(
      [{ transform: 'scale(.7)', opacity: 0 }, { transform: 'scale(1)', opacity: 1, offset: 0.3 }, { transform: 'scale(1.5)', opacity: 0 }],
      { duration: 900, iterations: reduced ? 1 : 2, easing: 'ease-out' },
    );
    a.onfinish = () => c.remove();
  }
  function drop(from, to) {
    const c = svgEl('circle', { cx: f1(from.x), cy: f1(from.y), r: f1(2.8 + rng() * 2.2), fill: '#4fc3f7', stroke: '#0277bd', 'stroke-width': 1 });
    fxL.append(c);
    const dx = to.x - from.x + (rng() - 0.5) * 16, dy = to.y - from.y + (rng() - 0.5) * 12;
    const a = c.animate([{ transform: 'translate(0px, 0px)' }, { transform: `translate(${f1(dx)}px, ${f1(dy)}px)` }], {
      duration: 190 + rng() * 90,
      easing: 'ease-in',
      fill: 'forwards',
    });
    a.onfinish = () => {
      c.remove();
      if (!reduced && rng() < 0.45) splash(from.x + dx, from.y + dy);
    };
  }
  function splash(x, y) {
    const c = svgEl('circle', { class: 'cw-ring', cx: f1(x), cy: f1(y), r: 3, fill: 'none', stroke: '#e1f5fe', 'stroke-width': 2 });
    fxL.append(c);
    c.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(3.2)', opacity: 0 }], { duration: 340, easing: 'ease-out', fill: 'forwards' }).onfinish = () => c.remove();
    if (rng() < 0.5) {
      // a drop runs down the paintwork
      const d = svgEl('circle', { cx: f1(x), cy: f1(y), r: 2.2, fill: '#b3e5fc' });
      fxL.append(d);
      d.animate([{ transform: 'translateY(0px)', opacity: 1 }, { transform: `translateY(${f1(16 + rng() * 22)}px)`, opacity: 0 }], { duration: 620, easing: 'ease-in', fill: 'forwards' }).onfinish = () => d.remove();
    }
  }

  // ---- the vehicle
  function fillShapes(body) {
    // getCTM() gives an SVGMatrix in Chrome; DOMMatrix has transformPoint and isIdentity
    const ctm = (el) => {
      const m = el.getCTM();
      return m ? DOMMatrix.fromMatrix(m) : null;
    };
    const base = ctm(body);
    const out = [];
    for (const el of body.querySelectorAll('path, rect, circle, ellipse, polygon')) {
      if (el.closest('defs, clipPath')) continue;
      if (el.getAttribute('fill') === 'none' || el.getAttribute('opacity') === '0') continue;
      const m = ctm(el);
      // body coordinates -> this shape's own coordinates (for shapes inside moved groups)
      const rel = m && base ? m.inverse().multiply(base) : null;
      out.push({ el, rel: rel && !rel.isIdentity ? rel : null });
    }
    return out;
  }

  function buildVehicle(spec) {
    const def = VEHICLES[spec.kind];
    const outer = svgEl('g'); // driving offset and brake rock (transform attribute)
    const wob = svgEl('g', { class: 'cw-wob' }); // squash and stretch (CSS animations)
    const g = svgEl('g', { class: 'cw-vehicle' }); // parking: translate + scale (attribute)
    const body = svgEl('g');
    const markup = inner(def.art, artOpts(spec));
    body.innerHTML = markup;
    const mudL = svgEl('g'), foamL = svgEl('g'), topL = svgEl('g');
    g.append(body, mudL, foamL, topL);
    wob.append(g);
    outer.append(wob);
    lane.append(outer);
    const bb = body.getBBox();
    const pl = placeVehicle(bb);
    g.setAttribute('transform', `translate(${f1(pl.tx)} ${f1(pl.ty)}) scale(${pl.s.toFixed(4)})`);
    const shapes = fillShapes(body);
    // the vehicle's silhouette as a clip path, for the grime wash and the "so shiny" glint
    const clipId = `${P}-v${++uid}`;
    const clip = svgEl('clipPath', { id: clipId });
    for (const { el, rel } of shapes) {
      const c = el.cloneNode(false);
      c.removeAttribute('class');
      if (rel) {
        const m = rel.inverse(); // the shape's own coordinates -> body coordinates
        c.setAttribute('transform', `matrix(${[m.a, m.b, m.c, m.d, m.e, m.f].map((n) => +n.toFixed(4)).join(' ')})`);
      }
      clip.append(c);
    }
    defs.append(clip);
    const grime = svgEl('rect', { class: 'cw-grime', x: f1(bb.x), y: f1(bb.y), width: f1(bb.width), height: f1(bb.height), fill: `url(#${P}-grime)`, 'clip-path': `url(#${clipId})` });
    mudL.append(grime);
    const v = {
      spec,
      def,
      outer,
      wob,
      g,
      body,
      mudL,
      foamL,
      topL,
      bb,
      shapes,
      clip,
      clipId,
      grime,
      s: pl.s,
      tx: pl.tx,
      ty: pl.ty,
      left: pl.tx + bb.x * pl.s, // scene x of its back and front when parked
      right: pl.tx + (bb.x + bb.width) * pl.s,
      blobs: [],
      foam: [],
      foamLeft: 0,
      cands: [],
      wheels: wheelsOf(markup), // vehicle units, the same as the art's
      inside: (x, y) => shapes.some(({ el, rel }) => el.isPointInFill(rel ? rel.transformPoint({ x, y }) : { x, y })),
      set(dx, dy = 0, rot = 0) {
        outer.setAttribute('transform', `translate(${f1(dx)} ${f1(dy)}) rotate(${rot.toFixed(2)} ${SLOT.cx} ${GROUND})`);
      },
      jiggle() {
        if (!reduced) wob.animate(JIGGLE, { duration: 420, easing: 'ease-out' });
      },
      // parked vehicle <-> scene coordinates
      toScene: (x, y) => [pl.tx + x * pl.s, pl.ty + y * pl.s],
      fromScene: (x, y) => ({ x: (x - pl.tx) / pl.s, y: (y - pl.ty) / pl.s }),
    };
    // points on the paintwork (a jittered grid tested with isPointInFill), for mud and sparkles
    const step = 9;
    for (let y = bb.y + step / 2; y < bb.y + bb.height; y += step) {
      for (let x = bb.x + step / 2; x < bb.x + bb.width; x += step) {
        const px = x + (rng() - 0.5) * step * 0.6, py = y + (rng() - 0.5) * step * 0.6;
        if (v.inside(px, py)) v.cands.push({ x: px, y: py });
      }
    }
    if (v.cands.length < 12) {
      // Never stall the wash: if the paintwork can't be sampled, use the middle of the vehicle.
      v.inside = (x, y) => x > bb.x && x < bb.x + bb.width && y > bb.y && y < bb.y + bb.height;
      v.cands = [];
      for (let y = bb.y + bb.height * 0.2; y < bb.y + bb.height * 0.85; y += step) {
        for (let x = bb.x + bb.width * 0.12; x < bb.x + bb.width * 0.88; x += step) v.cands.push({ x, y });
      }
    }
    return v;
  }

  function mudSplat(x, y, r) {
    const g = svgEl('g', { class: 'cw-blob cw-mud' });
    g.append(
      svgEl('path', { d: blobPath(x, y, r, rng), fill: '#7b5134', stroke: '#4e342e', 'stroke-width': 2.4, 'stroke-linejoin': 'round' }),
      svgEl('path', { d: blobPath(x - r * 0.15, y - r * 0.2, r * 0.52, rng, 8), fill: '#94663f' }),
      svgEl('circle', { cx: f1(x - r * 0.34), cy: f1(y - r * 0.38), r: f1(r * 0.16), fill: '#c49a74' }),
      svgEl('circle', { cx: f1(x + r * 1.08), cy: f1(y - r * 0.5), r: f1(r * 0.22), fill: '#7b5134', stroke: '#4e342e', 'stroke-width': 1.6 }),
      svgEl('circle', { cx: f1(x - r * 0.95), cy: f1(y + r * 0.72), r: f1(r * 0.16), fill: '#7b5134', stroke: '#4e342e', 'stroke-width': 1.4 }),
    );
    return g;
  }

  function addMud(v) {
    const n = 8 + Math.floor(rng() * 3);
    const minDist = v.bb.width * 0.2;
    // the wheels always get muddy (that's where the mud goes), for "Wash the wheels!"
    const onWheels = wheelSpots(v.wheels).filter((w) => v.inside(w.x, w.y));
    // the rest: spots well inside the paintwork so each splat sits on the vehicle, kept
    // apart from the wheel splats
    const apart = (c) => onWheels.every((w) => (c.x - w.x) ** 2 + (c.y - w.y) ** 2 >= (minDist * 0.9) ** 2);
    const deep = v.cands.filter((c) => apart(c) && RING4.every(([dx, dy]) => v.inside(c.x + dx * 10, c.y + dy * 10)));
    const pool = deep.length >= n - onWheels.length ? deep : v.cands.filter(apart);
    const spots = [...onWheels.map((w) => ({ ...w, wheel: true })), ...pickSpots(pool, n - onWheels.length, minDist, rng)].sort((a, b) => a.x - b.x);
    v.blobs = spots.map((s) => {
      const r = Math.min(12 + rng() * 5, s.rMax || Infinity);
      const el = mudSplat(s.x, s.y, r);
      if (s.wheel) el.classList.add('cw-wheel');
      v.mudL.append(el);
      return { x: s.x, y: s.y, r, el, wheel: !!s.wheel, hits: 0, rub: 0, last: -1e9, gone: false };
    });
  }

  function addFoam(v, x, y, spread, n) {
    for (let i = 0; i < n && v.foam.length < MAX_FOAM; i++) {
      const r = 4.5 + rng() * 6.5;
      const fx = x + (rng() * 2 - 1) * spread, fy = y + (rng() * 2 - 1) * spread * 0.7;
      const g = svgEl('g', { class: 'cw-suds cw-foam' });
      g.append(
        svgEl('circle', { cx: f1(fx), cy: f1(fy), r: f1(r), fill: '#f2fbff', stroke: '#8fcfee', 'stroke-width': 1.6 }),
        svgEl('circle', { cx: f1(fx - r * 0.36), cy: f1(fy - r * 0.38), r: f1(r * 0.26), fill: '#fff', stroke: '#cdeefc', 'stroke-width': 0.8 }),
      );
      v.foamL.append(g);
      v.foam.push({ x: fx, y: fy, el: g, alive: true });
      v.foamLeft++;
      if (!reduced) g.animate(POP, { duration: 300, easing: 'ease-out' });
    }
  }

  function flingDirt(v, b) {
    if (reduced) return;
    for (let i = 0; i < 3; i++) {
      const c = svgEl('circle', { cx: f1(b.x), cy: f1(b.y), r: f1(1.8 + rng() * 2.6), fill: i ? '#6d4c41' : '#8d6e63' });
      v.topL.append(c);
      const dx = (rng() * 2 - 1) * 28, up = 8 + rng() * 14, fall = 50 + rng() * 34;
      c.animate(
        [
          { transform: 'translate(0px, 0px)', opacity: 1, easing: 'ease-out' },
          { transform: `translate(${f1(dx * 0.5)}px, ${f1(-up)}px)`, opacity: 1, offset: 0.3, easing: 'ease-in' },
          { transform: `translate(${f1(dx)}px, ${f1(fall)}px)`, opacity: 0 },
        ],
        { duration: 640 + rng() * 220, fill: 'forwards' },
      ).onfinish = () => c.remove();
    }
  }

  let lastScrubSfx = 0;
  function scrubSound(now) {
    if (now - lastScrubSfx > 90) {
      lastScrubSfx = now;
      sfx.scrub();
    }
  }

  // One scrub on a blob (k hits: a rub step is 1, a tap HITS_PER_TAP): it shrinks, foam
  // bubbles up, dirt flies. Returns true once it's gone.
  function scrubHit(v, b, now, k = 1) {
    const was = blobScale(b.hits);
    b.hits = Math.min(HITS_PER_BLOB, b.hits + k);
    b.last = now;
    b.rub = 0;
    addFoam(v, b.x, b.y, b.r * 0.9, rng() < 0.4 ? 4 : 3);
    flingDirt(v, b);
    scrubSound(now);
    if (b.hits >= HITS_PER_BLOB) {
      b.gone = true;
      b.el.classList.remove('cw-mud');
      b.el.animate(
        [{ transform: `scale(${was})`, opacity: 1 }, { transform: 'scale(1.2)', opacity: 0.7, offset: 0.35 }, { transform: 'scale(0)', opacity: 0 }],
        { duration: 320, easing: 'ease-in', fill: 'forwards' },
      ).onfinish = () => b.el.remove();
      addFoam(v, b.x, b.y, b.r * 1.1, 4);
      sfx.squeak();
      ctx.vibrate(30);
      return true;
    }
    const s = blobScale(b.hits);
    b.el.style.transform = `scale(${s.toFixed(3)})`;
    if (!reduced) {
      b.el.animate([{ transform: `scale(${was.toFixed(3)})` }, { transform: `scale(${(s * 0.84).toFixed(3)})`, offset: 0.55 }, { transform: `scale(${s.toFixed(3)})` }], {
        duration: 220,
        easing: 'ease-out',
      });
    }
    return false;
  }

  // Rinse: foam near (x, y) slides down and fades away. Returns how many bubbles went.
  function washAt(v, x, y, R) {
    let n = 0;
    for (const f of v.foam) {
      if (!f.alive || (f.x - x) ** 2 + (f.y - y) ** 2 > R * R) continue;
      f.alive = false;
      n++;
      f.el.classList.remove('cw-foam');
      f.el.animate([{ transform: 'translateY(0px)', opacity: 1 }, { transform: `translateY(${f1(16 + rng() * 26)}px)`, opacity: 0 }], {
        duration: 480 + rng() * 360,
        easing: 'ease-in',
        fill: 'forwards',
      }).onfinish = () => f.el.remove();
    }
    v.foamLeft -= n;
    return n;
  }

  function addSparkle(v, s, i) {
    const g = svgEl('g', { class: 'cw-sparkle', transform: `translate(${f1(s.x)} ${f1(s.y)})` });
    const pop = svgEl('g', { class: 'cw-pop' });
    const halo = svgEl('circle', { class: 'cw-halo', r: 23, fill: '#fff59d', opacity: 0.55 });
    const tw = svgEl('g', { class: 'cw-twinkle' });
    const art = svgEl('g', { transform: 'scale(.46) translate(-50 -50)' });
    art.innerHTML = inner('sparkle');
    tw.append(art);
    pop.append(halo, tw);
    g.append(pop);
    tw.style.animationDelay = `${(-i * 0.37).toFixed(2)}s`;
    halo.style.animationDelay = `${(-i * 0.37).toFixed(2)}s`;
    v.topL.append(g);
    if (!reduced) pop.animate(POP, { duration: 420, delay: 150 + i * 140, easing: 'ease-out', fill: 'backwards' });
    return { x: s.x, y: s.y, el: g, pop, gone: false };
  }

  function burstSparkle(v, s, n) {
    s.gone = true;
    s.el.classList.remove('cw-sparkle');
    s.pop.animate([{ transform: 'scale(1) rotate(0deg)', opacity: 1 }, { transform: 'scale(1.8) rotate(45deg)', opacity: 0 }], {
      duration: 440,
      easing: 'ease-out',
      fill: 'forwards',
    }).onfinish = () => s.el.remove();
    if (!reduced) {
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2 + rng() * 0.5;
        const st = svgEl('path', { d: 'M0 -6 Q1.2 -1.2 6 0 Q1.2 1.2 0 6 Q-1.2 1.2 -6 0 Q-1.2 -1.2 0 -6 Z', fill: i % 2 ? '#fff59d' : '#ffffff', stroke: '#f9a825', 'stroke-width': 1.2 });
        const wrap = svgEl('g', { transform: `translate(${f1(s.x)} ${f1(s.y)})` });
        wrap.append(st);
        v.topL.append(wrap);
        const d = 30 + rng() * 18;
        st.animate([{ transform: 'translate(0px, 0px) scale(1)', opacity: 1 }, { transform: `translate(${f1(Math.cos(a) * d)}px, ${f1(Math.sin(a) * d)}px) scale(.4)`, opacity: 0 }], {
          duration: 560,
          easing: 'ease-out',
          fill: 'forwards',
        }).onfinish = () => wrap.remove();
      }
    }
    const num = svgEl('text', {
      class: 'cw-num',
      x: f1(s.x),
      y: f1(s.y),
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
      'font-size': 40,
      'font-weight': 900,
      'font-family': 'system-ui, sans-serif',
      fill: '#ffc93c',
      stroke: O,
      'stroke-width': 7,
      'stroke-linejoin': 'round',
      'paint-order': 'stroke',
    });
    num.textContent = String(n);
    v.topL.append(num);
    num.animate(
      [{ transform: 'translateY(0px) scale(.4)', opacity: 0 }, { transform: 'translateY(-14px) scale(1.15)', opacity: 1, offset: 0.25 }, { transform: 'translateY(-46px) scale(1)', opacity: 0 }],
      { duration: 1200, easing: 'ease-out', fill: 'forwards' },
    ).onfinish = () => num.remove();
  }

  // "So shiny!": a white glint sweeps across the paintwork (clipped to the vehicle's shape).
  function sweep(v) {
    if (reduced) return;
    const band = svgEl('g', { 'clip-path': `url(#${v.clipId})` });
    const mover = svgEl('g');
    const { x, y, width: w, height: hh } = v.bb;
    mover.append(
      svgEl('path', { d: `M${f1(x - 74)} ${f1(y + hh + 12)} L${f1(x - 34)} ${f1(y - 12)} L${f1(x - 8)} ${f1(y - 12)} L${f1(x - 48)} ${f1(y + hh + 12)} Z`, fill: '#fff', opacity: 0.75 }),
      svgEl('path', { d: `M${f1(x - 40)} ${f1(y + hh + 12)} L${f1(x)} ${f1(y - 12)} L${f1(x + 9)} ${f1(y - 12)} L${f1(x - 31)} ${f1(y + hh + 12)} Z`, fill: '#fff', opacity: 0.5 }),
    );
    band.append(mover);
    v.topL.append(band);
    mover.animate([{ transform: 'translateX(0px)' }, { transform: `translateX(${f1(w + 140)}px)` }], { duration: 800, easing: 'ease-in-out', fill: 'forwards' }).onfinish = () =>
      band.remove();
  }

  // ---- the wash, step by step

  async function choose(last) {
    setPhase('choose', 0);
    handler = null;
    markNext(null);
    tool.hide();
    const specs = chooseThree(rng, last);
    const panel = h('div', { class: 'cw-choose' });
    const grid = h('div', { class: 'cw-picks' });
    panel.append(grid);
    const tiles = specs.map((s) => {
      const b = h('button', { class: 'tile cw-pick', type: 'button', 'aria-label': s.word, dataset: { kind: s.kind } });
      b.innerHTML = artSvg(VEHICLES[s.kind].art, artOpts(s), 'cw-pick-art');
      grid.append(b);
      return b;
    });
    game.append(panel);
    chooser = { grid, n: tiles.length };
    layoutChoose();
    if (!reduced) {
      panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260 });
      tiles.forEach((t, i) =>
        t.animate([{ transform: 'scale(.5)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 440, delay: 120 + i * 120, easing: BACK, fill: 'backwards' }),
      );
    }
    line('Which one shall we wash?');
    const timers = [];
    const { i, auto } = await until((done) => {
      let taken = false;
      const take = (j, a) => {
        if (taken) return;
        taken = true;
        done({ i: j, auto: a });
      };
      onPick = (card) => {
        const j = tiles.indexOf(card);
        if (j < 0 || taken) return;
        sfx.tap();
        card.classList.add('pressed');
        take(j, false);
      };
      timers.push(scope.timeout(() => !reduced && tiles.forEach((t, j) => t.animate(NUDGE, { duration: 760, delay: j * 170, easing: 'ease-in-out' })), CHOOSE_NUDGE_MS));
      timers.push(scope.timeout(() => take(Math.floor(rng() * tiles.length), true), CHOOSE_IDLE_MS));
    });
    timers.forEach((t) => scope.clear(t));
    onPick = null;
    const spec = specs[i];
    scope.timeout(() => tiles[i].classList.remove('pressed'), 140);
    tiles.forEach((t, j) => {
      if (j === i) t.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.08)' }, { transform: 'scale(1)' }], { duration: 560, easing: 'ease-out' });
      else t.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.85)' }], { duration: 280, fill: 'forwards' });
    });
    await ctx.say(auto ? `Let's wash the ${spec.word}!` : `The ${spec.word}!`);
    panel.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: 'forwards' });
    await scope.wait(260);
    panel.remove();
    chooser = null;
    return spec;
  }

  async function arrive(spec) {
    setPhase('arrive', 0);
    const v = buildVehicle(spec);
    current = v;
    addMud(v);
    const from = vb.x - 30 - v.right; // starts just off the left edge of the screen
    v.set(from);
    spin(true);
    const stop = ctx.engineLoop();
    scope.onEnd(stop);
    let lastPuff = 0;
    await scope.tween(
      2000,
      (t) => {
        const dx = lerp(from, 0, t);
        v.set(dx, -Math.abs(Math.sin(t * 24)) * 1.5 * (1 - t));
        const now = performance.now();
        if (t < 0.8 && now - lastPuff > 130) {
          lastPuff = now;
          puff(v.left + dx, GROUND - 16);
        }
      },
      ease.out,
    );
    stop();
    spin(false);
    // brakes on: the nose dips and settles
    await scope.tween(520, (t) => v.set(0, 0, Math.sin(t * Math.PI * 2) * 1.8 * (1 - t)), ease.linear);
    v.set(0);
    return v;
  }

  async function scrub(v) {
    setPhase('scrub', 1);
    const total = v.blobs.length;
    if (!total) {
      // nothing to scrub (should never happen): straight on to the fun with the hose
      addFoam(v, v.bb.x + v.bb.width / 2, v.bb.y + v.bb.height / 2, v.bb.width * 0.35, 14);
      return;
    }
    const live = () => v.blobs.filter((b) => !b.gone);
    const sync = () => {
      const left = live();
      game.dataset.left = String(left.length);
      v.grime.style.opacity = (left.length / total).toFixed(2); // the paint gets cleaner as mud comes off
      const tv = v.fromScene(tool.x, tool.y);
      const b = left[nearestIndex(left, tv.x, tv.y)];
      markNext(b ? b.el : null);
      return left.length;
    };
    // the sponge waits by a blob in the middle, with a bounce: the obvious first move
    const first = v.blobs[Math.floor(total / 2)];
    tool.set('sponge');
    tool.at(...v.toScene(first.x, first.y));
    tool.bounce();
    sync();
    line("Oh no! It's all muddy! Let's scrub it!");
    armIdle();
    let half = false, lastWiggle = 0;
    const muddyWheels = () => v.blobs.filter((b) => b.wheel && !b.gone).length;
    let wheelsLeft = muddyWheels();
    await until((done) => {
      // after every hit: the QA marks, then a little chatter as the mud comes off
      const after = () => {
        const left = sync();
        const w = muddyWheels();
        if (w < wheelsLeft) {
          // a wheel came clean: a free word while washing
          cheer(w ? 'Wash the wheels!' : 'Clean wheels!');
          wheelsLeft = w;
        }
        if (!half && total - left >= Math.ceil(total / 2)) {
          half = true;
          if (left) cheer('Scrub, scrub, scrub!');
        }
        if (left === 0) done();
      };
      handler = {
        down(p) {
          tool.follow(p);
          tool.wiggle();
          const q = svgPoint(v.g, p.cx, p.cy);
          p.vx = q.x;
          p.vy = q.y;
          const now = performance.now();
          const R = reach(v, HIT_R);
          const near = v.blobs.filter((b) => !b.gone && (b.x - q.x) ** 2 + (b.y - q.y) ** 2 <= R * R);
          if (near.length) {
            // a tap on a blob is a firm scrub, HITS_PER_TAP hits (once per 250 ms per blob)
            for (const b of near) if (now - b.last >= TAP_GAP) scrubHit(v, b, now, HITS_PER_TAP);
            scrubSound(now);
          } else if (v.inside(q.x, q.y)) {
            addFoam(v, q.x, q.y, 7, 2); // scrubbing a clean bit still makes bubbles
            scrubSound(now);
          } else sfx.tap();
          after();
        },
        move(p, prev) {
          tool.follow(p);
          const q = svgPoint(v.g, p.cx, p.cy);
          const from = prev.vx != null ? { x: prev.vx, y: prev.vy } : q;
          p.vx = q.x;
          p.vy = q.y;
          p.suds = prev.suds || 0;
          const d = Math.hypot(q.x - from.x, q.y - from.y);
          if (d < 0.5) return;
          const now = performance.now();
          const R = reach(v, HIT_R);
          let rubbing = false;
          for (const b of v.blobs) {
            if (b.gone || (b.x - q.x) ** 2 + (b.y - q.y) ** 2 > R * R) continue;
            rubbing = true;
            b.rub += d;
            if (b.rub >= RUB_STEP && now - b.last >= RUB_GAP) scrubHit(v, b, now);
          }
          if (!rubbing && v.inside(q.x, q.y)) {
            p.suds += d;
            if (p.suds > 16) {
              p.suds = 0;
              addFoam(v, q.x, q.y, 5, 1);
              scrubSound(now);
            }
          }
          if (rubbing && now - lastWiggle > 200) {
            lastWiggle = now;
            tool.wiggle();
          }
          after();
        },
        idle(n, plan) {
          const left = live();
          if (!left.length) return;
          const tv = v.fromScene(tool.x, tool.y);
          const b = left[nearestIndex(left, tv.x, tv.y)];
          markNext(b.el);
          hint("Let's scrub it!", plan.talk);
          scope.run(async () => {
            const [sx, sy] = v.toScene(b.x, b.y);
            if (!(await tool.glide(sx, sy))) return;
            tool.bounce();
            ring(v.topL, b.x, b.y, b.r + 8);
            if (!plan.demo) return;
            // the 2nd and 3rd hints: the sponge shows how, one scrub by itself
            await scope.wait(700);
            if (!b.gone && !ptrs.size && handler) {
              tool.wiggle();
              scrubHit(v, b, performance.now());
              after();
            }
          });
        },
      };
    });
    handler = null;
    markNext(null);
    sfx.ding();
    ctx.vibrate(35);
  }

  async function rinse(v) {
    setPhase('rinse', 2);
    const total = Math.max(1, v.foamLeft);
    const doneAt = Math.max(2, Math.round(total * 0.08)); // the last few bubbles rinse themselves
    const sync = () => {
      game.dataset.left = String(Math.max(0, v.foamLeft));
      const alive = v.foam.filter((f) => f.alive);
      const tv = v.fromScene(tool.x, tool.y);
      const f = alive[nearestIndex(alive, tv.x, tv.y)];
      markNext(f ? f.el : null);
    };
    tool.set('hose');
    tool.at(...v.toScene(v.bb.x + v.bb.width * 0.62, v.bb.y + v.bb.height * 0.4));
    tool.bounce();
    sync();
    line('Lots of bubbles! Now rinse!'); // after any scrubbing chatter still being said
    armIdle();
    let stopSound = null;
    const soundOff = () => {
      if (stopSound) stopSound();
      stopSound = null;
    };
    scope.onEnd(soundOff);
    const spray = { pid: null, target: null, until: 0, started: 0, lastDrop: 0 };
    // the water jet from the nozzle to the finger (drawn while spraying)
    const jet = svgEl('g', { class: 'cw-jet', opacity: 0 });
    const jetOut = svgEl('path', { fill: 'none', stroke: '#29b6f6', 'stroke-width': 7, 'stroke-linecap': 'round', opacity: 0.85 });
    const jetIn = svgEl('path', { class: 'cw-flow', fill: 'none', stroke: '#e1f5fe', 'stroke-width': 2.6, 'stroke-linecap': 'round', 'stroke-dasharray': '9 9' });
    jet.append(jetOut, jetIn);
    fxL.append(jet);
    await until((done) => {
      let finished = false;
      // spray at p for at least `ms` (a single tap gives a short, satisfying burst)
      const begin = (p, ms) => {
        const now = performance.now();
        if (!spray.target || now > spray.until) spray.started = now;
        spray.target = p;
        spray.until = Math.max(spray.until, now + ms);
        if (!stopSound) stopSound = ctx.sprayLoop();
      };
      handler = {
        down(p) {
          spray.pid = p.id;
          tool.follow(p);
          begin(p, 480);
        },
        move(p) {
          if (p.id !== spray.pid) return;
          tool.follow(p);
          spray.target = p;
        },
        up(p) {
          if (p.id === spray.pid) spray.pid = null;
        },
        idle(n, plan) {
          const alive = v.foam.filter((f) => f.alive);
          if (!alive.length) return;
          const tv = v.fromScene(tool.x, tool.y);
          const f = alive[nearestIndex(alive, tv.x, tv.y)];
          markNext(f.el);
          hint('Now rinse!', plan.talk);
          scope.run(async () => {
            const [sx, sy] = v.toScene(f.x, f.y);
            if (!(await tool.glide(sx, sy))) return;
            tool.bounce();
            ring(v.topL, f.x, f.y, 22, '#29b6f6');
            if (!plan.demo) return; // the 2nd and 3rd hints: the hose shows how
            await scope.wait(700);
            if (f.alive && !ptrs.size && handler) {
              const c = centerOf(f.el);
              begin({ id: -1, cx: c.x, cy: c.y }, 700);
            }
          });
        },
      };
      scope.frames(() => {
        if (finished) return false;
        const now = performance.now();
        if (spray.pid != null && ptrs.has(spray.pid)) spray.until = Math.max(spray.until, now + 60);
        if (spray.target && now <= spray.until) {
          const to = svgPoint(svg, spray.target.cx, spray.target.cy);
          const from = tool.tip();
          const d = `M${f1(from.x)} ${f1(from.y)} Q${f1((from.x + to.x) / 2)} ${f1((from.y + to.y) / 2 - 8)} ${f1(to.x)} ${f1(to.y)}`;
          jetOut.setAttribute('d', d);
          jetIn.setAttribute('d', d);
          jet.setAttribute('opacity', '1');
          if (now - spray.lastDrop > 30) {
            spray.lastDrop = now;
            drop(from, to);
            drop(from, to);
          }
          // the water needs a moment to arrive before the foam goes
          if (now - spray.started > 110) {
            const q = svgPoint(v.g, spray.target.cx, spray.target.cy);
            if (washAt(v, q.x, q.y, RINSE_R)) sync();
          }
        } else if (spray.target) {
          spray.target = null;
          jet.setAttribute('opacity', '0');
          soundOff();
        }
        if (v.foamLeft <= doneAt) {
          finished = true;
          washAt(v, 0, 0, 1e6);
          sync();
          soundOff();
          jet.remove();
          done();
          return false;
        }
        return true;
      });
    });
    handler = null;
    markNext(null);
    sfx.ding();
    ctx.vibrate(35);
  }

  async function shine(v) {
    setPhase('shine', 3);
    tool.hide();
    const spots = pickSpots(v.cands, SPARKLES, v.bb.width * 0.27, rng).sort((a, b) => a.x - b.x);
    const sparks = spots.map((s, i) => addSparkle(v, s, i));
    const live = () => sparks.filter((s) => !s.gone);
    const sync = () => {
      const left = live();
      game.dataset.left = String(left.length);
      markNext(left[0] ? left[0].el : null);
    };
    sync();
    sfx.sparkle();
    let n = 0; // sparkles burst so far
    const point = () => {
      const s = live()[0];
      if (!s) return;
      tool.set('hand');
      tool.at(...v.toScene(s.x, s.y));
      tool.bounce();
      ring(v.topL, s.x, s.y, 26);
    };
    line('All clean! Tap the sparkles!').then(() => scope.alive && n === 0 && handler && point());
    armIdle();
    await until((done) => {
      handler = {
        down(p) {
          const q = svgPoint(v.g, p.cx, p.cy);
          const left = live();
          const i = nearestIndex(left, q.x, q.y, reach(v, SPARK_R));
          if (i < 0) {
            sfx.tap();
            const j = nearestIndex(left, q.x, q.y);
            if (j >= 0) ring(v.topL, left[j].x, left[j].y, 26);
            return;
          }
          n++;
          tool.hide();
          // the burst, its number and the sound are instant; the spoken count joins the
          // queue, so quick taps hear "One! Two! Three!" in full, in order (fix2)
          burstSparkle(v, left[i], n);
          sfx.sparkle();
          ctx.vibrate(30);
          count(n);
          sync();
          if (n >= sparks.length) done();
        },
        idle(_, plan) {
          point();
          hint('Tap the sparkles!', plan.talk);
        },
      };
    });
    handler = null;
    markNext(null);
    await chat.drained(); // every count, "Five!" included, before the praise
  }

  async function leave(v) {
    setPhase('leave', 3);
    tool.hide();
    game.dataset.left = '0';
    await praise(async () => {
      sweep(v);
      sfx.sparkle();
      await ctx.say('So shiny!');
      sfx[v.def.sfx]();
      v.jiggle();
      await ctx.say(v.def.thanks);
    });
    // two happy hops, then off it goes to the right
    await scope.tween(760, (t) => v.set(0, -Math.abs(Math.sin(t * Math.PI * 2)) * 9), ease.linear);
    const stop = ctx.engineLoop();
    scope.onEnd(stop);
    spin(true);
    const end = vb.x + vb.w + 30 - v.left;
    let lastPuff = 0;
    await scope.tween(
      1800,
      (t) => {
        const dx = end * t;
        v.set(dx, -Math.abs(Math.sin(t * 26)) * 1.4);
        const now = performance.now();
        if (t < 0.85 && now - lastPuff > 120) {
          lastPuff = now;
          puff(v.left + dx, GROUND - 16);
        }
      },
      ease.in,
    );
    stop();
    spin(false);
    v.outer.remove();
    v.clip.remove();
    current = null;
    await ctx.addStar();
  }

  scope.run(async () => {
    await scope.wait(250);
    let last = null;
    for (;;) {
      const spec = await choose(last);
      last = spec;
      const v = await arrive(spec);
      await scrub(v);
      await rinse(v);
      await shine(v);
      await leave(v);
    }
  });
}
