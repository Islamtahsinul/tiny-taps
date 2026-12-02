#!/usr/bin/env node
// Tiny Taps end-to-end QA (QA team). Starts serve.py, plays the real app with tools/drive.mjs
// as a typical Android phone in portrait and then landscape, stops the server and prints a pass/fail
// table. Exit code 0 when every check passes, 1 when any fails, 2 when the run couldn't start.
//
//   node tools/qa.mjs [--port 8797] [--only portrait|landscape] [--shots] [--reduced-motion]
//                     [--browser chrome|edge] [--reports qa/reports]
//
// One scripted visit per orientation, at a toddler's pace, all by taps:
//   Start -> Home (D-04 order, sizes) -> every pack opens, speaks and goes Home -> a full
//   car wash -> one full Dig Site truck (taps during the arm's swing back and mid-scoop) ->
//   10 bubble pops and the golden bubble -> 5 "Where's the ...?" rounds in Diggers and in
//   Animals with wrong taps -> the grown-ups' gate (short press ignored, 3 s hold opens) ->
//   the service worker's cache -> an offline reload that still plays -> the session limit
//   ends a game on Sleep -> Sleep survives a reload -> "5 more minutes" unlocks it.
// Checked: what was said (window.__spoken from drive.mjs's voice stub), stars, game hooks,
// and drive.mjs's report: no console errors, exceptions, CSP violations, failed requests or
// HTTP >= 400, and no Chrome profile left behind.
//
// Everything is synchronised with waitFor on the app's own QA hooks (CONTRACT, status files);
// the only fixed waits are a child's pauses between taps and the "nothing happens" checks.
// --shots takes 3 screenshots per orientation into qa/shots/qa (D-12: at most 6 per run).
// Reports (drive.mjs JSON plus the checks) are written to qa/reports/qa-<view>.json.

import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith('--')) continue;
  const k = argv[i].slice(2);
  const next = argv[i + 1];
  if (next !== undefined && !next.startsWith('--')) {
    args[k] = next;
    i++;
  } else args[k] = true;
}
const PORT = +(args.port || 8797);
const BASE = `http://127.0.0.1:${PORT}/`;
const VIEWS = args.only ? [String(args.only)] : ['portrait', 'landscape'];
const REPORTS = resolve(ROOT, String(args.reports || 'qa/reports'));
const SHOTS = resolve(ROOT, 'qa/shots/qa');
const WIN = process.platform === 'win32';
const DRIVE_LIMIT_MS = 12 * 60 * 1000; // one orientation normally takes 3 to 5 minutes
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const VERSION = read('VERSION').trim();
const CACHE = `tinytaps-${VERSION}`;
const ASSETS = (/const ASSETS = \[([\s\S]*?)\];/.exec(read('web/sw.js')) || ['', ''])[1].match(/'[^']*'/g) || [];
const packs = await import(pathToFileURL(join(ROOT, 'web/js/packs.js')).href);
const { PACKS, packById, thatFor, yesFor } = packs;
const HOME_ORDER = PACKS.filter((p) => !p.family).map((p) => p.id); // D-04, Family needs 2+ photos
const FIND_PACKS = ['diggers', 'animals'];
const ROUNDS = 5;
const WRONG_ROUNDS = new Set([1, 3, 5]); // a wrong tap first in these rounds
const COUNT = ['One!', 'Two!', 'Three!', 'Four!', 'Five!'];

for (const v of VIEWS) {
  if (!['portrait', 'landscape'].includes(v)) {
    console.error(`--only must be portrait or landscape, not ${v}`);
    process.exit(2);
  }
}

// ================================================================ in-page snippets
// All of them only read the page or mark an element for the next tap (data-qa-*); none of
// them changes what the app does, except the two store.js settings noted where they're used.

const js = (s) => JSON.stringify(s);

// Counts stars as they're earned (body[data-stars] going up; the reset after a celebration
// isn't a star) and records any line speechSynthesis.cancel() cut off mid-way, with the next
// line said. Installed again after every reload.
const OBSERVE = `(() => {
  if (window.__qaObs) return 'already';
  const o = (window.__qaObs = { stars: 0, cuts: [], marks: {} });
  new MutationObserver((recs) => {
    const vals = recs.map((r) => +r.oldValue || 0).concat(+document.body.dataset.stars || 0);
    for (let i = 1; i < vals.length; i++) if (vals[i] > vals[i - 1]) o.stars += vals[i] - vals[i - 1];
  }).observe(document.body, { attributes: true, attributeFilter: ['data-stars'], attributeOldValue: true });
  const ss = window.speechSynthesis;
  if (ss && typeof ss.cancel === 'function' && typeof ss.speak === 'function') {
    const oc = ss.cancel, os = ss.speak;
    ss.cancel = function () { if (this._u) o.cuts.push({ text: this._u.text, screen: document.body.dataset.screen, at: Math.round(performance.now()), by: null }); return oc.apply(this, arguments); };
    ss.speak = function (u) { const l = o.cuts[o.cuts.length - 1]; if (l && l.by === null && performance.now() - l.at < 1500) l.by = u.text; return os.apply(this, arguments); };
  }
  return 'installed';
})()`;

// segment marks: what was said and how many stars were earned since mark(name)
const mark = (name) => `(() => { const o = window.__qaObs; o.marks[${js(name)}] = { i: (window.__spoken || []).length, s: o.stars }; return o.marks[${js(name)}]; })()`;
const since = (name) => `(() => { const o = window.__qaObs, m = o.marks[${js(name)}]; return { said: (window.__spoken || []).slice(m.i), stars: o.stars - m.s }; })()`;
const saidSince = (name, re) => `(() => { const m = window.__qaObs.marks[${js(name)}]; const sp = (window.__spoken || []).slice(m.i); return sp.find((x) => ${re}.test(x)) || false; })()`;
const starsSince = (name, n) => `window.__qaObs.stars - window.__qaObs.marks[${js(name)}].s >= ${n}`;

const screenIs = (s) => `document.body.dataset.screen === ${js(s)}`;
const settled = (sel) => `(() => { const els = [...document.querySelectorAll(${js(sel)})]; return els.length > 0 && els.every((e) => !e.getAnimations().some((a) => a.playState === 'running' && a.effect && a.effect.getTiming().iterations !== Infinity)); })()`;
const STORE = (body) => `import('./js/store.js').then((m) => { const s = m.getState(); ${body} })`;

const HOME = `(() => {
  const tiles = [...document.querySelectorAll('#tt-home .tt-pack')];
  const vw = innerWidth, vh = innerHeight;
  const gear = document.querySelector('#tt-gear').getBoundingClientRect();
  const rs = tiles.map((t) => [t.dataset.pack, t.getBoundingClientRect()]);
  const hit = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  return { screen: document.body.dataset.screen, packs: rs.map(([p]) => p),
    minSide: Math.round(Math.min(...rs.map(([, r]) => Math.min(r.width, r.height)))),
    offscreen: rs.filter(([, r]) => r.left < -0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5).map(([p]) => p),
    underGear: rs.filter(([, r]) => hit(r, gear)).map(([p]) => p),
    scrolls: document.documentElement.scrollHeight > vh + 1 || document.documentElement.scrollWidth > vw + 1,
    viewport: vw + 'x' + vh, versionShown: document.body.innerText.includes(${js(VERSION)}) };
})()`;

// the pack's game is up and drawing (or the friendly fallback, which counts as a failure)
const GAME_UP = (id) => `(() => {
  const r = document.querySelector('.game-root[data-pack=${js(id)}]');
  if (!r || !r.childElementCount) return false;
  if (r.querySelector('.tt-fallback')) return 'fallback';
  const cw = r.querySelector('.cw-game'), ds = r.querySelector('.ds-game'), bb = r.querySelector('.bb-game');
  if (cw) return 'carwash:' + cw.dataset.phase;
  if (ds) return 'digsite:' + ds.dataset.step;
  if (bb) return 'bubbles:' + r.querySelectorAll('.bb-bubble').length;
  return r.dataset.phase ? 'find:' + r.dataset.phase : false;
})()`;
const HOME_AGAIN = `document.body.dataset.screen === 'home' && !document.querySelector('.game-root') && !document.querySelector('.tt-celebrate')`;

// Car Wash: mark the next thing a child would tap (the hint's own target, .cw-next), or the
// star pill once the wash is over. Gives up after 90 s so a stuck wash fails fast.
const CW_MARK = `(() => {
  const g = document.querySelector('.cw-game');
  document.querySelectorAll('[data-qa-t]').forEach((e) => e.removeAttribute('data-qa-t'));
  const park = (why) => { document.querySelector('#tt-stars').setAttribute('data-qa-t', '1'); return why; };
  if (!g) return park('gone');
  const ph = g.dataset.phase;
  if (window.__qaCwDone || ph === 'leave' || ph === 'choose') { window.__qaCwDone = true; return park('done'); }
  if (performance.now() - window.__qaCwT0 > 90000) { window.__qaCwDone = true; return park('timeout'); }
  if (!['scrub', 'rinse', 'shine'].includes(ph)) return false;
  const sel = { scrub: '.cw-mud', rinse: '.cw-foam', shine: '.cw-sparkle' }[ph];
  const n = g.querySelector('.cw-next') || g.querySelector(sel);
  if (!n) return false;
  n.setAttribute('data-qa-t', '1');
  return ph;
})()`;
const CW_PACE = `new Promise((r) => setTimeout(r, window.__qaCwDone ? 0 : 280))`;

const DS = `(() => { const g = document.querySelector('.ds-game'); return g && { step: g.dataset.step, count: +g.dataset.count, queued: g.dataset.queued, trucks: +g.dataset.trucks, last: (window.__spoken || []).slice(-2) }; })()`;
const dsIs = (cond) => `(() => { const g = document.querySelector('.ds-game'); if (!g) return false; const step = g.dataset.step, count = +g.dataset.count, trucks = +g.dataset.trucks, queued = g.dataset.queued; return (${cond}) && { step, count, trucks, queued }; })()`;

// Bubbles: mark a ready bubble whose middle is clear of the top bar and the captions and
// really under the finger (elementFromPoint), or the star pill once `enough` pops are in.
const BB_MARK = (enough, gold) => `(() => {
  const g = document.querySelector('.bb-game');
  document.querySelectorAll('[data-qa-b]').forEach((e) => e.removeAttribute('data-qa-b'));
  const park = (why) => { document.querySelector('#tt-stars').setAttribute('data-qa-b', '1'); return why; };
  if (!g) return park('gone');
  if (${enough} > 0 && +g.dataset.pops >= ${enough}) return park('enough');
  if (performance.now() - window.__qaBbT0 > 60000) return park('timeout');
  const top = document.querySelector('#tt-topbar').getBoundingClientRect().bottom + 12;
  const bottom = innerHeight - 76;
  const ok = (b) => { const r = b.getBoundingClientRect(); const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    if (cy < top || cy > bottom || cx < 16 || cx > innerWidth - 16) return false;
    const at = document.elementFromPoint(cx, cy); return !!at && at.closest('.bb-bubble') === b; };
  const b = [...g.querySelectorAll(${js(gold ? '.bb-bubble.bb-gold.bb-ready' : '.bb-bubble.bb-ready:not(.bb-gold)')})].find(ok);
  if (!b) return false;
  b.setAttribute('data-qa-b', '1');
  return 'pop ' + (+g.dataset.pops + 1); // never 0: waitFor needs a truthy value
})()`;
const BB_PACE = `new Promise((r) => setTimeout(r, +(document.querySelector('.bb-game') || { dataset: {} }).dataset.pops >= 10 ? 0 : 350))`;

// Find: once a question is open, mark the answer and one wrong tile.
const FIND_MARK = `(() => {
  const r = document.querySelector('.game-root');
  if (!r || r.dataset.phase !== 'ask' || !r.dataset.target || document.querySelector('.tt-celebrate')) return false;
  const tiles = [...r.querySelectorAll('.fd-tile')];
  tiles.forEach((e) => delete e.dataset.qa);
  const right = tiles.find((e) => e.dataset.id === r.dataset.target);
  const wrong = tiles.find((e) => e.dataset.id !== r.dataset.target);
  if (!right) return false;
  right.dataset.qa = 'right';
  if (wrong) wrong.dataset.qa = 'wrong';
  window.__qaRoundAt = (window.__spoken || []).length;
  const bar = document.querySelector('#tt-topbar').getBoundingClientRect().bottom;
  const rs = tiles.map((e) => e.getBoundingClientRect());
  return { target: r.dataset.target, wrong: wrong ? wrong.dataset.id : null, n: tiles.length,
    minSide: Math.round(Math.min(...rs.map((q) => Math.min(q.width, q.height)))),
    underBar: rs.filter((q) => q.top < bar - 0.5).length };
})()`;
const roundSaid = (re) => `(() => { const sp = (window.__spoken || []).slice(window.__qaRoundAt || 0); return sp.find((x) => ${re}.test(x)) || false; })()`;
const PRAISING = `(() => { const r = document.querySelector('.game-root'); if (!r || r.dataset.phase === 'ask') return false; const sp = (window.__spoken || []).slice(window.__qaRoundAt || 0); const yes = sp.find((x) => /^Yes!/.test(x)); return yes ? { phase: r.dataset.phase, yes } : false; })()`;

const GU = `(() => { const g = document.querySelector('#tt-grownups'); const t = g ? g.innerText : ''; return { open: document.body.dataset.grownups || null, screen: document.body.dataset.screen, version: t.includes(${js(VERSION)}), back: /Back to play/.test(t), photos: /Photos stay on this phone/.test(t), more: /5 more minutes/.test(t) }; })()`;
const GU_READY = (btn) => `!!document.querySelector('#tt-grownups') && !document.querySelector('#tt-grownups.arming') && !!document.querySelector(${js(btn)}) && (() => { const r = document.querySelector(${js(btn)}).getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.width > 0; })()`;

const SPEECH = `({ spoken: (window.__spoken || []).slice(), cuts: window.__qaObs.cuts, stars: window.__qaObs.stars })`;
const SW_READY = `caches.keys().then((ks) => ks.includes(${js(CACHE)}) ? caches.open(${js(CACHE)}).then((c) => c.keys()).then((k) => k.length >= ${ASSETS.length} && !!navigator.serviceWorker.controller) : false)`;
const SW_STATE = `caches.open(${js(CACHE)}).then((c) => c.keys()).then((k) => ({ n: k.length, controlled: !!navigator.serviceWorker.controller, caches: null })).then((o) => caches.keys().then((ks) => ({ ...o, caches: ks })))`;
const LOCKED = STORE(`return { screen: document.body.dataset.screen, locked: !!s.session.locked, usedMs: Math.round(s.session.usedMs), limit: s.settings.sessionMinutes, roots: document.querySelectorAll('.game-root').length };`);

// ================================================================ the plan

class Plan {
  constructor() {
    this.steps = [];
    this.labels = [];
  }
  add(label, step) {
    this.steps.push(step);
    this.labels.push(label);
    return this;
  }
  eval(label, expr, timeout) {
    return this.add(label, timeout ? { eval: expr, as: label, timeout } : { eval: expr, as: label });
  }
  waitFor(label, expr, timeout = 8000) {
    return this.add(label, { waitFor: expr, timeout });
  }
  tap(label, sel) {
    return this.add(label, { tap: sel });
  }
  wait(label, ms) {
    return this.add(label, { wait: ms });
  }
}

function buildPlan(view, shots) {
  const L = view === 'landscape';
  const p = new Plan();
  const shot = (label, name) => shots && p.add(label, { shot: `qa-${L ? 'L' : 'P'}-${name}.png` });
  // a Home tap during the five-star party only makes confetti (by design), so wait for it to end.
  // The house takes 2 taps (CONTRACT 6.2 amendment), and a house tap within 400 ms of a game touch
  // is ignored by design, hence the 600 ms settle first.
  const goHome = (g) =>
    p.waitFor(`${g}:calm`, "!document.querySelector('.tt-celebrate')", 10000)
      .wait(`${g}:settle`, 600)
      .tap(`${g}:home-tap`, '#tt-home-btn')
      .wait(`${g}:home-arm`, 450)
      .tap(`${g}:home-tap2`, '#tt-home-btn')
      .waitFor(`${g}:home`, HOME_AGAIN, 6000);
  const open = (g, id) => p.tap(`${g}:tap-tile`, `[data-pack="${id}"]`).waitFor(`${g}:up`, GAME_UP(id), 10000);

  // ---- Start and Home
  p.waitFor('boot:ready', "document.body.dataset.ready === '1'", 15000)
    .eval('boot:observe', OBSERVE)
    .eval('boot:start', `({ screen: document.body.dataset.screen, play: !!document.querySelector('#tt-play') })`)
    // test set-up: no session limit while the script plays (the limit is tested at the end)
    .eval('boot:limit-off', STORE('s.settings.sessionMinutes = 0; m.saveNow(); return s.settings.sessionMinutes;'))
    .tap('boot:play', '#tt-play')
    .waitFor('home:shown', screenIs('home'), 6000)
    .waitFor('home:settled', settled('#tt-home .tt-pack'), 6000)
    .eval('home:layout', HOME);
  if (!L) shot('home:shot', 'home');

  // ---- every pack opens, speaks its first line and goes Home
  for (const id of HOME_ORDER) {
    const g = `pack:${id}`;
    p.eval(`${g}:mark`, mark(g));
    open(g, id);
    // Home says the pack's name first (CONTRACT 6.5 amendment); the game's own first line comes after it
    const nameRe = `${packById(id).name}!`.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    p.waitFor(`${g}:said`, saidSince(g, `/^(?!${nameRe}$)./`), 8000);
    goHome(g);
  }

  // ---- a full car wash, by taps
  p.eval('cw:mark', mark('cw'));
  open('cw', 'carwash');
  p.waitFor('cw:cards', settled('.cw-game[data-phase=choose] .cw-pick'), 10000)
    .eval('cw:kinds', `[...document.querySelectorAll('.cw-pick')].map((c) => c.dataset.kind)`)
    .tap('cw:pick', '.cw-pick')
    .waitFor('cw:scrub', `document.querySelector('.cw-game').dataset.phase === 'scrub'`, 15000)
    .eval('cw:t0', '(window.__qaCwT0 = performance.now(), window.__qaCwDone = false, 0)');
  for (let i = 0; i < 64; i++) {
    p.waitFor(`cw:next:${i}`, CW_MARK, 15000);
    if (L && shots && i === 6) shot('cw:shot', 'carwash-scrub');
    p.tap(`cw:tap:${i}`, '[data-qa-t]').eval(`cw:pace:${i}`, CW_PACE);
  }
  p.waitFor('cw:star', starsSince('cw', 1), 25000)
    .waitFor('cw:again', `document.querySelector('.cw-game').dataset.phase === 'choose'`, 15000)
    .eval('cw:end', since('cw'));
  goHome('cw');

  // ---- one full Dig Site truck at a child's pace
  p.eval('ds:mark', mark('ds'));
  open('ds', 'digsite');
  p.waitFor('ds:idle', dsIs("step === 'idle'"), 10000)
    .tap('ds:tap1', '.ds-svg') // scoop 1
    .waitFor('ds:return1', dsIs("step === 'return' && count === 1"), 8000)
    .tap('ds:tap2', '.ds-svg') // during the swing back: turns straight round into scoop 2
    .wait('ds:t2', 150)
    .eval('ds:turn1', DS)
    .waitFor('ds:idle2', dsIs("step === 'idle' && count === 2"), 12000)
    .wait('ds:rest', 1200) // the child looks around
    .tap('ds:tap3', '.ds-svg') // scoop 3
    .waitFor('ds:dig3', dsIs("step === 'dig' && count === 2"), 6000)
    .tap('ds:tap4', '.ds-svg') // mid-scoop: queues scoop 4
    .wait('ds:t4', 150)
    .eval('ds:queue', DS)
    .waitFor('ds:return4', dsIs("step === 'return' && count === 4"), 14000)
    .tap('ds:tap5', '.ds-svg') // swing back after "Four!": scoop 5
    .wait('ds:t5', 150)
    .eval('ds:turn4', DS);
  if (L) shot('ds:shot', 'digsite-turn');
  p.waitFor('ds:full', dsIs("step === 'full'"), 8000)
    .tap('ds:tap-goodbye', '.ds-svg') // during the goodbye: a click and a bounce only
    .wait('ds:t6', 150)
    .eval('ds:goodbye', DS)
    .waitFor('ds:star', `(${starsSince('ds', 1)}) && ${dsIs('trucks >= 1')}`, 20000)
    .waitFor('ds:parked', dsIs("step === 'idle' && trucks === 1"), 14000)
    .eval('ds:after', DS)
    .eval('ds:end', since('ds'));
  goHome('ds');

  // ---- 10 bubble pops, then the golden bubble
  p.eval('bb:mark', mark('bb'));
  open('bb', 'bubbles');
  p.eval('bb:t0', '(window.__qaBbT0 = performance.now(), 0)');
  for (let i = 0; i < 16; i++) {
    p.waitFor(`bb:next:${i}`, BB_MARK(10, false), 10000).tap(`bb:tap:${i}`, '[data-qa-b]').eval(`bb:pace:${i}`, BB_PACE);
  }
  p.waitFor('bb:10', `+document.querySelector('.bb-game').dataset.pops >= 10`, 3000)
    .eval('bb:pops', `+document.querySelector('.bb-game').dataset.pops`)
    .eval('bb:t1', '(window.__qaBbT0 = performance.now(), 0)')
    .waitFor('bb:gold', BB_MARK(0, true), 15000)
    .tap('bb:gold-tap', '[data-qa-b]')
    .waitFor('bb:star', starsSince('bb', 1), 12000)
    .eval('bb:end', since('bb'));
  goHome('bb');

  // ---- 5 rounds in each of two find packs, with wrong taps
  for (const id of FIND_PACKS) {
    const g = `fd:${id}`;
    p.eval(`${g}:mark`, mark(g));
    open(g, id);
    for (let k = 1; k <= ROUNDS; k++) {
      const r = `${g}:r${k}`;
      p.waitFor(`${r}:ask`, FIND_MARK, 30000);
      if (!L && shots && id === 'diggers' && k === 2) shot(`${r}:shot`, 'find');
      if (WRONG_ROUNDS.has(k)) {
        p.tap(`${r}:wrong`, '.game-root [data-qa=wrong]')
          .waitFor(`${r}:named`, roundSaid("/^(That's|Those are)/"), 4000)
          .wait(`${r}:think`, 400); // the child listens, then has another go
      }
      p.tap(`${r}:right`, '.game-root [data-qa=right]').waitFor(`${r}:yes`, PRAISING, 4000);
    }
    p.waitFor(`${g}:stars`, starsSince(g, ROUNDS), 25000).eval(`${g}:end`, since(g));
    goHome(g);
  }

  // ---- the grown-ups' gate
  p.add('gate:short', { hold: { sel: '#tt-gear', ms: 1200 } })
    .wait('gate:short-wait', 700)
    .eval('gate:short-closed', GU)
    .add('gate:hold', { hold: { sel: '#tt-gear', ms: 3300 } })
    .waitFor('gate:opened', GU_READY('#tt-p-back'), 6000)
    .eval('gate:open', GU);
  if (L) shot('gate:shot', 'grownups');
  p.tap('gate:back', '#tt-p-back')
    .waitFor('gate:closed', `!document.body.dataset.grownups && !document.querySelector('#tt-grownups') && ${screenIs('home')}`, 5000)
    .eval('speech:part1', SPEECH);

  // ---- offline: the service worker has everything, then a reload with no network
  p.waitFor('sw:ready', SW_READY, 30000)
    .eval('sw:state', SW_STATE)
    .add('off:offline', { offline: true })
    .add('off:reload', { reload: true })
    .waitFor('off:ready', "document.body.dataset.ready === '1'", 15000)
    .eval('off:observe', OBSERVE)
    .eval('off:boot', `({ screen: document.body.dataset.screen, controlled: !!navigator.serviceWorker.controller, online: navigator.onLine })`)
    .tap('off:play', '#tt-play')
    .waitFor('off:home', screenIs('home'), 6000)
    .waitFor('off:settled', settled('#tt-home .tt-pack'), 6000)
    .eval('off:mark', mark('off'));
  open('off:ds', 'digsite');
  p.waitFor('off:ds-idle', dsIs("step === 'idle'"), 10000)
    .tap('off:ds-tap', '.ds-svg')
    .waitFor('off:ds-dig', dsIs('count >= 1'), 9000);
  goHome('off:ds');
  open('off:fd', 'tools');
  p.waitFor('off:fd-said', saidSince('off', "/^Look!/"), 8000);
  goHome('off:fd');
  p.eval('off:end', since('off')).add('off:online', { offline: false }).eval('speech:part2', SPEECH);

  // ---- the session limit: Sleep, a reload, then a grown-up unlocks it
  open('sleep:game', 'bubbles');
  // test set-up: the default 10-minute limit with 2 s of play left (waiting 10 minutes isn't practical)
  p.eval('sleep:near', STORE('s.settings.sessionMinutes = 10; s.session.usedMs = 10 * 60 * 1000 - 2000; s.session.lastActive = Date.now(); m.saveNow(); return { limit: s.settings.sessionMinutes, usedMs: s.session.usedMs };'))
    .eval('sleep:mark', mark('sleep'))
    // the limit winds play down instead of stopping it dead (CONTRACT 6.3 amendment); a confirmed
    // house tap while winding down goes straight to Sleep
    .waitFor('sleep:winding', `!!document.querySelector('#tt-topbar[data-winding]') && !!document.querySelector('.game-root')`, 10000)
    .wait('sleep:settle', 600)
    .tap('sleep:house1', '#tt-home-btn')
    .wait('sleep:house-arm', 450)
    .tap('sleep:house2', '#tt-home-btn')
    .waitFor('sleep:shown', screenIs('sleep'), 10000)
    .eval('sleep:state', LOCKED)
    .waitFor('sleep:bye', saidSince('sleep', '/^All done! Time for a rest/'), 6000)
    .wait('sleep:quiet', 3000) // the snores, then silence
    .eval('sleep:before-taps', '(window.__spoken || []).length')
    .add('sleep:tap1', { tapAt: L ? [300, 250] : [192, 520] })
    .wait('sleep:w1', 400)
    .add('sleep:tap2', { tapAt: L ? [520, 200] : [120, 380] })
    .wait('sleep:w2', 600) // twinkles last 1.2 s
    .eval('sleep:after-taps', `({ screen: document.body.dataset.screen, spoken: (window.__spoken || []).length, twinkles: document.querySelectorAll('.tt-tap-twinkle').length })`);
  if (!L) shot('sleep:shot', 'sleep');
  p.eval('speech:part3', SPEECH)
    .add('sleep:reload', { reload: true })
    .waitFor('sleep:ready', "document.body.dataset.ready === '1'", 15000)
    .eval('sleep:observe', OBSERVE)
    .eval('sleep:reloaded', LOCKED)
    .add('sleep:hold', { hold: { sel: '#tt-gear', ms: 3300 } })
    .waitFor('sleep:gate', GU_READY('#tt-p-more'), 6000)
    .eval('sleep:gate-text', GU)
    .tap('sleep:more', '#tt-p-more')
    .waitFor('sleep:home', screenIs('home'), 6000)
    .eval('sleep:unlocked', LOCKED)
    .eval('speech:part4', SPEECH);
  return p;
}

// ================================================================ running things

function killTree(pid) {
  if (!pid) return;
  if (WIN) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* gone */
    }
  }
}

function portOpen(port) {
  return new Promise((res) => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.once('connect', () => {
      s.destroy();
      res(true);
    });
    s.once('error', () => res(false));
    s.setTimeout(1500, () => {
      s.destroy();
      res(false);
    });
  });
}

let server = null;
let driveChild = null;

async function startServer() {
  if (await portOpen(PORT)) throw new Error(`port ${PORT} is already in use; stop that server or pass --port`);
  const py = WIN ? 'python' : 'python3';
  server = spawn(py, ['serve.py', '--port', String(PORT)], { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let err = '';
  server.stderr.on('data', (d) => (err += d));
  server.on('error', (e) => (err += String(e)));
  const until = Date.now() + 15000;
  while (Date.now() < until) {
    if (server.exitCode !== null) break;
    try {
      const r = await fetch(BASE, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(150);
  }
  throw new Error(`serve.py did not start on ${PORT}: ${err.slice(0, 300)}`);
}

async function stopServer() {
  if (!server) return;
  const s = server;
  server = null;
  if (s.exitCode === null) {
    const gone = new Promise((r) => s.once('exit', r));
    killTree(s.pid);
    await Promise.race([gone, sleep(5000)]);
  }
  for (let i = 0; i < 20 && (await portOpen(PORT)); i++) await sleep(250);
}

function drive(view, plan) {
  const file = join(tmpdir(), `tinytaps-qa-${process.pid}-${view}.json`);
  writeFileSync(file, JSON.stringify(plan.steps));
  const a = ['tools/drive.mjs', '--url', BASE, '--steps', file, '--out', SHOTS];
  if (view === 'landscape') a.push('--landscape');
  if (args['reduced-motion']) a.push('--reduced-motion');
  if (args.browser) a.push('--browser', String(args.browser));
  const t0 = Date.now();
  return new Promise((res) => {
    const child = spawn(process.execPath, a, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    driveChild = child;
    let out = '';
    let err = '';
    let timedOut = false;
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid); // its Chrome goes with it; the next drive.mjs run sweeps the profile
    }, DRIVE_LIMIT_MS);
    child.on('exit', (code) => {
      clearTimeout(timer);
      driveChild = null;
      rmSync(file, { force: true });
      let report = null;
      try {
        report = JSON.parse(out);
      } catch {
        /* no report */
      }
      res({ code, report, stderr: err.slice(0, 2000), timedOut, secs: Math.round((Date.now() - t0) / 1000), pid: child.pid });
    });
  });
}

// ================================================================ checks

const PRAISE = /^(Yes!|The truck is full|Well done! Five stars|So shiny|Hooray)/;
const words = (s) => String(s).trim().split(/\s+/).filter(Boolean).length;

// true if `want` appear in `lines` in this order (other lines may come between)
function inOrder(lines, want) {
  let i = 0;
  for (const l of lines) if (i < want.length && (want[i] instanceof RegExp ? want[i].test(l) : l === want[i])) i++;
  return i === want.length;
}
const missingInOrder = (lines, want) => {
  let i = 0;
  for (const l of lines) if (i < want.length && (want[i] instanceof RegExp ? want[i].test(l) : l === want[i])) i++;
  return want.slice(i).map(String);
};
const short = (v, n = 150) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s === undefined ? 'undefined' : s.length > n ? s.slice(0, n - 1) + '…' : s;
};

function check(view, plan, run) {
  const rows = [];
  const rep = run.report;
  const row = (name, pass, detail = '') => rows.push({ view, name, pass: !!pass, detail: String(detail) });
  if (!rep) {
    row('drive.mjs produced a report', false, run.timedOut ? `killed after ${DRIVE_LIMIT_MS / 60000} min` : `exit ${run.code}; ${run.stderr.slice(0, 200)}`);
    return rows;
  }
  const at = new Map();
  plan.labels.forEach((l, i) => at.set(l, rep.steps[i]));
  const val = (l) => (at.get(l) || {}).value;
  // failed steps whose label starts with one of the prefixes
  const failed = (...prefixes) =>
    plan.labels.map((l, i) => [l, rep.steps[i]]).filter(([l, s]) => prefixes.some((p) => l.startsWith(p)) && (!s || !s.ok)).map(([l, s]) => `${l}: ${s ? s.error : 'not run'}`);
  const group = (name, prefixes, test) => {
    const bad = failed(...prefixes);
    let res;
    try {
      res = bad.length ? { pass: false, detail: bad.slice(0, 2).join(' | ') } : test();
    } catch (e) {
      res = { pass: false, detail: `check error: ${e.message}` };
    }
    row(name, res.pass, res.detail);
  };

  if (rep.fatal) row('drive.mjs ran to the end', false, rep.fatal.split('\n')[0]);

  group('Start screen, then Play opens Home', ['boot:', 'home:shown'], () => {
    const s = val('boot:start');
    return { pass: s.screen === 'start' && s.play, detail: `start screen ${s.screen}; limit off for the run (${val('boot:limit-off')})` };
  });
  group('Home: every pack in D-04 order, big tiles, all on screen', ['home:'], () => {
    const h = val('home:layout');
    const problems = [];
    if (JSON.stringify(h.packs) !== JSON.stringify(HOME_ORDER)) problems.push(`order ${h.packs.join(',')}`);
    if (h.minSide < 96) problems.push(`smallest tile side ${h.minSide} px < 96`);
    if (h.offscreen.length) problems.push(`off screen: ${h.offscreen}`);
    if (h.underGear.length) problems.push(`under the gear: ${h.underGear}`);
    if (h.scrolls) problems.push('page scrolls');
    if (h.versionShown) problems.push('version shown outside the grown-ups area');
    return { pass: !problems.length, detail: problems.join('; ') || `${h.packs.length} tiles, smallest side ${h.minSide} px, ${h.viewport}` };
  });

  {
    const bad = [];
    const first = {};
    for (const id of HOME_ORDER) {
      const g = `pack:${id}`;
      const f = failed(`${g}:`);
      const up = val(`${g}:up`);
      const said = val(`${g}:said`);
      first[id] = said;
      if (f.length) bad.push(f[0]);
      else if (up === 'fallback') bad.push(`${id}: the fallback screen showed`);
      const pack = packById(id);
      const want = pack.kind === 'find' ? /^Look!$/ : { carwash: /^Which one shall we wash\?$/, digsite: /^(Dig site! )?Tap the digger to dig!$/, bubbles: /^(Bubbles! )?Pop the bubbles!$/ }[id];
      if (!f.length && want && !want.test(String(said))) bad.push(`${id}: first line "${said}"`);
    }
    row(`Every pack opens, speaks first and goes Home (${HOME_ORDER.length})`, !bad.length, bad.slice(0, 3).join(' | ') || Object.entries(first).slice(0, 3).map(([k, v]) => `${k}: "${v}"`).join(', ') + ' ...');
  }

  group('Car Wash: a full wash by taps earns a star', ['cw:'], () => {
    const per = {};
    plan.labels.forEach((l, i) => {
      if (l.startsWith('cw:next:') && rep.steps[i].ok) per[rep.steps[i].value] = (per[rep.steps[i].value] || 0) + 1;
    });
    const end = val('cw:end');
    const pass = end.stars === 1 && per.scrub > 0 && per.rinse > 0 && per.shine >= 5 && !per.timeout;
    return { pass, detail: `taps: scrub ${per.scrub || 0}, rinse ${per.rinse || 0}, shine ${per.shine || 0}${per.timeout ? ', TIMED OUT' : ''}; stars +${end.stars}; picked ${val('cw:kinds')[0]}` };
  });
  group('Car Wash: says each step, counts One! to Five!, thanks', ['cw:end'], () => {
    const said = val('cw:end').said;
    const want = [/^The .+!$/, "Oh no! It's all muddy! Let's scrub it!", 'Lots of bubbles! Now rinse!', 'All clean! Tap the sparkles!', ...COUNT, 'So shiny!', /Thank you!$/];
    const miss = missingInOrder(said, want);
    return { pass: !miss.length, detail: miss.length ? `missing from "${miss[0]}" on; said: ${short(said.slice(-8), 120)}` : `${said.length} lines, ends "${said[said.length - 1]}"` };
  });
  group('Dig Site: a tap in the swing back turns the arm round', ['ds:tap', 'ds:return', 'ds:turn', 'ds:t'], () => {
    const a = val('ds:turn1');
    const b = val('ds:turn4');
    const pass = a.step === 'reach' && a.count === 1 && a.queued !== '1' && b.step === 'reach' && b.count === 4;
    return { pass, detail: `after "One!": ${a.step}/${a.count}/q${a.queued}; after "Four!": ${b.step}/${b.count}/q${b.queued}` };
  });
  group('Dig Site: a mid-scoop tap queues one more', ['ds:idle2', 'ds:rest', 'ds:dig3', 'ds:queue'], () => {
    const q = val('ds:queue');
    return { pass: q.queued === '1' && ['dig', 'lift', 'swing'].includes(q.step), detail: `${q.step}/${q.count}/queued ${q.queued}` };
  });
  group('Dig Site: 5 scoops fill the truck, a star, a new truck', ['ds:'], () => {
    const g = val('ds:goodbye');
    const after = val('ds:after');
    const end = val('ds:end');
    const pass = ['full', 'leave'].includes(g.step) && g.queued !== '1' && end.stars === 1 && after.trucks === 1 && after.count === 0 && after.queued !== '1';
    return { pass, detail: `goodbye tap ${g.step}/q${g.queued}; stars +${end.stars}; then trucks ${after.trucks}, count ${after.count}, ${after.step}` };
  });
  group('Dig Site: says One! to Five!, the goodbye, the beeps', ['ds:end'], () => {
    const said = val('ds:end').said;
    const want = ['Dig site!', 'Tap the digger to dig!', ...COUNT, 'The truck is full! Bye bye, truck!', 'Beep, beep, beep!'];
    const miss = missingInOrder(said, want);
    const extra = said.filter((x) => /^(Six|Seven)!$/.test(x));
    return { pass: !miss.length && !extra.length, detail: miss.length ? `missing from "${miss[0]}": ${short(said, 120)}` : extra.length ? `counted past five: ${extra}` : short(said.filter((x) => COUNT.includes(x) || /truck|Beep/.test(x)), 120) };
  });
  group('Bubbles: 10 pops, each named', ['bb:next', 'bb:tap', 'bb:pace', 'bb:10', 'bb:pops'], () => {
    const pops = val('bb:pops');
    const said = val('bb:end').said;
    const names = said.filter((x) => /^[A-Z][a-z ]+!$/.test(x) && !/^(Hooray|Bubbles)!$/.test(x));
    const timeouts = plan.labels.filter((l, i) => l.startsWith('bb:next:') && rep.steps[i].value === 'timeout').length;
    return { pass: pops >= 10 && names.length >= 3 && !timeouts, detail: `${pops} pops; ${names.length} words said: ${short(names.slice(0, 6), 90)}` };
  });
  group('Bubbles: the golden bubble, "Hooray!" and a star', ['bb:'], () => {
    const end = val('bb:end');
    const pass = end.stars === 1 && inOrder(end.said, ['Bubbles!', 'Pop the bubbles!', 'A big golden bubble! Pop it!', 'Hooray!']);
    return { pass, detail: `stars +${end.stars}; ${short(end.said.filter((x) => /golden|Hooray/.test(x)))}` };
  });

  for (const id of FIND_PACKS) {
    const g = `fd:${id}`;
    const pack = packById(id);
    group(`Find (${pack.name}): ${ROUNDS} rounds, wrong taps named, praise`, [`${g}:`], () => {
      const problems = [];
      let tiles = [];
      for (let k = 1; k <= ROUNDS; k++) {
        const r = `${g}:r${k}`;
        const ask = val(`${r}:ask`);
        tiles.push(ask.n);
        const target = pack.items.find((it) => it.id === ask.target);
        if (ask.minSide < 96) problems.push(`r${k} tile ${ask.minSide} px`);
        if (ask.underBar) problems.push(`r${k} ${ask.underBar} tile(s) under the top bar`);
        if (WRONG_ROUNDS.has(k)) {
          const wrong = pack.items.find((it) => it.id === ask.wrong);
          const named = val(`${r}:named`);
          if (!wrong) problems.push(`r${k} had no wrong tile`);
          else if (named !== thatFor(pack, wrong)) problems.push(`r${k} wrong tap said "${named}", want "${thatFor(pack, wrong)}"`);
        }
        const yes = val(`${r}:yes`);
        if (yes.yes !== yesFor(pack, target)) problems.push(`r${k} praise "${yes.yes}", want "${yesFor(pack, target)}"`);
      }
      const end = val(`${g}:end`);
      if (end.stars !== ROUNDS) problems.push(`stars +${end.stars}, want ${ROUNDS}`);
      if (!end.said.includes('Look!')) problems.push('no showcase ("Look!")');
      return { pass: !problems.length, detail: problems.slice(0, 3).join('; ') || `tiles per round ${tiles.join(',')}; stars +${end.stars}` };
    });
  }

  // speech before the first reload (window.__spoken starts again on every page load)
  const parts = ['speech:part1', 'speech:part2', 'speech:part3', 'speech:part4'].map((l) => val(l)).filter(Boolean);
  const p1 = val('speech:part1');
  group('Key lines said: Hello, Where\'s the, Yes!, Can you say', ['speech:part1'], () => {
    const sp = p1.spoken;
    const n = (re) => sp.filter((x) => re.test(x)).length;
    const counts = { hello: n(/^Hello! Let's play!$/), where: n(/^(Where's the|Where are the) /), that: n(/^(That's the|Those are the) /), yes: n(/^Yes! /), say: n(/^Can you say .+\?$/) };
    const right = FIND_PACKS.length * ROUNDS;
    const wantSay = Math.floor(right / 3); // "sometimes" = every 3rd right answer (D-08)
    const pass = counts.hello >= 1 && counts.where >= 1 && counts.that >= FIND_PACKS.length * WRONG_ROUNDS.size && counts.yes >= right && counts.say >= wantSay;
    return { pass, detail: `Hello ${counts.hello}, "Where's the" ${counts.where}, "That's the" ${counts.that}, "Yes!" ${counts.yes}, "Can you say" ${counts.say} (want >= ${wantSay})` };
  });
  group('Count words One! to Five! (Car Wash and Dig Site)', ['speech:part1'], () => {
    const c = COUNT.map((w) => p1.spoken.filter((x) => x === w).length);
    return { pass: c.every((x) => x >= 2), detail: COUNT.map((w, i) => `${w} ${c[i]}`).join(', ') };
  });
  group('Stars: one per wash, truck, golden bubble and round; a party per 5', ['speech:part1'], () => {
    const want = 3 + FIND_PACKS.length * ROUNDS;
    const parties = p1.spoken.filter((x) => x === 'Well done! Five stars!').length;
    return { pass: p1.stars === want && parties === Math.floor(want / 5), detail: `${p1.stars} stars (want ${want}); "Well done! Five stars!" x${parties} (want ${Math.floor(want / 5)})` };
  });
  group('Every line is 8 words or fewer', ['speech:'], () => {
    const long = [...new Set(parts.flatMap((x) => x.spoken).filter((x) => words(x) > 8))];
    const total = parts.reduce((a, x) => a + x.spoken.length, 0);
    return { pass: !long.length, detail: long.length ? short(long) : `${total} lines checked` };
  });
  group('Praise is never cut off by a tap', ['speech:'], () => {
    const cuts = parts.flatMap((x) => x.cuts);
    const bad = cuts.filter((c) => PRAISE.test(c.text) && c.screen === 'game' && c.by !== null);
    return { pass: !bad.length, detail: bad.length ? short(bad.map((c) => `"${c.text}" cut by "${c.by}"`)) : `${cuts.length} interruptions, none of praise` };
  });

  group("Grown-ups' gate: a short press is ignored", ['gate:short'], () => {
    const g = val('gate:short-closed');
    return { pass: !g.open, detail: `after 1.2 s: grown-ups ${g.open ? 'OPEN' : 'closed'}` };
  });
  group("Grown-ups' gate: a 3 s hold opens it; Back to play closes it", ['gate:'], () => {
    const g = val('gate:open');
    const pass = g.open === '1' && g.version && g.back && g.photos && !g.more;
    return { pass, detail: `version ${g.version}, back ${g.back}, photos note ${g.photos}, "5 more minutes" ${g.more} (want false)` };
  });

  group(`Service worker caches all ${ASSETS.length} files and controls the page`, ['sw:'], () => {
    const s = val('sw:state');
    return { pass: s.n === ASSETS.length && s.controlled && s.caches.includes(CACHE), detail: `${s.n} cached in ${s.caches.join(',')}; controlled ${s.controlled}` };
  });
  group('Offline reload boots and still plays (Dig Site, Tools)', ['off:'], () => {
    const b = val('off:boot');
    const end = val('off:end');
    const pass = b.screen === 'start' && b.controlled && b.online === false && end.said.includes('One!') && end.said.includes('Look!');
    return { pass, detail: `boot ${b.screen}, controlled ${b.controlled}, onLine ${b.online}; said ${short(end.said.slice(0, 4), 100)}` };
  });

  group('Session limit ends the game on Sleep with the goodbye', ['sleep:game', 'sleep:near', 'sleep:mark', 'sleep:winding', 'sleep:settle', 'sleep:house', 'sleep:shown', 'sleep:state', 'sleep:bye'], () => {
    const s = val('sleep:state');
    return { pass: s.screen === 'sleep' && s.locked && s.roots === 0 && !!val('sleep:bye'), detail: `${s.screen}, locked ${s.locked}, game roots ${s.roots}; "${val('sleep:bye')}"` };
  });
  group("Sleep ignores the child's taps (twinkles only)", ['sleep:quiet', 'sleep:before', 'sleep:tap', 'sleep:w', 'sleep:after'], () => {
    const a = val('sleep:after-taps');
    const n = val('sleep:before-taps');
    return { pass: a.screen === 'sleep' && a.spoken === n && a.twinkles >= 1, detail: `screen ${a.screen}, new lines ${a.spoken - n}, twinkles ${a.twinkles}` };
  });
  group('Sleep survives a reload', ['sleep:reload', 'sleep:ready', 'sleep:reloaded'], () => {
    const s = val('sleep:reloaded');
    return { pass: s.screen === 'sleep' && s.locked, detail: `after reload: ${s.screen}, locked ${s.locked}` };
  });
  group('A grown-up unlocks it: gear -> "5 more minutes" -> Home', ['sleep:hold', 'sleep:gate', 'sleep:more', 'sleep:home', 'sleep:unlocked'], () => {
    const g = val('sleep:gate-text');
    const u = val('sleep:unlocked');
    return { pass: g.more && u.screen === 'home' && !u.locked && u.usedMs <= 5 * 60 * 1000 + 3000, detail: `"5 more minutes" shown ${g.more}; then ${u.screen}, locked ${u.locked}, ${Math.round((10 * 60 * 1000 - u.usedMs) / 1000)} s left` };
  });

  // drive.mjs's own report
  const allBad = rep.steps.map((s, i) => [plan.labels[i], s]).filter(([, s]) => !s.ok);
  row(`All ${rep.steps.length} drive.mjs steps ran`, !allBad.length && rep.steps.length === plan.steps.length, allBad.length ? `${allBad.length} failed: ${short(allBad.slice(0, 2).map(([l, s]) => `${l}: ${s.error}`))}` : `${run.secs} s`);
  const errs = rep.console.filter((c) => /error|assert/.test(c.type));
  const warns = rep.console.filter((c) => /warn/.test(c.type));
  row('No console errors', !errs.length, errs.length ? short(errs.map((c) => c.text)) : warns.length ? `0 errors (${warns.length} warnings: ${short(warns.map((c) => c.text), 90)})` : '0 errors, 0 warnings');
  row('No uncaught exceptions', !rep.exceptions.length, short(rep.exceptions.map((e) => e.split('\n')[0])) || '0');
  row('No CSP violations', !rep.csp.length, short(rep.csp.map((c) => c.text)) || '0');
  row('No 404s or other HTTP >= 400', !rep.badResponses.length, short(rep.badResponses.map((b) => `${b.status} ${b.url}`)) || '0');
  row('No failed requests', !rep.failedRequests.length, short(rep.failedRequests.map((f) => `${f.error} ${f.url}`)) || '0');
  row('drive.mjs deleted its Chrome profile', !rep.cleanup, rep.cleanup || (rep.swept ? `ok (swept ${rep.swept.length} old: ${short(rep.swept, 80)})` : 'ok'));
  return rows;
}

function printTable(rows) {
  const w = { view: 9, name: Math.min(62, Math.max(...rows.map((r) => r.name.length))) };
  const line = (a, b, c, d) => `${a.padEnd(w.view)} ${b.padEnd(w.name)} ${c.padEnd(4)}  ${d}`;
  console.log(line('view', 'check', 'res', 'detail'));
  console.log(line('-'.repeat(w.view), '-'.repeat(w.name), '----', '-'.repeat(40)));
  for (const r of rows) console.log(line(r.view, r.name.slice(0, w.name), r.pass ? 'PASS' : 'FAIL', r.detail.replace(/\s+/g, ' ').slice(0, 170)));
  const bad = rows.filter((r) => !r.pass).length;
  console.log(`\n${rows.length - bad} passed, ${bad} failed`);
}

// ================================================================ main

let stopping = false;
async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  if (driveChild) {
    // Ctrl+C reaches drive.mjs too, which cleans up its own browser; give it a moment
    const c = driveChild;
    await Promise.race([new Promise((r) => c.once('exit', r)), sleep(20000)]);
    if (c.exitCode === null) killTree(c.pid);
  }
  await stopServer();
  process.exit(code);
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => shutdown(130));

const rows = [];
try {
  await startServer();
  console.log(`serve.py on ${BASE} (pid ${server.pid}); views: ${VIEWS.join(', ')}${args['reduced-motion'] ? ' (reduced motion)' : ''}`);
  mkdirSync(REPORTS, { recursive: true });
  for (const view of VIEWS) {
    const plan = buildPlan(view, !!args.shots);
    console.log(`${view}: ${plan.steps.length} steps ...`);
    const run = await drive(view, plan);
    const got = check(view, plan, run);
    rows.push(...got);
    writeFileSync(join(REPORTS, `qa-${view}.json`), JSON.stringify({ view, exit: run.code, secs: run.secs, checks: got, labels: plan.labels, report: run.report }, null, 1));
    console.log(`${view}: drive.mjs exit ${run.code} after ${run.secs} s; ${got.filter((r) => !r.pass).length} of ${got.length} checks failed`);
  }
} catch (e) {
  console.error(`qa.mjs could not run: ${e.message}`);
  await stopServer();
  process.exit(2);
}
await stopServer();
console.log('');
printTable(rows);
process.exit(rows.every((r) => r.pass) ? 0 : 1);
