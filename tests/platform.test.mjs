// PLATFORM tests (node --test "tests/*.test.mjs"). File checks plus a simulated service worker:
// - web/sw.js ASSETS lists every file under web/ except sw.js (plus './', the start page)
// - the VERSION file, sw.js and main.js agree; parent.js is where the version shows
// - manifest fields; icon PNG sizes read from IHDR; maskable is opaque, "any" has clear corners
// - index.html: no inline script/style; base, find, play css, then js/main.js as a module
// - PLATFORM files keep to the CSP and the no-network rule; base.css has the CSS contract, and
//   its overlays (confetti, flying star, captions, the fading celebration) let taps through
// - run.bat serves 8792 and opens the browser
// - sw.js run in a fake service-worker global: install, activate and fetch behaviour
// Browser behaviour (screens, gate, Sleep, offline reload) is checked with tools/drive.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'web');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
// the service worker's cache name for this build (tinytaps-<VERSION>)
const CACHE = `tinytaps-${read('VERSION').trim()}`;

// OS clutter that never ships (Explorer and Finder droppings, editor swap files)
const JUNK = /(^|\/)(\.[^/]*|Thumbs\.db|desktop\.ini|[^/]*~)$/i;

function webFiles(dir = WEB) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...webFiles(p));
    else out.push(relative(WEB, p).split(sep).join('/'));
  }
  return out.filter((f) => !JUNK.test(f)).sort();
}

function swAssets() {
  const m = /const ASSETS = \[([\s\S]*?)\];/.exec(read('web/sw.js'));
  assert.ok(m, 'sw.js has a `const ASSETS = [...]` list');
  return [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]);
}

// ---------------------------------------------------------------- service worker asset list

test('sw.js ASSETS lists every file under web/ except sw.js, plus ./', () => {
  const assets = swAssets();
  assert.equal(assets[0], './', "the start page './' comes first (navigations fall back to it)");
  assert.equal(new Set(assets).size, assets.length, 'no duplicates in ASSETS');
  for (const a of assets.slice(1)) assert.match(a, /^[a-z0-9][a-z0-9_./-]*$/i, `${a}: a plain relative path`);
  const files = webFiles().filter((f) => f !== 'sw.js');
  const listed = assets.slice(1);
  const missing = files.filter((f) => !listed.includes(f));
  const extra = listed.filter((f) => !files.includes(f));
  assert.deepEqual(
    { missing, extra },
    { missing: [], extra: [] },
    'web/sw.js ASSETS must match the files in web/: add the missing ones, drop the extra ones',
  );
});

test('every pack has its game module (main.js loads games/find.js or games/<id>.js)', async () => {
  const { PACKS } = await import('../web/js/packs.js');
  const needed = new Set(PACKS.map((p) => (p.kind === 'find' ? 'find' : p.id)));
  for (const file of needed) assert.ok(existsSync(join(WEB, 'js', 'games', `${file}.js`)), `web/js/games/${file}.js`);
  const main = read('web/js/main.js');
  assert.match(main, /import\(`\.\/games\/\$\{file\}\.js`\)/, 'main.js imports ./games/<file>.js');
  assert.match(main, /kind === 'find' \? 'find' : pack\.id/, "find packs use find.js, the rest their own id");
});

// ---------------------------------------------------------------- version

test('the VERSION file, sw.js and main.js agree on the version', () => {
  const version = read('VERSION').trim();
  assert.match(version, /^\d+\.\d+\.\d+$/, 'VERSION holds x.y.z');
  const sw = read('web/sw.js');
  assert.equal(/const VERSION = '([^']+)';/.exec(sw)?.[1], version, 'sw.js VERSION');
  assert.ok(sw.includes('const CACHE = `tinytaps-${VERSION}`;'), 'the cache is named tinytaps-<VERSION>');
  assert.equal(/export const VERSION = '([^']+)';/.exec(read('web/js/main.js'))?.[1], version, 'main.js VERSION');
  // main.js hands it to the grown-ups' area, the only place it is shown
  assert.match(read('web/js/main.js'), /version: VERSION/);
  assert.match(read('web/js/parent.js'), /Tiny Taps \$\{app\.version\}/);
});

// ---------------------------------------------------------------- manifest and icons

test('manifest.json has the contract fields and existing icons', () => {
  const m = JSON.parse(read('web/manifest.json'));
  assert.equal(m.name, 'Tiny Taps');
  assert.equal(m.short_name, 'Tiny Taps');
  assert.equal(m.start_url, './');
  assert.equal(m.scope, './');
  assert.equal(m.display, 'fullscreen');
  assert.equal(m.orientation, 'any');
  assert.equal(m.theme_color.toLowerCase(), '#5bc0eb');
  assert.equal(m.background_color.toLowerCase(), '#5bc0eb');
  assert.deepEqual(m.icons.map((i) => `${i.sizes} ${i.purpose}`).sort(), ['192x192 any', '512x512 any', '512x512 maskable']);
  for (const icon of m.icons) {
    assert.equal(icon.type, 'image/png');
    assert.ok(!/^(\/|https?:)/.test(icon.src), `${icon.src} is relative`);
    assert.ok(existsSync(join(WEB, icon.src)), `${icon.src} exists`);
  }
});

function pngInfo(file) {
  const buf = readFileSync(file);
  assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${file}: PNG signature`);
  assert.equal(buf.toString('latin1', 12, 16), 'IHDR', `${file}: IHDR first`);
  return { buf, width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), depth: buf[24], colorType: buf[25], interlace: buf[28] };
}

// Decodes an 8-bit, non-interlaced RGB or RGBA PNG (what tools/make_icons.py writes).
function decodePng(file) {
  const info = pngInfo(file);
  assert.equal(info.depth, 8, '8-bit');
  assert.equal(info.interlace, 0, 'not interlaced');
  assert.ok([2, 6].includes(info.colorType), 'RGB or RGBA');
  const channels = info.colorType === 6 ? 4 : 3;
  const idat = [];
  for (let off = 8; off < info.buf.length; ) {
    const len = info.buf.readUInt32BE(off);
    if (info.buf.toString('latin1', off + 4, off + 8) === 'IDAT') idat.push(info.buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = info.width * channels;
  const px = Buffer.alloc(stride * info.height);
  for (let y = 0; y < info.height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[y * stride + x - channels] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? px[(y - 1) * stride + x - channels] : 0;
      let v = raw[line + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[y * stride + x] = v & 255;
    }
  }
  const alpha = (x, y) => (channels === 4 ? px[(y * info.width + x) * 4 + 3] : 255);
  return { ...info, channels, alpha };
}

test('icons have the right PNG sizes (IHDR) and transparency', () => {
  const sizes = { 'icon-192.png': 192, 'icon-512.png': 512, 'icon-maskable-512.png': 512 };
  for (const [name, size] of Object.entries(sizes)) {
    const info = pngInfo(join(WEB, 'icons', name));
    assert.equal(info.width, size, `${name} width`);
    assert.equal(info.height, size, `${name} height`);
  }
  for (const name of ['icon-192.png', 'icon-512.png']) {
    const img = decodePng(join(WEB, 'icons', name));
    const n = img.width - 1;
    for (const [x, y] of [[0, 0], [n, 0], [0, n], [n, n]]) assert.equal(img.alpha(x, y), 0, `${name}: rounded corner (${x},${y}) is clear`);
    assert.equal(img.alpha(img.width >> 1, img.height >> 1), 255, `${name}: solid in the middle`);
  }
  const mask = decodePng(join(WEB, 'icons', 'icon-maskable-512.png'));
  for (const [x, y] of [[0, 0], [511, 0], [0, 511], [511, 511], [256, 256]]) assert.equal(mask.alpha(x, y), 255, `maskable is opaque at (${x},${y})`);
});

// ---------------------------------------------------------------- index.html

test('index.html: no inline script or style; base, find, play css, then the main.js module', () => {
  const html = read('web/index.html');
  assert.doesNotMatch(html, /<style/i, 'no <style> element');
  assert.doesNotMatch(html, /\sstyle\s*=/i, 'no style attributes');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'no inline event handlers');
  assert.doesNotMatch(html, /javascript:/i, 'no javascript: URLs');
  assert.doesNotMatch(html, /(src|href)\s*=\s*"(https?:)?\/\//i, 'nothing loaded from elsewhere');
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1, 'exactly one script');
  assert.equal(scripts[0][2].trim(), '', 'the script has no inline code');
  assert.match(scripts[0][1], /\btype="module"/);
  assert.match(scripts[0][1], /\bsrc="js\/main\.js"/);
  const order = ['href="css/base.css"', 'href="css/find.css"', 'href="css/play.css"', 'src="js/main.js"'].map((s) => html.indexOf(s));
  assert.ok(order.every((i) => i > 0), 'all four are linked');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in the order base, find, play, main');
  assert.match(html, /<link rel="manifest" href="manifest\.json">/);
  assert.match(html, /<html lang="en-GB">/);
  assert.match(html, /<meta name="viewport"[^>]*viewport-fit=cover/);
});

// ---------------------------------------------------------------- CSP and network hygiene

test('PLATFORM scripts keep to the CSP and the no-network rule', () => {
  for (const file of ['web/js/main.js', 'web/js/parent.js', 'web/sw.js']) {
    const src = read(file);
    assert.doesNotMatch(src, /\bstyle=["'\\]/, `${file}: no style attributes in markup strings`);
    assert.doesNotMatch(src, /\bon[a-z]+=["']/, `${file}: no inline handlers in markup strings`);
    assert.doesNotMatch(src, /\beval\s*\(|new Function\s*\(|javascript:/, `${file}: no eval, new Function or javascript: URLs`);
    assert.doesNotMatch(src, /XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts/, `${file}: no network APIs`);
    assert.doesNotMatch(src.replace(/http:\/\/www\.w3\.org\/[^'"\s]*/g, ''), /https?:\/\//, `${file}: no external URLs`);
    assert.doesNotMatch(src, /\bconsole\.log\(/, `${file}: no console.log (nothing logged with names)`);
  }
  for (const file of ['web/js/main.js', 'web/js/parent.js']) {
    assert.doesNotMatch(read(file), /\bfetch\s*\(/, `${file}: never fetches anything`);
  }
  // the only fetch in the service worker is the same-origin, GET-only cache fallback
  const sw = read('web/sw.js');
  assert.match(sw, /if \(req\.method !== 'GET'\) return;/);
  assert.match(sw, /if \(url\.origin !== self\.location\.origin\) return;/);
});

// The body of the first top-level `sel {` rule in a stylesheet (rules inside @media are indented).
function cssRule(css, sel) {
  const at = css.indexOf(`\n${sel} {`);
  assert.ok(at >= 0, `a ${sel} rule`);
  return css.slice(at, css.indexOf('}', at));
}

test('base.css: palette, globals, shared classes, layers and reduced motion', () => {
  const css = read('web/css/base.css');
  const palette = { '--ink': '#263238', '--sky': '#5bc0eb', '--sun': '#ffc93c', '--tomato': '#ff6b5b', '--grass': '#7bd389', '--grape': '#9b7ede', '--cream': '#fff8e7' };
  for (const [name, value] of Object.entries(palette)) assert.ok(css.includes(`${name}: ${value};`), `${name}: ${value}`);
  const rule = (sel) => cssRule(css, sel);
  const htmlBody = css.slice(css.indexOf('html,\nbody {'), css.indexOf('}', css.indexOf('html,\nbody {')));
  for (const decl of ['overflow: hidden', 'touch-action: none', 'overscroll-behavior: none', 'user-select: none', '-webkit-touch-callout: none']) {
    assert.ok(htmlBody.includes(decl), `html, body: ${decl}`);
  }
  for (const decl of ['position: absolute', 'inset: 0', 'overflow: hidden']) assert.ok(rule('.game-root').includes(decl), `.game-root: ${decl}`);
  for (const cls of ['.screen', '.tile', '.emoji', '.art', '.pop-in', '.wiggle', '.nudge', '.glow', '.dim', '.spin', '.confetto']) rule(cls);
  assert.ok(rule('.tile').includes('container-type: size'), '.tile is a size container for .emoji');
  assert.match(css, /\.tile:active,\n\.tile\.pressed \{/, '.tile pressed state');
  assert.match(rule('.emoji'), /font-size: \d+cqmin/, '.emoji sizes with container query units');
  const z = (sel) => Number(/z-index: (\d+)/.exec(rule(sel))?.[1]);
  assert.equal(z('.tt-topbar'), 20, 'top bar layer');
  assert.equal(z('.tt-caption'), 15, 'captions layer');
  assert.equal(z('.tt-celebrate'), 40, 'celebration layer');
  assert.equal(z('.tt-parent'), 50, "grown-ups' area layer");
  assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'), 'reduced-motion rules');
  assert.doesNotMatch(css, /@import|url\(\s*["']?(https?:)?\/\//i, 'nothing fetched from elsewhere');
});

test('base.css: overlays let taps through; the celebration catches them only during the party', () => {
  const css = read('web/css/base.css');
  const passesTaps = (sel) => assert.match(cssRule(css, sel), /pointer-events: none;/, `${sel} lets taps through`);
  // confetti (45) and the flying star (30) sit over the top bar, captions (15) over the game:
  // all decoration only
  for (const sel of ['.confetto', '.tt-flystar', '.tt-caption']) passesTaps(sel);
  // During the ~3 s party a tap only makes more confetti (by design). Once .out goes on,
  // addStar() has resolved and the game is live, so the fading overlay must let a Home tap
  // through (integration round 1, finding 3: that tap was lost and the app stayed in the game).
  assert.doesNotMatch(cssRule(css, '.tt-celebrate'), /pointer-events/, 'the party itself catches taps');
  passesTaps('.tt-celebrate.out');
});

// ---------------------------------------------------------------- main.js rules (fix round 2)

// main.js runs in the browser only, but its house and wind-down rules sit in a marked block
// of plain functions (`// @pure-start` ... `// @pure-end`) that runs on its own here.
function mainRules() {
  const src = read('web/js/main.js');
  const m = /\/\/ @pure-start\n([\s\S]*?)\/\/ @pure-end/.exec(src);
  assert.ok(m, 'main.js has a // @pure-start ... // @pure-end block');
  assert.doesNotMatch(m[1], /\b(document|window|navigator|speech|sfx|getState|performance)\b/, 'the rules block touches nothing outside itself');
  const names = 'sessionStep, windCap, isHomeTap, homeStep, dropRepeat, HOME_CONFIRM_MS, BACK_CONFIRM_MS, HOME_TAP_MAX_MS, AFTER_GAME_TOUCH_MS, TAP_REPEAT_MS, WIND_DOWN_MAX_MS';
  return vm.runInNewContext(`${m[1]}\n;({ ${names} })`, {});
}

// The body of `target.addEventListener('type', ... });` in a source file.
function listener(src, target, type) {
  const head = `${target}.addEventListener('${type}', `;
  const at = src.indexOf(head);
  assert.ok(at >= 0, `${head}...`);
  return src.slice(at, src.indexOf('\n});', at));
}

test('session limit: play winds down mid-game and ends on Sleep after the next star', () => {
  const { sessionStep, windCap, WIND_DOWN_MAX_MS } = mainRules();
  const MIN = 60000;
  const at = (o) => sessionStep({ screen: 'game', usedMs: 0, limitMs: 10 * MIN, wind: null, playing: true, ...o });
  assert.equal(WIND_DOWN_MAX_MS, 2 * MIN, 'winding down adds 2 minutes at most');
  assert.equal(at({ usedMs: 9 * MIN }), 'play');
  assert.equal(at({ limitMs: 0, usedMs: 99 * MIN }), 'play', 'no limit');
  // the reviewer's repro: the limit lands mid-scrub; the wash must not vanish
  assert.equal(at({ usedMs: 10 * MIN }), 'wind-down', 'in a game at the limit: wind down, never end at once');
  assert.equal(at({ screen: 'home', usedMs: 10 * MIN }), 'lock', 'at Home: Sleep at once');
  assert.equal(at({ usedMs: 10 * MIN, playing: false }), 'lock', 'the fallback screen has nothing to finish');
  const wind = { reason: 'limit', capMs: windCap(10 * MIN, 10 * MIN, 'limit') };
  assert.equal(wind.capMs, 12 * MIN, 'lock anyway at limit + 2 min');
  assert.equal(at({ usedMs: 11 * MIN, wind }), 'wait', 'winding down: wait for the next star');
  assert.equal(at({ usedMs: 12 * MIN, wind }), 'lock', 'the cap');
  assert.equal(at({ screen: 'home', usedMs: 11 * MIN, wind }), 'lock', 'reaching Home while winding down');
  assert.equal(at({ usedMs: 11 * MIN, limitMs: 20 * MIN, wind }), 'resume', 'a grown-up raised the limit');
  assert.equal(at({ usedMs: 0, wind }), 'resume', 'a new session began');
  // the limit lowered below the time already played still gets 2 calm minutes, not 0
  assert.equal(windCap(14 * MIN, 5 * MIN, 'limit'), 16 * MIN);
  // "Rest time now" from the grown-ups' area: the same ending, with or without a limit
  const rest = { reason: 'rest', capMs: windCap(3 * MIN, 0, 'rest') };
  assert.equal(rest.capMs, 5 * MIN);
  assert.equal(at({ usedMs: 4 * MIN, limitMs: 0, wind: rest }), 'wait', 'rest is not cancelled by being under the limit');
  assert.equal(at({ usedMs: 5 * MIN, limitMs: 0, wind: rest }), 'lock');
});

test('session limit: main.js wires the wind-down into the clock, stars, Home and Back', () => {
  const src = read('web/js/main.js');
  const tick = src.slice(src.indexOf('function tick() {'), src.indexOf('\n}', src.indexOf('function tick() {')));
  assert.match(tick, /applySessionStep\(\);/, 'tick() asks sessionStep what to do');
  assert.doesNotMatch(tick, /lockSession\(\)/, 'tick() never locks directly (that ended games mid-task)');
  const earn = src.slice(src.indexOf('async function earnStar() {'), src.indexOf('\n}', src.indexOf('async function earnStar() {')));
  assert.match(earn, /if \(windDown && current === 'game'\) await restAfterStar\(\);/, 'the next star ends play');
  assert.match(src, /function leaveToHome\(\) \{\n {2}if \(windDown \|\| overLimit\(\)\) lockSession\(\);\n {2}else showHome\(\);/, 'Home while winding down means Sleep');
  assert.match(src, /home: \(\) => mine\(\) && leaveToHome\(\)/, "a game's ctx.home() goes the same way");
});

test('the house: one clean single-finger tap arms it, a second one goes Home', () => {
  const { isHomeTap, homeStep, HOME_CONFIRM_MS, BACK_CONFIRM_MS, HOME_TAP_MAX_MS, AFTER_GAME_TOUCH_MS, TAP_REPEAT_MS } = mainRules();
  assert.equal(HOME_CONFIRM_MS, 3000);
  assert.equal(BACK_CONFIRM_MS, 2000);
  assert.equal(TAP_REPEAT_MS, 250);
  const tap = { primary: true, otherFinger: false, downAt: 10000, upAt: 10080, inside: true, lastGameTouchAt: 0 };
  assert.equal(isHomeTap(tap), true, 'a clean tap');
  assert.equal(isHomeTap({ ...tap, primary: false }), false, 'a second finger while another is down');
  assert.equal(isHomeTap({ ...tap, otherFinger: true }), false, 'another finger lands during the press (a palm)');
  assert.equal(isHomeTap({ ...tap, inside: false }), false, 'slid off the house before lifting');
  assert.equal(isHomeTap({ ...tap, upAt: tap.downAt + HOME_TAP_MAX_MS + 1 }), false, 'a resting thumb');
  assert.equal(isHomeTap({ ...tap, lastGameTouchAt: tap.downAt - 150 }), false, 'straight after a touch in the game');
  assert.equal(isHomeTap({ ...tap, lastGameTouchAt: tap.downAt - AFTER_GAME_TOUCH_MS }), true, 'long enough after one');
  assert.equal(homeStep(10000, 0, -Infinity), 'arm', 'the first tap only arms');
  assert.equal(homeStep(11500, 10000 + HOME_CONFIRM_MS, 10000), 'go', 'a second tap within 3 s goes Home');
  assert.equal(homeStep(10100, 10000 + HOME_CONFIRM_MS, 10000), 'ignore', 'a bounce 100 ms later is ignored');
  assert.equal(homeStep(13500, 10000 + HOME_CONFIRM_MS, 10000), 'arm', 'after 3 s it asks again');

  const src = read('web/js/main.js');
  const down = listener(src, 'homeBtn', 'pointerdown');
  assert.doesNotMatch(down, /showHome|leaveToHome|homeRequest|lockSession/, 'nothing happens on pointerdown but the press');
  assert.match(listener(src, 'homeBtn', 'pointerup'), /if \(tap\) homeRequest\(HOME_CONFIRM_MS, true\);/);
  assert.match(src, /gameEl\.addEventListener\(\s*'pointerdown',[^]*?if \(homeArmedUntil\) disarmHome\(\);[^]*?\n\);/, 'a touch in the game disarms the house');
  const back = src.slice(src.indexOf("addEventListener('popstate'"), src.indexOf('\n});', src.indexOf("addEventListener('popstate'")));
  assert.match(back, /homeRequest\(BACK_CONFIRM_MS, false\)/, 'Back in a game asks first too');
  assert.doesNotMatch(back, /showHome\(\)/);
  assert.match(read('web/css/base.css'), /\.tt-homebtn\.armed \{\n {2}scale: 1\.\d+;/, 'the armed house grows');
});

test('home tiles say the pack name; the game drops a repeat of it', () => {
  const { dropRepeat } = mainRules();
  assert.equal(dropRepeat('Dig site! Tap the digger to dig!', 'Dig site!'), 'Tap the digger to dig!');
  assert.equal(dropRepeat('Bubbles! Pop the bubbles!', 'Bubbles!'), 'Pop the bubbles!');
  assert.equal(dropRepeat('bubbles!', 'Bubbles!'), '', 'nothing left to say');
  assert.equal(dropRepeat('Which one shall we wash?', 'Car wash!'), 'Which one shall we wash?');
  assert.equal(dropRepeat("Where's the digger?", 'Diggers!'), "Where's the digger?");
  const src = read('web/js/main.js');
  const tap = src.slice(src.indexOf('function tapPack(tile) {'), src.indexOf('\n}', src.indexOf('function tapPack(tile) {')));
  assert.match(tap, /const text = `\$\{pack\.name\}!`;/);
  assert.match(tap, /speech\.say\(text\)/);
});

test("speaking speed: 1 by default (the recorded voice's natural pace), marked natural", () => {
  for (const file of ['web/js/main.js', 'web/js/parent.js']) {
    const src = read(file);
    assert.match(src, /const DEFAULT_RATE = 1;/, `${file}: DEFAULT_RATE 1`);
    assert.doesNotMatch(src, /\|\| 0\.[89]\b/, `${file}: no old 0.8/0.9 fallbacks left`);
  }
  assert.match(read('web/js/store.js'), /rate: 1,/, 'store.js factory speed 1');
  const parent = read('web/js/parent.js');
  assert.match(parent, /c === 100 \? ' \(natural\)'/);
  assert.match(parent, /min: '0\.6', max: '1\.2'/, 'the slider still runs 0.6 to 1.2');
  assert.match(parent, /getState\(\)\.meta\.rateChosen = true;/, "a grown-up's choice is kept");
  assert.match(read('web/js/main.js'), /function boot\(\) \{\n {2}settleDefaultRate\(\);/, 'the old default is moved before the voice starts');
});

test('captions never cover the Home tiles or the Sleep note', () => {
  const css = read('web/css/base.css');
  // inset: top right bottom left; the bottom edge is the caption band's height
  assert.match(cssRule(css, '.tt-home-area'), /inset: calc\(66px[^;]*\) max\([^;]*\) var\(--cap-h\) max\(/, 'the grid ends above the caption band');
  const note = cssRule(css, '.tt-sleep-note');
  assert.match(note, /top: calc\(var\(--top-h\)/, 'the note sits under the gear');
  assert.doesNotMatch(note, /bottom:/, 'not in the caption band');
});

test('run.bat starts serve.py on 8792 and opens the browser', () => {
  const bat = read('run.bat');
  assert.match(bat, /set "PORT=8792"/);
  assert.match(bat, /python serve\.py --port %PORT%/);
  assert.match(bat, /start "" http:\/\/127\.0\.0\.1:%PORT%\//);
  assert.ok(!/[^\r]\n/.test(bat), 'Windows (CRLF) line endings');
});

// ---------------------------------------------------------------- sw.js behaviour

const ORIGIN = 'http://127.0.0.1:8792';
const SW_URL = `${ORIGIN}/sw.js`;
const abs = (u) => new URL(typeof u === 'string' ? u : u.url, SW_URL).href;
const noSearch = (u) => {
  const x = new URL(u);
  x.search = '';
  return x.href;
};

// Just enough of the service-worker global (Cache Storage, Request, fetch, self) to run sw.js.
function serviceWorker({ online = true, missing = [], preset = {} } = {}) {
  const stores = new Map(Object.entries(preset).map(([name, entries]) => [name, new Map(entries)]));
  const network = [];
  const flags = { skipWaiting: 0, claim: 0 };
  const listeners = {};

  class FakeRequest {
    constructor(input, init = {}) {
      this.url = abs(input);
      this.method = init.method || 'GET';
      this.mode = init.mode || 'cors';
      this.cache = init.cache || 'default';
    }
  }
  const respond = (url) => {
    const path = new URL(url).pathname;
    const notFound = missing.some((m) => path === `/${m}`) || path.includes('not-here');
    return new Response(notFound ? 'not found' : `body of ${path}`, { status: notFound ? 404 : 200 });
  };
  const fetch = async (req) => {
    network.push({ url: abs(req), cache: req.cache });
    if (!online) throw new TypeError('Failed to fetch');
    return respond(abs(req));
  };
  const cacheApi = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      async match(req, opts = {}) {
        const key = abs(req);
        for (const [url, res] of store) if (url === key || (opts.ignoreSearch && noSearch(url) === noSearch(key))) return res.clone();
        return undefined;
      },
      async put(req, res) {
        store.set(abs(req), res);
      },
      async addAll(reqs) {
        const got = [];
        for (const req of reqs) {
          const res = await fetch(req);
          if (!res.ok) throw new TypeError(`addAll: ${res.status} for ${abs(req)}`);
          got.push([abs(req), res]);
        }
        for (const [url, res] of got) store.set(url, res);
      },
    };
  };
  const caches = {
    async open(name) {
      return cacheApi(name);
    },
    async keys() {
      return [...stores.keys()];
    },
    async delete(name) {
      return stores.delete(name);
    },
  };
  const self = {
    location: new URL(SW_URL),
    addEventListener: (type, fn) => (listeners[type] = fn),
    skipWaiting: async () => void flags.skipWaiting++,
    clients: { claim: async () => void flags.claim++ },
  };
  vm.runInNewContext(read('web/sw.js'), { self, caches, fetch, Request: FakeRequest, Response, URL, Promise, console });

  return {
    stores,
    network,
    flags,
    async install() {
      let p;
      listeners.install({ waitUntil: (x) => (p = x) });
      return p;
    },
    async activate() {
      let p;
      listeners.activate({ waitUntil: (x) => (p = x) });
      return p;
    },
    // -> undefined when the worker lets the browser handle it, else the Response
    fetch(url, { method = 'GET', mode = 'cors' } = {}) {
      let p;
      listeners.fetch({ request: { url: abs(url), method, mode, cache: 'default' }, respondWith: (x) => (p = x) });
      return p;
    },
  };
}

test('sw install: precaches every asset with cache: reload, then skips waiting', async () => {
  const sw = serviceWorker();
  await sw.install();
  const cache = sw.stores.get(CACHE);
  assert.ok(cache, `cache ${CACHE} created`);
  const assets = swAssets().map(abs);
  assert.deepEqual([...cache.keys()].sort(), [...assets].sort(), 'every asset cached');
  assert.ok(sw.network.every((r) => r.cache === 'reload'), "install bypasses the HTTP cache (cache: 'reload')");
  assert.equal(sw.flags.skipWaiting, 1);
});

test('sw install is all or nothing: one missing file fails it (the old version stays)', async () => {
  const sw = serviceWorker({ missing: ['js/parent.js'] });
  await assert.rejects(sw.install());
  assert.equal(sw.flags.skipWaiting, 0, 'no skipWaiting after a failed install');
  assert.equal(sw.stores.get(CACHE)?.size || 0, 0, 'nothing half-cached');
});

test('sw activate: deletes old tinytaps caches only, then claims the page', async () => {
  const sw = serviceWorker({ preset: { 'tinytaps-0.9.0': [], 'tinytaps-1.0.0-old': [], [CACHE]: [], 'someone-else': [] } });
  await sw.activate();
  assert.deepEqual([...sw.stores.keys()].sort(), ['someone-else', CACHE]);
  assert.equal(sw.flags.claim, 1);
});

test('sw fetch: cache-first, query-tolerant navigations, offline fallback to ./', async () => {
  const sw = serviceWorker();
  await sw.install();
  sw.network.length = 0;

  const css = await sw.fetch('/css/base.css');
  assert.equal(await css.text(), 'body of /css/base.css');
  assert.equal(sw.network.length, 0, 'cached files never touch the network');

  const launch = await sw.fetch('/?source=homescreen', { mode: 'navigate' });
  assert.equal(await launch.text(), 'body of /', 'a launch URL with a query string gets the cached start page');
  assert.equal(sw.network.length, 0);

  // a worker with only the start page cached and no network at all
  const offline = serviceWorker({ online: false });
  offline.stores.set(CACHE, new Map([[abs('./'), new Response('start page', { status: 200 })]]));
  const page = await offline.fetch('/somewhere/else', { mode: 'navigate' });
  assert.equal(await page.text(), 'start page', 'offline navigations fall back to the cached ./');
  await assert.rejects(offline.fetch('/js/not-cached.js'), 'an uncached file offline is a network error, not a fake page');
});

test('sw fetch: caches only ok same-origin GETs; ignores other methods, origins and the dev harness', async () => {
  const sw = serviceWorker();
  await sw.install();
  const cache = sw.stores.get(CACHE);

  const fresh = await sw.fetch('/extra/new-file.js');
  assert.equal(fresh.status, 200);
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(cache.has(abs('/extra/new-file.js')), 'an ok response is cached');

  const lost = await sw.fetch('/not-here.js');
  assert.equal(lost.status, 404);
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(!cache.has(abs('/not-here.js')), 'a 404 is not cached');

  assert.equal(sw.fetch('/css/base.css', { method: 'POST' }), undefined, 'non-GET left alone');
  assert.equal(sw.fetch('https://example.com/x.js'), undefined, 'other origins left alone');
  assert.equal(sw.fetch('/_harness/?game=find'), undefined, 'the dev harness is never cached');
});
