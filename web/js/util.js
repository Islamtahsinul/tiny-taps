// Small shared helpers: DOM building, a cancellable Scope for screens/games, tweens, layout.
// CSP note: never set a style="" attribute (blocked). Setting el.style.x from JS and
// element.animate() are fine.

import * as speech from './speech.js';

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'style') throw new Error('h(): no style attribute (CSP); set el.style.* instead');
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const SVGNS = 'http://www.w3.org/2000/svg';
export function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'style') throw new Error('svgEl(): no style attribute (CSP)');
    if (v != null) el.setAttribute(k, String(v));
  }
  return el;
}

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
export const pick = (arr, rng = Math.random) => arr[Math.floor(rng() * arr.length)];

export function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const ease = {
  linear: (t) => t,
  inOut: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  out: (t) => 1 - Math.pow(1 - t, 3),
  in: (t) => t * t * t,
  outBack: (t) => {
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  },
};

// Thrown out of Scope.wait/say/tween once the scope has ended, so async game flows stop.
export class Cancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'Cancelled';
  }
}

// One Scope per screen/game. scope.end() stops every timer, frame loop, listener and the
// voice, and makes pending scope.wait()/say()/tween() calls throw Cancelled.
export class Scope {
  constructor() {
    this.alive = true;
    this._timers = new Set();
    this._frames = new Set();
    this._cleanups = [];
    this._rejects = new Set();
  }
  check() {
    if (!this.alive) throw new Cancelled();
  }
  // run an async flow; Cancelled is swallowed, anything else is logged
  run(fn) {
    return Promise.resolve()
      .then(fn)
      .catch((e) => {
        if (!(e instanceof Cancelled)) console.error(e);
      });
  }
  _guard(executor) {
    this.check();
    return new Promise((resolve, reject) => {
      this._rejects.add(reject);
      const done = (fn) => (v) => {
        this._rejects.delete(reject);
        fn(v);
      };
      executor(done(resolve), done(reject));
    });
  }
  wait(ms) {
    return this._guard((resolve) => {
      const t = setTimeout(() => {
        this._timers.delete(t);
        resolve();
      }, ms);
      this._timers.add(t);
    });
  }
  timeout(fn, ms) {
    if (!this.alive) return 0;
    const t = setTimeout(() => {
      this._timers.delete(t);
      if (this.alive) fn();
    }, ms);
    this._timers.add(t);
    return t;
  }
  clear(t) {
    clearTimeout(t);
    clearInterval(t);
    this._timers.delete(t);
  }
  interval(fn, ms) {
    if (!this.alive) return 0;
    const t = setInterval(() => this.alive && fn(), ms);
    this._timers.add(t);
    return t;
  }
  // frame loop: fn(dtMs, nowMs) runs every frame until it returns false or the scope ends
  frames(fn) {
    if (!this.alive) return;
    let last = performance.now();
    const step = (now) => {
      this._frames.delete(id);
      if (!this.alive) return;
      const dt = Math.min(64, now - last);
      last = now;
      if (fn(dt, now) === false) return;
      id = requestAnimationFrame(step);
      this._frames.add(id);
    };
    let id = requestAnimationFrame(step);
    this._frames.add(id);
  }
  // tween(ms, t => ..., easing): resolves when done; throws Cancelled if the scope ends
  tween(ms, fn, easing = ease.inOut) {
    return this._guard((resolve) => {
      const start = performance.now();
      fn(0);
      this.frames((_, now) => {
        const t = clamp((now - start) / ms, 0, 1);
        fn(easing(t));
        if (t >= 1) {
          resolve();
          return false;
        }
        return true;
      });
    });
  }
  on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this._cleanups.push(() => target.removeEventListener(type, fn, opts));
  }
  onEnd(fn) {
    this._cleanups.push(fn);
  }
  // speak through the shared voice; throws Cancelled if the scope ended meanwhile
  async say(text) {
    this.check();
    await speech.say(text);
    this.check();
  }
  end() {
    if (!this.alive) return;
    this.alive = false;
    for (const t of this._timers) {
      clearTimeout(t);
      clearInterval(t);
    }
    for (const f of this._frames) cancelAnimationFrame(f);
    this._timers.clear();
    this._frames.clear();
    for (const c of this._cleanups.splice(0)) {
      try {
        c();
      } catch (e) {
        console.error(e);
      }
    }
    for (const r of this._rejects) r(new Cancelled());
    this._rejects.clear();
    speech.stop();
  }
}

// Best column count for n roughly-square tiles in a w x h box.
export function bestCols(n, w, h) {
  let best = 1, bestSize = 0;
  for (let c = 1; c <= n; c++) {
    const r = Math.ceil(n / c);
    const size = Math.min(w / c, h / r);
    if (size > bestSize + 0.5) {
      best = c;
      bestSize = size;
    }
  }
  return best;
}

// Pointer position in an SVG element's user space (or any <g> inside it).
export function svgPoint(el, clientX, clientY) {
  const m = el.getScreenCTM();
  if (!m) return { x: 0, y: 0 };
  const p = new DOMPoint(clientX, clientY).matrixTransform(m.inverse());
  return { x: p.x, y: p.y };
}

// Sets an <svg>'s viewBox so `box` (the part that must stay visible) is centred and the rest
// of the screen shows more of the scene instead of letterboxing. biasY 0..1 decides where
// extra height goes (0.6 = a bit more sky than ground).
export function fitViewBox(svg, box, biasY = 0.6) {
  const r = svg.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const ar = r.width / r.height;
  let { x, y, w, h: hh } = box;
  if (w / hh > ar) {
    const nh = w / ar;
    y -= (nh - hh) * biasY;
    hh = nh;
  } else {
    const nw = hh * ar;
    x -= (nw - w) / 2;
    w = nw;
  }
  svg.setAttribute('viewBox', `${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${hh.toFixed(1)}`);
}

const CONFETTI = ['#ff6b5b', '#ffc93c', '#5bc0eb', '#7bd389', '#9b7ede', '#ff9ff3'];

// Confetti burst at viewport coordinates (x, y). Uses the Web Animations API (CSP-safe).
export function confetti(x, y, n = 26, layer = document.body) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) n = Math.min(n, 8);
  for (let i = 0; i < n; i++) {
    const el = h('i', { class: 'confetto' });
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.style.background = CONFETTI[i % CONFETTI.length];
    if (i % 3 === 0) el.style.borderRadius = '50%';
    layer.append(el);
    const a = Math.random() * Math.PI * 2;
    const dist = 80 + Math.random() * 140;
    const dx = Math.cos(a) * dist, dy = Math.sin(a) * dist - 60;
    const rot = (Math.random() * 2 - 1) * 540;
    el.animate(
      [
        { transform: 'translate(-50%, -50%) scale(1) rotate(0deg)', opacity: 1 },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) rotate(${rot / 2}deg)`, opacity: 1, offset: 0.55 },
        { transform: `translate(calc(-50% + ${dx * 1.15}px), calc(-50% + ${dy + 160}px)) rotate(${rot}deg)`, opacity: 0 },
      ],
      { duration: 1100 + Math.random() * 500, easing: 'cubic-bezier(.2,.7,.4,1)' },
    ).onfinish = () => el.remove();
  }
}

export function centerOf(el) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

export function vibrate(ms, enabled = true) {
  if (enabled && navigator.vibrate) {
    try {
      navigator.vibrate(ms);
    } catch {
      /* not allowed before a user gesture */
    }
  }
}
