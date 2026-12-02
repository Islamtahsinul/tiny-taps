// Dev-only music audition (/_harness/music.html): plays each tune on each toy instrument, and
// shows the music dipping under Maisie's voice. Never packaged.

import { unlockAudio } from '/js/sfx.js';
import { TUNES, INSTRUMENTS, playTune, stopMusic, duck, setMusicVolume } from '/js/music.js';
import { initSpeech, onSpeaking, say } from '/js/speech.js';

const WHERE = {
  home: 'Home screen',
  carwash: 'Car Wash',
  digsite: 'Dig Site',
  bubbles: 'Bubbles',
  lullaby: 'Sleep (plays twice, then fades away)',
};
const LINES = {
  home: ['Hello! Let\'s play!', 'Diggers!'],
  carwash: ["Oh no! It's all muddy! Let's scrub it!", 'Lots of bubbles! Now rinse!'],
  digsite: ['Tap the digger to dig!', 'One!', 'Two!'],
  bubbles: ['Pop the bubbles!', 'Rocket!'],
  lullaby: ['All done! Time for a rest. Bye bye!'],
};

initSpeech({ rate: 1 });
onSpeaking(duck);
let saying = 0;

const box = document.getElementById('tunes');
for (const [id, tune] of Object.entries(TUNES)) {
  const card = document.createElement('div');
  card.className = 'tune';
  const h = document.createElement('h2');
  h.textContent = tune.name;
  const where = document.createElement('div');
  where.className = 'where';
  where.textContent = `${WHERE[id]}. Planned instrument: ${INSTRUMENTS[tune.instrument].name}.`;
  const row = document.createElement('div');
  row.className = 'row';
  const buttons = [];
  for (const [inst, spec] of Object.entries(INSTRUMENTS)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = inst === tune.instrument ? `▶ ${spec.name} (planned)` : `▶ ${spec.name}`;
    b.addEventListener('click', () => {
      unlockAudio();
      clearTimeout(saying);
      buttons.forEach((x) => x.classList.remove('on'));
      document.querySelectorAll('.row button.on').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      stopMusic(0.2);
      setTimeout(() => playTune(id, { instrument: inst, loops: id === 'lullaby' ? 2 : 0 }), 250);
    });
    buttons.push(b);
    row.append(b);
  }
  const withVoice = document.createElement('button');
  withVoice.type = 'button';
  withVoice.textContent = '▶ With Maisie';
  withVoice.addEventListener('click', () => {
    unlockAudio();
    clearTimeout(saying);
    document.querySelectorAll('.row button.on').forEach((x) => x.classList.remove('on'));
    withVoice.classList.add('on');
    stopMusic(0.2);
    setTimeout(() => playTune(id), 250);
    // Maisie speaks a few seconds in, then again a little later
    let i = 0;
    const next = () => {
      if (i >= LINES[id].length) return;
      say(LINES[id][i++]).then(() => {
        saying = setTimeout(next, 2500);
      });
    };
    saying = setTimeout(next, 3500);
  });
  row.append(withVoice);
  card.append(h, where, row);
  box.append(card);
}

document.getElementById('stop').addEventListener('click', () => {
  clearTimeout(saying);
  stopMusic(0.4);
  document.querySelectorAll('.row button.on').forEach((x) => x.classList.remove('on'));
});
document.getElementById('vol').addEventListener('input', (e) => setMusicVolume(e.target.value));
