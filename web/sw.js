// Tiny Taps service worker (PLATFORM; CONTRACT.md section 6.10). After the first visit the app
// works with no network at all: every app file is precached in `tinytaps-<VERSION>` and
// requests are answered cache-first. A new VERSION installs a fresh cache and deletes the old
// ones. tests/platform.test.mjs checks that ASSETS lists exactly the files under web/ (apart
// from this one), and that VERSION matches the VERSION file and main.js.

const VERSION = '1.1.0';
const CACHE = `tinytaps-${VERSION}`;

// './' is the start page itself (the same file as index.html under its own URL).
const ASSETS = [
  './',
  'css/base.css',
  'css/find.css',
  'css/play.css',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'index.html',
  'js/art.js',
  'js/ctx.js',
  'js/games/bubbles.js',
  'js/games/carwash.js',
  'js/games/digsite.js',
  'js/games/find.js',
  'js/learn.js',
  'js/main.js',
  'js/music.js',
  'js/packs.js',
  'js/parent.js',
  'js/sfx.js',
  'js/speech.js',
  'js/store.js',
  'js/util.js',
  'js/voicebank.js',
  'manifest.json',
];

self.addEventListener('install', (event) => {
  // all or nothing: a half-filled cache would break offline play, so addAll fails as a whole
  // and the old version stays in charge
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('tinytaps-') && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // serve.py's dev-only /_harness/ pages are never cached, so they always load fresh
  if (url.pathname.startsWith('/_harness/')) return;
  event.respondWith(respondFor(event, req));
});

// Files that a dev harness page asks for (/js/..., /voice/...) come straight from the network
// too, so a harness page always runs today's code, never the app's cached copy. The harness is
// never deployed, so on the phone this check never matches.
async function respondFor(event, req) {
  if (event.clientId && self.clients && typeof self.clients.get === 'function') {
    try {
      const client = await self.clients.get(event.clientId);
      if (client && new URL(client.url).pathname.startsWith('/_harness/')) return fetch(req);
    } catch {
      /* no client info: answer from the cache as usual */
    }
  }
  return respond(req);
}

async function respond(req) {
  const cache = await caches.open(CACHE);
  const navigate = req.mode === 'navigate';
  // start_url and home-screen launches may carry a query string; the page is the same
  const hit = await cache.match(req, { ignoreSearch: navigate });
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    if (navigate) {
      const shell = await cache.match('./');
      if (shell) return shell;
    }
    throw err;
  }
}
