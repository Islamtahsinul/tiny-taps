// Content checks for web/js/packs.js: every pack and item is well formed, every picture can be
// drawn, every effect exists, and every line the voice says renders cleanly.
// Run: node --test "tests/*.test.mjs"

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PACKS, packById, familyItems, article, fill, promptFor, thatFor, yesFor, introFor, practiceFor, modelFor,
} from '../web/js/packs.js';
import { ART, SHAPE_NAMES } from '../web/js/art.js';
import { SFX_NAMES } from '../web/js/sfx.js';
import { START_WORDS } from '../web/js/learn.js';

// Emoji the packs may use, with the Emoji version that introduced each (emoji-test.txt "E" numbers).
// Everything must be Emoji 15.0 or older so phones on Emoji 15 (e.g. Samsung One UI 6) draw it. Adding an
// emoji to packs.js means adding it here too, after checking it on an Android phone.
const EMOJI_VERSION = {
  '🔨': 0.6, '🔧': 0.6, '🪣': 13.0, '🧽': 11.0, '🪚': 13.0, '🪜': 13.0, '🧹': 11.0, '🪛': 13.0,
  '🖌️': 0.7, '🔦': 0.6, '🧰': 11.0,
  '🚗': 0.6, '🚂': 1.0, '🚌': 0.6, '✈️': 0.6, '⛵': 0.6, '🚲': 0.6, '🚚': 0.6, '🚁': 1.0, '🚓': 0.6,
  '🚑': 0.6, '🛴': 3.0, '🏍️': 0.7, '🚀': 0.6,
  '🐕': 0.7, '🦆': 3.0, '🐄': 1.0, '🐈': 0.7, '🐖': 1.0, '🐑': 0.6, '🐎': 0.6, '🐔': 0.6, '🐦': 0.6,
  '🐟': 0.6, '🐝': 0.6, '🐭': 0.6, '🐒': 0.6, '🐸': 0.6, '🦁': 1.0, '🦉': 3.0, '🐻': 0.6, '🐰': 0.6,
  '🐘': 0.6, '🐍': 0.6,
  '🍌': 0.6, '🍎': 0.6, '🥛': 3.0, '🍪': 0.6, '🧀': 1.0, '🍞': 0.6, '🍇': 0.6, '🍊': 0.6, '🥚': 3.0,
  '🧃': 12.0, '🍓': 0.6, '🥕': 3.0, '🎂': 0.6, '🍦': 0.6, '🍕': 0.6, '🍟': 0.6, '🥦': 5.0, '🍐': 1.0,
  '⚽': 0.6, '🧸': 11.0, '👟': 0.6, '📖': 0.6, '🫧': 14.0, '🛁': 1.0, '🥤': 5.0, '👒': 0.6, '🥄': 3.0,
  '🛏️': 0.7, '🧦': 5.0, '📱': 0.6, '🎈': 0.6, '🪥': 13.0, '🧥': 5.0, '🪑': 12.0, '🔑': 0.6, '☔': 0.6,
  '⏰': 0.6,
  '👪': 0.6,
};

const RGI = /^\p{RGI_Emoji}$/v; // fully qualified, so text-default symbols carry their VS16
const graphemes = (s) => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(s)].length;
const words = (s) => s.trim().split(/\s+/).length;
const PICTURE_FIELDS = ['e', 'svg', 'color', 'shape', 'photo'];
const ITEM_FIELDS = new Set(['id', 'word', ...PICTURE_FIELDS, 'sound', 'sfx', 'plural']);
const PACK_FIELDS = new Set(['id', 'kind', 'name', 'icon', 'iconEmoji', 'bg', 'items', 'prompts', 'that', 'yes', 'intro', 'family', 'initial']);
const FIND = PACKS.filter((p) => p.kind === 'find' && !p.family);
const FAMILY = packById('family');

// Every template index of a prompt list, via an rng that lands in each slot in turn.
const slots = (n) => Array.from({ length: n }, (_, i) => () => (i + 0.5) / n);

function assertEmoji(e, where) {
  assert.equal(typeof e, 'string', `${where}: emoji must be a string`);
  assert.ok(RGI.test(e), `${where}: ${JSON.stringify(e)} is not a fully-qualified RGI emoji`);
  assert.equal(graphemes(e), 1, `${where}: ${JSON.stringify(e)} must be one picture`);
  assert.ok(e in EMOJI_VERSION, `${where}: ${e} is not in the checked list (add it after checking on Android)`);
  assert.ok(EMOJI_VERSION[e] <= 15, `${where}: ${e} is newer than Emoji 15`);
}

// A spoken line: clean text, short, a sentence.
function assertLine(line, where, maxWords = 8) {
  assert.equal(typeof line, 'string', `${where}: not a string`);
  assert.ok(!/[{}]/.test(line), `${where}: leftover braces in "${line}"`);
  assert.ok(!/\s{2,}|^\s|\s$/.test(line), `${where}: stray spaces in "${line}"`);
  assert.ok(/[.!?]$/.test(line), `${where}: "${line}" should end with . ! or ?`);
  assert.ok(/^[A-Z]/.test(line), `${where}: "${line}" should start with a capital`);
  assert.ok(words(line) <= maxWords, `${where}: "${line}" is longer than ${maxWords} words`);
}

test('packs follow the home-screen order in BRIEF D-04, with unique ids', () => {
  assert.deepEqual(
    PACKS.map((p) => p.id),
    ['carwash', 'digsite', 'diggers', 'tools', 'go', 'bubbles', 'animals', 'colours', 'shapes', 'food', 'things', 'family'],
  );
  assert.deepEqual(
    PACKS.map((p) => p.name),
    ['Car wash', 'Dig site', 'Diggers', 'Tools', 'Things that go', 'Bubbles', 'Animals', 'Colours', 'Shapes', 'Food', 'My things', 'Family'],
  );
});

test('every pack has the frozen fields and a drawable icon', () => {
  for (const p of PACKS) {
    for (const k of Object.keys(p)) assert.ok(PACK_FIELDS.has(k), `${p.id}: unknown field ${k}`);
    assert.ok(['game', 'find'].includes(p.kind), `${p.id}: kind`);
    assert.ok(typeof p.name === 'string' && p.name.length > 0, `${p.id}: name`);
    assert.match(p.bg, /^#[0-9a-f]{6}$/, `${p.id}: bg`);
    assert.ok(!!p.icon !== !!p.iconEmoji, `${p.id}: exactly one of icon / iconEmoji`);
    if (p.icon) assert.ok(p.icon in ART, `${p.id}: icon ${p.icon} is not in ART`);
    if (p.iconEmoji) assertEmoji(p.iconEmoji, `${p.id} icon`);
    if (p.kind === 'game') assert.equal(p.items, undefined, `${p.id}: play games have no items`);
    for (const k of ['that', 'yes', 'intro']) if (p[k] !== undefined) assert.equal(typeof p[k], 'string', `${p.id}: ${k}`);
    if (p.prompts !== undefined) assert.ok(Array.isArray(p.prompts) && p.prompts.length > 0, `${p.id}: prompts`);
  }
  assert.equal(FAMILY.kind, 'find');
  assert.equal(FAMILY.family, true);
  assert.equal(FAMILY.items, undefined, 'family items come from photos at run time');
  assert.ok(FAMILY.initial >= 99, 'all family photos are open from the start');
});

test('packById finds every pack and nothing else', () => {
  for (const p of PACKS) assert.equal(packById(p.id), p);
  assert.equal(packById('nope'), undefined);
  assert.equal(packById(undefined), undefined);
});

test('find packs have enough words to grow into', () => {
  for (const p of FIND) {
    assert.ok(Array.isArray(p.items), `${p.id}: items`);
    assert.ok(p.items.length > START_WORDS, `${p.id}: needs more than ${START_WORDS} words so new ones can open`);
  }
});

test('every item: unique id, a word, exactly one picture, valid art / shape / colour / emoji / sfx', () => {
  for (const p of FIND) {
    const ids = new Set();
    const wordsSeen = new Set();
    for (const it of p.items) {
      const where = `${p.id}/${it.id}`;
      for (const k of Object.keys(it)) assert.ok(ITEM_FIELDS.has(k), `${where}: unknown field ${k}`);
      assert.match(it.id, /^[a-z0-9]+$/, `${where}: id must be lowercase a-z0-9`);
      assert.ok(!ids.has(it.id), `${where}: duplicate id`);
      ids.add(it.id);

      assert.equal(typeof it.word, 'string', `${where}: word`);
      assert.ok(it.word.length > 0 && it.word === it.word.trim(), `${where}: word must be trimmed and non-empty`);
      assert.equal(it.word, it.word.toLowerCase(), `${where}: words are lowercase`);
      assert.match(it.word, /^[a-z]+( [a-z]+)?$/, `${where}: one or two plain words`);
      assert.ok(!wordsSeen.has(it.word), `${where}: duplicate word`);
      wordsSeen.add(it.word);

      const pics = PICTURE_FIELDS.filter((k) => it[k] !== undefined);
      assert.equal(pics.length, 1, `${where}: exactly one picture field, got ${pics.join(', ') || 'none'}`);
      assert.equal(it.photo, undefined, `${where}: photos only come from Family`);
      if (it.svg !== undefined) {
        assert.ok(it.svg in ART, `${where}: svg ${it.svg} is not in ART`);
        assert.ok(!['shape', 'car'].includes(it.svg), `${where}: use shape / color for shapes and cars`);
      }
      if (it.shape !== undefined) assert.ok(SHAPE_NAMES.includes(it.shape), `${where}: shape ${it.shape} is not in SHAPE_NAMES`);
      if (it.color !== undefined) assert.match(it.color, /^#[0-9a-f]{6}$/, `${where}: color`);
      if (it.e !== undefined) assertEmoji(it.e, where);

      assertLine(it.sound, `${where} sound`);
      if (it.sfx !== undefined) assert.ok(SFX_NAMES.includes(it.sfx), `${where}: sfx ${it.sfx} is not in SFX_NAMES`);
      assert.notEqual(it.sfx, 'boop', `${where}: boop is the "not that one" sound`);
      if (it.plural !== undefined) assert.equal(it.plural, true, `${where}: plural is true or absent`);
    }
  }
});

test('Colours and Shapes packs are all cars / all shapes, each one different', () => {
  const colours = packById('colours').items;
  assert.ok(colours.every((it) => it.color), 'every colour item has a color');
  assert.equal(new Set(colours.map((it) => it.color)).size, colours.length, 'colours are distinct');
  const shapes = packById('shapes').items;
  assert.ok(shapes.every((it) => it.shape), 'every shape item has a shape');
  assert.equal(new Set(shapes.map((it) => it.shape)).size, shapes.length, 'shapes are distinct');
  assert.ok(packById('diggers').items.every((it) => it.svg), 'diggers are all our own art');
});

test('plural flags match the words', () => {
  const plural = FIND.flatMap((p) => p.items.filter((it) => it.plural).map((it) => it.word)).sort();
  assert.deepEqual(plural, ['bubbles', 'chips', 'grapes', 'socks']);
  for (const p of FIND) {
    for (const it of p.items) {
      if (!it.plural) assert.ok(!/(?<!s)s$/.test(it.word) || it.word === 'bus', `${p.id}/${it.id}: "${it.word}" looks plural`);
    }
  }
});

test('every prompt, answer and intro renders cleanly for every item', () => {
  for (const p of FIND) {
    for (const it of p.items) {
      const where = `${p.id}/${it.id}`;
      const n = (p.prompts || ['', '', '']).length;
      for (const r of slots(n)) {
        const line = promptFor(p, it, r);
        assertLine(line, `${where} prompt`);
        assert.ok(line.toLowerCase().includes(it.word), `${where}: prompt "${line}" names the word`);
      }
      for (const [name, fn] of [['that', thatFor], ['yes', yesFor], ['intro', introFor]]) {
        const line = fn(p, it);
        assertLine(line, `${where} ${name}`);
        assert.ok(line.toLowerCase().includes(it.word), `${where}: ${name} "${line}" names the word`);
      }
      assert.equal(practiceFor(it), `Can you say ${it.word}?`);
      assertLine(practiceFor(it), `${where} practice`);
      assert.equal(modelFor(it), `${it.word.charAt(0).toUpperCase()}${it.word.slice(1)}!`);
    }
  }
});

test('the prompts use every template and survive an rng that returns exactly 1', () => {
  const p = packById('diggers');
  const it = p.items[0];
  assert.deepEqual(slots(3).map((r) => promptFor(p, it, r)), ["Where's the digger?", 'Can you find the digger?', 'Tap the digger!']);
  assert.equal(promptFor(p, it, () => 1), 'Tap the digger!');
  assert.equal(promptFor(p, it, () => 0), "Where's the digger?");
});

test('grammar: plurals, mass nouns and colour cars', () => {
  const food = packById('food');
  const grapes = food.items.find((it) => it.id === 'grapes');
  assert.equal(promptFor(food, grapes, () => 0), 'Where are the grapes?');
  assert.equal(thatFor(food, grapes), 'Those are the grapes.');
  assert.equal(introFor(food, grapes), 'Look! Grapes!');
  assert.equal(yesFor(food, grapes), 'Yes! Grapes!');
  const milk = food.items.find((it) => it.id === 'milk');
  assert.equal(introFor(food, milk), 'Look! Milk!');
  assert.equal(promptFor(food, milk, () => 0), "Where's the milk?");
  const apple = food.items.find((it) => it.id === 'apple');
  assert.equal(introFor(food, apple), 'Look! An apple!');
  const ice = food.items.find((it) => it.id === 'icecream');
  assert.equal(introFor(food, ice), 'Look! An ice cream!');

  const colours = packById('colours');
  const red = colours.items[0];
  assert.equal(promptFor(colours, red, () => 0), "Where's the red car?");
  assert.equal(thatFor(colours, red), "That's the red car.");
  assert.equal(introFor(colours, red), 'Look! Red!');
  assert.equal(yesFor(colours, red), 'Yes! Red!');
  // a pack's own lines win even for a plural item (colour lines are always about one car)
  assert.equal(promptFor(colours, { word: 'socks', plural: true }, () => 0), "Where's the socks car?");

  const diggers = packById('diggers');
  assert.equal(introFor(diggers, diggers.items.find((it) => it.id === 'mixer')), 'Look! A cement mixer!');
  assert.equal(yesFor(diggers, diggers.items[0]), 'Yes! Digger!');
});

test('article() picks a / an by sound', () => {
  for (const w of ['apple', 'egg', 'elephant', 'owl', 'umbrella', 'ice cream', 'orange', 'aeroplane', 'oval', 'ambulance', 'hour', 'Apple'])
    assert.equal(article(w), 'an', w);
  for (const w of ['digger', 'unicorn', 'uniform', 'one', 'euro', 'ewe', 'useful thing', 'hat', 'car', 'yellow car', 'Digger', ''])
    assert.equal(article(w), 'a', w);
  assert.equal(article(undefined), 'a');
});

test('fill() replaces every placeholder and keeps words literal', () => {
  assert.equal(fill('{A} {word}, {a} {word}. {Word}!', { word: 'owl' }), 'An owl, an owl. Owl!');
  assert.equal(fill('No placeholders.', { word: 'x' }), 'No placeholders.');
  // "$&" and "$'" are String.replace patterns; a family name must still come out as typed
  assert.equal(fill("Where's {word}?", { word: "Jo$&" }), "Where's Jo$&?");
  assert.equal(fill('{Word}!', { word: "$'ab" }), "$'ab!");
});

test('Family: photos become items and every line reads naturally', () => {
  const records = [
    { id: 'f1', name: 'Mummy', blob: null, added: 1 },
    { id: 'f2', name: 'Grandad', blob: null, added: 2 },
    { id: 'f3', name: 'Nana & "Pops" <3', blob: null, added: 3 },
  ];
  const items = familyItems(records, (r) => `blob:http://127.0.0.1/${r.id}`);
  assert.equal(items.length, 3);
  items.forEach((it, i) => {
    assert.equal(it.id, records[i].id);
    assert.equal(it.word, records[i].name);
    assert.equal(it.photo, `blob:http://127.0.0.1/${records[i].id}`);
    assert.deepEqual(PICTURE_FIELDS.filter((k) => it[k] !== undefined), ['photo']);
    for (const k of Object.keys(it)) assert.ok(ITEM_FIELDS.has(k), `family item field ${k}`);
  });
  const mum = items[0];
  assert.deepEqual(slots(FAMILY.prompts.length).map((r) => promptFor(FAMILY, mum, r)), ["Where's Mummy?", 'Can you find Mummy?']);
  assert.equal(thatFor(FAMILY, mum), "That's Mummy!");
  assert.equal(yesFor(FAMILY, mum), "Yes! It's Mummy!");
  assert.equal(introFor(FAMILY, mum), "Look! It's Mummy!");
  assert.equal(mum.sound, 'Hello, Mummy!');
  assert.equal(practiceFor(mum), 'Can you say Mummy?');
  assert.equal(modelFor(mum), 'Mummy!');
  for (const it of items) {
    for (const line of [promptFor(FAMILY, it, () => 0), thatFor(FAMILY, it), yesFor(FAMILY, it), introFor(FAMILY, it), it.sound])
      assert.ok(!/[{}]/.test(line) && line.includes(it.word), `family line "${line}"`);
  }
  assert.deepEqual(familyItems([], () => ''), []);
});

test('no two items in a pack share a picture', () => {
  // Two tiles that look the same would make a round impossible to answer.
  for (const p of FIND) {
    const pics = p.items.map((it) => it.e || it.svg || it.color || it.shape);
    assert.equal(new Set(pics).size, pics.length, `${p.id}: pictures must all differ`);
  }
});
