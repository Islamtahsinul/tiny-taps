// The one object every game receives (CONTRACT.md section 4). main.js builds it for the real
// app and tools/harness builds it for testing a game on its own, so both stay identical.

import { Scope, confetti, centerOf, vibrate } from './util.js';
import { sfx, sprayLoop, engineLoop } from './sfx.js';
import { normalise } from './learn.js';

/**
 * @param {object} o
 * @param {HTMLElement} o.root      empty full-screen container for the game
 * @param {object}      o.pack      the pack from packs.js
 * @param {object}      o.state     store state ({ settings, progress, ... })
 * @param {Function}    o.save      persist state soon
 * @param {Array}       o.family    [{ id, name, url }] family photos (may be empty)
 * @param {Function}    o.addStar   async () => void, awards one star (5 = celebration)
 * @param {Function}    o.home      () => void, back to the home screen
 * @param {Function}    o.topInset  () => px covered by the top bar
 */
export function makeGameCtx({ root, pack, state, save, family = [], addStar, home, topInset }) {
  const scope = new Scope();
  const ctx = {
    root,
    scope,
    pack,
    settings: state.settings,
    say: (text) => scope.say(text),
    sfx,
    sprayLoop,
    engineLoop,
    addStar: async () => {
      scope.check();
      await addStar();
      scope.check();
    },
    // pack learning state, stored under progress[pack.id]; mutate it, then call ctx.save()
    packState: (nItems, initial) => {
      const ps = normalise(state.progress[pack.id], nItems, initial ?? pack.initial);
      state.progress[pack.id] = ps;
      return ps;
    },
    save,
    vibrate: (ms) => vibrate(ms, state.settings.vibrate),
    confettiAt: (target, n) => {
      const p = target instanceof Element ? centerOf(target) : target;
      confetti(p.x, p.y, n);
    },
    family,
    home,
    topInset: topInset || (() => 72),
  };
  return ctx;
}
