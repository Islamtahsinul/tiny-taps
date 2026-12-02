// Dev-only stand-in for main.js: runs one game module with the real ctx (web/js/ctx.js).
// window.__ctx, window.__stars and (with the drive.mjs speech stub) window.__spoken let QA
// inspect what happened.
import { makeGameCtx } from '/js/ctx.js';
import { getState, save } from '/js/store.js';
import { packById } from '/js/packs.js';
import { initSpeech } from '/js/speech.js';
import { unlockAudio } from '/js/sfx.js';

const q = new URLSearchParams(location.search);
const game = q.get('game') || 'find';
const pack = packById(q.get('pack') || (game === 'find' ? 'diggers' : game));
document.getElementById('hx-name').textContent = `${game} / ${pack ? pack.id : '?'}`;
window.__stars = 0;
const state = getState();
if (q.get('fresh')) state.progress = {};
initSpeech({ voiceURI: state.settings.voiceURI, rate: state.settings.rate, pitch: state.settings.pitch });

const go = document.getElementById('hx-go');
go.addEventListener('pointerdown', async () => {
  unlockAudio();
  go.remove();
  const root = document.getElementById('stage');
  const ctx = makeGameCtx({
    root,
    pack,
    state,
    save,
    family: [],
    addStar: async () => {
      window.__stars++;
      document.getElementById('hx-stars').textContent = `stars: ${window.__stars}`;
    },
    home: () => location.reload(),
    topInset: () => 72,
  });
  window.__ctx = ctx;
  const mod = await import(`/js/games/${game}.js`);
  mod.start(ctx, game === 'find' ? pack.items : []);
  document.body.dataset.ready = '1';
});
