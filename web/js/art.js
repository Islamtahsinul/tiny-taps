// SVG art. Each drawing returns markup in its own viewBox. No style="" attributes anywhere:
// the Content-Security-Policy (style-src 'self') would drop them.

const O = '#263238'; // outline ink
const Y = '#ffc107'; // construction yellow
const GLASS = '#b3e5fc';
let uid = 0;

const f1 = (n) => (Math.round(n * 10) / 10).toString();

const wheel = (cx, cy, r, hub = '#cfd8dc') =>
  `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#37474f" stroke="${O}" stroke-width="5"/>` +
  `<circle cx="${cx}" cy="${cy}" r="${f1(r * 0.42)}" fill="${hub}" stroke="${O}" stroke-width="4"/>`;

// a thick line with an outline (two strokes)
const beam = (d, w, color) =>
  `<path d="${d}" fill="none" stroke="${O}" stroke-width="${w + 10}" stroke-linecap="round" stroke-linejoin="round"/>` +
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;

const P = (d, fill, sw = 5) => `<path d="${d}" fill="${fill}" stroke="${O}" stroke-width="${sw}" stroke-linejoin="round"/>`;
const R = (x, y, w, h, rx, fill, sw = 5) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${O}" stroke-width="${sw}"/>`;
const C = (cx, cy, r, fill, sw = 5) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="${O}" stroke-width="${sw}"/>`;
const glint = (d) => `<path d="${d}" fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="5" stroke-linecap="round"/>`;
const pin = (x, y, r = 6) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#607d8b" stroke="${O}" stroke-width="3"/>`;

export function starPath(cx, cy, R1, r1, n = 5) {
  let d = '';
  for (let i = 0; i < n * 2; i++) {
    const rad = i % 2 ? r1 : R1;
    const a = -Math.PI / 2 + (i * Math.PI) / n;
    d += `${i ? 'L' : 'M'}${f1(cx + rad * Math.cos(a))} ${f1(cy + rad * Math.sin(a))} `;
  }
  return d + 'Z';
}

// ---------------------------------------------------------------- vehicles (all face right)

function car({ color = '#e53935' } = {}) {
  return (
    P('M30 122 Q16 122 16 106 L16 94 Q16 80 32 78 L62 74 L84 46 Q89 40 97 40 L150 40 Q158 40 163 46 L186 74 L208 78 Q224 82 224 98 L224 108 Q224 122 210 122 Z', color) +
    P('M70 73 L90 50 L119 50 L119 73 Z', GLASS, 4) +
    P('M131 73 L131 50 L152 50 L173 73 Z', GLASS, 4) +
    glint('M80 64 L88 56') +
    `<line x1="125" y1="78" x2="125" y2="118" stroke="${O}" stroke-width="3"/>` +
    `<rect x="134" y="86" width="16" height="5" rx="2.5" fill="${O}"/>` +
    R(207, 88, 13, 10, 3, '#fff59d', 3) +
    R(17, 88, 8, 12, 2, '#ff8a65', 3) +
    glint('M38 92 L60 92') +
    wheel(64, 122, 21) +
    wheel(178, 122, 21)
  );
}

// The arm is three nested groups so the dig site can move it: boom pivots on the body,
// the stick on the boom, the bucket on the stick.
// Default pose (a1 16, a2 8, a3 24) keeps the bucket inside the 250 x 180 viewBox.
function digger({ a1 = 16, a2 = 8, a3 = 24, load = false, body = Y } = {}) {
  const wheels = [34, 62, 90, 118, 146].map((x) => C(x, 150, 9, '#90a4ae', 3)).join('');
  return (
    `<g class="dg-body">` +
    R(16, 134, 150, 32, 16, '#455a64') + wheels +
    `<rect x="44" y="124" width="92" height="14" fill="#37474f"/>` +
    R(12, 96, 24, 30, 6, '#ffb300') +
    R(26, 92, 120, 36, 8, body) +
    R(110, 68, 9, 26, 3, '#607d8b', 4) +
    R(36, 42, 56, 54, 8, body) +
    R(46, 51, 38, 30, 5, GLASS, 4) +
    glint('M53 59 L61 59') +
    `</g>` +
    `<g class="dg-boom" transform="translate(128 100) rotate(${f1(a1)})">` +
    `<path d="M16 10 L58 -40" stroke="#b0bec5" stroke-width="7" stroke-linecap="round"/>` +
    beam('M0 0 L75 -65', 18, body) +
    pin(0, 0, 7) +
    `<g class="dg-stick" transform="translate(75 -65) rotate(${f1(a2)})">` +
    beam('M0 0 L35 77', 13, body) +
    pin(0, 0) +
    `<g class="dg-bucket" transform="translate(35 77) rotate(${f1(a3)})">` +
    P('M-4 -6 Q24 -8 26 12 Q26 30 6 36 L-18 34 Q-8 24 -4 -6 Z', '#ffb300') +
    `<path d="M-18 34 L-25 37 M-11 35 L-15 42 M-4 36 L-6 43" stroke="${O}" stroke-width="4" stroke-linecap="round"/>` +
    `<path class="dg-dirt" d="M-19 31 Q-28 12 -8 6 Q6 10 -2 28 Z" fill="#6d4c41" stroke="${O}" stroke-width="3" opacity="${load ? 1 : 0}"/>` +
    pin(0, 0) +
    `</g></g></g>`
  );
}

const truckCab = (cab) =>
  P('M166 104 L166 52 Q166 44 174 44 L204 44 Q212 44 216 52 L228 80 L228 104 Z', cab) +
  P('M176 54 L202 54 L213 78 L176 78 Z', GLASS, 4) +
  glint('M182 62 L190 62') +
  R(214, 84, 12, 9, 3, '#fff59d', 3);

function dumptruck({ load = 0, tip = 0, bed = '#ff7043', cab = Y } = {}) {
  const h = 30 * Math.max(0, Math.min(1, load));
  const mound = load > 0 ? P(`M24 52 Q48 ${f1(52 - h * 1.25)} 88 ${f1(52 - h)} Q126 ${f1(52 - h * 1.25)} 154 52 Z`, '#6d4c41', 4) : '';
  return (
    R(12, 102, 216, 16, 5, '#546e7a', 4) +
    truckCab(cab) +
    `<g class="dt-bed" transform="rotate(${f1(-tip)} 16 102)">` +
    `<g class="dt-load">${mound}</g>` +
    P('M12 102 L18 50 L160 50 L154 102 Z', bed) +
    `<path d="M52 56 L51 96 M88 56 L88 96 M124 56 L123 96" stroke="#e64a19" stroke-width="5" stroke-linecap="round"/>` +
    `</g>` +
    wheel(48, 122, 22) + wheel(102, 122, 22) + wheel(196, 122, 22)
  );
}

function bulldozer() {
  const wheels = [44, 72, 100, 128, 156].map((x) => C(x, 141, 9, '#90a4ae', 3)).join('');
  return (
    R(26, 124, 148, 34, 17, '#455a64') + wheels +
    beam('M150 118 L196 114', 8, '#37474f') +
    P('M30 126 L30 92 Q30 84 38 84 L150 84 Q160 84 162 92 L166 126 Z', Y) +
    R(136, 60, 9, 26, 3, '#607d8b', 4) +
    R(44, 36, 60, 52, 8, Y) +
    R(54, 45, 40, 30, 5, GLASS, 4) +
    glint('M61 53 L69 53') +
    `<path d="M118 98 L150 98 M118 108 L150 108" stroke="${O}" stroke-width="3" stroke-linecap="round"/>` +
    P('M190 62 Q214 96 204 158 L222 158 Q236 100 208 58 Z', '#9e9e9e') +
    `<path d="M203 158 L223 158" stroke="#616161" stroke-width="6" stroke-linecap="round"/>`
  );
}

function mixer({ drum = '#eceff1', stripe = '#ff7043', cab = '#1e88e5' } = {}) {
  const id = `mx${++uid}`;
  const ell = 'cx="92" cy="66" rx="74" ry="40" transform="rotate(-12 92 66)"';
  return (
    R(12, 102, 216, 16, 5, '#546e7a', 4) +
    `<path d="M44 104 L54 88 M140 104 L132 92" stroke="${O}" stroke-width="8" stroke-linecap="round"/>` +
    `<defs><clipPath id="${id}"><ellipse ${ell}/></clipPath></defs>` +
    `<ellipse ${ell} fill="${drum}"/>` +
    `<g clip-path="url(#${id})"><path class="mx-stripes" d="M38 18 Q62 66 42 118 M82 12 Q106 64 86 118 M126 8 Q150 60 130 114" fill="none" stroke="${stripe}" stroke-width="14"/></g>` +
    `<ellipse ${ell} fill="none" stroke="${O}" stroke-width="5"/>` +
    glint('M60 40 Q90 30 118 32') +
    `<path d="M20 76 L6 98" stroke="#90a4ae" stroke-width="9" stroke-linecap="round"/>` +
    truckCab(cab) +
    wheel(48, 122, 22) + wheel(102, 122, 22) + wheel(196, 122, 22)
  );
}

function crane() {
  return (
    beam('M92 100 L214 14', 13, Y) +
    `<path d="M126 82 L140 66 M156 60 L170 44 M186 38 L200 22" stroke="${O}" stroke-width="3" stroke-linecap="round"/>` +
    `<line x1="214" y1="14" x2="214" y2="44" stroke="${O}" stroke-width="3"/>` +
    R(206, 42, 16, 12, 3, '#607d8b', 3) +
    `<path d="M214 54 L214 60 Q214 70 205 67" fill="none" stroke="${O}" stroke-width="4" stroke-linecap="round"/>` +
    R(16, 112, 208, 24, 6, Y) +
    R(56, 92, 70, 24, 6, '#ffb300') +
    pin(92, 100, 7) +
    P('M172 112 L172 82 Q172 76 178 76 L206 76 Q212 76 216 82 L228 100 L228 112 Z', Y) +
    P('M180 84 L204 84 L214 100 L180 100 Z', GLASS, 4) +
    `<path d="M28 124 L160 124" stroke="${O}" stroke-width="3" stroke-dasharray="10 8"/>` +
    wheel(50, 138, 18) + wheel(96, 138, 18) + wheel(190, 138, 18)
  );
}

function roller() {
  return (
    beam('M60 72 L60 32', 5, '#37474f') +
    beam('M122 72 L122 32', 5, '#37474f') +
    R(44, 20, 94, 14, 6, '#ffb300') +
    P('M34 122 L34 80 Q34 72 42 72 L158 72 Q166 72 166 80 L166 104 L144 122 Z', Y) +
    R(76, 52, 26, 20, 5, '#37474f', 3) +
    `<path d="M118 72 L112 52" stroke="${O}" stroke-width="5" stroke-linecap="round"/>` +
    C(190, 118, 36, '#9e9e9e') +
    `<path d="M164 102 Q190 92 214 102" fill="none" stroke="#bdbdbd" stroke-width="5" stroke-linecap="round"/>` +
    C(190, 118, 13, '#616161', 4) +
    beam('M158 86 L190 118', 7, Y) +
    wheel(70, 128, 26)
  );
}

function tractor({ body = '#43a047' } = {}) {
  const guard = 'M26 108 Q28 66 76 64 Q124 66 126 108';
  return (
    R(98, 74, 112, 46, 10, body) +
    R(196, 82, 10, 30, 3, '#2e7d32', 3) +
    R(166, 44, 9, 32, 3, '#607d8b', 4) +
    P('M44 120 L44 34 Q44 26 52 26 L112 26 Q120 26 120 34 L120 120 Z', body) +
    R(56, 38, 52, 46, 6, GLASS, 4) +
    glint('M63 46 L72 46') +
    C(76, 118, 42, '#37474f') +
    `<circle cx="76" cy="118" r="36" fill="none" stroke="#263238" stroke-width="7" stroke-dasharray="7 7"/>` +
    C(76, 118, 19, '#fdd835', 4) +
    `<path d="${guard}" fill="none" stroke="${O}" stroke-width="13" stroke-linecap="round"/>` +
    `<path d="${guard}" fill="none" stroke="${body}" stroke-width="7" stroke-linecap="round"/>` +
    C(186, 134, 24, '#37474f') +
    C(186, 134, 10, '#fdd835', 4)
  );
}

function fireengine() {
  const red = '#e53935';
  const rungs = [34, 48, 62, 76, 90, 104, 118, 132, 146, 160].map((x) => `M${x} 36 L${x} 46`).join(' ');
  return (
    `<path d="M40 52 L40 44 M140 52 L140 44" stroke="${O}" stroke-width="6"/>` +
    `<rect x="20" y="34" width="150" height="12" rx="3" fill="none" stroke="#b0bec5" stroke-width="5"/>` +
    `<path d="${rungs}" stroke="#b0bec5" stroke-width="3"/>` +
    P('M14 122 L14 60 Q14 52 22 52 L168 52 L168 122 Z', red) +
    R(26, 62, 38, 26, 4, '#c62828', 3) + R(72, 62, 38, 26, 4, '#c62828', 3) + R(118, 62, 38, 26, 4, '#c62828', 3) +
    `<rect x="17" y="96" width="148" height="9" fill="#fff"/>` +
    P('M168 122 L168 44 Q168 36 176 36 L204 36 Q212 36 216 44 L228 76 L228 122 Z', red) +
    R(184, 24, 18, 12, 4, '#42a5f5', 3) +
    P('M178 46 L202 46 L214 74 L178 74 Z', GLASS, 4) +
    glint('M184 54 L192 54') +
    `<rect x="171" y="96" width="54" height="9" fill="#fff"/>` +
    R(214, 84, 12, 9, 3, '#fff59d', 3) +
    wheel(56, 124, 21) + wheel(190, 124, 21)
  );
}

// ---------------------------------------------------------------- tools

function drill() {
  return (
    R(52, 160, 70, 26, 8, '#37474f') +
    P('M44 66 Q44 44 66 44 L142 44 Q154 44 154 56 L154 92 Q154 104 142 104 L112 104 L104 160 L68 160 L76 104 L66 104 Q44 104 44 82 Z', '#ff9800') +
    R(84, 108, 12, 20, 4, '#37474f', 3) +
    `<path d="M60 58 L120 58" stroke="#fff" stroke-opacity=".6" stroke-width="6" stroke-linecap="round"/>` +
    `<path d="M70 74 L128 74" stroke="#e65100" stroke-width="4" stroke-linecap="round"/>` +
    R(154, 58, 20, 32, 5, '#616161', 4) +
    `<path d="M174 74 L196 74" stroke="${O}" stroke-width="10" stroke-linecap="round"/>` +
    `<path d="M174 74 L196 74" stroke="#cfd8dc" stroke-width="5" stroke-linecap="round" stroke-dasharray="4 3"/>`
  );
}

function spade() {
  return (
    beam('M100 30 L100 116', 12, '#a1887f') +
    R(70, 16, 60, 18, 9, '#ff7043') +
    P('M64 114 L136 114 L134 160 Q100 194 66 160 Z', '#90a4ae') +
    glint('M80 126 L80 154') +
    R(90, 104, 20, 18, 4, '#78909c', 4)
  );
}

function wheelbarrow() {
  return (
    beam('M28 104 L178 128', 7, '#455a64') +
    `<path d="M74 116 L64 150 M74 150 L56 150" stroke="${O}" stroke-width="7" stroke-linecap="round"/>` +
    P('M40 58 L198 58 L170 112 L72 112 Z', '#43a047') +
    `<path d="M34 58 L204 58" stroke="${O}" stroke-width="9" stroke-linecap="round"/>` +
    glint('M70 72 L150 72') +
    beam('M10 92 L34 100', 8, '#ff7043') +
    wheel(176, 136, 24)
  );
}

// ---------------------------------------------------------------- shapes

const SHAPES = {
  circle: (c) => `<circle cx="100" cy="100" r="78" fill="${c}" stroke="${O}" stroke-width="6"/>`,
  square: (c) => `<rect x="26" y="26" width="148" height="148" rx="10" fill="${c}" stroke="${O}" stroke-width="6"/>`,
  triangle: (c) => `<path d="M100 20 L184 170 L16 170 Z" fill="${c}" stroke="${O}" stroke-width="6" stroke-linejoin="round"/>`,
  star: (c) => `<path d="${starPath(100, 108, 90, 40)}" fill="${c}" stroke="${O}" stroke-width="6" stroke-linejoin="round"/>`,
  heart: (c) =>
    `<path d="M100 174 C40 132 12 98 28 62 C44 28 88 32 100 64 C112 32 156 28 172 62 C188 98 160 132 100 174 Z" fill="${c}" stroke="${O}" stroke-width="6" stroke-linejoin="round"/>`,
  rectangle: (c) => `<rect x="12" y="52" width="176" height="96" rx="10" fill="${c}" stroke="${O}" stroke-width="6"/>`,
  oval: (c) => `<ellipse cx="100" cy="100" rx="86" ry="58" fill="${c}" stroke="${O}" stroke-width="6"/>`,
  diamond: (c) => `<path d="M100 12 L178 100 L100 188 L22 100 Z" fill="${c}" stroke="${O}" stroke-width="6" stroke-linejoin="round"/>`,
};
export const SHAPE_NAMES = Object.keys(SHAPES);

function shape({ shape: s = 'circle', color = '#1e88e5' } = {}) {
  return (SHAPES[s] || SHAPES.circle)(color) + glint('M58 62 Q70 50 84 46');
}

// ---------------------------------------------------------------- icons and scenery

export function bubble(cx, cy, r) {
  return (
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#e1f5fe" fill-opacity=".8" stroke="#4fc3f7" stroke-width="4"/>` +
    `<path d="M${f1(cx - r * 0.6)} ${f1(cy - r * 0.05)} A${f1(r * 0.62)} ${f1(r * 0.62)} 0 0 1 ${f1(cx - r * 0.05)} ${f1(cy - r * 0.6)}" fill="none" stroke="#fff" stroke-width="${f1(Math.max(3, r * 0.16))}" stroke-linecap="round"/>`
  );
}

function carwashIcon() {
  return `<g transform="translate(0 40)">${car({ color: '#1e88e5' })}</g>` + bubble(58, 44, 24) + bubble(112, 26, 17) + bubble(176, 46, 27) + bubble(214, 104, 14) + bubble(24, 104, 12);
}

function digsiteIcon() {
  return (
    `<path d="M150 188 Q176 126 212 128 Q244 136 250 188 Z" fill="#795548" stroke="${O}" stroke-width="5"/>` +
    `<g transform="translate(0 22)">${digger({ a1: 12, a2: 6, a3: 0, load: true })}</g>`
  );
}

function bubblesIcon() {
  return bubble(72, 122, 52) + bubble(140, 70, 40) + bubble(150, 152, 26) + bubble(48, 44, 20);
}

function paletteIcon() {
  const blobs = [['#e53935', 60, 66], ['#fdd835', 104, 46], ['#43a047', 148, 66], ['#1e88e5', 150, 116], ['#8e24aa', 108, 132]];
  return (
    P('M100 20 C150 20 190 56 190 100 C190 132 166 140 146 132 C126 124 116 146 128 166 C136 182 120 190 100 190 C52 190 10 150 10 102 C10 56 50 20 100 20 Z', '#ffe0b2', 6) +
    blobs.map(([c, x, y]) => C(x, y, 16, c, 4)).join('')
  );
}

function shapesIcon() {
  return (
    `<circle cx="60" cy="60" r="40" fill="#e53935" stroke="${O}" stroke-width="6"/>` +
    `<rect x="110" y="24" width="70" height="70" rx="6" fill="#1e88e5" stroke="${O}" stroke-width="6"/>` +
    `<path d="M60 112 L102 184 L18 184 Z" fill="#fdd835" stroke="${O}" stroke-width="6" stroke-linejoin="round"/>` +
    `<path d="${starPath(146, 146, 44, 20)}" fill="#43a047" stroke="${O}" stroke-width="6" stroke-linejoin="round"/>`
  );
}

function homeIcon() {
  return (
    P('M20 52 L50 24 L80 52 L80 82 Q80 86 76 86 L24 86 Q20 86 20 82 Z', '#ff7043', 6) +
    R(42, 60, 16, 26, 3, '#ffe082', 4) +
    `<path d="M12 54 L50 18 L88 54" fill="none" stroke="${O}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`
  );
}

function gearIcon() {
  const teeth = Array.from({ length: 8 }, (_, i) => {
    const a = (i * Math.PI) / 4;
    return `<rect x="44" y="6" width="12" height="20" rx="3" fill="#90a4ae" transform="rotate(${f1((a * 180) / Math.PI)} 50 50)"/>`;
  }).join('');
  return teeth + `<circle cx="50" cy="50" r="28" fill="#90a4ae"/><circle cx="50" cy="50" r="11" fill="#eceff1"/>`;
}

function starIcon({ on = false } = {}) {
  return `<path d="${starPath(50, 54, 44, 20)}" fill="${on ? '#ffca28' : '#ffffff'}" fill-opacity="${on ? 1 : 0.55}" stroke="${on ? '#f57f17' : '#90a4ae'}" stroke-width="6" stroke-linejoin="round"/>`;
}

function sparkleIcon() {
  return `<path d="M50 4 Q56 44 96 50 Q56 56 50 96 Q44 56 4 50 Q44 44 50 4 Z" fill="#fff59d" stroke="#f9a825" stroke-width="5" stroke-linejoin="round"/>`;
}

function moonIcon() {
  return `<path d="M70 10 A44 44 0 1 0 92 78 A36 36 0 1 1 70 10 Z" fill="#fff59d" stroke="#fbc02d" stroke-width="4" stroke-linejoin="round"/>`;
}

export const ART = {
  car: { vb: '0 0 240 160', draw: car },
  digger: { vb: '0 0 250 180', draw: digger },
  dumptruck: { vb: '0 0 240 160', draw: dumptruck },
  bulldozer: { vb: '0 0 240 170', draw: bulldozer },
  mixer: { vb: '0 0 240 160', draw: mixer },
  crane: { vb: '0 0 240 160', draw: crane },
  roller: { vb: '0 0 240 160', draw: roller },
  tractor: { vb: '0 0 240 170', draw: tractor },
  fireengine: { vb: '0 0 240 160', draw: fireengine },
  drill: { vb: '0 0 200 200', draw: drill },
  spade: { vb: '0 0 200 200', draw: spade },
  wheelbarrow: { vb: '0 0 220 170', draw: wheelbarrow },
  shape: { vb: '0 0 200 200', draw: shape },
  carwash: { vb: '0 0 240 204', draw: carwashIcon },
  digsite: { vb: '0 0 252 210', draw: digsiteIcon },
  bubbles: { vb: '0 0 200 200', draw: bubblesIcon },
  palette: { vb: '0 0 200 210', draw: paletteIcon },
  shapes: { vb: '0 0 200 200', draw: shapesIcon },
  home: { vb: '0 0 100 100', draw: homeIcon },
  gear: { vb: '0 0 100 100', draw: gearIcon },
  star: { vb: '0 0 100 100', draw: starIcon },
  sparkle: { vb: '0 0 100 100', draw: sparkleIcon },
  moon: { vb: '0 0 100 100', draw: moonIcon },
};

export function inner(name, opts = {}) {
  return ART[name].draw(opts);
}

export function svg(name, opts = {}, cls = 'art') {
  const a = ART[name];
  if (!a) throw new Error(`no art called ${name}`);
  return `<svg class="${cls}" viewBox="${a.vb}" aria-hidden="true" focusable="false">${a.draw(opts)}</svg>`;
}
