// Tiny Taps: the "Where's the ...?" game (LEARN). CONTRACT sections 4 and 7.
//
// A round: the learning model (learn.js) picks a word and 2 to 4 pictures, the tiles pop in and
// the voice asks "Where's the digger?". A right tap gets the praise sequence (ding, confetti,
// "Yes! Digger!", the word's sound line, sometimes "Can you say digger?" with a 4 s pause for
// the child to try, then "Digger!" and a star). A wrong tap is still a short lesson: the game
// names what was tapped ("That's the tractor."), points at the answer and asks again. Nothing
// ever fails: after 26 s idle the game shows the answer itself.
//
// Flow: one async loop (run) drives showcase -> rounds -> intro cards. Taps do only the instant
// feedback plus short interruptible speech (talk); anything that must not be cut off (praise)
// runs in the loop while `phase` keeps new taps out. Every timer, listener and line of speech
// goes through ctx.scope, so leaving the game stops all of it.

import { h, bestCols, clamp, shuffle, Cancelled } from '../util.js';
import { svg, ART } from '../art.js';
import { pickTarget, pickChoices, record, pool } from '../learn.js';
import { familyItems, promptFor, thatFor, yesFor, introFor, practiceFor, modelFor } from '../packs.js';

// Timings in ms. Exported (with wrongTap below) for tests/learn.test.mjs.
export const TIMING = Object.freeze({
  hint1: 7000, // idle: nudge the answer and ask again
  hint2: 15000, // idle: glow plus "Here it is!"
  answer: 26000, // idle: show the answer and move on
  // "Can you say ...?" pause for the child. DEVIATION from CONTRACT 7 ("about 2.2 s"):
  // 2-year-olds, and even more so children learning a second
  // language, often need 3 to 5 s to get a word out (early-years practice is to wait about
  // 5 s). At 2.2 s the model "Digger!" landed on top of the child's own try.
  turn: 4000,
  introWait: 5000, // intro card: a tap or this long to continue
  tapGap: 250, // one accepted tap per tile per 250 ms (palm and storm guard)
  stagger: 90, // pop-in delay between tiles
  repeatWrong: 1800, // the same wrong tile again this soon: wiggle only, don't restart the voice
});
const T = TIMING;

// After a wrong tap the question comes back in its shortest, steadiest form ("Where's the
// digger?"), so the word the child is looking for follows the tap as soon as possible.
const FIRST_PROMPT = () => 0;

// What a wrong tap does (pure, so tests can check every pair of pictures in every pack).
// A wrong tap is a short lesson, never a failure (BRIEF 2.2): name what was tapped, point at
// the answer, ask again. DEVIATIONS from CONTRACT 7:
// - The tapped picture plays its own sound effect (or the neutral touch sound) instead of
//   sfx.boop(), whose falling tone reads as "wrong". It doesn't get its fun sound line
//   either: that line is the right answer's reward, it delayed the target word by over 2 s,
//   and it invited wrong taps on purpose.
// - The answer is pointed at from the first miss (.nudge), and also glows from the second.
// That is about 2.9 s of talk ("That's the tractor." "Where's the digger?"), and the asked-for
// word starts about 1.5 s after the tap. `again`: the same tile tapped again within
// repeatWrong, which gets only the soft touch sound, so it can't become a noise machine.
export function wrongTap(pack, tapped, target, misses, again = false) {
  return {
    sfx: !again && tapped.sfx ? tapped.sfx : 'tap',
    lines: [thatFor(pack, tapped), promptFor(pack, target, FIRST_PROMPT)],
    nudge: misses >= 1,
    glow: misses >= 2,
  };
}

// The found tile grows at least GROW_MIN (and up to 1.1 in place, more when it moves to the
// middle of a 2 x 2 grid); during "your turn" it also breathes up to BREATHE (keep in step
// with the fd-breathe keyframes in find.css). Tiles leave room for both, so the grown tile
// never runs off the screen edge or under the top bar. EDGE: px kept clear at the sides.
const GROW_MIN = 1.06;
const BREATHE = 1.05;
const EDGE = 6;

// Bright, clearly different fills for shapes (a new mix every round, so colour is never the clue).
const BRIGHT = ['#e53935', '#1e88e5', '#fdd835', '#43a047', '#fb8c00', '#8e24aa', '#f06292', '#26c6da'];

// "Your turn" cue, for the child: the grown tile breathes slowly and a soft rising chime starts
// the pause. Next to it, a speech bubble holds a friendly face whose mouth opens and closes
// ("you talk now"); the bubble shape tells the grown-up what the pause is for. Our own static
// markup, no style attributes.
const BUBBLE =
  '<svg viewBox="0 0 140 118" aria-hidden="true" focusable="false">' +
  '<path d="M28 8 H112 Q132 8 132 28 V68 Q132 88 112 88 H64 L34 112 L42 88 H28 Q8 88 8 68 V28 Q8 8 28 8 Z" fill="#fff" stroke="#263238" stroke-width="6" stroke-linejoin="round"/>' +
  '<circle cx="70" cy="48" r="31" fill="#ffc93c" stroke="#263238" stroke-width="5"/>' +
  '<circle cx="52" cy="55" r="6" fill="#ff8a80" fill-opacity=".7"/>' +
  '<circle cx="88" cy="55" r="6" fill="#ff8a80" fill-opacity=".7"/>' +
  '<circle cx="59" cy="38" r="4.5" fill="#263238"/>' +
  '<circle cx="81" cy="38" r="4.5" fill="#263238"/>' +
  '<ellipse class="fd-mouth" cx="70" cy="59" rx="10" ry="10" fill="#8e2a2a" stroke="#263238" stroke-width="4"/>' +
  '</svg>';

// Talking practice "sometimes" means every 3rd right answer (BRIEF D-08). Counted across packs
// for the whole app session, so short visits still get their turn.
let rightAnswers = 0;

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const maxChoices = (settings) => clamp(Math.round(Number(settings.maxChoices)) || 4, 2, 4);

// Width / height of an item's picture, so wide vehicles get wide tiles.
function aspectOf(item) {
  const name = item.svg || (item.color ? 'car' : item.shape ? 'shape' : null);
  if (!name || !ART[name]) return 1;
  const [, , w, hh] = ART[name].vb.split(/\s+/).map(Number);
  return w && hh ? w / hh : 1;
}

const canDraw = (it) => !!(it.photo || (it.svg && ART[it.svg]) || it.color || it.shape || it.e);

// The items to play with: the pack's, or for Family the photos in ctx.family. Anything that
// can't be named or drawn (and repeated ids) is dropped so a bad entry never breaks a round.
function usableItems(ctx, items) {
  let list = Array.isArray(items) && items.length ? items : [];
  if (!list.length && ctx.pack.family) list = familyItems(ctx.family || [], (r) => r.url);
  const seen = new Set();
  return list.filter((it) => {
    if (!it || it.id == null || !it.word || !canDraw(it) || seen.has(String(it.id))) return false;
    seen.add(String(it.id));
    return true;
  });
}

export function start(ctx, items) {
  const game = new FindGame(ctx, usableItems(ctx, items));
  ctx.scope.run(() => game.run());
}

class FindGame {
  constructor(ctx, items) {
    this.ctx = ctx;
    this.items = items;
    this.ids = items.map((it) => String(it.id));
    this.byId = new Map(items.map((it) => [String(it.id), it]));
    this.ps = ctx.packState(items.length);
    this.phase = 'start';
    this.round = null; // the open question
    this.hero = null; // the tile that grew (praise or answer)
    this.voice = 0; // bumped to cut off interruptible speech between lines
    this.talking = 0; // voice token of the talk() in progress, 0 when quiet
    this.lastId = null;
    this.idleRounds = 0; // rounds in a row answered by the game with no taps at all
    this.aspect = 1;
    this.lastTap = new WeakMap();
    this.pointers = new Set();
    this.pending = null; // reject() of the promise run() is waiting on, so leaving can end it
    this.introTap = null;
    this.build();
  }

  // ------------------------------------------------------------------ DOM

  build() {
    const { root, scope, pack } = this.ctx;
    this.stage = h('div', { class: 'fd-stage' });
    this.stage.style.setProperty('--fd-bg', pack.bg || '#fff8e7');
    this.grid = h('div', { class: 'fd-grid' });
    this.tiles = h('div', { class: 'fd-tiles' });
    this.grid.append(this.tiles);
    this.stage.append(this.grid);
    root.append(this.stage);

    scope.on(this.stage, 'pointerdown', (e) => this.onDown(e));
    for (const type of ['pointerup', 'pointercancel']) scope.on(this.stage, type, (e) => this.pointers.delete(e.pointerId));
    const ro = new ResizeObserver(() => this.layout());
    ro.observe(root);
    scope.onEnd(() => {
      ro.disconnect();
      delete root.dataset.target;
      delete root.dataset.phase;
      if (this.pending) this.pending(new Cancelled());
    });
    this.layout();
  }

  setPhase(p) {
    this.phase = p;
    this.ctx.root.dataset.phase = p;
  }

  picture(item, colour) {
    if (item.photo) {
      // Family: a round photo built with the DOM. The name only ever goes into attributes and
      // text, never into markup.
      const img = h('img', { class: 'fd-photo', alt: '', draggable: 'false', decoding: 'async' });
      img.addEventListener('error', () => img.replaceWith(h('span', { class: 'emoji fd-emoji', text: '🙂' })), { once: true });
      img.src = item.photo;
      return img;
    }
    let art = null;
    if (item.svg && ART[item.svg]) art = svg(item.svg);
    else if (item.color) art = svg('car', { color: item.color });
    else if (item.shape) art = svg('shape', { shape: item.shape, color: colour || BRIGHT[1] });
    // our own static art from art.js (no user text in it)
    if (art) return h('span', { class: 'fd-pic', html: art });
    return h('span', { class: 'emoji fd-emoji', text: item.e });
  }

  tile(item, colour) {
    return h('button', { class: 'tile fd-tile', type: 'button', 'aria-label': item.word, dataset: { id: String(item.id) } }, this.picture(item, colour));
  }

  // Lays out a fresh set of tiles and pops them in, one after another.
  deal(list) {
    const { scope, sfx } = this.ctx;
    const colours = shuffle(BRIGHT);
    this.hero = null;
    this.aspect = list.reduce((a, it) => a + aspectOf(it), 0) / list.length;
    const els = list.map((it, i) => {
      const el = this.tile(it, colours[i % colours.length]);
      el.classList.add('pop-in');
      el.style.animationDelay = `${i * T.stagger}ms`;
      // drop the one-shot class once it has played, so later effects can't replay it
      scope.timeout(() => {
        el.classList.remove('pop-in');
        el.style.animationDelay = '';
      }, 520 + i * T.stagger);
      if (!reducedMotion()) scope.timeout(() => sfx.pop(1.05 + i * 0.14), 110 + i * T.stagger);
      return el;
    });
    this.tiles.replaceChildren(...els);
    this.layout(); // also picks up a captions or top-bar change made in the grown-ups' area
    return els;
  }

  // Columns from bestCols, measured against the picture shape: wide art (vehicles, cars)
  // counts as wider, so a column of wide tiles wins over a grid of thin ones.
  sizeTiles() {
    const n = this.tiles.children.length;
    const W = this.grid.clientWidth;
    const H = this.grid.clientHeight;
    if (!n || !W || !H) return;
    const a = this.aspect || 1;
    const gap = Math.round(clamp(Math.min(W, H) * 0.04, 10, 20));
    const cols = bestCols(n, W / a, H);
    const rows = Math.ceil(n / cols);
    let w = (W - gap * (cols - 1)) / cols;
    let hh = (H - gap * (rows - 1)) / rows;
    // keep tiles card-shaped: not much wider or taller than the picture they hold
    const lo = Math.max(0.68, a * 0.72);
    const hi = Math.min(1.9, a * 1.3);
    if (w / hh > hi) w = hh * hi;
    else if (w / hh < lo) hh = w / lo;
    // room for the found tile to grow and breathe on screen (see GROW_MIN); this only bites
    // when the tiles fill the width or height (a column in portrait, a row in landscape)
    const room = this.heroRoom();
    const k = Math.min(1, room.w / (w * GROW_MIN * BREATHE), room.h / (hh * GROW_MIN * BREATHE));
    w = Math.floor(Math.min(w * k, 460));
    hh = Math.floor(Math.min(hh * k, 460));
    const s = this.tiles.style;
    s.setProperty('--fd-w', `${w}px`);
    s.setProperty('--fd-h', `${hh}px`);
    s.setProperty('--fd-gap', `${gap}px`);
    s.setProperty('--fd-row', `${cols * w + (cols - 1) * gap + 1}px`);
  }

  layout() {
    if (!this.ctx.scope.alive) return;
    this.stage.style.setProperty('--fd-top', `${Math.round(this.ctx.topInset() + 8)}px`);
    this.stage.classList.toggle('fd-nocap', !this.ctx.settings.captions);
    this.sizeTiles();
    if (this.hero) this.placeHero(false);
    if (this.card) this.sizeCard();
  }

  // Where a grown tile may go: the whole stage width less EDGE at each side, and the play area
  // height plus its 8 px padding under the top bar (and as much into the captions margin).
  heroRoom() {
    return { w: (this.stage.clientWidth || this.grid.clientWidth) - 2 * EDGE, h: this.grid.clientHeight + 16 };
  }

  // The tile that was found grows; in a 2 x 2 grid it also comes to the middle.
  placeHero(animate) {
    const el = this.hero;
    const W = this.grid.clientWidth;
    const H = this.grid.clientHeight;
    if (!el || !W) return;
    const w = el.offsetWidth;
    const hh = el.offsetHeight;
    // centre of the tile as laid out (offsets ignore transforms), in play-area coordinates
    const cx0 = el.offsetLeft + w / 2;
    const cy0 = el.offsetTop + hh / 2;
    let s = Math.min((W * 0.84) / w, (H * 0.62) / hh, 2.6);
    let cx = cx0;
    let cy = cy0;
    if (s >= 1.3) {
      cx = W / 2;
      cy = H / 2;
    } else s = 1.1;
    // never so big that breathing would take it off the screen (sizeTiles left room for at
    // least GROW_MIN; a rotation mid-praise could leave less, but it never shrinks)
    const room = this.heroRoom();
    s = Math.max(1, Math.min(s, room.w / (w * BREATHE), room.h / (hh * BREATHE)));
    // the grown tile stays inside the play area: off the screen edge and out of the top bar
    const hw = (w * s) / 2 + 4;
    const hv = (hh * s) / 2 + 4;
    cx = hw * 2 > W ? W / 2 : clamp(cx, hw, W - hw);
    cy = hv * 2 > H ? H / 2 : clamp(cy, hv, H - hv);
    const dx = cx - cx0;
    const dy = cy - cy0;
    const tf = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${s.toFixed(3)})`;
    if (animate && !reducedMotion()) {
      el.animate([{ transform: el.style.transform || 'none' }, { transform: tf }], { duration: 520, easing: 'cubic-bezier(.34,1.45,.64,1)' });
    }
    el.style.transform = tf;
    // where the grown tile ends up, in stage coordinates (for the "your turn" bubble)
    const g = this.grid.getBoundingClientRect();
    const st = this.stage.getBoundingClientRect();
    const sx = g.left - st.left + cx;
    const sy = g.top - st.top + cy;
    this.heroBox = { left: sx - (w * s) / 2, top: sy - (hh * s) / 2, right: sx + (w * s) / 2, bottom: sy + (hh * s) / 2 };
    if (this.bubble) this.placeBubble();
  }

  makeHero(el) {
    this.hero = el;
    el.classList.add('fd-hero');
    this.placeHero(true);
  }

  // ------------------------------------------------------------------ effects

  press(el) {
    el.classList.add('pressed');
    this.ctx.scope.timeout(() => el.classList.remove('pressed'), 140);
  }

  // one-shot classes (.wiggle) replay after a reflow
  replay(el, cls, ms = 650) {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    this.ctx.scope.timeout(() => el.classList.remove(cls), ms);
  }

  playSfx(item) {
    const fx = item && item.sfx && this.ctx.sfx[item.sfx];
    if (typeof fx === 'function') fx();
  }

  ripple(e) {
    const st = this.stage.getBoundingClientRect();
    const dot = h('i', { class: 'fd-ripple' });
    dot.style.left = `${e.clientX - st.left}px`;
    dot.style.top = `${e.clientY - st.top}px`;
    this.stage.append(dot);
    const a = dot.animate(
      [{ scale: 0.3, opacity: 0.95 }, { scale: 1.25, opacity: 0 }],
      { duration: reducedMotion() ? 250 : 520, easing: 'cubic-bezier(.2,.7,.4,1)' },
    );
    a.onfinish = () => dot.remove();
    this.ctx.scope.timeout(() => dot.remove(), 900);
  }

  // Little stars fly out of a tile when a star is earned.
  burst(el) {
    if (!el || reducedMotion()) return;
    const st = this.stage.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2 - st.left;
    const cy = r.top + r.height / 2 - st.top;
    const reach = Math.max(r.width, r.height) * 0.62;
    for (let i = 0; i < 7; i++) {
      const s = h('span', { class: 'fd-burst', html: svg('star', { on: true }) });
      s.style.left = `${cx}px`;
      s.style.top = `${cy}px`;
      this.stage.append(s);
      const ang = (i / 7) * Math.PI * 2 - Math.PI / 2;
      const x = Math.cos(ang) * reach;
      const y = Math.sin(ang) * reach;
      const a = s.animate(
        [
          { translate: '-50% -50%', scale: 0.2, rotate: '0deg', opacity: 1 },
          { translate: `calc(-50% + ${x.toFixed(0)}px) calc(-50% + ${y.toFixed(0)}px)`, scale: 1, rotate: '160deg', opacity: 1, offset: 0.65 },
          { translate: `calc(-50% + ${(x * 1.15).toFixed(0)}px) calc(-50% + ${(y * 1.15).toFixed(0)}px)`, scale: 0.4, rotate: '220deg', opacity: 0 },
        ],
        { duration: 900, easing: 'cubic-bezier(.2,.8,.3,1)', delay: i * 25 },
      );
      a.onfinish = () => s.remove();
      this.ctx.scope.timeout(() => s.remove(), 1400);
    }
  }

  // ------------------------------------------------------------------ "your turn" cue

  showTurn() {
    // the soft rising chime marks the start of the child's turn (sparkle is the gentlest
    // rising run in sfx.js, and nothing else in a round plays it at this point)
    this.ctx.sfx.sparkle();
    this.bubble = h('div', { class: 'fd-turn', html: BUBBLE });
    this.stage.append(this.bubble);
    this.placeBubble();
    if (!reducedMotion()) {
      this.bubble.animate([{ scale: 0, opacity: 0 }, { scale: 1, opacity: 1 }], { duration: 380, easing: 'cubic-bezier(.34,1.56,.64,1)' });
    }
    if (this.hero) this.hero.classList.add('fd-listen');
  }

  hideTurn() {
    const b = this.bubble;
    this.bubble = null;
    if (this.hero) this.hero.classList.remove('fd-listen');
    if (!b) return;
    const a = b.animate([{ scale: 1, opacity: 1 }, { scale: 0.4, opacity: 0 }], { duration: 200, easing: 'ease-in' });
    a.onfinish = () => b.remove();
    this.ctx.scope.timeout(() => b.remove(), 400);
  }

  // The bubble sits off the grown tile's top-right corner, kept clear of the top bar.
  placeBubble() {
    const b = this.bubble;
    const box = this.heroBox;
    if (!b || !box) return;
    const st = this.stage.getBoundingClientRect();
    const size = Math.round(clamp(Math.min(st.width, st.height) * 0.3, 88, 150));
    const bh = size * (118 / 140);
    const top0 = this.ctx.topInset() + 6;
    const left = clamp(box.right - size * 0.62, 8, st.width - size - 8);
    const top = clamp(box.top - bh * 0.5, top0, st.height - bh - 8);
    b.style.width = `${size}px`;
    b.style.height = `${Math.round(bh)}px`;
    b.style.left = `${Math.round(left)}px`;
    b.style.top = `${Math.round(top)}px`;
  }

  // ------------------------------------------------------------------ speech

  // Interruptible lines: a newer talk(), a right answer or the end of the round cuts it off
  // between lines (and ctx.say itself cuts off the line still playing). Resolves when the
  // lines are done or cut off.
  talk(lines, then) {
    const my = ++this.voice;
    this.talking = my;
    return this.ctx.scope.run(async () => {
      for (const line of lines) {
        if (my !== this.voice) return;
        if (line) await this.ctx.say(line);
      }
      if (my !== this.voice) return;
      this.talking = 0;
      if (then) then();
    });
  }

  quiet() {
    this.voice++;
    this.talking = 0;
  }

  // ------------------------------------------------------------------ taps

  onDown(e) {
    if (e.isPrimary) this.pointers.clear(); // a lone finger: forget any touches we never saw end
    this.pointers.add(e.pointerId);
    if (this.pointers.size >= 3) return; // a palm or a whole hand: ignore it

    const el = e.target instanceof Element ? e.target.closest('.fd-tile') : null;
    const now = performance.now();
    const key = el || this.stage;
    if (now - (this.lastTap.get(key) || 0) < T.tapGap) return;
    this.lastTap.set(key, now);

    if (this.phase === 'intro') {
      if (this.card) this.press(this.card);
      this.ctx.sfx.sparkle();
      if (this.introTap) this.introTap();
      return;
    }
    const r = this.round;
    if (!el || !this.tiles.contains(el)) {
      this.ripple(e);
      this.ctx.sfx.tap();
      if (this.phase === 'ask' && r) this.onBackground(r);
      return;
    }
    this.press(el);
    if (this.phase === 'empty') {
      this.ctx.sfx.tap();
      this.ctx.home();
      return;
    }
    if (this.phase !== 'ask' || !r) {
      // showing, praising or between rounds: a touch still answers with a sound, never a lesson
      this.ctx.sfx.tap();
      return;
    }
    r.taps++;
    this.idleRounds = 0;
    r.quiet = false;
    if (el.dataset.id === r.target) this.right(r, el);
    else this.wrong(r, el);
  }

  // A tap on the background during a question: a gentle reminder, never a chatter loop.
  onBackground(r) {
    this.idleRounds = 0;
    if (this.talking || performance.now() - (r.lastNag || 0) < 4000) return;
    r.lastNag = performance.now();
    r.quiet = false;
    this.replay(r.el, 'wiggle');
    this.stopIdle(r);
    this.talk([promptFor(this.ctx.pack, r.item)], () => this.armIdle(r));
  }

  right(r, el) {
    const { ctx } = this;
    this.setPhase('praise');
    this.stopIdle(r);
    this.quiet();
    delete ctx.root.dataset.target;
    const firstTry = r.wrong === 0;
    const ev = record(this.ps, this.ids, r.target, { firstTry }, maxChoices(ctx.settings));
    ctx.save();
    // instant feedback, well inside 100 ms of the touch
    ctx.sfx.ding();
    ctx.vibrate(35);
    ctx.confettiAt(el, 28);
    for (const o of r.els) if (o !== el) o.classList.add('dim');
    el.classList.remove('nudge', 'glow', 'wiggle');
    this.makeHero(el);
    ctx.scope.timeout(() => this.playSfx(r.item), 180);
    this.settle(r, { correct: true, unlocked: ev.unlocked });
  }

  // A wrong tap: see wrongTap() above for what it does and why.
  wrong(r, el) {
    const { ctx } = this;
    const it = this.byId.get(el.dataset.id);
    const now = performance.now();
    const again = r.lastWrong === el && now - r.lastWrongAt < T.repeatWrong;
    r.wrong++;
    r.lastWrong = el;
    r.lastWrongAt = now;
    const plan = wrongTap(ctx.pack, it, r.item, r.wrong, again);
    // instant feedback: the tapped tile wiggles with its own sound
    this.replay(el, 'wiggle');
    const fx = ctx.sfx[plan.sfx];
    if (typeof fx === 'function') fx();
    else ctx.sfx.tap();
    // and the answer is pointed at straight away
    if (plan.nudge) r.el.classList.add('nudge');
    if (plan.glow) r.el.classList.add('glow');
    if (again && this.talking) return; // let the line that names this tile finish
    this.stopIdle(r);
    this.talk(plan.lines, () => this.armIdle(r));
  }

  // ------------------------------------------------------------------ idle hints

  // Idle hints at 7 s (nudge + the question again), 15 s (glow + "Here it is!") and 26 s (the
  // game shows the answer), counted from the last tap or question. Each step waits for the
  // previous hint line to be spoken: while the grown-ups' area is open or the phone is in the
  // background main.js holds a game's lines, so the chain stalls there instead of answering
  // the question behind the grown-up's back, and carries on with the same gaps afterwards.
  armIdle(r = this.round) {
    if (!r || r !== this.round || this.phase !== 'ask') return;
    const { scope, pack } = this.ctx;
    const my = ++r.idle; // a newer armIdle(), a tap or the end of the round retires this chain
    const live = () => my === r.idle && r === this.round && this.phase === 'ask';
    let t0 = performance.now();
    const until = (ms) => scope.wait(Math.max(250, ms - (performance.now() - t0)));
    const hintLine = async (line) => {
      const before = performance.now();
      await this.talk([line]);
      const took = performance.now() - before;
      if (took > 4000) t0 += took; // the line was held (paused): keep the gaps as they were
    };
    scope.run(async () => {
      await until(T.hint1);
      if (!live()) return;
      r.el.classList.add('nudge');
      if (!r.quiet) await hintLine(promptFor(pack, r.item));
      await until(T.hint2);
      if (!live()) return;
      r.el.classList.remove('nudge');
      r.el.classList.add('glow');
      // after two unanswered rounds nobody is watching: keep the question up, stop talking
      if (r.quiet) return;
      await hintLine('Here it is!');
      await until(T.answer);
      if (live()) this.reveal(r);
    });
  }

  stopIdle(r) {
    if (r) r.idle++;
  }

  // 26 s without the answer: the game shows it and moves on (recorded as assisted).
  reveal(r) {
    if (r !== this.round || this.phase !== 'ask') return;
    this.setPhase('show');
    this.stopIdle(r);
    this.quiet();
    delete this.ctx.root.dataset.target;
    const ev = record(this.ps, this.ids, r.target, { firstTry: false, assisted: true }, maxChoices(this.ctx.settings));
    this.ctx.save();
    this.idleRounds = r.taps ? 0 : this.idleRounds + 1;
    this.settle(r, { correct: false, unlocked: ev.unlocked });
  }

  settle(r, result) {
    this.round = null;
    this.pending = null;
    if (r.resolve) r.resolve({ ...result, r });
  }

  // ------------------------------------------------------------------ the game loop

  async run() {
    if (!this.items.length) {
      this.empty();
      return;
    }
    if (this.ps.rounds === 0) await this.showcase();
    for (;;) {
      const res = await this.ask();
      if (res.correct) await this.praise(res.r);
      else await this.showAnswer(res.r);
      await this.clear();
      if (res.unlocked && this.byId.has(res.unlocked)) await this.intro(this.byId.get(res.unlocked));
    }
  }

  // Nothing to play with (Family without photos; main.js shouldn't open it): one big house
  // tile that goes home, rather than a blank screen or an instant bounce.
  empty() {
    this.setPhase('empty');
    const el = h('button', { class: 'tile fd-tile pop-in', type: 'button', 'aria-label': 'home', dataset: { id: 'home' } }, h('span', { class: 'fd-pic', html: svg('home') }));
    this.aspect = 1;
    this.tiles.replaceChildren(el);
    this.sizeTiles();
  }

  // First visit to a pack: the open words appear together and each wiggles as it's named.
  async showcase() {
    const { ctx } = this;
    const { scope } = ctx;
    this.setPhase('showcase');
    const list = pool(this.ps, this.ids).slice(0, 6).map((id) => this.byId.get(id));
    const els = this.deal(list);
    await scope.wait(450 + els.length * T.stagger);
    await ctx.say('Look!');
    for (let i = 0; i < els.length; i++) {
      this.replay(els[i], 'wiggle', 700);
      this.playSfx(list[i]);
      await ctx.say(modelFor(list[i]));
      await scope.wait(350);
    }
    await scope.wait(250);
    await this.clear();
  }

  // One question. Resolves when it is answered (by the child, or by the game after 26 s).
  async ask() {
    const { ctx } = this;
    const { scope } = ctx;
    const target = pickTarget(this.ps, this.ids, Math.random, this.lastId);
    this.lastId = target;
    const choice = pickChoices(this.ps, this.ids, target, Math.random, maxChoices(ctx.settings));
    this.setPhase('enter');
    const els = this.deal(choice.map((id) => this.byId.get(id)));
    const r = { target, item: this.byId.get(target), els, el: els[choice.indexOf(target)], wrong: 0, taps: 0, quiet: this.idleRounds >= 2, idle: 0 };
    await scope.wait(380 + els.length * T.stagger * 0.6);
    return new Promise((resolve, reject) => {
      r.resolve = resolve;
      this.pending = reject;
      this.round = r;
      this.setPhase('ask');
      ctx.root.dataset.target = target; // taps count from here, while the prompt starts
      this.talk([promptFor(ctx.pack, r.item)]);
      this.armIdle(r);
    });
  }

  // Never interrupted by taps: phase is 'praise' until the star is in.
  async praise(r) {
    const { ctx } = this;
    const { scope } = ctx;
    await ctx.say(yesFor(ctx.pack, r.item));
    await ctx.say(r.item.sound);
    rightAnswers++;
    const talk = ctx.settings.talk;
    if (talk === 'often' || (talk !== 'off' && rightAnswers % 3 === 0)) {
      await ctx.say(practiceFor(r.item));
      // the child's turn: chime, breathing tile and the talking face, then the word modelled
      this.setPhase('turn');
      this.showTurn();
      await scope.wait(T.turn);
      this.hideTurn();
      this.setPhase('praise');
      await ctx.say(modelFor(r.item));
    }
    // stars pop out of the tile; main.js then flies one up to the bar (with its own sparkle)
    this.burst(r.el);
    await scope.wait(200);
    await ctx.addStar();
  }

  // The game found it (after 26 s idle): show it calmly and name it. No star for this one.
  async showAnswer(r) {
    const { ctx } = this;
    for (const o of r.els) if (o !== r.el) o.classList.add('dim');
    r.el.classList.remove('nudge');
    r.el.classList.add('glow');
    this.makeHero(r.el);
    ctx.sfx.sparkle();
    await ctx.say(thatFor(ctx.pack, r.item));
    await ctx.say(r.item.sound);
    await ctx.scope.wait(500);
  }

  // Tiles shrink away before the next round.
  async clear() {
    const { scope } = this.ctx;
    this.setPhase('leave');
    delete this.ctx.root.dataset.target;
    this.hideTurn();
    const els = [...this.tiles.children];
    if (els.length && !reducedMotion()) {
      els.forEach((el, i) => el.animate([{ opacity: 1 }, { opacity: 0, scale: 0.7 }], { duration: 240, delay: i * 30, easing: 'ease-in', fill: 'forwards' }));
      await scope.wait(240 + els.length * 30);
    }
    this.tiles.replaceChildren();
    this.hero = null;
    this.heroBox = null;
  }

  // ------------------------------------------------------------------ new word

  // A word just opened: show it alone and big, name it, sparkle; a tap or 5 s to go on.
  async intro(item) {
    const { ctx } = this;
    const { scope } = ctx;
    this.setPhase('intro');
    this.introItem = item;
    // a .tile for the house look, but not an .fd-tile: it is not an answer and has no data-id
    this.card = h('div', { class: 'tile fd-card', role: 'img', 'aria-label': item.word }, this.picture(item, BRIGHT[Math.floor(Math.random() * BRIGHT.length)]));
    const wrap = h('div', { class: 'fd-cardwrap' }, h('div', { class: 'fd-rays' }), this.card);
    const sparks = [[-0.56, -0.5, 1], [0.58, -0.42, 0.8], [0.62, 0.38, 1.1], [-0.6, 0.44, 0.75], [0.04, -0.66, 0.65], [-0.08, 0.66, 0.7]];
    sparks.forEach(([x, y, s], i) => {
      const sp = h('span', { class: 'fd-spark', html: svg('sparkle') });
      sp.style.setProperty('--x', String(x));
      sp.style.setProperty('--y', String(y));
      sp.style.setProperty('--s', String(s));
      sp.style.animationDelay = `${i * 0.22}s`;
      wrap.append(sp);
    });
    const overlay = h('div', { class: 'fd-intro' }, wrap);
    this.overlay = overlay;
    this.stage.append(overlay);
    this.sizeCard();
    if (!reducedMotion()) {
      wrap.animate([{ scale: 0.2, opacity: 0 }, { scale: 1, opacity: 1 }], { duration: 520, easing: 'cubic-bezier(.34,1.56,.64,1)' });
    }
    ctx.sfx.sparkle();
    await scope.wait(450);
    await ctx.say(introFor(ctx.pack, item));
    this.playSfx(item);
    await ctx.say(item.sound);
    await this.tapOr(T.introWait);
    this.introTap = null;
    this.setPhase('leave');
    if (!reducedMotion()) {
      overlay.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, easing: 'ease-in', fill: 'forwards' });
      wrap.animate([{ scale: 1 }, { scale: 0.6 }], { duration: 260, easing: 'ease-in', fill: 'forwards' });
      await scope.wait(260);
    }
    overlay.remove();
    this.overlay = null;
    this.card = null;
  }

  sizeCard() {
    const W = this.grid.clientWidth;
    const H = this.grid.clientHeight;
    if (!this.overlay || !W) return;
    const a = clamp(aspectOf(this.introItem), 1, 1.4);
    const w = Math.floor(Math.min(W * 0.88, H * 0.78 * a, 480));
    this.overlay.style.setProperty('--fd-cw', `${w}px`);
    this.overlay.style.setProperty('--fd-ch', `${Math.floor(w / a)}px`);
  }

  // Resolves on a tap (onDown calls introTap) or after `ms`.
  tapOr(ms) {
    const { scope } = this.ctx;
    return new Promise((resolve, reject) => {
      this.pending = reject;
      const done = () => {
        scope.clear(t);
        this.introTap = null;
        this.pending = null;
        resolve();
      };
      const t = scope.timeout(done, ms);
      this.introTap = done;
    });
  }
}
