// Dev only: every drawing in art.js on one page (?big=1 for larger cells).
import { ART, svg } from '/js/art.js';

const sheet = document.getElementById('sheet');
if (new URLSearchParams(location.search).get('big')) sheet.classList.add('big');
const variants = {
  car: [{}, { color: '#1e88e5' }, { color: '#fafafa' }, { color: '#263238' }],
  digger: [{}, { a1: 20, a2: 10, a3: 30, load: true }],
  dumptruck: [{}, { load: 1 }],
  shape: ['circle', 'square', 'triangle', 'star', 'heart', 'rectangle', 'oval', 'diamond'].map((s, i) => ({ shape: s, color: ['#e53935', '#1e88e5', '#fdd835', '#43a047', '#f06292', '#fb8c00', '#8e24aa', '#26c6da'][i] })),
  star: [{}, { on: true }],
};
for (const name of Object.keys(ART)) {
  for (const opts of variants[name] || [{}]) {
    const cell = document.createElement('figure');
    cell.innerHTML = svg(name, opts) + `<figcaption>${name}</figcaption>`;
    sheet.append(cell);
  }
}
document.body.dataset.ready = '1';
