// PLAY team: the pure parts of Car Wash, Dig Site and Bubbles (geometry, the digger's arm
// maths, spot picking, decks) plus source checks for the CSP and CSS rules. Anything that needs
// a DOM is checked in the browser with tools/drive.mjs instead.
// Run: node --test "tests/*.test.mjs"

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ART, inner } from '../web/js/art.js';
import { SFX_NAMES } from '../web/js/sfx.js';
import { packById } from '../web/js/packs.js';
import * as cw from '../web/js/games/carwash.js';
import * as ds from '../web/js/games/digsite.js';
import * as bb from '../web/js/games/bubbles.js';

// Small seeded generator (mulberry32) so random-looking runs are repeatable.
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const words = (s) => s.split(/\s+/).filter(Boolean).length;

// ---------------------------------------------------------------- shared shape of the games

test('each game module exports start(ctx, items) and imports cleanly without a DOM', () => {
  for (const m of [cw, ds, bb]) assert.equal(typeof m.start, 'function');
});

// ---------------------------------------------------------------- car wash

test('safeViewBox: phone portrait (384 x 832) keeps the bay box full width under the top bar', () => {
  const vb = cw.safeViewBox(384, 832, cw.BOX, { top: 72, bottom: 64 });
  assert.ok(near(vb.x, 40) && near(vb.w, 320));
  assert.ok(near(vb.y, -216, 1e-9));
  assert.ok(near(vb.h, (832 * 320) / 384));
});

test('safeViewBox: the logical box always lands inside the safe rectangle, touching two sides', () => {
  const rng = seeded(7);
  for (let i = 0; i < 300; i++) {
    const W = 300 + rng() * 1200, H = 300 + rng() * 1200;
    const ins = { top: 72 + rng() * 30, bottom: 64, left: rng() * 40, right: rng() * 40 };
    for (const box of [cw.BOX, ds.BOX]) {
      const vb = cw.safeViewBox(W, H, box, ins);
      const s = W / vb.w; // px per unit, same both ways
      assert.ok(near(s, H / vb.h, 1e-9), 'no stretching');
      const left = (box.x - vb.x) * s, right = (box.x + box.w - vb.x) * s;
      const top = (box.y - vb.y) * s, bottom = (box.y + box.h - vb.y) * s;
      assert.ok(left >= ins.left - 1e-6 && right <= W - ins.right + 1e-6, 'fits across');
      assert.ok(top >= ins.top - 1e-6 && bottom <= H - ins.bottom + 1e-6, 'fits down');
      const fillsAcross = near(right - left, W - ins.left - ins.right, 1e-6);
      const fillsDown = near(bottom - top, H - ins.top - ins.bottom, 1e-6);
      assert.ok(fillsAcross || fillsDown, 'as big as it can be');
    }
  }
});

test('placeVehicle: parked in the middle of the bay, wheels on the ground, within size limits', () => {
  for (const bb2 of [{ x: 16, y: 40, width: 208, height: 103 }, { x: 12, y: 30, width: 230, height: 136 }, { x: 0, y: 0, width: 60, height: 40 }]) {
    const p = cw.placeVehicle(bb2);
    assert.ok(near(p.tx + (bb2.x + bb2.width / 2) * p.s, cw.SLOT.cx));
    assert.ok(near(p.ty + (bb2.y + bb2.height) * p.s, cw.GROUND));
    assert.ok(bb2.width * p.s <= cw.SLOT.maxW + 1e-9 && bb2.height * p.s <= cw.SLOT.maxH + 1e-9);
    assert.ok(p.s <= cw.SLOT.maxS);
  }
});

test('blobPath: a closed wobbly outline around its centre, repeatable with the same seed', () => {
  const d = cw.blobPath(100, 80, 15, seeded(3));
  assert.match(d, /^M[\d. -]+( Q[\d. -]+){12} Z$/);
  assert.equal(d, cw.blobPath(100, 80, 15, seeded(3)));
  assert.notEqual(d, cw.blobPath(100, 80, 15, seeded(4)));
  const nums = d.match(/-?\d+(\.\d+)?/g).map(Number);
  for (let i = 0; i < nums.length; i += 2) {
    assert.ok(Math.hypot(nums[i] - 100, nums[i + 1] - 80) < 15 * 1.45, 'stays near the centre');
  }
});

test('pickSpots: n spread-out spots from the candidates, relaxing the spacing when it must', () => {
  const grid = [];
  for (let y = 0; y < 100; y += 5) for (let x = 0; x < 200; x += 5) grid.push({ x, y });
  const spots = cw.pickSpots(grid, 9, 40, seeded(1));
  assert.equal(spots.length, 9);
  for (const s of spots) assert.ok(grid.includes(s));
  let min = Infinity;
  for (let i = 0; i < spots.length; i++) for (let j = i + 1; j < spots.length; j++) min = Math.min(min, Math.hypot(spots[i].x - spots[j].x, spots[i].y - spots[j].y));
  assert.ok(min >= 40 * 0.85 ** 3, `spread out (closest pair ${min.toFixed(1)})`);
  // too crowded for the asked spacing: still returns what it can, spaced as well as possible
  const tight = cw.pickSpots(grid.slice(0, 40), 10, 80, seeded(2));
  assert.equal(tight.length, 10);
  assert.deepEqual(cw.pickSpots([], 5, 10), []);
  assert.equal(cw.pickSpots([{ x: 1, y: 1 }], 5, 10).length, 1);
});

test('nearestIndex: nearest within reach, honouring a filter', () => {
  const pts = [{ x: 0, y: 0, ok: true }, { x: 10, y: 0, ok: false }, { x: 30, y: 0, ok: true }];
  assert.equal(cw.nearestIndex(pts, 9, 0), 1);
  assert.equal(cw.nearestIndex(pts, 9, 0, Infinity, (p) => p.ok), 0);
  assert.equal(cw.nearestIndex(pts, 22, 0, 5), -1);
  assert.equal(cw.nearestIndex(pts, 26, 0, 5), 2);
  assert.equal(cw.nearestIndex([], 0, 0), -1);
});

test('scrubbing: a blob shrinks with each of its hits; rubbing takes 3 steps, a tap is a firm scrub', () => {
  assert.equal(cw.blobScale(0), 1);
  for (let k = 1; k < cw.HITS_PER_BLOB; k++) assert.ok(cw.blobScale(k) < cw.blobScale(k - 1));
  assert.equal(cw.HITS_PER_BLOB, 3, 'about 3 rub steps per blob (CONTRACT 8.1)');
  assert.equal(cw.HIT_R, 34);
  // fix2: a tap counts as 2 hits, so the first tap visibly shrinks a blob and the second
  // takes it off
  assert.equal(cw.HITS_PER_TAP, 2);
  assert.equal(cw.tapsPerBlob(), 2);
  assert.ok(cw.blobScale(cw.HITS_PER_TAP) < 0.7 && cw.blobScale(cw.HITS_PER_TAP) > 0.3, 'half-gone after one tap');
});

test('tap-only Car Wash: scrubbing 8 to 10 blobs takes 16 to 20 taps (was 24 to 30)', () => {
  for (const blobs of [8, 9, 10]) {
    const taps = blobs * cw.tapsPerBlob();
    assert.ok(taps <= 20, `${blobs} blobs: ${taps} taps`);
    assert.ok(taps < blobs * cw.HITS_PER_BLOB, 'fewer than one tap per hit');
  }
});

test('wheelsOf: finds the tyres in the vehicle art (tracked vehicles have none)', () => {
  const want = { car: 2, fireengine: 2, tractor: 2, dumptruck: 3, mixer: 3, digger: 0, bulldozer: 0 };
  for (const [kind, n] of Object.entries(want)) {
    const def = cw.VEHICLES[kind];
    const opts = kind === 'car' ? { color: '#1e88e5' } : def.opts || {};
    const wheels = cw.wheelsOf(inner(def.art, opts));
    assert.equal(wheels.length, n, kind);
    const [, , w, hh] = ART[def.art].vb.split(/\s+/).map(Number);
    for (const wh of wheels) {
      assert.ok(wh.r >= 15 && wh.x - wh.r >= -5 && wh.x + wh.r <= w + 5 && wh.y + wh.r <= hh + 5, `${kind}: wheel inside the drawing`);
    }
  }
  assert.deepEqual(cw.wheelsOf(''), []);
});

test('wheelSpots: mud on the back and front wheels only, sitting on each tyre', () => {
  for (const kind of ['car', 'tractor', 'dumptruck', 'mixer', 'fireengine']) {
    const wheels = cw.wheelsOf(inner(cw.VEHICLES[kind].art, kind === 'car' ? {} : cw.VEHICLES[kind].opts || {}));
    const spots = cw.wheelSpots(wheels);
    assert.equal(spots.length, 2, kind);
    const xs = wheels.map((w) => w.x);
    assert.deepEqual(spots.map((s) => s.x), [Math.min(...xs), Math.max(...xs)], `${kind}: the outermost wheels`);
    for (const s of spots) {
      const w = wheels.find((x) => x.x === s.x);
      assert.ok(Math.hypot(s.x - w.x, s.y - w.y) < w.r * 0.5 && s.rMax < w.r, `${kind}: on the tyre`);
    }
  }
  assert.deepEqual(cw.wheelSpots([]), []);
});

test('hintPlan: three hints talk (the 2nd and 3rd also show how), then they point in silence', () => {
  assert.deepEqual(cw.hintPlan(1), { talk: true, demo: false });
  assert.deepEqual(cw.hintPlan(2), { talk: true, demo: true });
  assert.deepEqual(cw.hintPlan(3), { talk: true, demo: true });
  for (let n = 4; n <= 30; n++) assert.deepEqual(cw.hintPlan(n), { talk: false, demo: false }, `hint ${n}`);
  // the same cap in every game (and find.js goes quiet after 2 unanswered rounds)
  assert.equal(cw.VOICED_HINTS, 3);
  assert.equal(ds.VOICED_HINTS, 3);
  assert.equal(bb.VOICED_HINTS, 3);
});

test('reachUnits: 34 vehicle units, but never under 96 px across on the screen', () => {
  // Phone (384 x 832): vehicle scale ~1.13 at 1.2 px/unit (portrait) and ~1.13 px/unit (landscape)
  for (const pxPerUnit of [1.13 * 1.2, 1.13 * 1.127, 0.8, 1, 2.5, 4]) {
    const r = cw.reachUnits(cw.HIT_R, pxPerUnit);
    assert.ok(r >= cw.HIT_R);
    assert.ok(2 * r * pxPerUnit >= 96 - 1e-9, `${(2 * r * pxPerUnit).toFixed(1)} px across`);
  }
  assert.equal(cw.reachUnits(cw.HIT_R, 3), cw.HIT_R, 'big screens keep the specified reach');
  assert.ok(Number.isFinite(cw.reachUnits(cw.HIT_R, 0)));
});

test('chooseThree: one car in a named colour plus two different vehicles, avoiding the last wash', () => {
  const rng = seeded(11);
  let last = null;
  for (let i = 0; i < 200; i++) {
    const three = cw.chooseThree(rng, last);
    assert.equal(three.length, 3);
    assert.equal(new Set(three.map((s) => s.kind)).size, 3);
    const cars = three.filter((s) => s.kind === 'car');
    assert.equal(cars.length, 1);
    const colour = cw.CAR_COLOURS.find((c) => c.color === cars[0].color);
    assert.ok(colour && cars[0].word === `${colour.word} car`);
    if (last && last.kind !== 'car') assert.ok(!three.some((s) => s.kind === last.kind), 'not the one we just washed');
    if (last && last.kind === 'car') assert.notEqual(cars[0].color, last.color);
    last = three[Math.floor(rng() * 3)];
  }
});

test('vehicles: real art, real sounds, short thank-yous, and the same words as the find packs', () => {
  const colours = ['red', 'blue', 'yellow', 'green', 'orange', 'purple', 'pink'];
  assert.deepEqual(cw.CAR_COLOURS.map((c) => c.word), colours);
  for (const [kind, v] of Object.entries(cw.VEHICLES)) {
    assert.ok(ART[v.art], `${kind} art`);
    assert.ok(SFX_NAMES.includes(v.sfx), `${kind} sfx`);
    assert.match(v.thanks, /Thank you!$/);
    assert.ok(words(v.thanks) <= 6, `${kind} thank-you is short`);
    if (v.pack) {
      const item = packById(v.pack).items.find((it) => it.id === kind);
      assert.ok(item, `${kind} is in the ${v.pack} pack`);
      assert.equal(cw.vehicleWord(kind), item.word);
    }
  }
  assert.equal(cw.vehicleWord('car'), 'car');
  assert.equal(cw.vehicleWord('dumptruck', () => null), 'dumper truck', 'falls back to its own word');
  assert.deepEqual(Object.keys(cw.VEHICLES).sort(), ['bulldozer', 'car', 'digger', 'dumptruck', 'fireengine', 'mixer', 'tractor']);
});

test('countWord: counts out loud', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(cw.countWord), ['One!', 'Two!', 'Three!', 'Four!', 'Five!']);
  assert.equal(ds.countWord(10), 'Ten!');
});

// ---------------------------------------------------------------- dig site: the arm

test('arm geometry matches the art: boom (75,-65), stick (35,77), pivot = translate + (128,100)', () => {
  assert.ok(near(ds.L1, Math.hypot(75, 65)) && near(ds.L1, 99.247, 1e-3));
  assert.ok(near(ds.L2, Math.hypot(35, 77)) && near(ds.L2, 84.581, 1e-3));
  assert.deepEqual(ds.P0, { x: ds.DIGGER.x + 128, y: ds.DIGGER.y + 100 });
});

test('IK: forward kinematics lands exactly on every reachable target, elbow up', () => {
  for (let dx = -40; dx <= 180; dx += 7) {
    for (let dy = -150; dy <= 150; dy += 7) {
      const d = Math.hypot(dx, dy);
      if (d < Math.abs(ds.L1 - ds.L2) + 0.5 || d > ds.L1 + ds.L2 - 0.5) continue;
      const a = ds.armAngles(dx, dy, 30);
      const { elbow, tip } = ds.forwardArm(a.a1, a.a2);
      assert.ok(near(tip.x, dx, 1e-7) && near(tip.y, dy, 1e-7), `reaches (${dx}, ${dy})`);
      // elbow up: in screen coordinates (y down) the elbow is on the upper side of pivot->target
      assert.ok(dx * elbow.y - dy * elbow.x <= 1e-7, `elbow up for (${dx}, ${dy})`);
      assert.ok(near(a.a1 + a.a2 + a.a3, 30, 1e-9), 'bucket keeps its absolute angle');
    }
  }
});

test('IK: world angles follow the contract formulas', () => {
  const a = ds.armAngles(120, -20, 0);
  const s = ds.solveArm(120, -20);
  const deg = 180 / Math.PI;
  assert.ok(near(s.th1 * deg, a.a1 + Math.atan2(-65, 75) * deg, 1e-9), 'boom = a1 + atan2(-65, 75)');
  assert.ok(near(s.th2 * deg, a.a1 + a.a2 + Math.atan2(77, 35) * deg, 1e-9), 'stick = a1 + a2 + atan2(77, 35)');
  assert.ok(near(Math.hypot(s.elbow.x, s.elbow.y), ds.L1, 1e-9));
});

test('IK: unreachable targets are clamped, pointing the right way, never NaN', () => {
  for (const [dx, dy] of [[500, 0], [0, -400], [-300, 300], [0, 0], [1, 1], [1e-9, 0]]) {
    const s = ds.solveArm(dx, dy);
    const a = ds.armAngles(dx, dy, 45);
    for (const v of [s.th1, s.th2, a.a1, a.a2, a.a3]) assert.ok(Number.isFinite(v));
    const { tip } = ds.forwardArm(a.a1, a.a2);
    const r = Math.hypot(tip.x, tip.y);
    assert.ok(r <= ds.L1 + ds.L2 + 1e-6 && r >= Math.abs(ds.L1 - ds.L2) - 1e-6);
    if (Math.hypot(dx, dy) > ds.L1 + ds.L2) {
      assert.ok(s.clamped);
      assert.ok(near(Math.atan2(tip.y, tip.x), Math.atan2(dy, dx), 1e-6), 'reaches towards it');
    }
  }
});

test('poses: every key pose is in reach (no clamping) with the elbow up', () => {
  for (const [name, p] of Object.entries(ds.POSES)) {
    const s = ds.solveArm(p.x - ds.P0.x, p.y - ds.P0.y);
    assert.ok(!s.clamped, `${name} is in reach`);
    assert.ok(s.elbow.y + ds.P0.y < p.y + 40, `${name}: elbow is up`);
  }
  // over the truck: the bucket pin is above the middle of the tipper bed
  assert.ok(Math.abs(ds.POSES.over.x - ds.BED_CX) < 20 && ds.POSES.over.y < ds.BED_TOP - 30);
  assert.ok(Math.abs(ds.POSES.dump.x - ds.BED_CX) < 20 && ds.POSES.dump.y < ds.BED_TOP - 30);
  // the dumped dirt starts over the bed
  const lip = ds.bucketPoint(ds.POSES.dump, -4, 20);
  assert.ok(lip.x > ds.TRUCK.x + 12 * ds.TRUCK.s && lip.x < ds.TRUCK.x + 160 * ds.TRUCK.s && lip.y < ds.BED_TOP);
});

test('digPose: follows the shrinking pile but never buries the bucket', () => {
  let prev = -Infinity;
  for (let k = 0; k <= 10; k++) {
    const p = ds.digPose(ds.pileScale(k, 10));
    assert.ok(p.y >= prev, 'digs a little lower as the pile goes down');
    assert.ok(p.y <= 216, 'bucket stays above the ground');
    assert.ok(!ds.solveArm(p.x - ds.P0.x, p.y - ds.P0.y).clamped);
    prev = p.y;
  }
});

test('bucketPoint: rotates the bucket drawing about its pin', () => {
  const p = ds.bucketPoint({ x: 10, y: 20, a: 90 }, 5, 0);
  assert.ok(near(p.x, 10) && near(p.y, 25));
  const q = ds.bucketPoint({ x: 0, y: 0, a: 0 }, 3, 4);
  assert.ok(near(q.x, 3) && near(q.y, 4));
});

test('lerpPose: straight blend of position and angle', () => {
  assert.deepEqual(ds.lerpPose({ x: 0, y: 10, a: -40 }, { x: 10, y: 30, a: 80 }, 0.5), { x: 5, y: 20, a: 20 });
});

// ---------------------------------------------------------------- dig site: truck and pile

test('moundPath draws the same mound as art.js dumptruck({ load })', () => {
  assert.equal(ds.moundPath(0), '');
  for (const load of [0.2, 0.4, 0.6, 0.8, 1, 1.5]) {
    const art = inner('dumptruck', { load });
    const d = art.match(/<g class="dt-load"><path d="([^"]+)"/)[1];
    assert.equal(ds.moundPath(load), d, `load ${load}`);
  }
});

test('pipLayout: one pip per scoop, inside the side panel, none touching', () => {
  for (const n of [3, 5, 10]) {
    const pips = ds.pipLayout(n);
    assert.equal(pips.length, n);
    for (const p of pips) {
      assert.ok(p.x - p.r >= 24 && p.x + p.r <= 148, `n=${n} fits across`);
      assert.ok(p.y - p.r >= 58 && p.y + p.r <= 96, `n=${n} fits down`);
    }
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) assert.ok(Math.hypot(pips[i].x - pips[j].x, pips[i].y - pips[j].y) > pips[i].r + pips[j].r);
  }
});

test('truck size comes from settings.countTo (3, 5 or 10), default 5', () => {
  assert.equal(ds.truckSize(3), 3);
  assert.equal(ds.truckSize('10'), 10);
  assert.equal(ds.truckSize(5), 5);
  for (const bad of [undefined, 0, 7, 'lots', null]) assert.equal(ds.truckSize(bad), 5);
});

test('pileScale: shrinks with every scoop and never runs out', () => {
  assert.equal(ds.pileScale(0, 5), 1);
  for (let k = 1; k <= 5; k++) assert.ok(ds.pileScale(k, 5) < ds.pileScale(k - 1, 5));
  assert.ok(ds.pileScale(5, 5) >= 0.4 && ds.pileScale(99, 5) === ds.pileScale(5, 5));
});

// ---------------------------------------------------------------- dig site: taps and the scoop loop

// A fake clock. Effects sleep on virtual time; run() fires events in time order and lets the
// crew's promise chains settle between them (setImmediate runs after every pending microtask).
function fakeClock() {
  const queue = [];
  let now = 0, seq = 0;
  const settle = () => new Promise((r) => setImmediate(r));
  const clock = {
    get now() {
      return now;
    },
    at(t, fn) {
      const ev = { t, fn, n: seq++ };
      queue.push(ev);
      queue.sort((a, b) => a.t - b.t || a.n - b.n);
      return ev;
    },
    cancel(ev) {
      const i = queue.indexOf(ev);
      if (i >= 0) queue.splice(i, 1);
    },
    sleep: (ms) => new Promise((r) => clock.at(now + ms, r)),
    async run() {
      await settle();
      while (queue.length) {
        const ev = queue.shift();
        now = ev.t;
        ev.fn();
        await settle();
      }
    },
  };
  return clock;
}

// The real crew (makeCrew) with stand-in effects that take the game's real step lengths.
// Every tap and scoop is logged with the crew's state at that moment.
function fakeDigSite({ countTo = 5, nextSize = countTo, goodbyeMs = 5200, arriveMs = 2400, failScoop = 0 } = {}) {
  const clock = fakeClock();
  const log = { taps: [], scoops: [], lands: [], goodbyes: 0, arrivals: 0, idles: 0, errors: [], hook: [] };
  let parked = true, scoopsTried = 0;
  const fx = {
    async scoop(count, of) {
      scoopsTried++;
      log.scoops.push(clock.now);
      if (!parked) log.errors.push(new Error('scooped while the trucks were changing'));
      if (count >= of) log.errors.push(new Error(`scoop ${count + 1} into a truck of ${of}`));
      if (scoopsTried === failScoop) throw new Error('effect failed');
      await clock.sleep(ds.SCOOP_MS);
    },
    land(n) {
      log.lands.push(n);
      return clock.sleep(300); // the spoken count
    },
    swingBack: (c) =>
      new Promise((resolve) => {
        const ev = clock.at(clock.now + ds.BACK_MS, () => {
          c.onQueue = null;
          resolve();
        });
        c.onQueue = () => {
          clock.cancel(ev);
          c.onQueue = null;
          resolve();
        };
      }),
    async goodbye() {
      parked = false;
      log.goodbyes++;
      await clock.sleep(goodbyeMs);
    },
    async arrive() {
      log.arrivals++;
      await clock.sleep(arriveMs);
      parked = true;
    },
    size: () => nextSize,
    engine() {},
    queued: (on) => log.hook.push(on),
    idle: () => log.idles++,
  };
  const crew = ds.makeCrew(countTo, fx, (fn) => fn().catch((e) => e.message !== 'effect failed' && log.errors.push(e)));
  const tapAt = (t) =>
    clock.at(t, () => {
      const before = { phase: crew.phase, count: crew.count, countTo: crew.countTo, inFlight: crew.inFlight, queued: crew.queued };
      log.taps.push({ t, ...before, act: crew.tap() });
    });
  return { clock, crew, log, tapAt };
}

const idleCrew = (crew) => crew.busy === false && crew.queued === false && crew.phase === 'idle' && crew.onQueue === null;

test('a scoop cycle takes about 3 s (out to the truck, then back to rest)', () => {
  assert.ok(ds.SCOOP_MS >= 2200 && ds.SCOOP_MS <= 3200, `${ds.SCOOP_MS} ms out`);
  assert.ok(ds.BACK_MS >= 300 && ds.BACK_MS <= 900, `${ds.BACK_MS} ms back`);
});

test('tapAction: a tap starts the digger or queues one more; only the goodbye, a waiting tap or a full truck turn it away', () => {
  const c = (o) => ({ busy: true, phase: 'scoop', count: 0, countTo: 5, inFlight: true, queued: false, ...o });
  assert.equal(ds.tapAction(c({ busy: false, phase: 'idle', inFlight: false })), 'start');
  assert.equal(ds.tapAction(c({})), 'queue', 'during a scoop');
  assert.equal(ds.tapAction(c({ count: 3 })), 'queue', 'during the 4th of 5');
  assert.equal(ds.tapAction(c({ count: 4 })), 'none', 'the scoop under way fills the truck');
  assert.equal(ds.tapAction(c({ queued: true })), 'none', 'at most one waits');
  assert.equal(ds.tapAction(c({ phase: 'return', count: 4, inFlight: false })), 'queue', 'during the swing back (fix1)');
  assert.equal(ds.tapAction(c({ phase: 'goodbye', count: 5, inFlight: false })), 'none', 'the goodbye');
  assert.equal(ds.tapAction(c({ phase: 'arrive', count: 0, inFlight: false })), 'queue', 'the new truck reversing in');
});

test('dig loop: one tap every 3.3 s gets a scoop every time and fills the truck (fix1 regression)', async () => {
  // QA's rhythm: each tap after the first lands while the arm swings back after "One!", "Two!"...
  const { clock, crew, log, tapAt } = fakeDigSite({ countTo: 5 });
  for (let i = 0; i < 5; i++) tapAt(1500 + i * 3300);
  await clock.run();
  assert.deepEqual(log.taps.map((x) => x.phase), ['idle', 'return', 'return', 'return', 'return']);
  assert.deepEqual(log.taps.map((x) => x.act), ['start', 'queue', 'queue', 'queue', 'queue']);
  assert.deepEqual(log.lands, [1, 2, 3, 4, 5]);
  assert.equal(log.goodbyes, 1, 'the full truck leaves (and gives its star)');
  assert.equal(log.arrivals, 1);
  assert.ok(idleCrew(crew) && crew.count === 0, 'resting by the new, empty truck');
  assert.deepEqual(log.errors, []);
});

test('dig loop: a tap during the swing back turns the arm straight round', async () => {
  const { clock, crew, log, tapAt } = fakeDigSite();
  const during = ds.SCOOP_MS + ds.BACK_MS / 2;
  tapAt(0);
  tapAt(during);
  await clock.run();
  assert.deepEqual(log.taps.map((x) => [x.phase, x.act]), [['idle', 'start'], ['return', 'queue']]);
  assert.deepEqual(log.scoops, [0, during], 'the next scoop starts at the tap, not after the swing');
  assert.deepEqual(log.lands, [1, 2]);
  assert.deepEqual(log.hook, [true, false], 'data-queued shows the wait and clears when it is taken');
  assert.ok(idleCrew(crew), 'nothing left queued');
  assert.equal(log.idles, 1);
});

test('dig loop: taps during a scoop queue exactly one more, which follows with no swing back', async () => {
  const { clock, log, tapAt } = fakeDigSite();
  for (const t of [0, 400, 900, 1600]) tapAt(t);
  await clock.run();
  assert.deepEqual(log.taps.map((x) => x.act), ['start', 'queue', 'none', 'none']);
  assert.deepEqual(log.scoops, [0, ds.SCOOP_MS]);
  assert.deepEqual(log.lands, [1, 2]);
});

test('dig loop: no scoop past a full truck; goodbye taps only bounce; a tap as the new truck reverses in digs once it parks', async () => {
  const S = ds.SCOOP_MS, goodbyeMs = 4000, arriveMs = 2400;
  const { clock, crew, log, tapAt } = fakeDigSite({ countTo: 3, nextSize: 5, goodbyeMs, arriveMs });
  tapAt(0); // scoop 1
  tapAt(1000); // queues scoop 2
  tapAt(S + 1000); // queues scoop 3
  tapAt(2 * S + 1000); // during the 3rd of 3: the truck will be full
  const full = 3 * S, goodbyeStarts = full + 300; // after "Three!"
  tapAt(goodbyeStarts + 1000); // during the goodbye
  const parks = goodbyeStarts + goodbyeMs + arriveMs;
  tapAt(parks - 1000); // while the new truck reverses in
  await clock.run();
  assert.deepEqual(log.taps.map((x) => x.act), ['start', 'queue', 'queue', 'none', 'none', 'queue']);
  assert.deepEqual(log.scoops, [0, S, 2 * S, parks]);
  assert.deepEqual(log.lands, [1, 2, 3, 1]);
  assert.equal(crew.countTo, 5, 'the new truck has the size from the settings');
  assert.ok(idleCrew(crew) && crew.count === 1);
  assert.deepEqual(log.errors, []);
});

test('dig loop: random tapping never loses a tap, never over-fills a truck and never leaves one waiting', async () => {
  for (let seed = 1; seed <= 60; seed++) {
    const rng = seeded(seed);
    const countTo = [3, 5, 10][seed % 3];
    const { clock, crew, log, tapAt } = fakeDigSite({ countTo });
    let t = 0;
    for (let i = 0; i < 45; i++) {
      t += 250 + Math.round(rng() * (rng() < 0.3 ? 9000 : 2500)); // bursts, steady taps and pauses
      tapAt(t);
    }
    await clock.run();
    const accepted = log.taps.filter((x) => x.act !== 'none');
    assert.equal(log.scoops.length, accepted.length, `seed ${seed}: one scoop for every tap that asked`);
    for (const x of log.taps) {
      if (x.act !== 'none') continue;
      const lastOfTruck = x.phase === 'scoop' && x.count + 1 >= x.countTo;
      assert.ok(x.phase === 'goodbye' || x.queued || lastOfTruck, `seed ${seed}: tap at ${x.t} in ${x.phase} was turned away`);
    }
    log.lands.forEach((n, i) => assert.equal(n, (i % countTo) + 1, `seed ${seed}: counts 1..${countTo}, truck after truck`));
    assert.equal(log.goodbyes, Math.floor(log.lands.length / countTo));
    assert.ok(idleCrew(crew), `seed ${seed}: resting at the end`);
    assert.equal(log.hook.at(-1) ?? false, false, `seed ${seed}: data-queued ends clear`);
    assert.deepEqual(log.errors, []);
  }
});

test('dig loop: if an effect fails, the crew still comes back to rest and the next tap digs', async () => {
  const { clock, crew, log, tapAt } = fakeDigSite({ failScoop: 1 });
  tapAt(0); // this scoop's effect throws
  tapAt(500);
  await clock.run();
  assert.deepEqual(log.taps.map((x) => x.act), ['start', 'start']);
  assert.deepEqual(log.lands, [1], 'the second tap still gets its scoop');
  assert.ok(idleCrew(crew));
  assert.deepEqual(log.errors, []);
});

// ---------------------------------------------------------------- car wash: counting out loud

// A voice like speech.js on the fake clock: one line at a time, and a new say() cancels the
// line still playing (which resolves early and is logged as cut). Lines take as long as
// QA's realistic model (qa/ux/make-steps.mjs): "One!" is 650 ms.
function fakeVoice(clock) {
  const realMs = (t) => 250 + 400 * t.split(/\s+/).length + 150 * Math.max(0, (t.match(/[,!?.]/g) || []).length - 1);
  const log = [];
  let cur = null;
  const say = (text) =>
    new Promise((resolve) => {
      if (cur) {
        clock.cancel(cur.ev);
        cur.rec.cut = clock.now - cur.rec.t;
        cur.resolve();
      }
      const rec = { text, t: clock.now, ms: realMs(text) };
      log.push(rec);
      const me = { rec, resolve };
      me.ev = clock.at(clock.now + rec.ms, () => {
        rec.end = clock.now;
        if (cur === me) cur = null;
        resolve();
      });
      cur = me;
    });
  return { say, log };
}

test('counting (fix2 regression): sparkles tapped 430 ms apart are counted One to Five in full, in order', async () => {
  const clock = fakeClock();
  const voice = fakeVoice(clock);
  const q = cw.makeLineQueue(voice.say);
  let drainedAt = null;
  clock.at(0, () => voice.say('All clean! Tap the sparkles!')); // the step's instruction
  for (let n = 1; n <= 5; n++) clock.at(427 + (n - 1) * 430, () => q.push(cw.countWord(n)));
  clock.at(427 + 4 * 430 + 1, () => q.drained().then(() => (drainedAt = clock.now)));
  await clock.run();
  const counts = voice.log.filter((l) => /^(One|Two|Three|Four|Five)!$/.test(l.text));
  assert.deepEqual(counts.map((l) => l.text), ['One!', 'Two!', 'Three!', 'Four!', 'Five!']);
  for (const l of counts) assert.equal(l.cut, undefined, `${l.text} is never cut off`);
  for (let i = 1; i < counts.length; i++) assert.equal(counts[i].t, counts[i - 1].end, 'each count follows the one before');
  assert.equal(counts[0].t, 427, '"One!" follows its tap at once (it may cut the instruction)');
  assert.equal(drainedAt, counts[4].end, 'drained() waits for "Five!" before the praise');
  assert.equal(q.busy, false);
});

test('counting: the fake voice really cuts lines that talk over each other (the old behaviour)', async () => {
  const clock = fakeClock();
  const voice = fakeVoice(clock);
  for (let n = 1; n <= 5; n++) clock.at((n - 1) * 430, () => voice.say(cw.countWord(n)));
  await clock.run();
  assert.equal(voice.log.filter((l) => l.cut !== undefined).length, 4, '"On- Tw- Thr- Fo- Five!"');
});

test('line queue: a line pushed just as the queue runs dry is still said', async () => {
  for (let depth = 0; depth <= 8; depth++) {
    const said = [];
    let q;
    const say = (text) => {
      said.push(text);
      const p = Promise.resolve();
      if (text === 'A') {
        // push from a chain of microtasks of every length, to land in each gap of the loop
        let c = p;
        for (let i = 0; i < depth; i++) c = c.then(() => {});
        c.then(() => q.push('late'));
      }
      return p;
    };
    q = cw.makeLineQueue(say);
    q.push('A');
    for (let i = 0; i < 40; i++) await Promise.resolve();
    await q.drained();
    assert.deepEqual(said, ['A', 'late'], `depth ${depth}`);
    assert.equal(q.busy, false);
  }
});

test('line queue: maxWaiting drops extra chatter; the game ending drops the rest quietly', async () => {
  const clock = fakeClock();
  const voice = fakeVoice(clock);
  const q = cw.makeLineQueue(voice.say);
  clock.at(0, () => q.push('Scrub, scrub, scrub!'));
  clock.at(10, () => {
    assert.equal(q.push('Wash the wheels!', 2), true);
    assert.equal(q.push('Clean wheels!', 2), true);
    assert.equal(q.push('Too much!', 2), false, 'two already waiting');
    assert.equal(q.push(''), false);
  });
  await clock.run();
  assert.deepEqual(voice.log.map((l) => l.text), ['Scrub, scrub, scrub!', 'Wash the wheels!', 'Clean wheels!']);

  // a say() that throws (Cancelled when the game ends): the queue stops and empties
  const said = [];
  const swallow = (fn) => fn().catch(() => {});
  const q2 = cw.makeLineQueue(async (t) => {
    said.push(t);
    if (t === 'Two!') throw new Error('cancelled');
  }, swallow);
  for (const t of ['One!', 'Two!', 'Three!']) q2.push(t);
  await q2.drained();
  assert.deepEqual(said, ['One!', 'Two!']);
  assert.equal(q2.busy, false);
  q2.push('Four!');
  await q2.drained();
  assert.deepEqual(said, ['One!', 'Two!', 'Four!'], 'and starts afresh if pushed again');
});

// ---------------------------------------------------------------- bubbles

test('bubbleItems: pictures from Diggers, Things that go, Tools and Animals', () => {
  const items = bb.bubbleItems();
  assert.ok(items.length >= 20);
  const ids = new Set(bb.SOURCE_PACKS.flatMap((id) => packById(id).items.map((it) => `${id}:${it.id}`)));
  for (const it of items) {
    assert.ok(it.e || (it.svg && ART[it.svg]), `${it.id} has a picture`);
    assert.ok(typeof it.word === 'string' && it.word.length);
  }
  assert.equal(items.length, ids.size, 'every item of the four packs');
  assert.deepEqual(bb.bubbleItems(() => undefined), [], 'copes with a missing pack');
});

test('wordFor: the word, capitalised, with a bang', () => {
  assert.equal(bb.wordFor({ word: 'digger' }), 'Digger!');
  assert.equal(bb.wordFor({ word: 'fire engine' }), 'Fire engine!');
});

test('bubbleSize: 26 to 34% of the short side, big enough for small fingers on a phone', () => {
  const rng = seeded(5);
  for (let i = 0; i < 200; i++) {
    for (const [w, hh] of [[384, 832], [832, 384]]) {
      const s = bb.bubbleSize(w, hh, rng);
      assert.ok(s >= Math.floor(384 * 0.26) && s <= Math.ceil(384 * 0.34));
      assert.ok(s >= 96, 'at least 96 px');
    }
  }
});

test('makeDeck: every item once per round, and never the same twice in a row', () => {
  const items = ['a', 'b', 'c', 'd', 'e'];
  const draw = bb.makeDeck(items, seeded(9));
  let prev = null;
  for (let round = 0; round < 200; round++) {
    const seen = new Set();
    for (let i = 0; i < items.length; i++) {
      const it = draw();
      assert.notEqual(it, prev);
      seen.add(it);
      prev = it;
    }
    assert.equal(seen.size, items.length);
  }
  const one = bb.makeDeck(['x']);
  assert.equal(one(), 'x');
  assert.equal(one(), 'x');
});

test('spawnX: inside the screen (with room to sway) and away from the last bubbles', () => {
  const rng = seeded(13);
  for (let i = 0; i < 300; i++) {
    const x = bb.spawnX(384, 120, [], rng);
    assert.ok(x >= 24 && x <= 384 - 120 - 24);
  }
  let far = 0;
  for (let i = 0; i < 200; i++) if (Math.abs(bb.spawnX(832, 110, [40], rng) - 40) > 150) far++;
  assert.ok(far > 180, 'mostly well away from the last one');
  assert.equal(bb.spawnX(100, 120, [], () => 0.5), 24, 'a too-narrow screen still gives a sane x');
});

test('riseMs: a gentle float across the screen', () => {
  const rng = seeded(21);
  for (let i = 0; i < 100; i++) {
    const ms = bb.riseMs(832, 120, rng);
    assert.ok(ms > 8000 && ms < 15000, `${ms}`);
  }
  assert.ok(bb.MAX_ON_SCREEN === 9 && bb.SPAWN_MS === 900 && bb.GOLD_EVERY === 10);
});

// ---------------------------------------------------------------- source rules (CONTRACT 0, 5)

const SOURCES = ['carwash', 'digsite', 'bubbles'].map((n) => [n, readFileSync(new URL(`../web/js/games/${n}.js`, import.meta.url), 'utf8')]);
const CSS = readFileSync(new URL('../web/css/play.css', import.meta.url), 'utf8');

test('game sources: no style attributes, no eval, no network, no inline handlers', () => {
  for (const [name, src] of SOURCES) {
    assert.doesNotMatch(src, /style\s*=\s*["'`]/i, `${name}: no style="" markup`);
    assert.doesNotMatch(src, /\beval\s*\(|new Function\s*\(/, `${name}: no eval`);
    assert.doesNotMatch(src, /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/, `${name}: no network`);
    assert.doesNotMatch(src, /https?:\/\//, `${name}: no URLs`);
    assert.doesNotMatch(src, /\son[a-z]+\s*=\s*["']/i, `${name}: no on*= attributes in markup`);
    assert.doesNotMatch(src, /javascript:/i, `${name}: no javascript: URLs`);
    assert.doesNotMatch(src, /localStorage|indexedDB|document\.body|document\.querySelector/, `${name}: stays inside ctx.root`);
  }
});

test('car wash source: counts go through the line queue, never straight to a cutting say (fix2)', () => {
  const src = SOURCES.find(([n]) => n === 'carwash')[1];
  assert.doesNotMatch(src, /(line|say)\(\s*countWord/, 'no count said with line() or say()');
  assert.match(src, /chat\.push\(\{ text: countWord\(n\) \}\)/);
  assert.match(src, /await chat\.drained\(\)/, 'the praise waits for the counts');
});

test('game sources: timers and listeners go through the scope', () => {
  for (const [name, src] of SOURCES) {
    assert.doesNotMatch(src, /[^.\w]setTimeout\s*\(|[^.\w]setInterval\s*\(|requestAnimationFrame\s*\(/, `${name}: no raw timers`);
    assert.doesNotMatch(src, /[^.\w]addEventListener\s*\(/, `${name}: listeners via scope.on`);
  }
});

test('play.css: only .cw-, .ds- and .bb- classes, z-index below 20, no imports or URLs', () => {
  const body = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const classes = [...body.matchAll(/\.(-?[a-zA-Z_][\w-]*)/g)].map((m) => m[1]).filter((c) => !/^\d/.test(c));
  // decimals like .5 never start with a letter, so every match here is a class name
  for (const c of classes) assert.match(c, /^(cw|ds|bb)-/, `class .${c}`);
  for (const m of body.matchAll(/z-index\s*:\s*(-?\d+)/g)) assert.ok(+m[1] < 20, `z-index ${m[1]}`);
  assert.doesNotMatch(body, /@import|url\(/);
});
