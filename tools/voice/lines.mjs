#!/usr/bin/env node
// Every line the app can say, for pre-recording one natural voice instead of the phone's TTS.
//
//   node tools/voice/lines.mjs            summary: counts by source, family templates, characters
//   node tools/voice/lines.mjs --list     every line, one per line (sorted, as said)
//   node tools/voice/lines.mjs --json     { lines, sources, familyTemplates } as JSON
//
//   import { lines, familyTemplates, catalogue } from './tools/voice/lines.mjs';
//
// lines() is the sorted, de-duplicated list of every exact string that reaches speech.js say(),
// byte for byte (punctuation, apostrophes, spacing): nothing is normalised. (speech.js may then
// say a noise word with a spoken spelling, SAY_AS "Brrr" -> "Burrr"; the line stays as here, it
// is the clip's key and the caption.) File:line references are as of 27 Nov 2026. Lines that hold a
// family member's name (typed in on the phone) can't be recorded; familyTemplates() lists them
// and they are kept out of lines().
//
// Where the content comes from: packs.js and the games' exported helpers are imported, so pack
// content is never copied here. A line a game builds inline (not exported) is mirrored below
// with a comment naming file:line; tools/voice and qa/voice/coverage.mjs check those against the
// source (coverage.mjs --static) and against real runs.
//
// Paths to speech.js say() (all traced):
//   speech.say()         main.js (hello, pack names, celebration, fallback), parent.js (voice test)
//   Scope.say()          util.js -> speech.say; main.js Sleep goodbye (its own Scope)
//   ctx.say()            ctx.js -> scope.say, which main.js wrapGameSpeech() wraps: the game's first
//                        line drops a repeat of the pack name just said (dropRepeat, main.js @pure)
//   game helpers         find.js talk()/hintLine(), carwash.js line()/cheer()/count()/hint() and the
//                        makeLineQueue chat, digsite.js line()/praise(), bubbles.js line()/sayIfQuiet()
// Captions (main.js showCaption) only show what speech.js reports; they never speak on their own.
// learn.js, store.js, sfx.js, art.js and the harness never speak.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

import { PACKS, packById, familyItems, promptFor, thatFor, yesFor, introFor, practiceFor, modelFor } from '../../web/js/packs.js';
import { wrongTap } from '../../web/js/games/find.js';
import { START_WORDS } from '../../web/js/learn.js';
import * as carwash from '../../web/js/games/carwash.js';
import * as digsite from '../../web/js/games/digsite.js';
import * as bubbles from '../../web/js/games/bubbles.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// ---------------------------------------------------------------- main.js rules (no DOM)
// main.js can't be imported in Node (it builds the DOM at load), but its @pure block runs on
// its own, exactly as tests/platform.test.mjs runs it. dropRepeat(line, said) is what
// wrapGameSpeech() applies to a game's first line after the pack's name ("Dig site!").
function mainRules() {
  const src = read('web/js/main.js');
  const m = /\/\/ @pure-start\n([\s\S]*?)\/\/ @pure-end/.exec(src.replace(/\r\n/g, '\n'));
  if (!m) throw new Error('web/js/main.js: no // @pure-start ... // @pure-end block (dropRepeat)');
  return vm.runInNewContext(`${m[1]}\n;({ dropRepeat })`, {});
}
const { dropRepeat } = mainRules();

// parent.js isn't importable for its constant (not exported), so it is read from the source.
// parent.js:28  const VOICE_TEST = 'Hello! Can you say digger?';
function parentVoiceTest() {
  const m = /const VOICE_TEST = '((?:[^'\\]|\\.)*)';/.exec(read('web/js/parent.js'));
  if (!m) throw new Error('web/js/parent.js: VOICE_TEST not found');
  return m[1].replace(/\\'/g, "'");
}

// ---------------------------------------------------------------- helpers

// Every variant promptFor() can return for this item: it picks list[floor(rng() * n)], so a fine
// sweep of rng values reaches every entry of any prompt list up to 512 long.
function allPrompts(pack, item) {
  const out = new Set();
  for (let k = 0; k < 512; k++) out.add(promptFor(pack, item, () => k / 512));
  out.add(promptFor(pack, item, () => 0.999999));
  return [...out];
}

// The find game's first-ever line of a visit, as dropRepeat sees it: "Look!" (first visit
// showcase, find.js:636) or the round's question (find.js:664, any variant).
const findOpeners = (pack) => ['Look!', ...pack.items.flatMap((it) => allPrompts(pack, it))];

// Seeded PRNG for self-checks (deterministic)
function prng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

// ---------------------------------------------------------------- the catalogue

let cache = null;

function build() {
  const map = new Map(); // text -> { text, sources: Set, where: Set }
  const add = (text, source, where) => {
    if (typeof text !== 'string' || !text) return; // say('') and say(null) say nothing
    let e = map.get(text);
    if (!e) map.set(text, (e = { text, sources: new Set(), where: new Set() }));
    e.sources.add(source);
    if (where) e.where.add(where);
  };
  // the first line of a game after its Home tile said "<name>!" (main.js:320 + 589)
  const opener = (pack, line, source) => {
    const cut = dropRepeat(line, `${pack.name}!`);
    if (cut && cut !== line) add(cut, source, `main.js dropRepeat("${line}", "${pack.name}!")`);
  };

  // ---- main.js
  add("Hello! Let's play!", 'main', 'main.js:212 begin()');
  // main.js:320  const text = `${pack.name}!`  (every pack tile on Home, Family included)
  for (const p of PACKS) add(`${p.name}!`, 'main', 'main.js:320 tapPack()');
  add('Beep beep!', 'main', 'main.js:459 fallback digger tap');
  add("Let's play something else!", 'main', 'main.js:467 showFallback()');
  add('Well done! Five stars!', 'main', 'main.js:727 celebrate()');
  // the limit, a grown-up's "Rest time now" and the wind-down all end in this one line
  add('All done! Time for a rest. Bye bye!', 'main', 'main.js:843 showSleep()');

  // ---- parent.js
  add(parentVoiceTest(), 'parent', 'parent.js:28 VOICE_TEST, said at :218 (voice picker change) and :242 (Test button)');
  add('Digger!', 'parent', 'parent.js:238 speed slider change');

  // ---- find packs (find.js), everything through packs.js helpers
  for (const pack of PACKS) {
    if (pack.kind !== 'find' || pack.family) continue;
    const src = `find:${pack.id}`;
    add('Look!', src, 'find.js:636 showcase');
    add('Here it is!', src, 'find.js:572 idle hint at 15 s');
    // An intro card only shows a word that record() has just unlocked, so never one of the words
    // a pack opens with (learn.js START_WORDS, or pack.initial): "Look! A digger!" is never said.
    const opensWith = pack.initial ?? START_WORDS;
    pack.items.forEach((it, i) => {
      for (const p of allPrompts(pack, it)) add(p, src, 'find.js:664 question, :565 7 s hint, :495 background tap');
      add(thatFor(pack, it), src, 'find.js:701 shows the answer at 26 s');
      add(yesFor(pack, it), src, 'find.js:673 praise');
      add(it.sound, src, 'find.js:674/702/753 sound line');
      add(practiceFor(it), src, 'find.js:678 talking practice');
      add(modelFor(it), src, 'find.js:640 showcase, :685 modelled answer');
      if (i >= opensWith) add(introFor(pack, it), src, 'find.js:751 new-word intro card');
      // a wrong tap: "That's the <tapped>." then the shortest question for the target
      for (const target of pack.items) {
        if (target === it) continue;
        for (const l of wrongTap(pack, it, target, 1).lines) add(l, src, 'find.js:538 wrong tap (wrongTap)');
      }
    });
    for (const l of findOpeners(pack)) opener(pack, l, src);
  }

  // ---- Car Wash (carwash.js)
  const cw = packById('carwash');
  // carwash.js:83  word: `${c.word} car`  for the car card; the others use vehicleWord(kind)
  const cwWords = [...carwash.CAR_COLOURS.map((c) => `${c.word} car`), ...carwash.OTHER_KINDS.map((k) => carwash.vehicleWord(k))];
  for (const w of cwWords) {
    // carwash.js:1082  ctx.say(auto ? `Let's wash the ${spec.word}!` : `The ${spec.word}!`)
    add(`The ${w}!`, 'carwash', 'carwash.js:1082 card tapped');
    add(`Let's wash the ${w}!`, 'carwash', 'carwash.js:1082 picked after 10 s idle');
  }
  add('Which one shall we wash?', 'carwash', 'carwash.js:1055 choose');
  add("Oh no! It's all muddy! Let's scrub it!", 'carwash', 'carwash.js:1146 scrub');
  add('Wash the wheels!', 'carwash', 'carwash.js:1158 a wheel came clean, more to go');
  add('Clean wheels!', 'carwash', 'carwash.js:1158 last wheel clean');
  add('Scrub, scrub, scrub!', 'carwash', 'carwash.js:1163 half the mud off');
  add("Let's scrub it!", 'carwash', 'carwash.js:1225 scrub idle hint');
  add('Lots of bubbles! Now rinse!', 'carwash', 'carwash.js:1264 rinse');
  add('Now rinse!', 'carwash', 'carwash.js:1309 rinse idle hint');
  add('All clean! Tap the sparkles!', 'carwash', 'carwash.js:1390 shine');
  add('Tap the sparkles!', 'carwash', 'carwash.js:1417 shine idle hint');
  for (let n = 1; n <= carwash.SPARKLES; n++) add(carwash.countWord(n), 'carwash', 'carwash.js:1411 sparkle count');
  add('So shiny!', 'carwash', 'carwash.js:1433 finale');
  for (const def of Object.values(carwash.VEHICLES)) add(def.thanks, 'carwash', 'carwash.js:1436 thank-you');
  opener(cw, 'Which one shall we wash?', 'carwash');

  // ---- Dig Site (digsite.js)
  const ds = packById('digsite');
  const DS_OPEN = 'Dig site! Tap the digger to dig!'; // digsite.js:764
  add(DS_OPEN, 'digsite', 'digsite.js:764 opening line (said whole when the name was not just said, e.g. the harness)');
  opener(ds, DS_OPEN, 'digsite');
  // truck sizes come from settings.countTo through truckSize() (3, 5 or 10)
  const maxTruck = Math.max(...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 20, 99, 'x'].map(digsite.truckSize));
  for (let n = 1; n <= maxTruck; n++) add(digsite.countWord(n), 'digsite', 'digsite.js:610 scoop count');
  add('The truck is full! Bye bye, truck!', 'digsite', 'digsite.js:648 full truck');
  add('Beep, beep, beep!', 'digsite', 'digsite.js:685 new truck reversing');
  add('Tap the digger!', 'digsite', 'digsite.js:716 idle hint');

  // ---- Bubbles (bubbles.js)
  const bb = packById('bubbles');
  const BB_OPEN = 'Bubbles! Pop the bubbles!'; // bubbles.js:338
  add(BB_OPEN, 'bubbles', 'bubbles.js:338 opening line');
  opener(bb, BB_OPEN, 'bubbles');
  add('Pop the bubbles!', 'bubbles', 'bubbles.js:319 idle hint');
  add('A big golden bubble! Pop it!', 'bubbles', 'bubbles.js:188/319 golden bubble');
  add('Hooray!', 'bubbles', 'bubbles.js:253 golden bubble popped');
  for (const it of bubbles.bubbleItems()) add(bubbles.wordFor(it), 'bubbles', 'bubbles.js:279 the thing in a popped bubble');

  // ---- self-checks: the inline mirrors still match what the games' own helpers produce
  const rng = prng(20261127);
  let last = null;
  for (let i = 0; i < 4000; i++) {
    const three = carwash.chooseThree(rng, i % 3 ? last : null);
    last = three[0];
    for (const s of three) if (!cwWords.includes(s.word)) throw new Error(`carwash chooseThree() gave "${s.word}", not mirrored in tools/voice/lines.mjs`);
  }

  return map;
}

function catalogueMap() {
  if (!cache) cache = build();
  return cache;
}

/** Every recordable line, sorted (UTF-16 order) and de-duplicated, exactly as say() gets it. */
export function lines() {
  return [...catalogueMap().keys()].sort();
}

/** [{ text, sources: ['main' | 'parent' | 'find:<pack>' | 'carwash' | 'digsite' | 'bubbles'], where: [...] }] */
export function catalogue() {
  return lines().map((t) => {
    const e = catalogueMap().get(t);
    return { text: t, sources: [...e.sources].sort(), where: [...e.where] };
  });
}

// ---------------------------------------------------------------- family (not recordable)

const SENTINEL = 'qzxfamname';
const capFirst = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/**
 * Lines that include a family member's name, as templates: {name} is the name as typed,
 * {Name} the same with its first letter in capitals. Each: { template, from, re, render(name) }.
 * The fixed lines of the Family pack ("Family!", "Look!", "Here it is!") are in lines().
 */
export function familyTemplates() {
  const fam = PACKS.find((p) => p.family);
  if (!fam) return [];
  const [item] = familyItems([{ id: 'f1', name: SENTINEL }], () => 'blob:x');
  const other = familyItems([{ id: 'f2', name: SENTINEL }], () => 'blob:x')[0];
  const list = [];
  const put = (text, from) => {
    const template = text.replaceAll(capFirst(SENTINEL), '{Name}').replaceAll(SENTINEL, '{name}');
    if (!template.includes('{')) return; // no name in it: a fixed line, already in lines()
    const old = list.find((t) => t.template === template);
    if (old) {
      if (!old.from.includes(from)) old.from += `; ${from}`;
      return;
    }
    list.push({ template, from });
  };
  for (const p of allPrompts(fam, item)) put(p, 'packs.js Family prompts via promptFor (find.js question, 7 s hint, background tap)');
  for (const l of wrongTap(fam, other, item, 1).lines) put(l, 'find.js wrongTap() (wrong tap: thatFor + first prompt)');
  put(thatFor(fam, item), 'packs.js Family that via thatFor (find.js wrong tap, answer shown at 26 s)');
  put(yesFor(fam, item), 'packs.js Family yes via yesFor (find.js praise)');
  put(item.sound, 'packs.js familyItems() sound (find.js praise, answer shown, intro card)');
  put(practiceFor(item), 'packs.js practiceFor (find.js talking practice)');
  put(modelFor(item), 'packs.js modelFor (find.js first-visit showcase, modelled answer)');
  // Family's intro ("Look! It's {name}!") is never said: Family opens every photo at once
  // (initial 99; learn.js normalise() opens a newly added photo straight away), so record()
  // never unlocks one and find.js never shows its intro card, unless a family had more photos
  // than `initial` (assumed: never more than 30). Same rule as the other packs.
  if ((fam.initial ?? START_WORDS) < 30) put(introFor(fam, item), 'packs.js Family intro via introFor (find.js new-word card)');
  for (const l of findOpeners({ ...fam, items: [item] })) {
    const cut = dropRepeat(l, `${fam.name}!`);
    if (cut !== l) put(cut, 'main.js dropRepeat on the first Family line');
  }
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return list
    .sort((a, b) => (a.template < b.template ? -1 : a.template > b.template ? 1 : 0))
    .map((t) => {
      const re = new RegExp(`^${esc(t.template).replace(/\\\{name\\\}/g, '(.+)').replace(/\\\{Name\\\}/g, '(.+)')}$`);
      return { ...t, re, render: (name) => t.template.replaceAll('{Name}', capFirst(String(name))).replaceAll('{name}', String(name)) };
    });
}

// ---------------------------------------------------------------- risky for a speech engine

// high: sound words that aren't dictionary words, which a TTS engine may spell out, clip or
//       read flat, and a voice actor needs a direction for (length, pitch, "nee-naw" siren).
// medium: real onomatopoeia words that engines say but often without the playful sound.
// Also digits and lone letters (none today; "A" opening a sentence is the article).
const HIGH = /\b(brrr|brum|whirr|blub|glug|nee naw|ooh ooh|ah ah|baa|twit twoo|vroom|whee|shh|mmm|splish)\b/i;
const MEDIUM = /\b(woof|quack|moo|oink|meow|neigh|cluck|tweet|ribbit|hiss|buzz|squeak|roar|choo choo|honk|beep|tick tock|slurp|zoom)\b/i;
export function risky(list = lines()) {
  const odd = (l) => /[0-9]/.test(l) || /\b[A-Z]\b(?!')/.test(l.replace(/^A |[.!?] A /g, ''));
  return {
    high: list.filter((l) => HIGH.test(l) || odd(l)),
    medium: list.filter((l) => !HIGH.test(l) && !odd(l) && MEDIUM.test(l)),
  };
}

// ---------------------------------------------------------------- CLI

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const argv = process.argv.slice(2);
  const all = lines();
  const fam = familyTemplates();
  if (argv.includes('--list')) {
    for (const l of all) console.log(l);
  } else if (argv.includes('--json')) {
    console.log(JSON.stringify({ lines: all, catalogue: catalogue(), familyTemplates: fam.map(({ template, from }) => ({ template, from })) }, null, 1));
  } else {
    const cat = catalogue();
    const group = (s) => (s.startsWith('find:') ? 'find packs' : s);
    const by = new Map();
    for (const e of cat) for (const g of new Set(e.sources.map(group))) by.set(g, (by.get(g) || 0) + 1);
    const only = new Map();
    for (const e of cat) {
      const gs = new Set(e.sources.map(group));
      if (gs.size === 1) only.set([...gs][0], (only.get([...gs][0]) || 0) + 1);
    }
    const shared = cat.filter((e) => new Set(e.sources.map(group)).size > 1);
    const chars = all.reduce((n, l) => n + l.length, 0);
    const cps = all.reduce((n, l) => n + [...l].length, 0);
    const nonAscii = all.filter((l) => /[^\x20-\x7e]/.test(l));
    console.log(`lines(): ${all.length} recordable lines, ${chars} characters${cps !== chars ? ` (${cps} code points)` : ''}, ${nonAscii.length} with non-ASCII`);
    console.log('by source (a line said in two places counts in both; "only" = said nowhere else):');
    for (const g of ['find packs', 'carwash', 'digsite', 'bubbles', 'main', 'parent']) console.log(`  ${g.padEnd(11)} ${String(by.get(g) || 0).padStart(4)}   only ${only.get(g) || 0}`);
    const perPack = PACKS.filter((p) => p.kind === 'find' && !p.family).map((p) => `${p.id} ${cat.filter((e) => e.sources.includes(`find:${p.id}`)).length}`);
    console.log(`  find, per pack: ${perPack.join(', ')}`);
    console.log(`  shared between sources: ${shared.map((e) => JSON.stringify(e.text)).join(', ')}`);
    console.log(`family templates (not recordable, kept out of lines()): ${fam.length}`);
    for (const t of fam) console.log(`  ${JSON.stringify(t.template).padEnd(24)} ${t.from}`);
    const r = risky(all);
    console.log(`risky, high (made-up sound words, digits, lone letters): ${r.high.length}`);
    console.log(`  ${r.high.map((l) => JSON.stringify(l)).join(', ')}`);
    console.log(`risky, medium (real onomatopoeia words): ${r.medium.length}`);
    console.log(`  ${r.medium.map((l) => JSON.stringify(l)).join(', ')}`);
  }
}
