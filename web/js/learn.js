// The learning model for the "Where's the ...?" packs. Pure functions, no DOM, so they run in
// Node tests too.
//
// Words start "new", become "learning" once seen, and count as "known" after 3 first-try
// answers in a row. A pack opens with its first 3 words; one more unlocks once most of the
// open words are known (or after 12 rounds, so there's always something new to hear).
// It starts with 2 pictures, goes up one after 4 first-try answers in a row and back down
// after 2 misses in a row.

export const KNOWN_STREAK = 3;
export const START_WORDS = 3;
export const MIN_CHOICES = 2;

export function newPackState(nItems, initial = START_WORDS) {
  return {
    unlocked: Math.max(1, Math.min(initial, nItems)),
    choices: MIN_CHOICES,
    recent: [], // last first-try outcomes (true/false), newest last
    rounds: 0,
    sinceUnlock: 0,
    items: {}, // id -> { seen, hits, misses, streak, last }
  };
}

// Makes a stored pack state safe to use (older saves, edited lists).
export function normalise(ps, nItems, initial = START_WORDS) {
  const base = newPackState(nItems, initial);
  if (!ps || typeof ps !== 'object') return base;
  const out = { ...base, ...ps };
  out.items = ps.items && typeof ps.items === 'object' ? ps.items : {};
  out.recent = Array.isArray(ps.recent) ? ps.recent.slice(-6) : [];
  out.unlocked = Math.max(1, Math.min(Number(out.unlocked) || base.unlocked, nItems));
  if (initial >= nItems) out.unlocked = nItems;
  out.choices = Math.max(MIN_CHOICES, Number(out.choices) || MIN_CHOICES);
  return out;
}

export function status(s) {
  if (!s || !s.seen) return 'new';
  if (s.streak >= KNOWN_STREAK) return 'known';
  return 'learning';
}

function stat(ps, id) {
  if (!ps.items[id]) ps.items[id] = { seen: 0, hits: 0, misses: 0, streak: 0, last: 0 };
  return ps.items[id];
}

// The words currently in play: the first `unlocked` ids.
export function pool(ps, ids) {
  return ids.slice(0, Math.max(1, Math.min(ps.unlocked, ids.length)));
}

function weighted(cands, weights, rng) {
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < cands.length; i++) {
    r -= weights[i];
    if (r < 0) return cands[i];
  }
  return cands[cands.length - 1];
}

// Next word to ask for. Words still being learned come up most; known ones still come back.
export function pickTarget(ps, ids, rng = Math.random, lastId = null) {
  let cands = pool(ps, ids);
  if (cands.length > 1 && lastId != null) cands = cands.filter((id) => id !== lastId);
  const weights = cands.map((id) => {
    const st = status(ps.items[id]);
    return st === 'known' ? 1 : st === 'new' ? 3 : 4;
  });
  return weighted(cands, weights, rng);
}

function shuffle(arr, rng) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// The pictures for one round: the target plus distractors, shuffled. Distractors come from
// the open words first, then from the rest of the pack if there aren't enough.
export function pickChoices(ps, ids, targetId, rng = Math.random, maxChoices = 4) {
  const n = Math.max(1, Math.min(ps.choices, maxChoices, ids.length));
  const open = shuffle(pool(ps, ids).filter((id) => id !== targetId), rng);
  let picked = open.slice(0, n - 1);
  if (picked.length < n - 1) {
    const rest = shuffle(ids.filter((id) => id !== targetId && !picked.includes(id)), rng);
    picked = picked.concat(rest.slice(0, n - 1 - picked.length));
  }
  return shuffle([targetId, ...picked], rng);
}

// Records one finished round. firstTry: tapped the right picture with no wrong taps first.
// assisted: the game had to show the answer. Returns { moreChoices, fewerChoices, unlocked }.
export function record(ps, ids, targetId, { firstTry, assisted = false }, maxChoices = 4, now = Date.now()) {
  const s = stat(ps, targetId);
  const good = !!firstTry && !assisted;
  s.seen++;
  s.last = now;
  if (good) {
    s.hits++;
    s.streak++;
  } else {
    s.misses++;
    s.streak = 0;
  }
  ps.rounds++;
  ps.sinceUnlock++;
  ps.recent.push(good);
  if (ps.recent.length > 6) ps.recent.shift();

  const events = { moreChoices: false, fewerChoices: false, unlocked: null };
  const cap = Math.min(maxChoices, ids.length);
  const last4 = ps.recent.slice(-4);
  if (last4.length === 4 && last4.every(Boolean) && ps.choices < cap) {
    ps.choices++;
    ps.recent = [];
    events.moreChoices = true;
  } else if (ps.recent.length >= 2 && !ps.recent[ps.recent.length - 1] && !ps.recent[ps.recent.length - 2] && ps.choices > MIN_CHOICES) {
    ps.choices--;
    ps.recent = [];
    events.fewerChoices = true;
  }
  if (ps.choices > cap) ps.choices = Math.max(MIN_CHOICES, cap);

  if (ps.unlocked < ids.length) {
    const open = ids.slice(0, ps.unlocked);
    const known = open.filter((id) => status(ps.items[id]) === 'known').length;
    if (known >= Math.ceil(ps.unlocked * 0.6) || ps.sinceUnlock >= 12) {
      ps.unlocked++;
      ps.sinceUnlock = 0;
      events.unlocked = ids[ps.unlocked - 1];
    }
  }
  return events;
}

// Summary for the grown-ups' progress page.
export function summary(ps, ids) {
  const out = { known: [], learning: [], new: [], locked: [] };
  ids.forEach((id, i) => {
    if (!ps || i >= ps.unlocked) {
      const st = ps ? status(ps.items[id]) : 'new';
      if (st === 'new') {
        out.locked.push(id);
        return;
      }
      out[st].push(id);
      return;
    }
    out[status(ps.items[id])].push(id);
  });
  return out;
}
