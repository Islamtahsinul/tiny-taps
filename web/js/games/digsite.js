// Dig Site (CONTRACT 8.2). Tap anywhere and the digger scoops dirt from the pile into the dump
// truck while we count the scoops out loud. A full truck says bye bye and drives off; a new one
// reverses in, beeping. The arm is posed every frame by two-link inverse kinematics.
//
// Coordinates: one SVG scene, logical box x 0..400, y 70..290, ground at y 250, always inside
// the safe part of the screen. The digger art sits at scale 1, so its boom pivot is the digger
// translate + (128, 100).
//
// Taps: the digger's work is a small state machine (makeCrew, below) kept apart from the
// drawing, so tests run the real loop on a fake clock. Every accepted tap counts: it starts
// the digger, or queues exactly one more scoop, whatever the arm is doing (a tap during the
// swing back to rest turns the arm straight round). Only the full-truck goodbye ignores taps
// (they still click and bounce), and a tap while the new truck reverses in digs once it parks.
//
// QA hooks: .ds-game[data-step] (intro | idle | reach | dig | lift | swing | dump | return |
// full | leave | arrive), [data-count] (scoops in this truck), [data-queued] ('1' while a tap
// waits for its scoop), [data-trucks] and [data-hints] (idle hints since the last touch; only
// the first VOICED_HINTS talk).

import { h, svgEl, lerp, ease, fitViewBox } from '../util.js';
import { inner } from '../art.js';

// ---------------------------------------------------------------- layout (exported for tests)

export const BOX = { x: 0, y: 70, w: 400, h: 220 };
export const GROUND = 250;
export const DIGGER = { x: -4, y: 82 }; // digger art translate (scale 1: tracks on the ground)
export const P0 = { x: DIGGER.x + 128, y: DIGGER.y + 100 }; // boom pivot in the scene
export const BOOM = [75, -65]; // boom pivot -> stick pin, in the boom's own frame
export const STICK = [35, 77]; // stick pin -> bucket pin
export const L1 = Math.hypot(BOOM[0], BOOM[1]); // ~99.2
export const L2 = Math.hypot(STICK[0], STICK[1]); // ~84.6
const B1 = Math.atan2(BOOM[1], BOOM[0]);
const B2 = Math.atan2(STICK[1], STICK[0]);
const DEG = 180 / Math.PI;

const TRUCK_S = 0.82;
export const TRUCK = { x: 212, y: GROUND - 146.5 * TRUCK_S, s: TRUCK_S }; // parked dump truck
export const BED_CX = TRUCK.x + 86 * TRUCK_S; // middle of the tipper bed, scene x
export const BED_TOP = TRUCK.y + 52 * TRUCK_S; // where the load sits, scene y
export const PILE = { x: 185, h: 46 }; // dirt pile: base centre x and full height

// Step lengths (ms). Out to the pile, into the truck and tipped is 2.8 s and the swing back to
// rest 0.6 s: "about 3 s" a scoop (CONTRACT 8.2). `pour` happens inside `tip`.
const MS = { reach: 620, dig: 300, curl: 380, lift: 460, swing: 560, tip: 340, pour: 140, drop: 140, back: 620 };
export const SCOOP_MS = MS.reach + MS.dig + MS.curl + MS.lift + MS.swing + MS.tip + MS.drop;
export const BACK_MS = MS.back;

// Key poses: bucket pin position (scene units) and the bucket's absolute angle in degrees
// (0 = teeth pointing down and back towards the cab, 90 = curled up holding dirt, negative =
// tipped out). Tuned by eye with screenshots; all are in reach with the elbow up.
export const POSES = {
  rest: { x: 206, y: 150, a: 70 },
  above: { x: 190, y: 180, a: 12 },
  dig: { x: 186, y: 212, a: 0 }, // y follows the pile as it shrinks
  scoop: { x: 176, y: 206, a: 86 },
  lift: { x: 198, y: 140, a: 88 },
  over: { x: BED_CX - 8, y: 116, a: 88 },
  dump: { x: BED_CX - 2, y: 118, a: -42 },
  wave: { x: 220, y: 112, a: 40 },
};

// ---------------------------------------------------------------- arm maths (pure)

/**
 * Two-link inverse kinematics, elbow up (screen y points down). (dx, dy) is the target
 * relative to the boom pivot; it is clamped into reach. Returns the world angles in radians
 * of the boom (th1) and stick (th2), the elbow position and the reach actually used.
 */
export function solveArm(dx, dy, l1 = L1, l2 = L2) {
  const want = Math.hypot(dx, dy);
  const d = Math.min(l1 + l2 - 1e-6, Math.max(Math.abs(l1 - l2) + 1e-6, want));
  const phi = Math.atan2(dy, dx);
  const cosA = (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d);
  const alpha = Math.acos(Math.max(-1, Math.min(1, cosA)));
  const th1 = phi - alpha; // elbow up: the boom points above the line to the target
  const ex = l1 * Math.cos(th1), ey = l1 * Math.sin(th1);
  const th2 = Math.atan2(d * Math.sin(phi) - ey, d * Math.cos(phi) - ex);
  return { th1, th2, elbow: { x: ex, y: ey }, reach: d, clamped: Math.abs(d - want) > 1e-6 };
}

/**
 * Joint rotations in degrees for the art's .dg-boom / .dg-stick / .dg-bucket groups that put
 * the bucket pin at (dx, dy) from the pivot with the bucket at `bucketDeg` absolute.
 * Boom world angle = a1 + atan2(-65, 75); stick world angle = a1 + a2 + atan2(77, 35).
 */
export function armAngles(dx, dy, bucketDeg) {
  const { th1, th2 } = solveArm(dx, dy);
  const a1 = (th1 - B1) * DEG;
  const a2 = (th2 - th1 - (B2 - B1)) * DEG;
  return { a1, a2, a3: bucketDeg - (a1 + a2) };
}

// Forward kinematics (degrees in), for tests and for checking poses: elbow and bucket pin.
export function forwardArm(a1, a2) {
  const t1 = a1 / DEG + B1, t2 = (a1 + a2) / DEG + B2;
  const elbow = { x: L1 * Math.cos(t1), y: L1 * Math.sin(t1) };
  return { elbow, tip: { x: elbow.x + L2 * Math.cos(t2), y: elbow.y + L2 * Math.sin(t2) } };
}

// A point given in the bucket's own drawing coordinates, in the scene, for a pose.
export function bucketPoint(pose, lx, ly) {
  const a = pose.a / DEG, c = Math.cos(a), s = Math.sin(a);
  return { x: pose.x + lx * c - ly * s, y: pose.y + lx * s + ly * c };
}

export const lerpPose = (p, q, t) => ({ x: lerp(p.x, q.x, t), y: lerp(p.y, q.y, t), a: lerp(p.a, q.a, t) });

// The dig pose for a pile at `scale` (1 = full): the bucket goes in just below its top, but
// never digs so deep that it disappears into the ground.
export function digPose(scale) {
  const top = GROUND - PILE.h * scale;
  return { x: POSES.dig.x, y: Math.min(216, top + 8), a: POSES.dig.a };
}

// How big the pile is after `count` of `of` scoops (it never quite runs out).
export const pileScale = (count, of) => 1 - 0.55 * Math.min(1, count / Math.max(1, of));

// The truck's dirt mound, the same shape art.js draws for dumptruck({ load }).
export function moundPath(load) {
  const hh = 30 * Math.max(0, Math.min(1, load));
  if (hh <= 0) return '';
  const f = (n) => (Math.round(n * 10) / 10).toString();
  return `M24 52 Q48 ${f(52 - hh * 1.25)} 88 ${f(52 - hh)} Q126 ${f(52 - hh * 1.25)} 154 52 Z`;
}

// Count pips on the truck's side panel (truck art coordinates): one per scoop it holds.
export function pipLayout(n) {
  const rows = n > 6 ? 2 : 1;
  const perRow = Math.ceil(n / rows);
  const gap = 120 / perRow;
  const r = Math.min(9, gap * 0.36, rows > 1 ? 7 : 9);
  const out = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / perRow), col = i % perRow;
    const inRow = row < rows - 1 ? perRow : n - perRow * (rows - 1);
    const x0 = 86 - ((inRow - 1) * gap) / 2;
    out.push({ x: x0 + col * gap, y: rows > 1 ? 67 + row * 18 : 76, r });
  }
  return out;
}

export const truckSize = (v) => ([3, 5, 10].includes(+v) ? +v : 5);

const NUMBERS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
export const countWord = (n) => `${NUMBERS[n - 1] || n}!`;

// ---------------------------------------------------------------- the scoop loop (no DOM)
//
// A crew is a plain object: busy (a run of scoops is going), phase ('idle' | 'scoop' |
// 'return' | 'goodbye' | 'arrive'), count (scoops in this truck), countTo, inFlight (a scoop
// is under way and hasn't landed), queued (a tap is waiting for its scoop), onQueue (set by the
// swing back so a tap can cut it short) and tap().

/**
 * What one accepted tap does: 'start' (the digger was resting), 'queue' (one more scoop after
 * this part of the cycle; at most one waits) or 'none' (only the tap's click and bounce: the
 * full truck is saying goodbye, a tap is already waiting, or the scoop under way fills it).
 */
export function tapAction(c) {
  if (!c.busy) return 'start';
  if (c.queued || c.phase === 'goodbye') return 'none';
  return c.count + (c.inFlight ? 1 : 0) < c.countTo ? 'queue' : 'none';
}

/**
 * The digger's crew: taps in, scoops out. `fx` holds the game's effects; the async ones throw
 * Cancelled once the game ends.
 *   scoop(count, countTo)  reach, dig, lift, swing over the truck and tip; resolves as it lands
 *   land(n)                count scoop n (number, pip, thud); returns the spoken count's promise
 *   swingBack(crew)        arm back to rest; must resolve at once when crew.onQueue() is called
 *   goodbye()              full truck: the goodbye, it drives off, the star
 *   arrive(n)              an empty truck for n scoops reverses in
 *   size()                 the next truck's size (settings may have changed)
 *   engine(on), queued(on), idle()   the hum, the QA hook and the idle hint
 * `spawn(fn)` runs the async loop; the game passes scope.run, which swallows Cancelled.
 */
export function makeCrew(countTo, fx, spawn = (fn) => fn()) {
  const crew = { busy: false, phase: 'idle', count: 0, countTo, inFlight: false, queued: false, onQueue: null, tap };

  function setQueued(on) {
    crew.queued = on;
    fx.queued(on);
  }

  // Takes the waiting tap, if there is one.
  function take() {
    if (!crew.queued) return false;
    setQueued(false);
    return true;
  }

  function tap() {
    const act = tapAction(crew);
    if (act === 'start') {
      crew.busy = true; // claimed now, so a second tap before the loop gets going can only queue
      spawn(work);
    } else if (act === 'queue') {
      setQueued(true);
      if (crew.onQueue) crew.onQueue(); // swinging back to rest: turn round straight away
    }
    return act;
  }

  // Scoops until no tap is waiting. `queued` is read after the last await of every pass, so a
  // tap can never land between that check and going idle. (fix1: taps during the swing back
  // used to set a flag that nothing read.)
  async function work() {
    try {
      do {
        fx.engine(true);
        crew.phase = 'scoop';
        crew.inFlight = true;
        await fx.scoop(crew.count, crew.countTo);
        crew.inFlight = false;
        crew.count += 1;
        const said = fx.land(crew.count);
        if (crew.count >= crew.countTo) {
          // Full. Nothing carries over to the next truck except a tap made while it reverses in.
          crew.phase = 'goodbye';
          setQueued(false);
          fx.engine(false);
          await said; // "Five!" before the goodbye
          await fx.goodbye();
          crew.count = 0;
          crew.countTo = fx.size();
          crew.phase = 'arrive';
          await fx.arrive(crew.countTo);
        } else if (!crew.queued) {
          crew.phase = 'return';
          await fx.swingBack(crew); // cut short by a tap on the way
        }
      } while (take());
    } finally {
      // Back to rest whatever happened (the game ending, or an effect failing), so the next
      // tap always digs.
      crew.busy = false;
      crew.inFlight = false;
      crew.onQueue = null;
      crew.phase = 'idle';
      if (crew.queued) setQueued(false);
      fx.engine(false);
      fx.idle();
    }
  }

  return crew;
}

// ---------------------------------------------------------------- the scene (markup, no styles)

const O = '#263238';
const f1 = (n) => (Math.round(n * 10) / 10).toString();

function sceneDefs(P) {
  return (
    `<linearGradient id="${P}-sky" gradientUnits="userSpaceOnUse" x1="0" y1="-420" x2="0" y2="250">` +
    `<stop offset="0" stop-color="#3fa9e0"/><stop offset=".65" stop-color="#9edcf7"/><stop offset="1" stop-color="#dff4fd"/></linearGradient>` +
    `<linearGradient id="${P}-earth" gradientUnits="userSpaceOnUse" x1="0" y1="250" x2="0" y2="700">` +
    `<stop offset="0" stop-color="#d9a066"/><stop offset="1" stop-color="#c58d55"/></linearGradient>`
  );
}

const cloud = (x, y, s) =>
  `<g class="ds-cloud" transform="translate(${x} ${y}) scale(${s})">` +
  `<path d="M-46 14 Q-60 14 -60 2 Q-60 -12 -44 -12 Q-40 -30 -20 -30 Q-6 -44 12 -34 Q34 -40 40 -18 Q60 -16 60 0 Q60 14 46 14 Z" fill="#fff" stroke="#cfe9f7" stroke-width="4"/>` +
  `<path d="M-40 6 H40" stroke="#e3f2fd" stroke-width="6" stroke-linecap="round"/></g>`;

function cone(x, y, s = 1) {
  return (
    `<g transform="translate(${x} ${y}) scale(${s})">` +
    `<rect x="-17" y="-6" width="34" height="8" rx="3" fill="#e64a19" stroke="${O}" stroke-width="3"/>` +
    `<path d="M-11 -6 L-4 -40 Q0 -44 4 -40 L11 -6 Z" fill="#ff7043" stroke="${O}" stroke-width="3" stroke-linejoin="round"/>` +
    `<path d="M-8.4 -17 L8.4 -17 L7 -24 L-7 -24 Z M-5.8 -30 L5.8 -30 L5 -34 L-5 -34 Z" fill="#fff"/></g>`
  );
}

function skyMarkup(P) {
  const rays = Array.from({ length: 10 }, (_, i) => {
    const a = (i / 10) * Math.PI * 2;
    return `M${f1(Math.cos(a) * 30)} ${f1(Math.sin(a) * 30)} L${f1(Math.cos(a) * 40)} ${f1(Math.sin(a) * 40)}`;
  }).join(' ');
  return (
    `<rect x="-1600" y="-2400" width="3600" height="2652" fill="url(#${P}-sky)"/>` +
    `<g transform="translate(34 98)"><g class="ds-sun"><path d="${rays}" stroke="#ffb300" stroke-width="6" stroke-linecap="round"/></g>` +
    `<circle r="22" fill="#ffd54f" stroke="#f9a825" stroke-width="4"/><path d="M-10 -8 Q-4 -14 4 -13" fill="none" stroke="#fff8e1" stroke-width="4" stroke-linecap="round"/></g>` +
    cloud(96, -190, 1) + cloud(300, -86, 0.8) + cloud(-150, 36, 0.9) + cloud(520, 28, 1) + cloud(210, 10, 0.55) + cloud(40, -40, 0.6) +
    // far hills, then near hills
    `<path d="M-1600 250 L-700 250 Q-560 196 -420 226 Q-300 250 -180 206 Q-60 170 70 214 Q170 244 280 206 Q400 168 520 214 Q640 250 760 200 Q880 166 1000 214 L2000 214 L2000 252 Z" fill="#c5e8c0"/>` +
    `<path d="M-1600 252 L-600 252 Q-480 214 -360 236 Q-240 256 -120 228 Q0 204 120 238 Q220 258 330 232 Q450 206 560 240 Q680 262 800 230 L2000 230 L2000 254 Z" fill="#a5d6a7"/>`
  );
}

function groundMarkup(P) {
  let s =
    `<rect x="-1600" y="250" width="3600" height="2400" fill="url(#${P}-earth)"/>` +
    `<rect x="-1600" y="248" width="3600" height="8" fill="#b07a43"/>` +
    // tyre tracks where the trucks come and go
    `<path d="M236 262 H1200 M236 272 H1200" stroke="#c99459" stroke-width="4" stroke-dasharray="10 8" stroke-linecap="round"/>`;
  const pebbles = [[30, 286, 5], [92, 300, 3.5], [250, 296, 4], [356, 312, 6], [140, 340, 7], [300, 372, 4], [60, 400, 6], [220, 430, 5], [380, 470, 7], [120, 520, 5], [-60, 300, 6], [470, 300, 5], [-120, 360, 7], [520, 380, 6]];
  for (const [x, y, r] of pebbles) s += `<ellipse cx="${x}" cy="${y}" rx="${r * 1.4}" ry="${r}" fill="#a1887f" stroke="#8d6e63" stroke-width="2"/>`;
  for (const [x, y] of [[-30, 252], [-140, 253], [420, 252], [540, 253]]) {
    s += `<path d="M${x - 8} ${y} Q${x - 6} ${y - 14} ${x - 2} ${y - 2} Q${x} ${y - 18} ${x + 3} ${y - 2} Q${x + 7} ${y - 13} ${x + 9} ${y}" fill="#7bd389" stroke="#43a047" stroke-width="2.5" stroke-linejoin="round"/>`;
  }
  return s;
}

function pileMarkup() {
  return (
    `<path d="M137 252 Q144 232 158 226 Q166 208 182 205 Q200 202 210 219 Q227 227 233 252 Z" fill="#8d6e63" stroke="${O}" stroke-width="5" stroke-linejoin="round"/>` +
    `<path d="M152 237 Q161 231 168 237 M188 220 Q197 215 204 222 M174 243 Q185 237 194 243 M210 240 Q218 235 224 242" fill="none" stroke="#6d4c41" stroke-width="4" stroke-linecap="round"/>` +
    `<path d="M170 214 Q178 208 186 210" fill="none" stroke="#a1887f" stroke-width="4" stroke-linecap="round"/>` +
    `<circle cx="164" cy="246" r="3.5" fill="#bcaaa4" stroke="${O}" stroke-width="2"/>` +
    `<circle cx="203" cy="232" r="3" fill="#bcaaa4" stroke="${O}" stroke-width="2"/>` +
    `<circle cx="219" cy="248" r="2.6" fill="#bcaaa4" stroke="${O}" stroke-width="2"/>`
  );
}

// ---------------------------------------------------------------- the game

const CAPTION_PX = 64;
const TAP_GAP = 250;
const IDLE_MS = 6000;
const IDLE_AGAIN_MS = 12000;
export const VOICED_HINTS = 3; // after this many unanswered hints the hand taps on in silence
const DIRT = ['#6d4c41', '#795548', '#8d6e63', '#5d4037'];
const SQUASH = [{ transform: 'scale(1, 1)' }, { transform: 'scale(1.03, .95)' }, { transform: 'scale(.99, 1.02)' }, { transform: 'scale(1, 1)' }];

// Same safe-area fit as the car wash (kept local so each game module stands alone).
function safeViewBox(viewW, viewH, box, inset, biasY = 0.6) {
  const sw = Math.max(1, viewW - inset.left - inset.right), sh = Math.max(1, viewH - inset.top - inset.bottom);
  const s = Math.min(sw / box.w, sh / box.h);
  return { x: box.x - (inset.left + (sw - box.w * s) / 2) / s, y: box.y - (inset.top + (sh - box.h * s) * biasY) / s, w: viewW / s, h: viewH / s };
}

export function start(ctx) {
  const { scope, sfx } = ctx;
  const rng = Math.random;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const P = `ds${Math.floor(rng() * 1e9).toString(36)}`;

  // ---- scene
  const game = h('div', { class: 'ds-game', dataset: { step: 'intro', count: '0', queued: '0', trucks: '0', hints: '0' } });
  const svg = svgEl('svg', { class: 'ds-svg', viewBox: `${BOX.x} ${BOX.y} ${BOX.w} ${BOX.h}`, 'aria-label': 'Dig site' });
  const defs = svgEl('defs');
  defs.innerHTML = sceneDefs(P);
  const sky = svgEl('g');
  sky.innerHTML = skyMarkup(P);
  const earth = svgEl('g');
  earth.innerHTML = groundMarkup(P);
  const truckLane = svgEl('g');
  const digWrap = svgEl('g', { class: 'ds-dig' }); // squash on tap (CSS)
  const digger = svgEl('g', { transform: `translate(${DIGGER.x} ${DIGGER.y})` });
  digger.innerHTML = inner('digger', { a1: 0, a2: 0, a3: 0, load: false });
  digWrap.append(digger);
  const pile = svgEl('g');
  pile.innerHTML = pileMarkup();
  const fx = svgEl('g');
  const num = svgEl('text', {
    class: 'ds-num',
    x: 334,
    y: 108,
    'text-anchor': 'middle',
    'dominant-baseline': 'central',
    'font-size': 66,
    'font-weight': 900,
    'font-family': 'system-ui, sans-serif',
    fill: '#ffc93c',
    stroke: O,
    'stroke-width': 9,
    'stroke-linejoin': 'round',
    'paint-order': 'stroke',
    opacity: 0,
  });
  const fore = svgEl('g');
  fore.innerHTML = cone(30, 288, 0.9) + cone(372, 290, 0.9) + cone(-90, 284) + cone(-190, 290, 0.8) + cone(486, 286) + cone(590, 290, 0.8);
  svg.append(defs, sky, earth, truckLane, digWrap, pile, fx, num, fore);
  game.append(svg);
  const hand = h('div', { class: 'ds-hand', hidden: true }, h('span', { class: 'ds-hand-in', text: '\u{1F446}' }));
  game.append(hand);
  ctx.root.append(game);

  const boom = digger.querySelector('.dg-boom');
  const stick = digger.querySelector('.dg-stick');
  const bucket = digger.querySelector('.dg-bucket');
  const bucketDirt = digger.querySelector('.dg-dirt');

  // ---- voice: one line at a time; "full truck" praise is never cut off
  let praising = false;
  const line = (text) => (praising || !scope.alive ? Promise.resolve() : scope.run(() => ctx.say(text)));
  async function praise(fn) {
    praising = true;
    try {
      await fn();
    } finally {
      praising = false;
    }
  }
  const setStep = (s) => (game.dataset.step = s);

  // ---- fitting the scene to the screen
  let vb = { ...BOX };
  function fit() {
    const r = game.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const probe = h('div', { class: 'ds-probe' });
    game.append(probe);
    const cs = getComputedStyle(probe);
    const px = (v) => parseFloat(v) || 0;
    const ins = {
      top: ctx.topInset(),
      bottom: (ctx.settings.captions === false ? 12 : CAPTION_PX) + px(cs.paddingBottom),
      left: px(cs.paddingLeft),
      right: px(cs.paddingRight),
    };
    probe.remove();
    vb = safeViewBox(r.width, r.height, BOX, ins);
    fitViewBox(svg, vb); // same aspect as the screen, so vb is applied as it is
    // The count: huge in the sky when there's room above the arm (portrait), otherwise in
    // the top right corner of the scene, above the truck.
    const skyTop = vb.y + (ins.top * vb.w) / r.width;
    const room = 76 - skyTop;
    const big = room > 150;
    const size = big ? Math.min(170, room * 0.6) : 66;
    num.setAttribute('x', big ? '200' : '334');
    num.setAttribute('y', f1(big ? (skyTop + 76) / 2 : 108));
    num.setAttribute('font-size', f1(size));
    num.setAttribute('stroke-width', f1(size * 0.14));
    if (!hand.hidden) placeHand();
  }
  fit();
  const ro = new ResizeObserver(() => fit());
  ro.observe(game);
  scope.onEnd(() => ro.disconnect());

  // ---- the arm
  let pose = { ...POSES.rest };
  function setPose(p) {
    pose = p;
    const g = armAngles(p.x - P0.x, p.y - P0.y, p.a);
    boom.setAttribute('transform', `translate(128 100) rotate(${g.a1.toFixed(2)})`);
    stick.setAttribute('transform', `translate(75 -65) rotate(${g.a2.toFixed(2)})`);
    bucket.setAttribute('transform', `translate(35 77) rotate(${g.a3.toFixed(2)})`);
  }
  setPose(pose);
  async function moveTo(to, ms, easing = ease.inOut) {
    const from = { ...pose };
    await scope.tween(ms, (t) => setPose(lerpPose(from, to, t)), easing);
  }

  // ---- the pile
  let pileNow = 1;
  const setPile = (s) => {
    pileNow = s;
    pile.setAttribute('transform', `translate(${PILE.x} ${GROUND}) scale(${s.toFixed(3)}) translate(${-PILE.x} ${-GROUND})`);
  };
  async function pileTo(s, ms, easing = ease.out) {
    const from = pileNow;
    await scope.tween(ms, (t) => setPile(lerp(from, s, t)), easing);
  }

  // ---- the engine hum: one loop at a time (the digger's, or the truck's as it leaves),
  // stopped when the game ends
  let engineStop = null;
  function engine(on) {
    if (on && !engineStop) engineStop = ctx.engineLoop();
    else if (!on && engineStop) {
      engineStop();
      engineStop = null;
    }
  }
  scope.onEnd(() => engine(false));

  // ---- trucks
  let truck = null;
  function makeTruck(n) {
    const g = svgEl('g'); // driving offset (attribute)
    const bump = svgEl('g', { class: 'ds-bump' }); // squash when a scoop lands (CSS)
    const body = svgEl('g', { transform: `translate(${TRUCK.x} ${f1(TRUCK.y)}) scale(${TRUCK.s})` });
    body.innerHTML =
      inner('dumptruck', { load: 0 }) +
      `<circle class="ds-beacon" cx="190" cy="36" r="13" fill="#ffe082"/>` +
      `<rect x="183" y="33" width="14" height="11" rx="4" fill="#ffb300" stroke="${O}" stroke-width="3"/>` +
      `<rect x="24" y="58" width="124" height="38" rx="9" fill="#ffccbc" stroke="#e64a19" stroke-width="3"/>`;
    const mound = svgEl('path', { fill: '#6d4c41', stroke: O, 'stroke-width': 4, 'stroke-linejoin': 'round' });
    body.querySelector('.dt-load').append(mound);
    const pips = pipLayout(n).map((p) => {
      const c = svgEl('circle', { class: 'ds-pip', cx: f1(p.x), cy: f1(p.y), r: f1(p.r), fill: '#fff8e7', stroke: '#e64a19', 'stroke-width': 3 });
      body.append(c);
      return c;
    });
    bump.append(body);
    g.append(bump);
    truckLane.append(g);
    return {
      g,
      bump,
      mound,
      pips,
      size: n, // scoops it holds
      beacon: body.querySelector('.ds-beacon'),
      load: 0,
      at: (dx) => g.setAttribute('transform', `translate(${f1(dx)} 0)`),
    };
  }
  const firstSize = truckSize(ctx.settings.countTo);
  truck = makeTruck(firstSize);

  // ---- effects
  function clod(x, y, vx, vy, r, color, landY, ms) {
    const c = svgEl('circle', { cx: f1(x), cy: f1(y), r: f1(r), fill: color, stroke: O, 'stroke-width': 1.5 });
    fx.append(c);
    const peak = Math.min(0, vy);
    const a = c.animate(
      [
        { transform: 'translate(0px, 0px)', opacity: 1, easing: 'ease-out' },
        { transform: `translate(${f1(vx * 0.45)}px, ${f1(peak)}px)`, opacity: 1, offset: 0.35, easing: 'ease-in' },
        { transform: `translate(${f1(vx)}px, ${f1(landY - y)}px)`, opacity: 1, offset: 0.92 },
        { transform: `translate(${f1(vx)}px, ${f1(landY - y)}px)`, opacity: 0 },
      ],
      { duration: ms, fill: 'forwards' },
    );
    a.onfinish = () => c.remove();
  }
  function dust(x, y, n = 3) {
    if (reduced) return;
    for (let i = 0; i < n; i++) {
      const c = svgEl('circle', { class: 'ds-dust', cx: f1(x + (rng() - 0.5) * 30), cy: f1(y), r: f1(5 + rng() * 4), fill: '#e8cfa9', opacity: 0.85 });
      fx.append(c);
      c.animate([{ transform: 'translate(0px, 0px) scale(.6)', opacity: 0.85 }, { transform: `translate(${f1((rng() - 0.5) * 30)}px, ${f1(-14 - rng() * 14)}px) scale(1.8)`, opacity: 0 }], {
        duration: 700 + rng() * 300,
        easing: 'ease-out',
        fill: 'forwards',
      }).onfinish = () => c.remove();
    }
  }
  function puff(x, y) {
    if (reduced) return;
    const c = svgEl('circle', { class: 'ds-dust', cx: f1(x), cy: f1(y), r: 5, fill: '#eceff1', stroke: '#b0bec5', 'stroke-width': 1.5 });
    fx.append(c);
    c.animate([{ transform: 'translate(0px, 0px) scale(.6)', opacity: 0.9 }, { transform: `translate(${f1(-4 + rng() * 8)}px, ${f1(-22 - rng() * 10)}px) scale(2)`, opacity: 0 }], {
      duration: 900,
      easing: 'ease-out',
      fill: 'forwards',
    }).onfinish = () => c.remove();
  }
  const squash = (el) => !reduced && el.animate(SQUASH, { duration: 380, easing: 'ease-out' });

  function showCount(n) {
    num.textContent = String(n);
    num.setAttribute('opacity', '1');
    if (!reduced) {
      num.animate([{ transform: 'scale(.3) rotate(-12deg)' }, { transform: 'scale(1.3) rotate(6deg)', offset: 0.55 }, { transform: 'scale(1) rotate(0deg)' }], { duration: 520, easing: 'ease-out' });
    }
  }

  // ---- the crew's effects (see makeCrew). They only animate; the crew decides what's next.

  // One scoop, from wherever the arm is: reach, dig, lift, swing over the truck, tip. `count`
  // is how many are already in the truck and `of` its size (the pile shrinks to match).
  async function scoop(count, of) {
    const dig = digPose(pileNow);
    const top = GROUND - PILE.h * pileNow;
    setStep('reach');
    await moveTo({ x: POSES.above.x, y: Math.min(POSES.above.y, dig.y - 24), a: POSES.above.a }, MS.reach);
    setStep('dig');
    await moveTo(dig, MS.dig, ease.in);
    sfx.crunch();
    for (let i = 0; i < 6; i++) clod(dig.x + (rng() - 0.5) * 24, top + 4, (rng() - 0.5) * 50, -18 - rng() * 22, 2.5 + rng() * 2.5, DIRT[i % 4], top + 10 + rng() * 14, 600 + rng() * 250);
    dust(dig.x, top + 6, 2);
    scope.run(() => pileTo(pileScale(count + 1, of), MS.curl));
    await moveTo({ x: POSES.scoop.x, y: dig.y - 6, a: POSES.scoop.a }, MS.curl);
    bucketDirt.setAttribute('opacity', '1');
    setStep('lift');
    await moveTo(POSES.lift, MS.lift);
    setStep('swing');
    await moveTo(POSES.over, MS.swing);
    setStep('dump');
    // tip the bucket; the dirt pours out and drops into the bed
    const tip = scope.run(() => moveTo(POSES.dump, MS.tip, ease.out));
    await scope.wait(MS.pour);
    bucketDirt.setAttribute('opacity', '0');
    const fall = 300;
    const surface = BED_TOP - 22 * TRUCK.s * truck.load;
    for (let i = 0; i < 10; i++) {
      const p = bucketPoint(POSES.dump, -10 + rng() * 14, 14 + rng() * 10);
      clod(p.x, p.y, (rng() - 0.5) * 30, -4, 3.4 + rng() * 3.8, DIRT[i % 4], surface + rng() * 6, fall + rng() * 120);
    }
    await tip;
    await scope.wait(MS.drop); // the clods reach the bed
  }

  // Scoop n has landed in the truck: count it, show it and say it. Returns the spoken count.
  function land(n) {
    game.dataset.count = String(n);
    sfx.thud();
    ctx.vibrate(35);
    squash(truck.bump);
    dust(BED_CX, BED_TOP - 4, 2);
    const from = truck.load, to = n / truck.size;
    truck.load = to;
    scope.run(() => scope.tween(320, (t) => truck.mound.setAttribute('d', moundPath(lerp(from, to, t))), ease.outBack));
    const pip = truck.pips[n - 1];
    if (pip) {
      pip.setAttribute('fill', '#6d4c41');
      pip.setAttribute('stroke', O);
      if (!reduced) pip.animate([{ transform: 'scale(.2)' }, { transform: 'scale(1.35)', offset: 0.6 }, { transform: 'scale(1)' }], { duration: 380, easing: 'ease-out' });
    }
    showCount(n);
    return line(countWord(n));
  }

  // Back to rest after a scoop. A tap on the way (crew.onQueue) turns the arm straight round:
  // this resolves at once and the next scoop starts from wherever the arm is.
  function swingBack(c) {
    setStep('return');
    const from = { ...pose };
    let turned = false;
    const tapped = new Promise((resolve) => {
      c.onQueue = () => {
        turned = true;
        resolve();
      };
    });
    // Once turned, this tween runs out its time without touching the arm. Promise.race keeps
    // a handler on it, so a Cancelled from it later is never an unhandled rejection.
    const swing = scope.tween(
      MS.back,
      (t) => {
        if (!turned) setPose(lerpPose(from, POSES.rest, t));
      },
      ease.inOut,
    );
    return Promise.race([swing, tapped]).finally(() => (c.onQueue = null));
  }

  // Full truck: the digger waves through the goodbye (never cut off), the truck honks and
  // drives off to the right, then the star.
  async function goodbye() {
    setStep('full');
    const waving = scope.run(async () => {
      await moveTo(POSES.wave, 520);
      for (let i = 0; i < 2; i++) {
        await moveTo({ ...POSES.wave, a: 75 }, 260);
        await moveTo(POSES.wave, 260);
      }
    });
    await praise(() => ctx.say('The truck is full! Bye bye, truck!'));
    setStep('leave');
    sfx.honk();
    engine(true);
    const end = vb.x + vb.w + 30 - TRUCK.x;
    let lastPuff = 0;
    await scope.tween(
      1900,
      (t) => {
        const dx = end * t;
        truck.at(dx);
        const now = performance.now();
        if (t < 0.9 && now - lastPuff > 140) {
          lastPuff = now;
          puff(TRUCK.x + dx + 6, GROUND - 10);
        }
      },
      ease.in,
    );
    engine(false);
    await waving;
    truck.g.remove();
    game.dataset.trucks = String(+game.dataset.trucks + 1);
    await ctx.addStar();
  }

  // A new, empty truck for n scoops reverses in, beeping, while the pile grows back.
  async function arrive(n) {
    setStep('arrive');
    game.dataset.count = '0';
    num.setAttribute('opacity', '0');
    truck = makeTruck(n);
    const from = vb.x + vb.w + 30 - TRUCK.x;
    truck.at(from);
    truck.beacon.classList.add('ds-on');
    scope.run(() => moveTo(POSES.rest, 600));
    scope.run(() => pileTo(1, 1400, ease.outBack));
    line('Beep, beep, beep!');
    sfx.beep();
    const beeper = scope.interval(() => sfx.beep(), 400);
    await scope.tween(2400, (t) => truck.at(lerp(from, 0, t)), ease.out);
    scope.clear(beeper);
    truck.beacon.classList.remove('ds-on');
    truck.at(0);
    squash(truck.bump);
  }

  // ---- idle hints: the hand taps on the digger at 6 s idle, then every 12 s. Only the first
  // VOICED_HINTS since the last touch say "Tap the digger!"; after that nobody seems to be
  // there, so the hand keeps showing but the game stays quiet until the next touch. (fix2)
  let idleT = 0;
  let hints = 0; // hints since the last touch
  function placeHand() {
    // the fingertip touches the digger's cab
    const m = svg.getScreenCTM();
    if (!m) return;
    const r = game.getBoundingClientRect();
    const q = new DOMPoint(DIGGER.x + 64, DIGGER.y + 78).matrixTransform(m);
    hand.style.transform = `translate(${(q.x - r.left).toFixed(1)}px, ${(q.y - r.top).toFixed(1)}px)`;
  }
  const hideHand = () => (hand.hidden = true);
  function armIdle(ms = IDLE_MS) {
    scope.clear(idleT);
    idleT = scope.timeout(() => {
      if (crew.busy) return armIdle(IDLE_MS);
      game.dataset.hints = String(++hints);
      placeHand();
      hand.hidden = false;
      if (hints <= VOICED_HINTS) line('Tap the digger!');
      scope.timeout(hideHand, 4200);
      armIdle(IDLE_AGAIN_MS);
    }, ms);
  }

  // ---- the crew: every accepted tap starts the digger or queues one more scoop
  const crew = makeCrew(
    firstSize,
    {
      scoop,
      land,
      swingBack,
      goodbye,
      arrive,
      size: () => truckSize(ctx.settings.countTo),
      engine,
      queued: (on) => (game.dataset.queued = on ? '1' : '0'),
      idle: () => {
        setStep('idle');
        armIdle();
      },
    },
    (fn) => scope.run(fn),
  );

  let lastTap = -1e9;
  scope.on(svg, 'pointerdown', (e) => {
    e.preventDefault();
    hints = 0; // someone is there: hints may talk again
    game.dataset.hints = '0';
    const now = performance.now();
    if (now - lastTap < TAP_GAP) return; // palm and multi-touch storms
    lastTap = now;
    // every accepted tap answers at once with a click and a bounce, whatever it then does
    sfx.tap();
    squash(digWrap);
    armIdle();
    hideHand();
    crew.tap();
  });

  // ---- idle life: the exhaust puffs now and then
  scope.interval(() => !crew.busy && puff(DIGGER.x + 114, DIGGER.y + 66), 2600);

  scope.run(async () => {
    setPile(1);
    await scope.wait(300);
    await line('Dig site! Tap the digger to dig!');
    if (game.dataset.step === 'intro') setStep('idle');
  });
  armIdle();
}
