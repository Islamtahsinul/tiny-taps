// Bubbles (CONTRACT 8.3). Bubbles float up holding diggers, things that go, tools and animals.
// Pop one and the thing inside jumps out and is named. Every ten pops a big golden bubble
// floats up and waits in the middle; popping it gives a star.
//
// The bubbles are DOM elements (.bb-*) moved with the Web Animations API: the outer element
// rises, an inner one sways, the innermost wobbles.
//
// QA hooks: .bb-game[data-pops] and [data-hints] (idle hints since the last touch; only the
// first VOICED_HINTS talk); .bb-bubble.bb-ready marks bubbles fully on screen; .bb-gold is
// the golden bubble.

import { h, cap, shuffle } from '../util.js';
import { svg as artSvg } from '../art.js';
import { packById } from '../packs.js';

// ---------------------------------------------------------------- tuning (exported for tests)

export const SOURCE_PACKS = ['diggers', 'go', 'tools', 'animals'];
export const MAX_ON_SCREEN = 9;
export const SPAWN_MS = 900;
export const GOLD_EVERY = 10;
const CAPTION_PX = 64;
const IDLE_MS = 7000; // CONTRACT 0.4: hint after about 7 s idle
const IDLE_AGAIN_MS = 12000;
export const VOICED_HINTS = 3; // after this many unanswered hints a bubble glows in silence

// Everything that can be inside a bubble: items with a picture (emoji or our own art).
export function bubbleItems(get = packById) {
  return SOURCE_PACKS.flatMap((id) => (get(id) && get(id).items) || []).filter((it) => it.e || it.svg);
}

export const wordFor = (item) => `${cap(item.word)}!`;

// Bubble diameter: 26% to 34% of the screen's short side.
export const bubbleSize = (vw, vh, rng = Math.random) => Math.round(Math.min(vw, vh) * (0.26 + rng() * 0.08));

// A shuffled bag: every item comes up once before any repeats, and a new bag never starts with
// the item that ended the last one.
export function makeDeck(items, rng = Math.random) {
  let bag = [];
  let last = null;
  return () => {
    if (!bag.length) {
      bag = shuffle(items, rng);
      const end = bag.length - 1; // draws come off the end
      if (end > 0 && bag[end] === last) [bag[0], bag[end]] = [bag[end], bag[0]];
    }
    last = bag.pop();
    return last;
  };
}

// Where a new bubble starts across the screen: of a few random tries, the one furthest from
// where the last bubbles started, so they spread out instead of stacking. The margin covers
// the sideways sway, so a bubble never drifts off the edge.
export function spawnX(width, size, recent = [], rng = Math.random, margin = 24) {
  const lo = margin, hi = Math.max(lo, width - size - margin);
  let best = lo + rng() * (hi - lo), bestGap = -1;
  for (let i = 0; i < 6; i++) {
    const x = lo + rng() * (hi - lo);
    const gap = recent.length ? Math.min(...recent.map((r) => Math.abs(r - x))) : Infinity;
    if (gap > bestGap) {
      bestGap = gap;
      best = x;
    }
  }
  return best;
}

// How long a bubble takes to cross the screen (ms): gentle, about 70 to 110 px a second.
export const riseMs = (height, size, rng = Math.random) => Math.round(((height + size + 40) / (70 + rng() * 40)) * 1000);

// ---------------------------------------------------------------- the game

export function start(ctx) {
  const { scope, sfx } = ctx;
  const rng = Math.random;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const next = makeDeck(bubbleItems(), rng);

  const game = h('div', { class: 'bb-game', dataset: { pops: '0', hints: '0' } });
  const layer = h('div', { class: 'bb-layer' });
  game.append(h('div', { class: 'bb-bg' }), layer);
  ctx.root.append(game);

  // ---- voice: words are said only into silence, so speech never stacks up
  let talking = 0;
  let praising = false;
  const line = (text) => {
    if (praising || !scope.alive) return Promise.resolve();
    talking++;
    return scope.run(() => ctx.say(text)).finally(() => talking--);
  };
  const sayIfQuiet = (text) => talking === 0 && !praising && line(text);
  async function praise(fn) {
    praising = true;
    talking++;
    try {
      await fn();
    } finally {
      praising = false;
      talking--;
    }
  }

  // ---- bubbles
  const live = new Set(); // ordinary bubbles in the air
  let gold = null; // the golden bubble, while it's waiting to be popped
  let pops = 0;
  const recentX = [];
  const dims = () => ({ W: game.clientWidth || innerWidth, H: game.clientHeight || innerHeight });

  function fillItem(box, item) {
    if (!item) box.innerHTML = artSvg('star', { on: true }, 'bb-art');
    else if (item.svg) box.innerHTML = artSvg(item.svg, {}, 'bb-art');
    else box.append(h('span', { class: 'bb-emo', text: item.e }));
  }

  function makeBubble(item, isGold = false, head = 0) {
    const { W, H } = dims();
    const size = isGold ? Math.round(Math.min(W, H) * 0.42) : bubbleSize(W, H, rng);
    const x = isGold ? (W - size) / 2 : spawnX(W, size, recentX, rng);
    if (!isGold) {
      recentX.push(x);
      if (recentX.length > 2) recentX.shift();
    }
    const el = h('div', {
      class: isGold ? 'bb-bubble bb-gold' : 'bb-bubble',
      role: 'button',
      'aria-label': isGold ? 'golden bubble' : item.word,
      dataset: { word: isGold ? 'gold' : item.word },
    });
    el.style.width = `${size}px`;
    el.style.height = `${size}px`;
    el.style.left = `${x.toFixed(1)}px`;
    const sway = h('div', { class: 'bb-sway' });
    const ball = h('div', { class: 'bb-ball' });
    const inside = h('div', { class: 'bb-item' });
    fillItem(inside, item);
    ball.append(inside, h('div', { class: 'bb-film' }));
    ball.style.animationDelay = `${(-rng() * 2.6).toFixed(2)}s`;
    sway.append(ball);
    el.append(sway);
    layer.append(el);

    const b = { el, ball, item, gold: isGold, size, popped: false, rise: null };
    const y0 = H + 10;
    if (!reduced) {
      const amp = isGold ? 10 : 10 + rng() * 14, ms = 2200 + rng() * 1200;
      sway.animate([{ transform: `translateX(${-amp}px)` }, { transform: `translateX(${amp}px)` }], { duration: ms, delay: -rng() * ms, direction: 'alternate', iterations: Infinity, easing: 'ease-in-out' });
    }
    if (isGold) {
      // rise to the middle, then wait there until it's popped
      const hoverY = Math.max(ctx.topInset() + 10, H * 0.42 - size / 2);
      b.rise = el.animate([{ transform: `translateY(${y0}px)` }, { transform: `translateY(${hoverY.toFixed(1)}px)` }], { duration: reduced ? 600 : 2600, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'forwards' });
      b.rise.onfinish = () => !b.popped && el.classList.add('bb-ready', 'bb-wait');
      return b;
    }
    const y1 = -size - 30, dist = y0 - y1;
    const ms = riseMs(H, size, rng);
    b.rise = el.animate([{ transform: `translateY(${y0}px)` }, { transform: `translateY(${y1}px)` }], { duration: ms, delay: -head * ms, easing: 'linear', fill: 'forwards' });
    b.rise.onfinish = () => {
      if (b.popped) return;
      live.delete(b);
      el.remove();
    };
    // "ready" while the whole bubble is on screen between the captions and the top bar
    const elapsed = head * ms;
    const tReady = ((CAPTION_PX + 10 + size) / dist) * ms - elapsed;
    const tExit = ((y0 - ctx.topInset() - 8) / dist) * ms - elapsed;
    if (tExit > 0) {
      scope.timeout(() => !b.popped && el.classList.add('bb-ready'), Math.max(0, tReady));
      scope.timeout(() => el.classList.remove('bb-ready'), tExit);
    }
    live.add(b);
    return b;
  }

  function spawn(head = 0) {
    if (!scope.alive || live.size >= (gold ? MAX_ON_SCREEN - 3 : MAX_ON_SCREEN)) return;
    makeBubble(next(), false, head);
  }

  function spawnGold() {
    if (gold || !scope.alive) return;
    gold = makeBubble(null, true);
    sfx.sparkle();
    line('A big golden bubble! Pop it!');
  }

  // ---- popping
  let lastPopSfx = 0;
  const recentTaps = [];

  function burst(cx, cy, size, isGold) {
    const ring = h('div', { class: isGold ? 'bb-burst bb-burst-gold' : 'bb-burst' });
    ring.style.width = ring.style.height = `${size}px`;
    ring.style.left = `${(cx - size / 2).toFixed(1)}px`;
    ring.style.top = `${(cy - size / 2).toFixed(1)}px`;
    layer.append(ring);
    ring.animate([{ transform: 'scale(.75)', opacity: 1 }, { transform: 'scale(1.35)', opacity: 0 }], { duration: 360, easing: 'ease-out', fill: 'forwards' }).onfinish = () => ring.remove();
    if (reduced) return;
    const n = isGold ? 14 : 9;
    for (let i = 0; i < n; i++) {
      const d = h('i', { class: isGold ? 'bb-drop bb-drop-gold' : 'bb-drop' });
      d.style.left = `${cx.toFixed(1)}px`;
      d.style.top = `${cy.toFixed(1)}px`;
      layer.append(d);
      const a = (i / n) * Math.PI * 2 + rng() * 0.4;
      const r = size * (0.45 + rng() * 0.35);
      d.animate(
        [{ transform: 'translate(0px, 0px) scale(1)', opacity: 1 }, { transform: `translate(${(Math.cos(a) * r).toFixed(1)}px, ${(Math.sin(a) * r + 18).toFixed(1)}px) scale(.4)`, opacity: 0 }],
        { duration: 480 + rng() * 200, easing: 'cubic-bezier(.2,.7,.4,1)', fill: 'forwards' },
      ).onfinish = () => d.remove();
    }
  }

  // The thing that was inside jumps out, big, while it is named.
  function freeItem(item, cx, cy, size) {
    const s = size * 0.66;
    const el = h('div', { class: 'bb-free' });
    el.style.width = el.style.height = `${s.toFixed(1)}px`;
    el.style.left = `${(cx - s / 2).toFixed(1)}px`;
    el.style.top = `${(cy - s / 2).toFixed(1)}px`;
    fillItem(el, item);
    layer.append(el);
    el.animate(
      [
        { transform: 'scale(1)', opacity: 1 },
        { transform: 'scale(1.4)', opacity: 1, offset: 0.22 },
        { transform: 'scale(1.3) translateY(-4px)', opacity: 1, offset: 0.7 },
        { transform: 'scale(1.1) translateY(-46px)', opacity: 0 },
      ],
      { duration: reduced ? 900 : 1400, easing: 'ease-out', fill: 'forwards' },
    ).onfinish = () => el.remove();
  }

  function ripple(x, y) {
    const r = h('i', { class: 'bb-ripple' });
    r.style.left = `${x.toFixed(1)}px`;
    r.style.top = `${y.toFixed(1)}px`;
    layer.append(r);
    r.animate([{ transform: 'scale(.3)', opacity: 0.9 }, { transform: 'scale(1.4)', opacity: 0 }], { duration: 420, easing: 'ease-out', fill: 'forwards' }).onfinish = () => r.remove();
  }

  async function popGold(cx, cy, size) {
    gold = null;
    sfx.tada();
    ctx.vibrate(40);
    const gr = game.getBoundingClientRect();
    ctx.confettiAt({ x: gr.left + cx, y: gr.top + cy }, 36);
    freeItem(null, cx, cy, size);
    await praise(() => ctx.say('Hooray!'));
    await ctx.addStar();
  }

  function pop(b) {
    if (b.popped) return;
    b.popped = true;
    live.delete(b);
    const r = b.ball.getBoundingClientRect(), gr = game.getBoundingClientRect();
    const cx = r.left + r.width / 2 - gr.left, cy = r.top + r.height / 2 - gr.top;
    b.rise.cancel();
    b.el.remove();
    burst(cx, cy, b.size, b.gold);
    if (b.gold) {
      scope.run(() => popGold(cx, cy, b.size));
      return;
    }
    pops++;
    game.dataset.pops = String(pops);
    const now = performance.now();
    if (now - lastPopSfx > 60) {
      lastPopSfx = now;
      sfx.pop(0.75 + rng() * 0.7);
    }
    ctx.vibrate(20);
    freeItem(b.item, cx, cy, b.size);
    sayIfQuiet(wordFor(b.item));
    if (pops % GOLD_EVERY === 0) scope.timeout(spawnGold, 700);
  }

  scope.on(layer, 'pointerdown', (e) => {
    e.preventDefault();
    hints = 0; // someone is there (even a palm): hints may talk again
    game.dataset.hints = '0';
    // a palm or a storm of fingers: at most 3 accepted touches in any 150 ms
    const now = performance.now();
    while (recentTaps.length && now - recentTaps[0] > 150) recentTaps.shift();
    if (recentTaps.length >= 3) return;
    recentTaps.push(now);
    armIdle();
    const el = e.target instanceof Element ? e.target.closest('.bb-bubble') : null;
    const b = el && (gold && gold.el === el ? gold : [...live].find((x) => x.el === el));
    if (b) {
      pop(b);
      return;
    }
    const gr = game.getBoundingClientRect();
    ripple(e.clientX - gr.left, e.clientY - gr.top);
    sfx.tap();
  });

  // ---- idle hint: a glow on a bubble and a reminder. Only the first VOICED_HINTS since the
  // last touch say the reminder; after that nobody seems to be there, so bubbles keep glowing
  // but the game stays quiet until the next touch. (fix2)
  let idleT = 0;
  let hints = 0; // hints since the last touch
  function armIdle(ms = IDLE_MS) {
    scope.clear(idleT);
    idleT = scope.timeout(() => {
      game.dataset.hints = String(++hints);
      const ready = [...live].filter((b) => b.el.classList.contains('bb-ready'));
      const target = gold || ready[ready.length - 1]; // the newest has longest to go
      if (target) {
        target.el.classList.add('bb-hint');
        scope.timeout(() => target.el.classList.remove('bb-hint'), 2800);
      }
      if (hints <= VOICED_HINTS) line(gold ? 'A big golden bubble! Pop it!' : 'Pop the bubbles!');
      armIdle(IDLE_AGAIN_MS);
    }, ms);
  }

  // keep the golden bubble in the middle if the phone turns
  const ro = new ResizeObserver(() => {
    if (!gold || !gold.el.classList.contains('bb-wait')) return;
    const { W, H } = dims();
    gold.rise.cancel();
    gold.el.style.left = `${((W - gold.size) / 2).toFixed(1)}px`;
    gold.el.style.transform = `translateY(${Math.max(ctx.topInset() + 10, H * 0.42 - gold.size / 2).toFixed(1)}px)`;
  });
  ro.observe(game);
  scope.onEnd(() => ro.disconnect());

  // ---- go: a few bubbles already on their way up, then one every 0.9 s
  [0.62, 0.4, 0.18].forEach((head) => spawn(head));
  scope.interval(() => spawn(), SPAWN_MS);
  line('Bubbles! Pop the bubbles!');
  armIdle();
}
