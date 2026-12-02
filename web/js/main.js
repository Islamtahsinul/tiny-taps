// Tiny Taps app shell (PLATFORM; CONTRACT.md section 6).
//
// Screens: Start (the first tap unlocks audio), Home (pack tiles), Game (one pack's game
// module inside a fresh .game-root) and Sleep (the session limit). On top of them: the top
// bar (Home, five stars, the grown-ups' gear), captions, the five-star celebration and the
// grown-ups' area (parent.js, loaded on demand). Also the session clock, wake lock, the
// Android back button, gesture guards and the service worker.
//
// QA hooks: body[data-ready="1"] once the first screen is up; body[data-screen] is
// start | home | game | sleep; body[data-stars] is 0..5; body[data-grownups="1"] while the
// grown-ups' area is open. Ids: #tt-play, #tt-home-btn, #tt-gear, #tt-grownups, #tt-sleep,
// home tiles [data-pack="<id>"], the game root .game-root[data-pack="<id>"].
// #tt-topbar[data-winding="1"] while play winds down to Sleep; #tt-home-btn.armed after a
// first tap on the house (a second one goes Home).

import { h, clamp, bestCols, confetti, centerOf, vibrate, wait, Scope, Cancelled } from './util.js';
import { makeGameCtx } from './ctx.js';
import * as speech from './speech.js';
import * as music from './music.js';
import { sfx, unlockAudio, suspendAudio, resumeAudio, setVolume } from './sfx.js';
import { getState, save, saveNow, persistStorage, listFamily } from './store.js';
import { PACKS, familyItems } from './packs.js';
import { svg } from './art.js';

export const VERSION = '1.1.0';

const HOLD_MS = 3000; // the grown-ups' gear
const NEW_SESSION_MS = 30 * 60 * 1000; // a break this long starts a new session
const UNLOCK_MS = 60 * 60 * 1000; // Sleep lifts by itself after an hour
const MORE_MS = 5 * 60 * 1000; // "5 more minutes"
const STAR_COUNT = 5;
const TICK_MS = 1000;
const SLEEPY_POSE = { a1: 40, a2: 30, a3: 70 }; // arm folded down, bucket resting on the ground
const DEFAULT_RATE = 1; // speaking speed: the recorded voice's natural pace (since 1.1.0)
const GREETING_FRESH_MS = 3000; // the pack's name counts as just said for this long

// ---------------------------------------------------------------- rules (no DOM)
// Plain functions and numbers only, so tests/platform.test.mjs can run this block in Node.
// @pure-start
const HOME_CONFIRM_MS = 3000; // after a first tap on the house, a second one within 3 s goes Home
const BACK_CONFIRM_MS = 2000; // the same for Android Back in a game, within 2 s
const HOME_TAP_MAX_MS = 1200; // a longer press is a resting thumb or a palm, not a tap
const AFTER_GAME_TOUCH_MS = 400; // a touch on the house this soon after one in the game is a stray
const TAP_REPEAT_MS = 250; // one accepted tap per 250 ms per element (CONTRACT 0.4)
const WIND_DOWN_MAX_MS = 2 * 60 * 1000; // winding down never adds more than 2 minutes of play

// What the session clock does now, on Home or in a game:
//   'play'      under the limit, nothing to do
//   'wind-down' the limit is reached mid-game: let the current round, wash or truck finish
//   'wait'      winding down: Sleep comes after the next star (see earnStar)
//   'resume'    winding down for the limit, but it no longer applies (raised, or a new session)
//   'lock'      Sleep now: at Home, with no game running, or the 2-minute cap has passed
// wind is null or { reason: 'limit' | 'rest', capMs }; playing is false for the fallback screen.
function sessionStep({ screen, usedMs, limitMs, wind, playing }) {
  const over = limitMs > 0 && usedMs >= limitMs;
  if (wind) {
    if (wind.reason === 'limit' && !over) return 'resume';
    if (screen !== 'game' || !playing || usedMs >= wind.capMs) return 'lock';
    return 'wait';
  }
  if (!over) return 'play';
  return screen === 'game' && playing ? 'wind-down' : 'lock';
}

// The play time (usedMs) at which a wind-down that starts now must end: 2 more minutes at most.
function windCap(usedMs, limitMs, reason) {
  return Math.max(usedMs, reason === 'limit' ? limitMs : 0) + WIND_DOWN_MAX_MS;
}

// Does a press on the house count as a tap? Only one finger, pressed and lifted on the house,
// briefly, and not straight after a touch in the game (a palm, or a thumb sliding off a scrub).
// p: { primary, otherFinger, downAt, upAt, inside, lastGameTouchAt } (times in ms)
function isHomeTap(p) {
  if (!p.primary || p.otherFinger || !p.inside) return false;
  if (p.upAt - p.downAt > HOME_TAP_MAX_MS) return false;
  const sinceGame = p.downAt - (p.lastGameTouchAt || -Infinity);
  return !(sinceGame >= 0 && sinceGame < AFTER_GAME_TOUCH_MS);
}

// A tap (or Back) on the way Home: 'ignore' a bounce, 'arm' the house first, 'go' if armed.
function homeStep(now, armedUntil, lastTapAt) {
  if (now - lastTapAt < TAP_REPEAT_MS) return 'ignore';
  return now < armedUntil ? 'go' : 'arm';
}

// The pack's name was just said ("Dig site!"); a game line that starts with it drops the
// repeat, so "Dig site! Tap the digger to dig!" goes on with "Tap the digger to dig!".
function dropRepeat(line, said) {
  const text = String(line || '').trim();
  const name = String(said || '').trim();
  return name && text.toLowerCase().startsWith(name.toLowerCase()) ? text.slice(name.length).trim() : text;
}
// @pure-end

const settings = () => getState().settings;
const session = () => getState().session;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// A short buzz. Skipped until the page has had a real tap: Chrome refuses vibrate() before
// that (and logs it), e.g. a grown-up's very first touch being the 3-second hold after a reload.
const buzz = (ms) => {
  const ua = navigator.userActivation;
  if (!ua || ua.hasBeenActive) vibrate(ms, settings().vibrate);
};

let current = ''; // 'start' | 'home' | 'game' | 'sleep'
let game = null; // { pack, root, ctx, urls } while a game is mounted
let openSeq = 0; // bumped whenever a game opens or closes, so late async steps can tell
let stars = 0;
let starChain = Promise.resolve();
let celebration = null; // { finish } while the five-star celebration is showing
let grownUps = null; // { host, view, changes } while the grown-ups' area is open
let paused = false; // true while the grown-ups' area is open
let sleepScope = null;
let lastTouch = null; // the last touch in a game, so an earned star flies from the finger
let windDown = null; // { reason, capMs } while play winds down to Sleep (see sessionStep)
let greeting = null; // { packId, text, at, done } the pack's name, said as its tile is tapped
const family = { records: [] }; // family photo records from IndexedDB (for the Home tile)

// ---------------------------------------------------------------- the DOM

const PLAY_ICON =
  '<svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">' +
  '<path d="M34 22 L80 50 L34 78 Z" fill="#fff" stroke="#fff" stroke-width="14" stroke-linejoin="round"/></svg>';

const GEAR_RING =
  '<svg class="tt-gear-ring" viewBox="0 0 100 100" aria-hidden="true" focusable="false">' +
  '<circle class="tt-ring-track" cx="50" cy="50" r="45"/>' +
  '<circle class="tt-ring-fill" cx="50" cy="50" r="45" pathLength="100"/></svg>';

const app = document.getElementById('app') || document.body.appendChild(h('div', { id: 'app' }));

const playBtn = h('button', { class: 'tt-play', id: 'tt-play', type: 'button', 'aria-label': 'Play', html: PLAY_ICON });
const startEl = h(
  'section',
  { class: 'screen tt-start', id: 'tt-start', hidden: true, 'aria-label': 'Tiny Taps' },
  h('div', { class: 'tt-sun' }),
  h('i', { class: 'tt-cloud c1' }),
  h('i', { class: 'tt-cloud c2' }),
  h('div', { class: 'tt-hill' }),
  h('h1', { class: 'tt-title', text: 'Tiny Taps' }),
  h('div', { class: 'tt-playwrap' }, playBtn, h('p', { class: 'tt-taptext', text: 'Tap to play' })),
  h('div', { class: 'tt-start-digger', html: svg('digger', { a1: 12, a2: 6, a3: 20 }) }),
);

const homeGrid = h('div', { class: 'tt-home-grid' });
const homeArea = h('div', { class: 'tt-home-area' }, homeGrid);
const homeEl = h('section', { class: 'screen tt-home', id: 'tt-home', hidden: true, 'aria-label': 'Choose a game' }, homeArea);

const gameEl = h('section', { class: 'screen tt-game', id: 'tt-game', hidden: true });

const sleepEl = buildSleep();

const homeBtn = h('button', { class: 'tt-homebtn', id: 'tt-home-btn', type: 'button', 'aria-label': 'Home', html: svg('home') });
const starsEl = h('div', { class: 'tt-stars', id: 'tt-stars', 'aria-hidden': 'true' });
const starEls = [];
for (let i = 0; i < STAR_COUNT; i++) starEls.push(starsEl.appendChild(h('span', { class: 'tt-star' })));
// a little moon joins the stars while play winds down: rest time is coming (base.css shows it)
starsEl.append(h('span', { class: 'tt-windmoon', html: svg('moon') }));
const gearBtn = makeGear();
const topbar = h('header', { class: 'tt-topbar', id: 'tt-topbar', hidden: true }, homeBtn, starsEl, gearBtn);

const capText = h('span');
const captionEl = h('div', { class: 'tt-caption', id: 'tt-caption', 'aria-live': 'polite' }, capText);

app.append(startEl, homeEl, gameEl, sleepEl, topbar, captionEl);

const screens = { start: startEl, home: homeEl, game: gameEl, sleep: sleepEl };

function setScreen(name) {
  if (current === 'sleep' && name !== 'sleep') leaveSleep();
  current = name;
  for (const [key, el] of Object.entries(screens)) el.hidden = key !== name;
  topbar.hidden = name === 'start';
  topbar.dataset.mode = name;
  document.body.dataset.screen = name;
  disarmHome();
  armHomeIdle();
  syncWakeLock();
  syncMusic();
}

// ---------------------------------------------------------------- Start

function showStart() {
  leaveGame();
  setScreen('start');
}

startEl.addEventListener('pointerdown', () => playBtn.classList.add('pressed'));
startEl.addEventListener('pointercancel', () => playBtn.classList.remove('pressed'));
// pointerup, not pointerdown: on a touch screen only the release counts as the user gesture
// that audio, speech and fullscreen need
startEl.addEventListener('pointerup', begin);
playBtn.addEventListener('click', (e) => {
  if (e.detail === 0) begin(); // keyboard
});

function begin() {
  playBtn.classList.remove('pressed');
  if (current !== 'start') return;
  unlockAudio();
  applySettings();
  sfx.tap();
  persistStorage();
  enterFullscreen();
  takeTrap();
  checkSessionClock();
  // the time was used up before a reload (say, while winding down): straight to a calm Sleep,
  // rather than a cheerful hello and Home that vanish again a second later
  if (overLimit()) {
    lockSession();
    return;
  }
  speech.say("Hello! Let's play!");
  showHome();
}

// The back-button trap: an extra history entry, so Android Back lands in our popstate
// handler (below) instead of leaving the app. Pushed inside a tap, so Chrome keeps it.
let trapped = false;
function takeTrap() {
  history.pushState({ tinytaps: 1 }, '');
  trapped = true;
}

function enterFullscreen() {
  const installed = matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches;
  const el = document.documentElement;
  if (installed || document.fullscreenElement || !el.requestFullscreen) return;
  el.requestFullscreen({ navigationUI: 'hide' }).catch(() => {
    /* not allowed here: the game works the same in a normal tab */
  });
}

// ---------------------------------------------------------------- Home

function showHome() {
  // after a reload straight into Sleep, a grown-up's unlock is the first way in to Home
  if (!trapped) takeTrap();
  leaveGame();
  setScreen('home');
  renderHome();
}

function visiblePacks() {
  const hidden = new Set(settings().hiddenPacks || []);
  const available = (p) => !p.family || family.records.length >= 2;
  const list = PACKS.filter((p) => available(p) && !hidden.has(p.id));
  // a grown-up can't hide everything: an empty home screen would be a dead end
  return list.length ? list : PACKS.filter(available);
}

let homePhotoUrl = '';

function renderHome() {
  if (homePhotoUrl) URL.revokeObjectURL(homePhotoUrl);
  homePhotoUrl = '';
  homeGrid.replaceChildren(...visiblePacks().map(packTile));
  layoutHome();
}

function packTile(pack, i) {
  const tile = h('button', { class: 'tile tt-pack pop-in', type: 'button', 'aria-label': pack.name, dataset: { pack: pack.id } });
  tile.style.setProperty('--bg', pack.bg || '#ffffff');
  tile.style.setProperty('--toy', shade(pack.bg || '#ffffff', -0.24));
  tile.style.animationDelay = `${i * 45}ms`;
  // once it has popped in, drop the class so later hint classes start clean
  tile.addEventListener('animationend', () => tile.classList.remove('pop-in'), { once: true });
  const art = h('span', { class: 'tt-pack-art' });
  const photo = pack.family && family.records[0];
  if (photo) {
    homePhotoUrl = URL.createObjectURL(photo.blob);
    art.append(h('img', { class: 'tt-pack-photo', src: homePhotoUrl, alt: '', draggable: 'false' }));
  } else if (pack.icon) {
    art.innerHTML = svg(pack.icon);
  } else {
    art.append(h('span', { class: 'emoji', text: pack.iconEmoji || '⭐' }));
  }
  tile.append(art, h('span', { class: 'tt-pack-name', text: pack.name }));
  return tile;
}

// Tiles fill the space left under the gear: columns from bestCols, a little wider or taller
// than square where that uses the screen better, never stretched thin.
function layoutHome() {
  if (current !== 'home') return;
  const n = homeGrid.children.length;
  const r = homeArea.getBoundingClientRect();
  if (!n || r.width < 50 || r.height < 50) return;
  const gap = Math.round(clamp(Math.min(r.width, r.height) * 0.035, 10, 20));
  const cols = bestCols(n, r.width, r.height);
  const rows = Math.ceil(n / cols);
  const cellW = (r.width - gap * (cols - 1)) / cols;
  const cellH = (r.height - gap * (rows - 1)) / rows;
  const tw = Math.floor(Math.min(cellW, cellH * 1.5, 280));
  const th = Math.floor(Math.min(cellH, tw * 1.25, 260));
  homeGrid.style.setProperty('--tile-w', `${tw}px`);
  homeGrid.style.setProperty('--tile-h', `${th}px`);
  homeGrid.style.setProperty('--tile-pad', `${Math.round(clamp(Math.min(tw, th) * 0.08, 6, 18))}px`);
  homeGrid.style.setProperty('--gap', `${gap}px`);
  // +1 px of slack so rounding can never push the last tile of a row onto the next one
  homeGrid.style.setProperty('--grid-w', `${cols * tw + (cols - 1) * gap + 1}px`);
}

let layoutQueued = false;
addEventListener('resize', () => {
  if (layoutQueued) return;
  layoutQueued = true;
  requestAnimationFrame(() => {
    layoutQueued = false;
    layoutHome();
  });
});

let opening = false;
function tapPack(tile) {
  const pack = PACKS.find((p) => p.id === tile.dataset.pack);
  if (!pack || current !== 'home' || opening) return;
  opening = true; // one pack per tap, however many fingers land
  sfx.tap();
  // a free word on every visit ("Car wash!"); the game's first line waits for it (wrapGameSpeech)
  const text = `${pack.name}!`;
  greeting = { packId: pack.id, text, at: performance.now(), done: speech.say(text) };
  tile.classList.add('pressed');
  setTimeout(() => {
    tile.classList.remove('pressed');
    opening = false;
    if (current === 'home' && !paused) openPack(pack);
  }, 140);
}

homeGrid.addEventListener('pointerdown', (e) => {
  const tile = e.target.closest('.tt-pack');
  if (tile) tapPack(tile);
});
homeGrid.addEventListener('click', (e) => {
  const tile = e.target.closest('.tt-pack');
  if (tile && e.detail === 0) tapPack(tile); // keyboard
});

// After a quiet spell at Home one tile gives a little hop, to invite a tap.
let homeIdleTimer = 0;
function armHomeIdle() {
  clearTimeout(homeIdleTimer);
  if (current === 'home') homeIdleTimer = setTimeout(nudgeHome, 9000);
}
function nudgeHome() {
  if (current !== 'home') return;
  const tiles = [...homeGrid.children];
  const tile = tiles[Math.floor(Math.random() * tiles.length)];
  if (tile && !paused) {
    tile.classList.add('nudge');
    setTimeout(() => tile.classList.remove('nudge'), 3000);
  }
  armHomeIdle();
}
homeEl.addEventListener('pointerdown', armHomeIdle, true);

// ---------------------------------------------------------------- Game

const topInset = () => Math.round(topbar.getBoundingClientRect().height) || 72;

async function openPack(pack) {
  leaveGame();
  const seq = ++openSeq;
  const root = h('div', { class: 'game-root', dataset: { pack: pack.id } });
  gameEl.replaceChildren(root);
  setScreen('game');

  const records = await loadFamily();
  if (seq !== openSeq) return; // left again while the photos loaded
  const urls = [];
  const photos = records.map((r) => {
    const url = URL.createObjectURL(r.blob);
    urls.push(url);
    return { id: r.id, name: r.name, url };
  });
  const urlById = new Map(photos.map((p) => [p.id, p.url]));

  let ctx = null;
  const mine = () => game && game.ctx === ctx; // a game that has been left can't steer the app
  ctx = makeGameCtx({
    root,
    pack,
    state: getState(),
    save,
    family: photos,
    addStar: () => (mine() ? addStar() : Promise.resolve()),
    home: () => mine() && leaveToHome(),
    topInset,
  });
  wrapGameSpeech(ctx.scope, pack);
  game = { pack, root, ctx, urls };
  syncMusic();

  let items = [];
  if (pack.kind === 'find') items = pack.family ? familyItems(records, (r) => urlById.get(r.id)) : pack.items || [];
  if (pack.family && items.length < 2) {
    showHome(); // the photos changed under us; the Family tile only shows with 2+
    return;
  }

  const file = pack.kind === 'find' ? 'find' : pack.id;
  try {
    const mod = await import(`./games/${file}.js`);
    if (!mine()) return;
    if (typeof mod.start !== 'function') throw new Error(`games/${file}.js has no start()`);
    const running = mod.start(ctx, items);
    if (running && typeof running.then === 'function') running.catch((err) => gameFailed(ctx, err));
  } catch (err) {
    gameFailed(ctx, err);
    return;
  }
  // never a blank screen: a game that drew nothing at all gets the friendly fallback
  ctx.scope.timeout(() => {
    if (mine() && !root.childElementCount) gameFailed(ctx, new Error('the game drew nothing'));
  }, 2500);
}

function leaveGame() {
  openSeq++;
  finishCelebration();
  const g = game;
  game = null;
  if (g) {
    try {
      g.ctx.scope.end();
    } catch (e) {
      console.error(e);
    }
    for (const url of g.urls) URL.revokeObjectURL(url);
    save();
  }
  gameEl.replaceChildren();
}

function gameFailed(ctx, err) {
  if (err instanceof Cancelled || !game || game.ctx !== ctx || game.failed) return;
  game.failed = true; // once is enough, however many ways it fails
  // nothing is logged with names: a Family error could quote one, so only its type is kept
  const detail = ctx.pack.family ? String((err && err.name) || 'Error') : err;
  console.error(`[tinytaps] the "${ctx.pack.id}" game could not run, so the fallback is showing.`, detail);
  showFallback(ctx);
}

// A friendly stand-in when a game can't run: a digger to honk and a big Home button.
function showFallback(ctx) {
  try {
    ctx.scope.end(); // whatever the game started stops here
  } catch {
    /* already ended */
  }
  const digger = h('button', { class: 'tt-fallback-digger', type: 'button', 'aria-label': 'Digger', html: svg('digger', { a1: 4, a2: -6, a3: 10 }) });
  const homeTile = h('button', { class: 'tile tt-fallback-home nudge', type: 'button', 'aria-label': 'Home', html: svg('home') });
  let lastHonk = 0;
  digger.addEventListener('pointerdown', () => {
    const now = performance.now();
    if (now - lastHonk < 600) return;
    lastHonk = now;
    sfx.honk();
    restartClass(digger, 'wiggle');
    speech.say('Beep beep!');
  });
  // one tap is enough here: there is no half-finished game to lose
  homeTile.addEventListener('pointerdown', () => {
    sfx.tap();
    leaveToHome();
  });
  ctx.root.replaceChildren(h('div', { class: 'tt-fallback' }, digger, homeTile));
  syncMusic();
  speech.say("Let's play something else!");
}

// Leaving a game for Home. While play winds down (or the time is up) the way out is Sleep:
// Home would only offer a new game that the limit then takes away.
function leaveToHome() {
  if (windDown || overLimit()) lockSession();
  else showHome();
}

// ---------------------------------------------------------------- the house (Home in a game)
// One stray touch must not throw away a half-washed car or a half-filled truck: a bubble
// chased up under the top bar, a thumb holding the phone in landscape, a palm, or Android's
// edge back-swipe while rubbing. So the house acts on release, only for a clean single-finger
// tap (isHomeTap), and asks first: the first tap makes it grow, wiggle and glow, and a second
// tap within 3 s goes Home. Android Back works the same way, with 2 s. A touch in the game
// in between disarms it again. The fallback screen (no game to lose) goes Home at once.

let homePress = null; // { id, downAt, otherFinger } the finger on the house now
let homeArmedUntil = 0;
let homeLastTapAt = -Infinity;
let homeDisarmTimer = 0;
const playing = () => !!(game && !game.failed);

homeBtn.addEventListener('pointerdown', (e) => {
  if (current !== 'game') return;
  homeBtn.classList.add('pressed'); // moves at once, whatever the touch turns out to be
  homePress = { id: e.pointerId, downAt: performance.now(), primary: e.isPrimary, otherFinger: false };
});
homeBtn.addEventListener('pointerup', (e) => {
  homeBtn.classList.remove('pressed');
  const p = homePress;
  homePress = null;
  if (!p || p.id !== e.pointerId || current !== 'game') return;
  const r = homeBtn.getBoundingClientRect();
  const slack = 10; // a finger rolls a little as it lifts
  const inside = e.clientX >= r.left - slack && e.clientX <= r.right + slack && e.clientY >= r.top - slack && e.clientY <= r.bottom + slack;
  const tap = isHomeTap({ ...p, upAt: performance.now(), inside, lastGameTouchAt: lastTouch ? lastTouch.t : 0 });
  if (tap) homeRequest(HOME_CONFIRM_MS, true);
});
homeBtn.addEventListener('pointercancel', () => {
  homeBtn.classList.remove('pressed');
  homePress = null;
});
// another finger anywhere while one is on the house: a grip or a palm, not a tap
addEventListener(
  'pointerdown',
  (e) => {
    if (homePress && e.pointerId !== homePress.id) homePress.otherFinger = true;
  },
  true,
);
homeBtn.addEventListener('click', (e) => {
  if (e.detail === 0 && current === 'game') leaveToHome(); // keyboard: a grown-up, no need to ask
});

// A tap on the house or an Android Back press while a game is showing.
function homeRequest(confirmMs, isTap) {
  if (!playing()) {
    if (isTap) sfx.tap();
    leaveToHome();
    return;
  }
  const now = performance.now();
  const step = isTap ? homeStep(now, homeArmedUntil, homeLastTapAt) : now < homeArmedUntil ? 'go' : 'arm';
  if (step === 'ignore') return;
  if (isTap) homeLastTapAt = now;
  sfx.tap();
  if (step === 'go') leaveToHome();
  else armHome(confirmMs);
}

function armHome(ms) {
  homeArmedUntil = performance.now() + ms;
  homeBtn.classList.add('armed', 'glow');
  restartClass(homeBtn, 'wiggle');
  clearTimeout(homeDisarmTimer);
  homeDisarmTimer = setTimeout(disarmHome, ms);
}

function disarmHome() {
  homeArmedUntil = 0;
  clearTimeout(homeDisarmTimer);
  homeBtn.classList.remove('armed', 'glow', 'wiggle', 'pressed');
}

gameEl.addEventListener(
  'pointerdown',
  (e) => {
    lastTouch = { x: e.clientX, y: e.clientY, t: performance.now() };
    if (homeArmedUntil) disarmHome(); // back to playing: the next house tap asks again
  },
  true,
);

// Every game line goes through here (ctx.say() calls scope.say(), so both ways are covered).
// 1. The game's first line waits for the pack's name to finish and drops a repeat of it.
// 2. While the grown-ups' area is open (or the app is in the background) lines wait instead
//    of talking over the grown-up. On return only the newest waiting line is spoken: older
//    ones resolve unsaid, just as speech.js lets a new line replace an old one.
const heldLines = [];
const quiet = () => paused || document.hidden;

function wrapGameSpeech(scope, pack) {
  const say = scope.say.bind(scope);
  const g = greeting;
  const hello = g && g.packId === pack.id && performance.now() - g.at < GREETING_FRESH_MS ? g : null;
  greeting = null;
  // every line waits behind the name (capped, in case a voice never reports the end of it),
  // so a second line can't jump ahead of the first
  let gate = hello ? Promise.race([hello.done, wait(2500)]) : null;
  if (gate) gate.then(() => (gate = null));
  let first = true;
  scope.say = async (line) => {
    let text = line;
    const isFirst = first;
    first = false;
    if (gate) {
      await gate;
      scope.check();
    }
    if (isFirst && hello) {
      text = dropRepeat(text, hello.text);
      if (!text) return;
    }
    if (!quiet()) return say(text);
    scope.check();
    return new Promise((resolve, reject) => {
      for (const held of heldLines.splice(0)) held.resolve();
      heldLines.push({ scope, text, say, resolve, reject });
    });
  };
  scope.onEnd(() => {
    for (let i = heldLines.length - 1; i >= 0; i--) {
      if (heldLines[i].scope === scope) heldLines.splice(i, 1)[0].reject(new Cancelled());
    }
  });
}

function releaseHeldLines() {
  if (quiet()) return;
  for (const line of heldLines.splice(0)) line.say(line.text).then(line.resolve, line.reject);
}

// ---------------------------------------------------------------- stars and the celebration

function renderStars() {
  starEls.forEach((el, i) => {
    const on = String(i < stars);
    if (el.dataset.on === on) return;
    el.dataset.on = on;
    el.innerHTML = svg('star', { on: i < stars });
  });
  document.body.dataset.stars = String(stars);
}

// Stars are earned one at a time, in order, even if a game asks quickly.
function addStar() {
  const run = starChain.then(earnStar);
  starChain = run.catch(() => {});
  return run;
}

async function earnStar() {
  if (current !== 'game') return;
  const slot = starEls[Math.min(stars, STAR_COUNT - 1)];
  await flyStar(slot);
  if (current !== 'game') return;
  stars = Math.min(STAR_COUNT, stars + 1);
  renderStars();
  restartClass(slot, 'lit');
  sfx.sparkle();
  if (stars >= STAR_COUNT) {
    await celebrate();
    stars = 0;
    renderStars();
  }
  // winding down: this star ends a round, wash, truck or golden bubble, the calm moment to stop
  if (windDown && current === 'game') await restAfterStar();
}

// A short beat so the star lands and any last word finishes, then Sleep. The game is still
// waiting on its addStar(), so it doesn't start another round meanwhile.
async function restAfterStar() {
  const g = game;
  await wait(700);
  const until = performance.now() + 2500;
  while (speech.isSpeaking() && performance.now() < until) await wait(150);
  // the grown-ups' area may have opened meanwhile; then the next star (or the cap) ends play
  if (windDown && current === 'game' && game === g && !paused) lockSession();
}

// A star flies from the child's finger (or the middle of the screen) up to its slot.
async function flyStar(slot) {
  if (reducedMotion()) return;
  const to = centerOf(slot);
  const recent = lastTouch && performance.now() - lastTouch.t < 4000;
  const from = recent ? lastTouch : { x: innerWidth / 2, y: innerHeight * 0.55 };
  const el = h('div', { class: 'tt-flystar', html: svg('star', { on: true }) });
  document.body.append(el);
  const at = (x, y, s, deg) => `translate(${(x - 32).toFixed(1)}px, ${(y - 32).toFixed(1)}px) scale(${s}) rotate(${deg}deg)`;
  const anim = el.animate(
    [
      { transform: at(from.x, from.y, 0.4, 0), opacity: 0 },
      { transform: at(from.x, from.y - 40, 1.3, 90), opacity: 1, offset: 0.3 },
      { transform: at(to.x, to.y, 0.55, 360), opacity: 1 },
    ],
    { duration: 700, easing: 'cubic-bezier(.5, 0, .3, 1)', fill: 'forwards' },
  );
  try {
    await anim.finished;
  } catch {
    /* cancelled */
  }
  el.remove();
}

function celebrate() {
  return new Promise((resolve) => {
    const el = h(
      'div',
      { class: 'tt-celebrate', id: 'tt-celebrate', 'aria-hidden': 'true' },
      h('div', { class: 'tt-cel-rays' }),
      h('div', { class: 'tt-cel-star', html: svg('star', { on: true }) }),
    );
    for (let i = 0; i < STAR_COUNT; i++) {
      const mini = h('div', { class: 'tt-cel-mini', html: svg('star', { on: true }) });
      mini.style.setProperty('--a', `${i * 72}deg`);
      mini.style.animationDelay = `${300 + i * 70}ms`;
      el.append(mini);
    }
    document.body.append(el);

    const timers = [];
    const handle = {
      finish() {
        if (celebration !== handle) return;
        celebration = null;
        timers.forEach(clearTimeout);
        // the party is over now: .out fades the overlay and lets taps through it (base.css),
        // so Home and the game work at once rather than after the fade
        el.classList.add('out');
        setTimeout(() => el.remove(), 420);
        resolve();
      },
    };
    celebration = handle;

    // extra taps during the party just make more confetti
    let lastPop = 0;
    el.addEventListener('pointerdown', (e) => {
      const now = performance.now();
      if (now - lastPop < 200) return;
      lastPop = now;
      sfx.pop(1 + Math.random() * 0.5);
      confetti(e.clientX, e.clientY, 10);
    });

    sfx.tada();
    buzz(40);
    const spoken = speech.say('Well done! Five stars!');
    const w = innerWidth;
    const hh = innerHeight;
    confetti(w / 2, hh * 0.45, 36);
    timers.push(setTimeout(() => confetti(w * 0.2, hh * 0.3, 26), 650));
    timers.push(setTimeout(() => confetti(w * 0.8, hh * 0.3, 26), 1300));
    // about 3 s, without cutting the praise short (capped in case the voice never reports back)
    const shown = new Promise((r) => timers.push(setTimeout(r, 3000)));
    Promise.all([spoken, shown]).then(() => handle.finish());
    timers.push(setTimeout(() => handle.finish(), 6000));
  });
}

function finishCelebration() {
  if (celebration) celebration.finish();
}

// ---------------------------------------------------------------- session limit and Sleep

function limitMs() {
  const minutes = Number(settings().sessionMinutes);
  return minutes > 0 ? minutes * 60 * 1000 : 0;
}

function overLimit() {
  const lim = limitMs();
  return lim > 0 && (Number(session().usedMs) || 0) >= lim;
}

// Starts a new session after a long break and lifts the lock after an hour.
// Returns 'locked' | 'unlocked' | 'new' | 'ok'.
function checkSessionClock(now = Date.now()) {
  const s = session();
  if (s.locked) {
    if (!(s.lockedAt <= now)) {
      s.lockedAt = now; // the clock went backwards: count the hour from now
      saveNow();
    }
    if (now - s.lockedAt < UNLOCK_MS) return 'locked';
    s.locked = false;
    s.lockedAt = 0;
    s.usedMs = 0;
    s.lastActive = now;
    saveNow();
    return 'unlocked';
  }
  if (s.usedMs && now - (Number(s.lastActive) || 0) > NEW_SESSION_MS) {
    s.usedMs = 0;
    save();
    return 'new';
  }
  return 'ok';
}

// Counts visible play time: Home and games, not Start, Sleep or the grown-ups' area.
let tickAt = 0;
let tickCount = 0;
function tick() {
  const counting = (current === 'home' || current === 'game') && !paused && !document.hidden;
  if (!counting) {
    tickAt = 0;
    return;
  }
  const now = Date.now();
  const s = session();
  if (tickAt) s.usedMs = (Number(s.usedMs) || 0) + clamp(now - tickAt, 0, 5000);
  tickAt = now;
  s.lastActive = now;
  if (++tickCount % 5 === 0) save();
  applySessionStep();
}

// The limit never pulls a game away mid-task (a toddler's surest route to a meltdown): play
// winds down and Sleep comes after the next star, or after 2 more minutes at most. At Home it
// comes at once. See sessionStep for the rules.
function applySessionStep() {
  if (current !== 'home' && current !== 'game') return;
  const usedMs = Number(session().usedMs) || 0;
  const step = sessionStep({ screen: current, usedMs, limitMs: limitMs(), wind: windDown, playing: playing() });
  // at the 2-minute cap, still let a line that is being said finish (a few seconds' grace)
  const midLine = windDown && current === 'game' && speech.isSpeaking() && usedMs < windDown.capMs + 6000;
  if (step === 'lock' && midLine && playing()) return;
  if (step === 'lock') lockSession();
  else if (step === 'wind-down') startWindDown('limit');
  else if (step === 'resume') stopWindDown();
}

// reason: 'limit' (the time is up) or 'rest' (a grown-up chose "Rest time now")
function startWindDown(reason) {
  if (windDown) return;
  windDown = { reason, capMs: windCap(Number(session().usedMs) || 0, limitMs(), reason) };
  topbar.dataset.winding = '1';
}

function stopWindDown() {
  windDown = null;
  delete topbar.dataset.winding;
}

function lockSession() {
  stopWindDown();
  const s = session();
  s.locked = true;
  s.lockedAt = Date.now();
  saveNow();
  showSleep(true);
}

function showSleep(sayGoodbye) {
  leaveGame();
  setScreen('sleep');
  if (sleepScope) sleepScope.end();
  const scope = (sleepScope = new Scope());
  if (sayGoodbye) {
    scope.run(async () => {
      await scope.wait(500);
      await scope.say('All done! Time for a rest. Bye bye!');
      await scope.wait(700);
      sfx.snore();
      await scope.wait(2600);
      sfx.snore();
    });
  }
  // the lock lifts by itself after an hour, even if the screen stays on
  scope.interval(() => {
    if (current === 'sleep' && checkSessionClock() === 'unlocked') showStart();
  }, 15000);
}

function leaveSleep() {
  if (sleepScope) sleepScope.end();
  sleepScope = null;
}

function buildSleep() {
  const el = h('section', { class: 'screen tt-sleep', id: 'tt-sleep', hidden: true, 'aria-label': 'Time for a rest' });
  // a fixed scatter of twinkling stars (seeded, so the sky looks the same every night)
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 28; i++) {
    const big = i % 7 === 0;
    const star = h('i', { class: big ? 'tt-skystar big' : 'tt-skystar', html: big ? svg('sparkle') : null });
    star.style.left = `${(3 + rnd() * 94).toFixed(1)}%`;
    star.style.top = `${(5 + rnd() * 52).toFixed(1)}%`;
    star.style.animationDuration = `${(2.4 + rnd() * 2.6).toFixed(2)}s`;
    star.style.animationDelay = `${(-rnd() * 4).toFixed(2)}s`;
    el.append(star);
  }
  el.append(
    h('div', { class: 'tt-moon', html: svg('moon') }),
    h('div', { class: 'tt-night-hill' }),
    h('div', { class: 'tt-sleep-digger', html: svg('digger', SLEEPY_POSE) }),
    h('div', { class: 'tt-zzz', 'aria-hidden': 'true' }, h('i', { text: 'z' }), h('i', { text: 'z' }), h('i', { text: 'Z' })),
    h('p', { class: 'tt-sleep-note', text: 'All done for now. Grown-ups: hold the gear for 3 seconds.' }),
  );
  // Sleep ignores the child: a tap only makes a little twinkle
  let lastTwinkle = 0;
  el.addEventListener('pointerdown', (e) => {
    const now = performance.now();
    if (now - lastTwinkle < 120) return;
    lastTwinkle = now;
    const r = el.getBoundingClientRect();
    const t = h('i', { class: 'tt-tap-twinkle', html: svg('sparkle') });
    t.style.left = `${(e.clientX - r.left).toFixed(0)}px`;
    t.style.top = `${(e.clientY - r.top).toFixed(0)}px`;
    el.append(t);
    setTimeout(() => t.remove(), 1200);
  });
  return el;
}

// ---------------------------------------------------------------- the grown-ups' gate

// A 3-second hold on the faint gear; the ring fills while held and letting go resets it.
function makeGear() {
  const btn = h('button', { class: 'tt-gear', id: 'tt-gear', type: 'button', 'aria-label': "Grown-ups: hold for 3 seconds", html: GEAR_RING + svg('gear') });
  const fill = btn.querySelector('.tt-ring-fill');
  let anim = null;
  let pointer = null;
  const reset = () => {
    if (anim) {
      anim.onfinish = null;
      anim.cancel();
    }
    anim = null;
    pointer = null;
    btn.classList.remove('holding');
  };
  btn.addEventListener('pointerdown', (e) => {
    if (anim || grownUps || celebration) return;
    pointer = e.pointerId;
    try {
      btn.setPointerCapture(pointer);
    } catch {
      /* the window-level pointerup below still resets */
    }
    btn.classList.add('holding');
    anim = fill.animate([{ strokeDashoffset: 100 }, { strokeDashoffset: 0 }], { duration: HOLD_MS, easing: 'linear', fill: 'forwards' });
    anim.onfinish = () => {
      reset();
      buzz(30);
      openGrownUps();
    };
  });
  for (const type of ['pointerup', 'pointercancel']) {
    addEventListener(type, (e) => {
      if (e.pointerId === pointer) reset();
    });
  }
  btn.addEventListener('lostpointercapture', (e) => {
    if (e.pointerId === pointer) reset();
  });
  return btn;
}

async function openGrownUps() {
  if (grownUps) return;
  paused = true;
  speech.stop();
  finishCelebration();
  // pointer-events stay off for a moment so the finger that finished the hold can't press
  // whatever opens under it
  const host = h('div', { class: 'tt-parent arming', id: 'tt-grownups', role: 'dialog', 'aria-modal': 'true', 'aria-label': "Grown-ups' area" });
  document.body.append(host);
  document.body.dataset.grownups = '1';
  setTimeout(() => host.classList.remove('arming'), 450);
  const handle = { host, view: null, changes: new Set() };
  grownUps = handle;
  syncMusic(); // the music rests while a grown-up changes settings
  try {
    const mod = await import('./parent.js');
    if (grownUps !== handle) return;
    handle.view = mod.mountGrownUps(host, parentApi());
  } catch (err) {
    console.error("[tinytaps] the grown-ups' area could not open", err);
    if (grownUps === handle) host.replaceChildren(emergencyPanel());
  }
}

function parentApi() {
  return {
    version: VERSION,
    sessionInfo: () => {
      const s = session();
      return {
        locked: !!s.locked,
        lockedAt: s.lockedAt || 0,
        unlockAt: s.locked ? (s.lockedAt || 0) + UNLOCK_MS : 0,
        usedMs: Number(s.usedMs) || 0,
        limitMs: limitMs(),
        winding: !!windDown,
      };
    },
    moreTime,
    restNow: () => closeGrownUps({ rest: true }),
    close: () => closeGrownUps(),
    changed: (what) => grownUps && grownUps.changes.add(what),
    offline: () => ({ ...sw, registration: undefined }),
    checkForUpdates,
    restart: () => location.reload(),
  };
}

// "5 more minutes": unlock with five minutes left on the clock, then back to play.
function moreTime() {
  const s = session();
  const lim = limitMs();
  s.locked = false;
  s.lockedAt = 0;
  s.usedMs = lim ? Math.max(0, lim - MORE_MS) : 0;
  s.lastActive = Date.now();
  saveNow();
  closeGrownUps();
}

// rest: the grown-up chose "Rest time now", the same calm ending as the time limit's.
function closeGrownUps({ rest = false } = {}) {
  const g = grownUps;
  if (!g) return;
  grownUps = null;
  try {
    if (g.view && g.view.destroy) g.view.destroy();
  } catch (e) {
    console.error(e);
  }
  g.host.remove();
  delete document.body.dataset.grownups;
  paused = false;
  tickAt = 0;
  applySettings();

  const s = session();
  const changes = g.changes;
  // a grown-up who raised or switched off the time limit has unlocked it as well. (Only on a
  // limit change: a "Rest time now" lock comes before the limit, and must survive a visit.)
  if (s.locked && changes.has('limit') && !overLimit()) {
    s.locked = false;
    s.lockedAt = 0;
    saveNow();
  }
  const affected = current === 'game' && game && gameAffected(game.pack, changes);
  const refresh = changes.has('family') ? loadFamily() : Promise.resolve();
  if (rest && !s.locked && (current === 'home' || current === 'game')) {
    // in a game, the current round finishes first; at Home (or if the game must close) Sleep now
    if (current === 'game' && playing() && !affected) startWindDown('rest');
    else lockSession();
  } else if (current === 'sleep') {
    if (!s.locked) refresh.then(showHome);
  } else if (affected) {
    refresh.then(showHome);
  } else if (current === 'home' && (changes.has('packs') || changes.has('family'))) {
    refresh.then(() => current === 'home' && renderHome());
  } else {
    applySessionStep(); // e.g. the limit was lowered below the time already played, or raised
  }
  releaseHeldLines();
}

function gameAffected(pack, changes) {
  if (changes.has('packs') && (settings().hiddenPacks || []).includes(pack.id)) return true;
  if (changes.has('progress') && pack.kind === 'find') return true;
  return changes.has('family') && !!pack.family;
}

// Shown only if parent.js itself fails to load: enough to get back to play.
function emergencyPanel() {
  const back = h('button', { class: 'tt-btn primary', type: 'button', text: 'Back to play' });
  back.addEventListener('click', () => closeGrownUps());
  const kids = [
    h('h2', { text: "The grown-ups' area didn't open." }),
    h('p', { class: 'tt-muted', text: 'Close the app and open it again to try once more.' }),
  ];
  const btns = h('div', { class: 'tt-btns' }, back);
  if (session().locked) {
    const more = h('button', { class: 'tt-btn go', type: 'button', text: '5 more minutes' });
    more.addEventListener('click', moreTime);
    btns.append(more);
  }
  return h('div', { class: 'tt-p-body' }, h('div', { class: 'tt-card' }, ...kids, btns));
}

// ---------------------------------------------------------------- captions and settings

let captionTimer = 0;
function showCaption(text) {
  clearInterval(captionTimer);
  if (!text || !settings().captions) {
    captionEl.classList.remove('on');
    return;
  }
  capText.textContent = text;
  captionEl.classList.add('on');
  // speech.js reports when a line starts; hide the caption once the voice has gone quiet
  let quietMs = 0;
  captionTimer = setInterval(() => {
    quietMs = speech.isSpeaking() ? 0 : quietMs + 200;
    if (quietMs >= 1200) {
      clearInterval(captionTimer);
      captionEl.classList.remove('on');
    }
  }, 200);
}

function applySettings() {
  const st = settings();
  speech.setSpeechOptions({ voiceURI: st.voiceURI || '', rate: Number(st.rate) || DEFAULT_RATE, pitch: Number(st.pitch) || 1.1 });
  const vol = Number(st.volume);
  setVolume(Number.isFinite(vol) ? vol : 0.6);
  const mv = Number(st.musicVolume);
  music.setMusicVolume(Number.isFinite(mv) ? mv : 0.35);
  music.setMusicEnabled(st.music !== false);
  if (!st.captions) captionEl.classList.remove('on');
  syncMusic();
}

// ---------------------------------------------------------------- music

// Which tune fits the screen now: a gentle tune at Home, each play game its own, a lullaby on
// Sleep. The word games stay quiet so every word is clear, and so does the grown-ups' area.
const GAME_TUNES = { carwash: 'carwash', digsite: 'digsite', bubbles: 'bubbles' };

function musicNow() {
  if (grownUps) return '';
  if (current === 'home') return 'home';
  if (current === 'sleep') return 'lullaby';
  if (current === 'game' && game && !game.failed && game.pack.kind !== 'find') return GAME_TUNES[game.pack.id] || '';
  return '';
}

function syncMusic() {
  const id = musicNow();
  if (!id) music.stopMusic();
  else if (music.nowPlaying() !== id) music.playTune(id, id === 'lullaby' ? { loops: 2 } : {});
}

function loadFamily() {
  return listFamily().then((records) => {
    family.records = records || [];
    return family.records;
  });
}

// ---------------------------------------------------------------- phone behaviour

// Keep the screen on while Home or a game is showing.
let wakeSentinel = null;
let wakePending = false;
const wantWake = () => (current === 'home' || current === 'game') && !document.hidden;
async function syncWakeLock() {
  if (!('wakeLock' in navigator)) return;
  if (wantWake() && !wakeSentinel && !wakePending) {
    wakePending = true;
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      wakeSentinel = sentinel;
      sentinel.addEventListener('release', () => {
        if (wakeSentinel === sentinel) wakeSentinel = null;
      });
    } catch {
      /* refused (battery saver, page not visible...): the screen may just dim */
    }
    wakePending = false;
    if (!wantWake() && wakeSentinel) syncWakeLock(); // the screen changed while we asked
  } else if (!wantWake() && wakeSentinel) {
    const sentinel = wakeSentinel;
    wakeSentinel = null;
    sentinel.release().catch(() => {});
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    speech.stop();
    suspendAudio();
    tickAt = 0;
    saveNow();
    return;
  }
  resumeAudio();
  if (checkSessionClock() === 'unlocked' && current === 'sleep') showStart();
  syncWakeLock();
  releaseHeldLines();
});
addEventListener('pagehide', saveNow);

// Android back: in a game the first press makes the house wiggle and a second within 2 s goes
// Home (an edge back-swipe while rubbing in Car Wash is easy to do by accident); everywhere
// else after Start it does nothing. The trap entry is pushed again each time so the next
// press is caught too.
addEventListener('popstate', () => {
  if (current === 'start') return; // on Start, Back may leave the app
  takeTrap();
  if (grownUps) closeGrownUps();
  else if (current === 'game' && !celebration) homeRequest(BACK_CONFIRM_MS, false);
});

// No long-press menu, image dragging, double-tap or pinch zoom, or text selection outside
// the grown-ups' area. (Pull-to-refresh and scrolling are off in base.css.)
const elementOf = (t) => (t instanceof Element ? t : t && t.parentElement) || document.body;
document.addEventListener('contextmenu', (e) => {
  if (!elementOf(e.target).closest('input, textarea')) e.preventDefault();
});
document.addEventListener('dragstart', (e) => e.preventDefault());
document.addEventListener('selectstart', (e) => {
  if (!elementOf(e.target).closest('.tt-parent')) e.preventDefault();
});
document.addEventListener('dblclick', (e) => e.preventDefault());
document.addEventListener(
  'touchmove',
  (e) => {
    if (e.touches.length > 1) e.preventDefault();
  },
  { passive: false },
);
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && grownUps) closeGrownUps();
});

// Any later tap re-wakes audio the phone may have paused (a call, another app...). Only
// releases count as a user gesture on touch screens.
addEventListener(
  'pointerup',
  () => {
    if (current && current !== 'start') unlockAudio();
  },
  true,
);

// ---------------------------------------------------------------- offline (service worker)

const sw = { supported: 'serviceWorker' in navigator && !!window.isSecureContext, controlled: false, updateReady: false, error: '', registration: null };

function registerServiceWorker() {
  if (!sw.supported) return;
  let controller = navigator.serviceWorker.controller;
  sw.controlled = !!controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // the first install takes control quietly; a later change means an update is in place
    if (controller) sw.updateReady = true;
    controller = navigator.serviceWorker.controller;
    sw.controlled = !!controller;
  });
  const register = () =>
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .then((reg) => {
        sw.registration = reg;
      })
      .catch((err) => {
        sw.error = String((err && err.message) || err);
        console.warn('[tinytaps] offline mode is not available:', sw.error);
      });
  if (document.readyState === 'complete') register();
  else addEventListener('load', register, { once: true });
}

// For the grown-ups' "Check for updates": 'latest' | 'ready' | 'unavailable' | 'offline'.
async function checkForUpdates() {
  const reg = sw.registration;
  if (!reg) return 'unavailable';
  try {
    await reg.update();
  } catch {
    return 'offline';
  }
  const incoming = reg.installing || reg.waiting;
  if (incoming) {
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 20000);
      incoming.addEventListener('statechange', () => {
        if (incoming.state === 'activated' || incoming.state === 'redundant') {
          clearTimeout(t);
          resolve();
        }
      });
    });
    if (incoming.state === 'activated') sw.updateReady = true;
  }
  return sw.updateReady ? 'ready' : 'latest';
}

// ---------------------------------------------------------------- small helpers

function restartClass(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth; // reflow, so the animation plays again
  el.classList.add(cls);
}

// Lighter (amt > 0) or darker (amt < 0) version of a #rrggbb colour, for the toy shadows.
function shade(hex, amt) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#c5d3db';
  const n = parseInt(m[1], 16);
  const ch = (c) => Math.round(clamp(amt < 0 ? c * (1 + amt) : c + (255 - c) * amt, 0, 255));
  return `rgb(${ch(n >> 16)}, ${ch((n >> 8) & 255)}, ${ch(n & 255)})`;
}

// ---------------------------------------------------------------- boot

// LOCAL WORKAROUND (PLATFORM):
// Older builds saved a factory speed of 0.9 or 0.8. Since 1.1.0 the factory speed is 1, the
// recorded voice's natural pace. A saved old default that no grown-up
// chose is moved to 1 once (parent.js sets meta.rateChosen when the speed slider is used).
function settleDefaultRate() {
  const { settings: st, meta } = getState();
  if (meta.rateChosen || meta.rateSettled) return;
  if ([0.8, 0.9].includes(Number(st.rate))) st.rate = DEFAULT_RATE;
  meta.rateSettled = true;
  save();
}

function boot() {
  settleDefaultRate();
  const st = settings();
  speech.initSpeech({ voiceURI: st.voiceURI || '', rate: Number(st.rate) || DEFAULT_RATE, pitch: Number(st.pitch) || 1.1 });
  speech.onCaption(showCaption);
  speech.onSpeaking(music.duck); // the music dips under every spoken line
  applySettings();
  renderStars();
  checkSessionClock();
  // every launch starts on Start (audio needs a tap), unless it's still time for a rest
  if (session().locked) showSleep(false);
  else showStart();
  document.body.dataset.ready = '1';
  loadFamily().then(() => current === 'home' && renderHome());
  setInterval(tick, TICK_MS);
  registerServiceWorker();
}

boot();
