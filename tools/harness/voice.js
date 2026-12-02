// Dev-only voice check page (/_harness/voice.html): plays every recorded clip, noises first,
// so a grown-up can listen for lines that sound wrong. Never packaged.

import { CLIPS, VOICE } from '/js/voicebank.js';
import { PACKS } from '/js/packs.js';
import { SAY_AS } from '/js/speech.js';

const lines = Object.keys(CLIPS);
const sounds = new Set(PACKS.flatMap((p) => p.items || []).map((i) => i.sound).filter(Boolean));
const respelled = (t) => t.split(/[^A-Za-z']+/).some((w) => SAY_AS[w.toLowerCase()]);
const noise = lines.filter((l) => sounds.has(l) || respelled(l)).sort();
const rest = lines.filter((l) => !noise.includes(l)).sort();

document.getElementById('summary').textContent = lines.length
  ? `${VOICE.name || VOICE.id}: ${lines.length} recorded lines (${noise.length} noises and fun lines first).`
  : 'No recorded clips in this build yet (web/js/voicebank.js is empty).';

let audio = null;
let stopAll = null;

function play(line, btn) {
  return new Promise((resolve) => {
    if (audio) audio.pause();
    document.querySelectorAll('button.playing').forEach((b) => b.classList.remove('playing'));
    btn.classList.add('playing');
    audio = new Audio(`/${VOICE.dir}${CLIPS[line]}`);
    const done = () => {
      btn.classList.remove('playing');
      resolve();
    };
    audio.addEventListener('ended', done);
    audio.addEventListener('error', () => {
      btn.classList.add('missing');
      done();
    });
    audio.play().catch(done);
  });
}

function section(title, items) {
  const h = document.createElement('h2');
  h.textContent = `${title} (${items.length})`;
  const all = document.createElement('button');
  all.className = 'all';
  all.textContent = 'Play all';
  const ul = document.createElement('ul');
  const buttons = items.map((line) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.textContent = line;
    b.addEventListener('click', () => {
      if (stopAll) stopAll();
      play(line, b);
    });
    li.append(b);
    ul.append(li);
    return b;
  });
  all.addEventListener('click', async () => {
    if (stopAll) {
      stopAll();
      return;
    }
    let stopped = false;
    stopAll = () => {
      stopped = true;
      stopAll = null;
      all.textContent = 'Play all';
      if (audio) audio.pause();
    };
    all.textContent = 'Stop';
    for (let i = 0; i < items.length && !stopped; i++) {
      buttons[i].scrollIntoView({ block: 'nearest' });
      await play(items[i], buttons[i]);
      await new Promise((r) => setTimeout(r, 350));
    }
    if (!stopped && stopAll) stopAll();
  });
  h.append(all);
  document.getElementById('lists').append(h, ul);
}

if (lines.length) {
  section('Noises and fun lines', noise);
  section('Everything else', rest);
}
