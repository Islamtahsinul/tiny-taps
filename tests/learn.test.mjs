// Behaviour of the learning model (web/js/learn.js, frozen). A failing case here is a design
// question, not a reason to edit learn.js.
// The end of the file also covers the pure parts of games/find.js (LEARN): its timings and
// what a wrong tap says and plays.
// Run: node --test "tests/*.test.mjs"

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KNOWN_STREAK, START_WORDS, MIN_CHOICES, newPackState, normalise, status, pool, pickTarget, pickChoices, record, summary,
} from '../web/js/learn.js';

const IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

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

const hit = (ps, id, max = 4, ids = IDS) => record(ps, ids, id, { firstTry: true }, max);
const miss = (ps, id, max = 4, ids = IDS) => record(ps, ids, id, { firstTry: false }, max);

test('constants match the model described in learn.js', () => {
  assert.equal(KNOWN_STREAK, 3);
  assert.equal(START_WORDS, 3);
  assert.equal(MIN_CHOICES, 2);
});

test('a new pack opens 3 words with 2 pictures, and never more words than it has', () => {
  const ps = newPackState(IDS.length);
  assert.equal(ps.unlocked, 3);
  assert.equal(ps.choices, 2);
  assert.equal(ps.rounds, 0);
  assert.equal(ps.sinceUnlock, 0);
  assert.deepEqual(ps.recent, []);
  assert.deepEqual(ps.items, {});
  assert.equal(newPackState(2).unlocked, 2);
  assert.equal(newPackState(1).unlocked, 1);
  assert.equal(newPackState(0).unlocked, 1, 'always at least one');
  assert.equal(newPackState(5, 99).unlocked, 5, 'Family opens every photo');
  assert.deepEqual(pool(newPackState(IDS.length), IDS), ['a', 'b', 'c']);
});

test('status: new, then learning once seen, known after 3 first-try answers in a row', () => {
  assert.equal(status(undefined), 'new');
  assert.equal(status(null), 'new');
  assert.equal(status({ seen: 0, streak: 0 }), 'new');
  const ps = newPackState(IDS.length);
  hit(ps, 'a');
  assert.equal(status(ps.items.a), 'learning');
  hit(ps, 'a');
  assert.equal(status(ps.items.a), 'learning');
  hit(ps, 'a');
  assert.equal(status(ps.items.a), 'known');
  hit(ps, 'a');
  assert.equal(status(ps.items.a), 'known');
  miss(ps, 'a');
  assert.equal(status(ps.items.a), 'learning', 'one miss drops a word back to learning');
  assert.equal(ps.items.a.streak, 0);
  assert.deepEqual(
    { seen: ps.items.a.seen, hits: ps.items.a.hits, misses: ps.items.a.misses },
    { seen: 5, hits: 4, misses: 1 },
  );
});

test('record: assisted counts as a miss even on the first tap; rounds and last are tracked', () => {
  const ps = newPackState(IDS.length);
  record(ps, IDS, 'b', { firstTry: true, assisted: true }, 4, 1234);
  assert.deepEqual(ps.items.b, { seen: 1, hits: 0, misses: 1, streak: 0, last: 1234 });
  record(ps, IDS, 'b', { firstTry: false }, 4, 5678);
  assert.equal(ps.items.b.last, 5678);
  assert.equal(ps.rounds, 2);
  assert.deepEqual(ps.recent, [false, false]);
  for (let i = 0; i < 10; i++) hit(ps, 'c');
  assert.ok(ps.recent.length <= 6, 'recent keeps at most 6 results');
});

test('unlock: one more word once most open words are known', () => {
  const ps = newPackState(IDS.length);
  for (let i = 0; i < 3; i++) assert.equal(hit(ps, 'a').unlocked, null);
  hit(ps, 'b');
  hit(ps, 'b');
  const ev = hit(ps, 'b'); // a and b known: 2 of 3 >= ceil(3 * 0.6)
  assert.equal(ev.unlocked, 'd', 'the next word in pack order opens');
  assert.equal(ps.unlocked, 4);
  assert.equal(ps.sinceUnlock, 0);
  assert.deepEqual(pool(ps, IDS), ['a', 'b', 'c', 'd']);
  // with 4 open, 3 must be known (ceil(2.4))
  assert.equal(hit(ps, 'a').unlocked, null);
  for (let i = 0; i < 2; i++) assert.equal(hit(ps, 'c').unlocked, null);
  assert.equal(hit(ps, 'c').unlocked, 'e');
});

test('unlock: after 12 rounds there is always something new, even with no known words', () => {
  const ps = newPackState(IDS.length);
  const opened = [];
  for (let i = 1; i <= 36; i++) {
    const ev = miss(ps, IDS[i % 3]);
    if (ev.unlocked) opened.push([i, ev.unlocked]);
  }
  assert.deepEqual(opened, [[12, 'd'], [24, 'e'], [36, 'f']]);
});

test('unlock: stops at the end of the pack', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const ps = newPackState(ids.length);
  let opened = 0;
  for (let i = 0; i < 100; i++) if (record(ps, ids, ids[i % 4], { firstTry: true }, 4).unlocked) opened++;
  assert.equal(opened, 1);
  assert.equal(ps.unlocked, 4);
  assert.equal(pool(ps, ids).length, 4);
});

test('unlock pacing: a child who always gets it right opens a word every 6 to 12 rounds, in order', () => {
  for (let seed = 1; seed <= 25; seed++) {
    const rng = seeded(seed);
    const ps = newPackState(IDS.length);
    let last = null;
    let since = 0;
    const order = [];
    for (let round = 0; round < 200 && ps.unlocked < IDS.length; round++) {
      const t = pickTarget(ps, IDS, rng, last);
      last = t;
      since++;
      const ev = hit(ps, t);
      if (ev.unlocked) {
        assert.ok(since >= 2 * KNOWN_STREAK || order.length > 0, `seed ${seed}: first unlock after ${since} rounds`);
        assert.ok(since <= 12, `seed ${seed}: ${since} rounds without a new word`);
        order.push(ev.unlocked);
        since = 0;
      }
    }
    assert.deepEqual(order, IDS.slice(START_WORDS), `seed ${seed}: words open in pack order`);
  }
});

test('choices: up one after 4 first-try answers in a row, capped by the setting and the pack', () => {
  const ps = newPackState(IDS.length);
  const evs = [];
  for (let i = 0; i < 4; i++) evs.push(hit(ps, IDS[i % 3]));
  assert.deepEqual(evs.map((e) => e.moreChoices), [false, false, false, true]);
  assert.equal(ps.choices, 3);
  assert.deepEqual(ps.recent, [], 'the streak starts again after a change');
  for (let i = 0; i < 4; i++) hit(ps, IDS[i % 3]);
  assert.equal(ps.choices, 4);
  for (let i = 0; i < 8; i++) assert.equal(hit(ps, IDS[i % 3]).moreChoices, false);
  assert.equal(ps.choices, 4, 'never more than maxChoices');

  const capped = newPackState(IDS.length);
  for (let i = 0; i < 12; i++) hit(capped, IDS[i % 3], 3);
  assert.equal(capped.choices, 3, 'maxChoices 3');

  const two = newPackState(2);
  for (let i = 0; i < 12; i++) record(two, ['x', 'y'], i % 2 ? 'x' : 'y', { firstTry: true }, 4);
  assert.equal(two.choices, 2, 'never more pictures than the pack has');
});

test('choices: a broken streak does not count', () => {
  const ps = newPackState(IDS.length);
  hit(ps, 'a');
  hit(ps, 'b');
  hit(ps, 'c');
  miss(ps, 'a');
  hit(ps, 'b');
  assert.equal(ps.choices, 2);
  hit(ps, 'c');
  hit(ps, 'a');
  assert.equal(hit(ps, 'b').moreChoices, true, 'four in a row after the miss');
});

test('choices: down one after 2 misses in a row, never below 2', () => {
  const ps = newPackState(IDS.length);
  ps.choices = 4;
  miss(ps, 'a');
  const ev = miss(ps, 'b');
  assert.equal(ev.fewerChoices, true);
  assert.equal(ps.choices, 3);
  assert.deepEqual(ps.recent, []);
  assert.equal(miss(ps, 'a').fewerChoices, false, 'one miss after a change is not enough');
  assert.equal(miss(ps, 'a').fewerChoices, true);
  assert.equal(ps.choices, 2);
  for (let i = 0; i < 6; i++) assert.equal(miss(ps, 'a').fewerChoices, false);
  assert.equal(ps.choices, 2, 'never below MIN_CHOICES');
});

test('choices: lowering the maxChoices setting pulls choices down at the next answer', () => {
  const ps = newPackState(IDS.length);
  ps.choices = 4;
  hit(ps, 'a', 2);
  assert.equal(ps.choices, 2);
});

test('pickChoices: never duplicates, always includes the target, right number of pictures', () => {
  const rng = seeded(7);
  for (let trial = 0; trial < 3000; trial++) {
    const n = 1 + Math.floor(rng() * 9);
    const ids = Array.from({ length: n }, (_, i) => `w${i}`);
    const ps = newPackState(n);
    ps.unlocked = 1 + Math.floor(rng() * n);
    ps.choices = 2 + Math.floor(rng() * 3);
    const max = 2 + Math.floor(rng() * 3);
    const target = pickTarget(ps, ids, rng);
    const got = pickChoices(ps, ids, target, rng, max);
    const where = `n=${n} unlocked=${ps.unlocked} choices=${ps.choices} max=${max}`;
    assert.equal(new Set(got).size, got.length, `${where}: duplicate in ${got}`);
    assert.ok(got.includes(target), `${where}: target ${target} missing from ${got}`);
    assert.equal(got.length, Math.max(1, Math.min(ps.choices, max, n)), `${where}: count`);
    assert.ok(got.every((id) => ids.includes(id)), `${where}: unknown id`);
    assert.ok(pool(ps, ids).includes(target), `${where}: target must be an open word`);
  }
});

test('pickChoices: other pictures come from the open words first', () => {
  const rng = seeded(3);
  const ps = newPackState(IDS.length);
  ps.unlocked = 4;
  ps.choices = 3;
  for (let i = 0; i < 200; i++) {
    const got = pickChoices(ps, IDS, 'a', rng, 4);
    assert.ok(got.every((id) => ['a', 'b', 'c', 'd'].includes(id)), `locked word shown: ${got}`);
  }
  ps.unlocked = 3;
  ps.choices = 4; // more pictures than open words: one locked word fills the gap
  for (let i = 0; i < 200; i++) {
    const got = pickChoices(ps, IDS, 'b', rng, 4);
    assert.ok(['a', 'b', 'c'].every((id) => got.includes(id)), `all open words shown: ${got}`);
    assert.equal(got.length, 4);
  }
});

test('pickChoices: the target lands in every position over time', () => {
  const rng = seeded(11);
  const ps = newPackState(IDS.length);
  ps.unlocked = 4;
  ps.choices = 4;
  const at = new Set();
  for (let i = 0; i < 300; i++) at.add(pickChoices(ps, IDS, 'c', rng, 4).indexOf('c'));
  assert.deepEqual([...at].sort(), [0, 1, 2, 3]);
});

test('pickTarget: only open words, no immediate repeat, learning words come up most', () => {
  const rng = seeded(5);
  const ps = newPackState(IDS.length);
  for (let i = 0; i < 500; i++) {
    const last = IDS[i % 3];
    const t = pickTarget(ps, IDS, rng, last);
    assert.ok(['a', 'b', 'c'].includes(t), `locked target ${t}`);
    assert.notEqual(t, last, 'no immediate repeat');
  }
  const one = newPackState(1);
  assert.equal(pickTarget(one, ['solo'], rng, 'solo'), 'solo', 'a one-word pack may repeat');

  for (let i = 0; i < 3; i++) hit(ps, 'a'); // a known
  hit(ps, 'b'); // b learning, c new
  const counts = { a: 0, b: 0, c: 0 };
  for (let i = 0; i < 8000; i++) counts[pickTarget(ps, IDS, rng)]++;
  assert.ok(counts.b > counts.c && counts.c > counts.a, `weights learning > new > known: ${JSON.stringify(counts)}`);
  assert.ok(counts.a > 0, 'known words still come back');
});

test('summary: every word exactly once, by status, unopened words locked', () => {
  const ps = newPackState(IDS.length);
  ps.unlocked = 4;
  ps.items = {
    a: { seen: 3, hits: 3, misses: 0, streak: 3, last: 1 },
    b: { seen: 2, hits: 1, misses: 1, streak: 1, last: 1 },
    c: { seen: 1, hits: 0, misses: 1, streak: 0, last: 1 },
    f: { seen: 4, hits: 4, misses: 0, streak: 4, last: 1 }, // locked again (pack reordered)
  };
  const s = summary(ps, IDS);
  assert.deepEqual(s, { known: ['a', 'f'], learning: ['b', 'c'], new: ['d'], locked: ['e', 'g'] });
  const all = [...s.known, ...s.learning, ...s.new, ...s.locked].sort();
  assert.deepEqual(all, [...IDS].sort());

  const fresh = summary(newPackState(IDS.length), IDS);
  assert.deepEqual(fresh, { known: [], learning: [], new: ['a', 'b', 'c'], locked: ['d', 'e', 'f', 'g'] });
});

test('summary: a pack never played lists every word as locked', () => {
  // Documented behaviour: with no saved state nothing has been opened yet.
  assert.deepEqual(summary(undefined, ['a', 'b']), { known: [], learning: [], new: [], locked: ['a', 'b'] });
});

test('normalise: repairs missing, broken and outdated saves', () => {
  assert.deepEqual(normalise(null, 7), newPackState(7));
  assert.deepEqual(normalise('junk', 7), newPackState(7));
  const broken = normalise({ unlocked: 'lots', choices: 'x', recent: 'no', items: null, rounds: 4 }, 7);
  assert.equal(broken.unlocked, 3);
  assert.equal(broken.choices, 2);
  assert.deepEqual(broken.recent, []);
  assert.deepEqual(broken.items, {});
  assert.equal(broken.rounds, 4, 'good fields survive');
  assert.equal(broken.sinceUnlock, 0, 'missing fields get defaults');

  const shrunk = normalise({ unlocked: 9, choices: 4, recent: [true, true, true, true, true, true, true, false] }, 5);
  assert.equal(shrunk.unlocked, 5, 'never more open words than the pack has');
  assert.equal(shrunk.recent.length, 6);
  assert.equal(shrunk.recent[5], false, 'keeps the newest results');

  assert.equal(normalise({ unlocked: 2 }, 5, 99).unlocked, 5, 'a new family photo opens straight away');
  const items = { a: { seen: 1, hits: 1, misses: 0, streak: 1, last: 9 } };
  assert.equal(normalise({ unlocked: 4, items }, 7).items, items, 'word stats are kept');
});

test('pickChoices and record work on a normalised save straight away', () => {
  const ps = normalise({ unlocked: 3, choices: 3, items: {} }, IDS.length);
  const rng = seeded(9);
  const t = pickTarget(ps, IDS, rng);
  const got = pickChoices(ps, IDS, t, rng);
  assert.equal(got.length, 3, 'maxChoices defaults to 4');
  assert.deepEqual(Object.keys(record(ps, IDS, t, { firstTry: true })).sort(), ['fewerChoices', 'moreChoices', 'unlocked']);
});

// ---------------------------------------------------------------- find.js: pure parts
// games/find.js runs in the browser, but its timings and its wrong-tap plan are pure and
// exported, so the fix-round decisions (UX review findings 2, 4 and 10) are pinned here.

const { TIMING, wrongTap } = await import('../web/js/games/find.js');
const { PACKS, familyItems, thatFor } = await import('../web/js/packs.js');
const { SFX_NAMES } = await import('../web/js/sfx.js');

// Phone speech timing, the same model as the UX review (qa/ux/make-steps.mjs): 250 ms to start,
// 400 ms a word, 150 ms for each pause mark after the first.
const words = (line) => String(line).trim().split(/\s+/).length;
const speakMs = (line) => 250 + 400 * words(line) + 150 * Math.max(0, (String(line).match(/[,!?.]/g) || []).length - 1);

const FIND_PACKS = PACKS.filter((p) => p.kind === 'find');
const DIGGERS = PACKS.find((p) => p.id === 'diggers');
const digger = (id) => DIGGERS.items.find((it) => it.id === id);
const itemsOf = (p) => (p.family ? familyItems([{ id: 'f1', name: 'Mummy' }, { id: 'f2', name: 'Grandad' }, { id: 'f3', name: 'Jo' }], () => 'blob:x') : p.items);

test('find.js: the "your turn" pause gives a toddler learning to talk time to try (3.5 to 5 s)', () => {
  assert.ok(TIMING.turn >= 3500 && TIMING.turn <= 5000, `turn pause ${TIMING.turn} ms`);
  assert.ok(Object.isFrozen(TIMING));
  // the idle hints keep their CONTRACT 7 times
  assert.deepEqual([TIMING.hint1, TIMING.hint2, TIMING.answer], [7000, 15000, 26000]);
});

test('find.js: a wrong tap names the tapped picture, then asks again at once, with no fun line', () => {
  let pairs = 0;
  for (const pack of FIND_PACKS) {
    const items = itemsOf(pack);
    for (const tapped of items) {
      for (const target of items) {
        if (tapped === target) continue;
        pairs++;
        const where = `${pack.id}: tapped ${tapped.word}, asked for ${target.word}`;
        const plan = wrongTap(pack, tapped, target, 1);
        assert.equal(plan.lines.length, 2, where);
        const [that, ask] = plan.lines;
        assert.equal(that, thatFor(pack, tapped), where);
        assert.ok(that.toLowerCase().includes(tapped.word.toLowerCase()), `${where}: names what was tapped`);
        assert.ok(ask.toLowerCase().includes(target.word.toLowerCase()), `${where}: asks for the answer again`);
        for (const line of plan.lines) {
          assert.notEqual(line, tapped.sound, `${where}: the wrong picture's fun line is the right answer's reward`);
          assert.ok(words(line) <= 8, `${where}: "${line}" is short`);
        }
        // the asked-for word comes back quickly, and the whole lesson stays short
        assert.ok(speakMs(that) <= 2000, `${where}: the question starts ${speakMs(that)} ms after the tap`);
        assert.ok(speakMs(that) + speakMs(ask) <= 4000, `${where}: ${speakMs(that) + speakMs(ask)} ms of talk`);
        // the same, steady question every time (it is not a random pick)
        assert.deepEqual(wrongTap(pack, tapped, target, 3).lines, plan.lines, where);
      }
    }
  }
  assert.ok(pairs > 1000, `checked ${pairs} pairs`);
  assert.deepEqual(wrongTap(DIGGERS, digger('tractor'), digger('digger'), 1).lines, ["That's the tractor.", "Where's the digger?"]);
});

test('find.js: a wrong tap sounds like the thing tapped (or a soft touch), never a "wrong" tone', () => {
  for (const pack of FIND_PACKS) {
    const items = itemsOf(pack);
    const target = items[0];
    for (const tapped of items.slice(1)) {
      const { sfx } = wrongTap(pack, tapped, target, 1);
      assert.ok(SFX_NAMES.includes(sfx), `${pack.id}/${tapped.id}: ${sfx} is an sfx.js effect`);
      assert.notEqual(sfx, 'boop', 'the falling boop sounds like "wrong"');
      assert.equal(sfx, tapped.sfx || 'tap', `${pack.id}/${tapped.id}`);
      assert.equal(wrongTap(pack, tapped, target, 2, true).sfx, 'tap', 'the same tile hammered gets only the soft touch sound');
    }
  }
});

test('find.js: a wrong tap points at the answer from the first miss, and makes it glow from the second', () => {
  const cue = (n) => {
    const plan = wrongTap(DIGGERS, digger('tractor'), digger('digger'), n);
    return [plan.nudge, plan.glow];
  };
  assert.deepEqual(cue(1), [true, false], 'first miss: the answer hops');
  for (const n of [2, 3, 7]) assert.deepEqual(cue(n), [true, true], `miss ${n}: it hops and glows`);
});
