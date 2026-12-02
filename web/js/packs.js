// What the games say and show. British English throughout (lorry, spanner, nappy...).
// Item fields:
//   id      unique within the pack (lowercase a-z0-9)
//   word    what the voice names it (lowercase unless a name)
//   e | svg | color | shape   the picture: an emoji, an ART name from art.js, a car in that
//           colour (colours pack), or a shape (shapes pack)
//   sound   a short fun line said after the word ("Dig, dig, dig!")
//   sfx     optional effect name from sfx.js played with it
//   plural  true for words like "grapes" (prompts use "Where are the ...?")
// The first START_WORDS items of each pack open first, so order them easiest first.
//
// Content notes (LEARN, early-years review):
// - Each pack starts with three common first words that look very different from each other,
//   then brings in harder or look-alike words (bulldozer after digger, oval after circle).
// - Sound lines are short and playful, with lots of onomatopoeia ("Choo choo!", "Nee naw!"),
//   because toddlers often say the sound before the word. Many repeat the word once more.
// - Emoji are all Emoji 15.0 or older and chosen to show the named thing plainly on Android
//   (☔ not ☂️, ⏰ not 🕰️, 🎂 for "cake", 👒 for "hat").

const DIGGERS = [
  { id: 'digger', word: 'digger', svg: 'digger', sound: 'Dig, dig, dig!', sfx: 'crunch' },
  { id: 'tractor', word: 'tractor', svg: 'tractor', sound: 'Brum, brum! Big wheels!', sfx: 'engine' },
  { id: 'dumptruck', word: 'dumper truck', svg: 'dumptruck', sound: 'Tip it out! Crash!', sfx: 'thud' },
  { id: 'crane', word: 'crane', svg: 'crane', sound: 'Up, up, up it goes!', sfx: 'clank' },
  { id: 'mixer', word: 'cement mixer', svg: 'mixer', sound: 'Round and round and round!', sfx: 'engine' },
  { id: 'bulldozer', word: 'bulldozer', svg: 'bulldozer', sound: 'Push, push, push!', sfx: 'engine' },
  { id: 'roller', word: 'steamroller', svg: 'roller', sound: 'Squash it flat!', sfx: 'thud' },
];

const TOOLS = [
  { id: 'hammer', word: 'hammer', e: '🔨', sound: 'Bang, bang, bang!', sfx: 'bang' },
  { id: 'drill', word: 'drill', svg: 'drill', sound: 'Brrr, brrr, brrr!', sfx: 'drill' },
  { id: 'bucket', word: 'bucket', e: '🪣', sound: 'Fill it up with water!', sfx: 'splash' },
  { id: 'spade', word: 'spade', svg: 'spade', sound: 'Dig a big hole!', sfx: 'crunch' },
  { id: 'spanner', word: 'spanner', e: '🔧', sound: 'Twist and turn!', sfx: 'clank' },
  { id: 'sponge', word: 'sponge', e: '🧽', sound: 'Scrub, scrub! Wash the car!', sfx: 'scrub' },
  { id: 'saw', word: 'saw', e: '🪚', sound: 'Saw, saw, saw!', sfx: 'saw' },
  { id: 'ladder', word: 'ladder', e: '🪜', sound: 'Climb up, up, up!' },
  { id: 'broom', word: 'broom', e: '🧹', sound: 'Sweep, sweep, sweep!', sfx: 'scrub' },
  { id: 'wheelbarrow', word: 'wheelbarrow', svg: 'wheelbarrow', sound: 'Push it along!' },
  { id: 'screwdriver', word: 'screwdriver', e: '🪛', sound: 'Turn, turn, turn!', sfx: 'clank' },
  { id: 'paintbrush', word: 'paintbrush', e: '🖌️', sound: 'Paint, paint, paint!', sfx: 'scrub' },
  { id: 'torch', word: 'torch', e: '🔦', sound: 'Click! Light on!', sfx: 'tap' },
  { id: 'toolbox', word: 'toolbox', e: '🧰', sound: 'The tools go in the toolbox!', sfx: 'clank' },
];

const GO = [
  { id: 'car', word: 'car', e: '🚗', sound: 'Beep beep!', sfx: 'honk' },
  { id: 'train', word: 'train', e: '🚂', sound: 'Choo choo!', sfx: 'choo' },
  { id: 'bus', word: 'bus', e: '🚌', sound: 'The wheels go round and round!', sfx: 'engine' },
  { id: 'plane', word: 'aeroplane', e: '✈️', sound: 'Zoom! Up in the sky!', sfx: 'whoosh' },
  { id: 'fireengine', word: 'fire engine', svg: 'fireengine', sound: 'Nee naw, nee naw!', sfx: 'siren' },
  { id: 'boat', word: 'boat', e: '⛵', sound: 'Splish, splash!', sfx: 'splash' },
  { id: 'bike', word: 'bike', e: '🚲', sound: 'Ring ring!', sfx: 'ring' },
  { id: 'lorry', word: 'lorry', e: '🚚', sound: 'Honk honk! Big lorry!', sfx: 'honk' },
  { id: 'helicopter', word: 'helicopter', e: '🚁', sound: 'Whirr, whirr, whirr!', sfx: 'whoosh' },
  { id: 'police', word: 'police car', e: '🚓', sound: 'Flashing blue lights!', sfx: 'siren' },
  { id: 'ambulance', word: 'ambulance', e: '🚑', sound: 'Nee naw! Coming to help!', sfx: 'siren' },
  { id: 'scooter', word: 'scooter', e: '🛴', sound: 'Whee! Push and glide!', sfx: 'whoosh' },
  { id: 'motorbike', word: 'motorbike', e: '🏍️', sound: 'Vroom, vroom!', sfx: 'engine' },
  { id: 'rocket', word: 'rocket', e: '🚀', sound: 'Three, two, one, blast off!', sfx: 'whoosh' },
];

const ANIMALS = [
  { id: 'dog', word: 'dog', e: '🐕', sound: 'The dog says woof woof!' },
  { id: 'duck', word: 'duck', e: '🦆', sound: 'The duck says quack quack!' },
  { id: 'cow', word: 'cow', e: '🐄', sound: 'The cow says moo!' },
  { id: 'cat', word: 'cat', e: '🐈', sound: 'The cat says meow!' },
  { id: 'pig', word: 'pig', e: '🐖', sound: 'The pig says oink oink!' },
  { id: 'sheep', word: 'sheep', e: '🐑', sound: 'The sheep says baa!' },
  { id: 'horse', word: 'horse', e: '🐎', sound: 'The horse says neigh!' },
  { id: 'chicken', word: 'chicken', e: '🐔', sound: 'The chicken says cluck cluck!' },
  { id: 'bird', word: 'bird', e: '🐦', sound: 'The bird says tweet tweet!' },
  { id: 'fish', word: 'fish', e: '🐟', sound: 'Blub, blub! Swim, swim!', sfx: 'pop' },
  { id: 'bee', word: 'bee', e: '🐝', sound: 'The bee says buzz!' },
  { id: 'mouse', word: 'mouse', e: '🐭', sound: 'The mouse says squeak!', sfx: 'squeak' },
  { id: 'monkey', word: 'monkey', e: '🐒', sound: 'Ooh ooh, ah ah!' },
  { id: 'frog', word: 'frog', e: '🐸', sound: 'The frog says ribbit!' },
  { id: 'lion', word: 'lion', e: '🦁', sound: 'The lion says roar!' },
  { id: 'owl', word: 'owl', e: '🦉', sound: 'The owl says twit twoo!' },
  { id: 'bear', word: 'bear', e: '🐻', sound: 'A big bear hug!' },
  { id: 'rabbit', word: 'rabbit', e: '🐰', sound: 'The rabbit goes hop, hop!' },
  { id: 'elephant', word: 'elephant', e: '🐘', sound: 'The elephant has a long trunk!' },
  { id: 'snake', word: 'snake', e: '🐍', sound: 'The snake says hiss!' },
];

const COLOURS = [
  { id: 'red', word: 'red', color: '#e53935', sound: 'Red, like a fire engine!' },
  { id: 'blue', word: 'blue', color: '#1e88e5', sound: 'Blue, like the sky!' },
  { id: 'yellow', word: 'yellow', color: '#fdd835', sound: 'Yellow, like a digger!' },
  { id: 'green', word: 'green', color: '#43a047', sound: 'Green, like the grass!' },
  { id: 'orange', word: 'orange', color: '#fb8c00', sound: 'Orange, like an orange!' },
  { id: 'pink', word: 'pink', color: '#f06292', sound: 'Pink, like a pig!' },
  { id: 'purple', word: 'purple', color: '#8e24aa', sound: 'Purple, like grapes!' },
  { id: 'white', word: 'white', color: '#fafafa', sound: 'White, like milk!' },
  { id: 'black', word: 'black', color: '#263238', sound: 'Black, like the night!' },
  { id: 'brown', word: 'brown', color: '#795548', sound: 'Brown, like mud! Wash it off!' },
];

const SHAPES = [
  { id: 'circle', word: 'circle', shape: 'circle', sound: 'Round and round!' },
  { id: 'square', word: 'square', shape: 'square', sound: 'Four corners! One, two, three, four!' },
  { id: 'star', word: 'star', shape: 'star', sound: 'Twinkle, twinkle!' },
  { id: 'triangle', word: 'triangle', shape: 'triangle', sound: 'Three corners! One, two, three!' },
  { id: 'heart', word: 'heart', shape: 'heart', sound: 'A big heart for you!' },
  { id: 'rectangle', word: 'rectangle', shape: 'rectangle', sound: 'Long, like a door!' },
  { id: 'oval', word: 'oval', shape: 'oval', sound: 'Like an egg!' },
  { id: 'diamond', word: 'diamond', shape: 'diamond', sound: 'Like a kite in the sky!' },
];

const FOOD = [
  { id: 'banana', word: 'banana', e: '🍌', sound: 'Peel it! Yum, yum!' },
  { id: 'apple', word: 'apple', e: '🍎', sound: 'Crunch, crunch!', sfx: 'crunch' },
  { id: 'milk', word: 'milk', e: '🥛', sound: 'Glug, glug, glug!' },
  { id: 'biscuit', word: 'biscuit', e: '🍪', sound: 'Crunchy biscuit! Yum!', sfx: 'crunch' },
  { id: 'cheese', word: 'cheese', e: '🧀', sound: 'Say cheese!' },
  { id: 'bread', word: 'bread', e: '🍞', sound: 'Yum! Bread and butter!' },
  { id: 'grapes', word: 'grapes', e: '🍇', sound: 'Little round grapes!', plural: true },
  { id: 'orange', word: 'orange', e: '🍊', sound: 'So juicy!' },
  { id: 'egg', word: 'egg', e: '🥚', sound: 'Crack! A dippy egg!' },
  { id: 'juice', word: 'juice', e: '🧃', sound: 'Slurp, slurp!' },
  { id: 'strawberry', word: 'strawberry', e: '🍓', sound: 'Sweet and red!' },
  { id: 'carrot', word: 'carrot', e: '🥕', sound: 'Bunnies love carrots!', sfx: 'crunch' },
  { id: 'cake', word: 'cake', e: '🎂', sound: 'Happy birthday!' },
  { id: 'icecream', word: 'ice cream', e: '🍦', sound: 'Cold and yummy!' },
  { id: 'pizza', word: 'pizza', e: '🍕', sound: 'Yummy pizza!' },
  { id: 'chips', word: 'chips', e: '🍟', sound: 'Hot chips! Yum!', plural: true },
  { id: 'broccoli', word: 'broccoli', e: '🥦', sound: 'Like little trees!' },
  { id: 'pear', word: 'pear', e: '🍐', sound: 'Juicy pear!' },
];

const THINGS = [
  { id: 'ball', word: 'ball', e: '⚽', sound: 'Kick the ball!' },
  { id: 'teddy', word: 'teddy', e: '🧸', sound: 'A big cuddle!' },
  { id: 'shoe', word: 'shoe', e: '👟', sound: 'Shoes on! Off we go!' },
  { id: 'book', word: 'book', e: '📖', sound: "Let's read a story!" },
  { id: 'bubbles', word: 'bubbles', e: '🫧', sound: 'Pop, pop, pop!', sfx: 'pop', plural: true },
  { id: 'bath', word: 'bath', e: '🛁', sound: 'Splash, splash!', sfx: 'splash' },
  { id: 'cup', word: 'cup', e: '🥤', sound: 'Have a drink!' },
  { id: 'hat', word: 'hat', e: '👒', sound: 'Hat on your head!' },
  { id: 'spoon', word: 'spoon', e: '🥄', sound: 'Yum, yum, yum!' },
  { id: 'bed', word: 'bed', e: '🛏️', sound: 'Night night!', sfx: 'snore' },
  { id: 'socks', word: 'socks', e: '🧦', sound: 'Socks on your feet!', plural: true },
  { id: 'phone', word: 'phone', e: '📱', sound: 'Hello? Ring ring!', sfx: 'ring' },
  { id: 'balloon', word: 'balloon', e: '🎈', sound: 'Up, up and away!' },
  { id: 'toothbrush', word: 'toothbrush', e: '🪥', sound: 'Brush, brush, brush!', sfx: 'scrub' },
  { id: 'coat', word: 'coat', e: '🧥', sound: "Coat on, it's cold!" },
  { id: 'chair', word: 'chair', e: '🪑', sound: 'Sit down!' },
  { id: 'key', word: 'key', e: '🔑', sound: 'Open the door!' },
  { id: 'umbrella', word: 'umbrella', e: '☔', sound: 'Drip, drop, rain!' },
  { id: 'clock', word: 'clock', e: '⏰', sound: 'Tick tock!' },
];

// kind 'game' = its own game module; kind 'find' = the "Where's the ...?" game.
// icon: an ART name; iconEmoji: an emoji instead. bg: tile colour on the home screen.
export const PACKS = [
  { id: 'carwash', kind: 'game', name: 'Car wash', icon: 'carwash', bg: '#c9ecff' },
  { id: 'digsite', kind: 'game', name: 'Dig site', icon: 'digsite', bg: '#ffe7a3' },
  { id: 'diggers', kind: 'find', name: 'Diggers', icon: 'dumptruck', bg: '#ffd166', items: DIGGERS },
  { id: 'tools', kind: 'find', name: 'Tools', iconEmoji: '🔨', bg: '#ffc9b9', items: TOOLS },
  { id: 'go', kind: 'find', name: 'Things that go', icon: 'fireengine', bg: '#d6f5d6', items: GO },
  { id: 'bubbles', kind: 'game', name: 'Bubbles', icon: 'bubbles', bg: '#e3f4ff' },
  { id: 'animals', kind: 'find', name: 'Animals', iconEmoji: '🐄', bg: '#e8f8c8', items: ANIMALS },
  {
    id: 'colours', kind: 'find', name: 'Colours', icon: 'palette', bg: '#ffe0ef', items: COLOURS,
    prompts: ["Where's the {word} car?", 'Can you find the {word} car?', 'Tap the {word} car!'],
    that: "That's the {word} car.",
    intro: 'Look! {Word}!',
  },
  { id: 'shapes', kind: 'find', name: 'Shapes', icon: 'shapes', bg: '#ece4ff', items: SHAPES },
  { id: 'food', kind: 'find', name: 'Food', iconEmoji: '🍎', bg: '#fff1c9', items: FOOD },
  { id: 'things', kind: 'find', name: 'My things', iconEmoji: '🧸', bg: '#ffe9d6', items: THINGS },
  {
    id: 'family', kind: 'find', name: 'Family', iconEmoji: '👪', bg: '#fde2e4', family: true, initial: 99,
    prompts: ["Where's {word}?", 'Can you find {word}?'],
    that: "That's {word}!",
    yes: "Yes! It's {word}!",
    intro: "Look! It's {word}!",
  },
];

export const packById = (id) => PACKS.find((p) => p.id === id);

// Family photos become pack items at run time: { id, word: name, photo: objectURL, sound }.
export function familyItems(records, urlFor) {
  return records.map((r) => ({ id: r.id, word: r.name, photo: urlFor(r), sound: `Hello, ${r.name}!` }));
}

// ---------------------------------------------------------------- what to say

const DEFAULT_PROMPTS = ["Where's the {word}?", 'Can you find the {word}?', 'Tap the {word}!'];
const PLURAL_PROMPTS = ['Where are the {word}?', 'Can you find the {word}?', 'Tap the {word}!'];

// Words we never say "a" in front of ("Look! Milk!", not "Look! A milk!").
const MASS = new Set(['milk', 'bread', 'cheese', 'juice', 'broccoli']);

const capFirst = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

// "a" or "an" by sound: an apple, an umbrella; a unicorn, a one, a euro; an hour.
export const article = (word) => {
  const w = String(word || '').trim().toLowerCase();
  if (/^(hour|honest|honour|heir)/.test(w)) return 'an';
  return /^[aeiou]/.test(w) && !/^(uni|use|usu|ure|uro|eu|ewe|one|once)/.test(w) ? 'an' : 'a';
};

// Replacer functions keep the word literal: a name such as "Jo$&" must not be read as a
// String.replace pattern.
export function fill(template, item) {
  const word = String(item.word);
  return template
    .replaceAll('{word}', () => word)
    .replaceAll('{Word}', () => capFirst(word))
    .replaceAll('{A}', () => capFirst(article(word)))
    .replaceAll('{a}', () => article(word));
}

// A pack's own lines win (Colours always says "car"); otherwise plurals get "are"/"those".
export function promptFor(pack, item, rng = Math.random) {
  const list = pack.prompts || (item.plural ? PLURAL_PROMPTS : DEFAULT_PROMPTS);
  return fill(list[Math.min(list.length - 1, Math.floor(rng() * list.length))], item);
}

export function thatFor(pack, item) {
  return fill(pack.that || (item.plural ? 'Those are the {word}.' : "That's the {word}."), item);
}

export function yesFor(pack, item) {
  return fill(pack.yes || 'Yes! {Word}!', item);
}

export function introFor(pack, item) {
  const bare = item.plural || MASS.has(String(item.word).toLowerCase());
  return fill(pack.intro || (bare ? 'Look! {Word}!' : 'Look! {A} {word}!'), item);
}

export function practiceFor(item) {
  return `Can you say ${item.word}?`;
}

export function modelFor(item) {
  return `${capFirst(item.word)}!`;
}
