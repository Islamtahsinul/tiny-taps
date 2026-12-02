// The grown-ups' area (PLATFORM; CONTRACT.md section 6.7), behind the 3-second gear hold.
// A plain settings page with ordinary text and form controls: the child never sees it.
//
// main.js calls mountGrownUps(host, app) and removes the host again when it closes. `app`:
//   version, sessionInfo() -> { locked, lockedAt, unlockAt, usedMs, limitMs, winding },
//   moreTime(), restNow() (closes the area; play winds down to Sleep), close(), changed(kind),
//   offline() -> { supported, controlled, updateReady, error },
//   checkForUpdates() -> 'latest' | 'ready' | 'unavailable' | 'offline', restart().
// changed(kind) tells main.js what to refresh on close: 'packs' | 'family' | 'progress' | 'limit'.
//
// Privacy: names and photos only ever go into the page through textContent / value / blob
// URLs (never markup), and nothing here is logged.

import { h, vibrate } from './util.js';
import * as speech from './speech.js';
import { sfx, setVolume } from './sfx.js';
import { playTune, stopMusic, setMusicVolume, setMusicEnabled } from './music.js';
import { getState, save, resetProgress, listFamily, addFamily, renameFamily, deleteFamily, resizePhoto, cleanName } from './store.js';
import { PACKS } from './packs.js';
import { summary, normalise } from './learn.js';
import { svg } from './art.js';

const LIMITS = [0, 5, 10, 15, 20, 30];
const TALK = [
  ['off', 'Off'],
  ['sometimes', 'Sometimes'],
  ['often', 'Often'],
];
const VOICE_TEST = 'Hello! Can you say digger?';
const DEFAULT_RATE = 1; // as main.js: the recorded voice's natural pace

export function mountGrownUps(host, app) {
  const st = getState().settings;
  const cleanups = [];
  const urls = new Set(); // photo thumbnails, revoked when the area closes

  const objectUrl = (blob) => {
    const url = URL.createObjectURL(blob);
    urls.add(url);
    return url;
  };
  const dropUrl = (url) => {
    URL.revokeObjectURL(url);
    urls.delete(url);
  };
  const later = (fn, ms) => {
    const t = setTimeout(fn, ms);
    cleanups.push(() => clearTimeout(t));
    return t;
  };

  // ------------------------------------------------------------ small building blocks

  const card = (title, ...kids) => h('section', { class: 'tt-card' }, h('h2', { text: title }), ...kids);
  const para = (text, cls) => h('p', { class: cls, text });

  // A row of choice buttons; get() gives the current value, set(v) stores a new one.
  function segmented(label, options, get, set) {
    const wrap = h('div', { class: 'tt-seg', role: 'group', 'aria-label': label });
    const sync = () => {
      for (const b of wrap.children) b.setAttribute('aria-pressed', String(b.dataset.value === String(get())));
    };
    for (const [value, text] of options) {
      const b = h('button', { type: 'button', text, dataset: { value: String(value) } });
      b.addEventListener('click', () => {
        set(value);
        sync();
      });
      wrap.append(b);
    }
    sync();
    return wrap;
  }

  function toggleRow(id, text, get, set) {
    const box = h('input', { type: 'checkbox', id });
    box.checked = !!get();
    box.addEventListener('change', () => set(box.checked));
    return h('label', { class: 'tt-row', for: id }, h('span', { text }), box);
  }

  // A destructive button that needs a second tap within 4 s.
  function confirmButton(text, confirmText, action) {
    const b = h('button', { class: 'tt-btn warn', type: 'button', text });
    let armed = 0;
    const disarm = () => {
      clearTimeout(armed);
      armed = 0;
      b.textContent = text;
      b.classList.remove('confirm');
    };
    b.addEventListener('click', async () => {
      if (!armed) {
        b.textContent = confirmText;
        b.classList.add('confirm');
        armed = later(disarm, 4000);
        return;
      }
      disarm();
      b.disabled = true;
      try {
        await action();
      } finally {
        b.disabled = false;
      }
    });
    cleanups.push(() => clearTimeout(armed));
    return b;
  }

  const clock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const minutes = (ms) => {
    const m = Math.floor(ms / 60000);
    return m < 1 ? 'under a minute' : m === 1 ? '1 minute' : `${m} minutes`;
  };

  // ------------------------------------------------------------ header and the lock

  const back = h('button', { class: 'tt-btn primary', type: 'button', id: 'tt-p-back', text: 'Back to play' });
  back.addEventListener('click', () => app.close());
  const head = h('header', { class: 'tt-p-head' }, h('h1', { text: 'Grown-ups' }), back);

  function lockedCard() {
    const info = app.sessionInfo();
    if (!info.locked) return null;
    // with no time limit (a "Rest time now" lock) five minutes would mean no limit at all
    const more = h('button', { class: 'tt-btn go', type: 'button', id: 'tt-p-more', text: info.limitMs ? '5 more minutes' : 'Play again' });
    more.addEventListener('click', () => app.moreTime());
    return h(
      'section',
      { class: 'tt-card tt-locked' },
      h('h2', { text: 'Time for a rest' }),
      para(`Tiny Taps is showing the sleep screen. It unlocks by itself at ${clock(info.unlockAt)}.`),
      para('Raising or switching off the time limit below unlocks it too.', 'tt-muted'),
      h('div', { class: 'tt-btns' }, more),
    );
  }

  // ------------------------------------------------------------ time limit

  function limitCard() {
    const status = para('', 'tt-muted');
    const renderStatus = () => {
      const info = app.sessionInfo();
      status.textContent = info.limitMs
        ? `Played this session: ${minutes(info.usedMs)} of ${minutes(info.limitMs)}. A new session starts after a 30-minute break.`
        : `No limit. Played this session: ${minutes(info.usedMs)}.`;
      if (info.winding) status.textContent += ' Winding down now: the sleep screen comes when this turn ends.';
    };
    const seg = segmented('Time limit in minutes', LIMITS.map((m) => [m, m ? `${m}` : 'Off']), () => st.sessionMinutes, (v) => {
      st.sessionMinutes = v;
      save();
      app.changed('limit');
      renderStatus();
    });
    renderStatus();
    // the same calm ending as the limit: the current round, wash or truck finishes first
    const restRow = [];
    if (!app.sessionInfo().locked && app.restNow) {
      const rest = h('button', { class: 'tt-btn', type: 'button', id: 'tt-p-rest', text: 'Rest time now' });
      rest.addEventListener('click', () => app.restNow());
      restRow.push(h('div', { class: 'tt-btns' }, rest), para('Ends play calmly: the game finishes its turn, then says bye bye and shows the sleep screen.', 'tt-muted'));
    }
    return card(
      'Time limit',
      para('Minutes of play before a calm "all done, bye bye" screen. When time is up, the game finishes its turn first (2 minutes at most).'),
      seg,
      status,
      ...restRow,
    );
  }

  // ------------------------------------------------------------ voice

  function voiceCard() {
    const select = h('select', { id: 'tt-p-voice', 'aria-label': 'Voice' });
    const using = para('', 'tt-muted');
    const help = h('div', { class: 'tt-muted' });

    const fillVoices = () => {
      const voices = speech.englishVoices();
      select.replaceChildren(
        h('option', { value: '', text: 'Best British voice (automatic)' }),
        ...voices.map((v) => h('option', { value: v.voiceURI, text: `${v.name} (${v.lang})` })),
      );
      select.value = voices.some((v) => v.voiceURI === st.voiceURI) ? st.voiceURI : '';
      const chosen = speech.chooseVoice();
      const recorded = speech.recordedVoice();
      const phone = chosen ? `${chosen.name} (${chosen.lang})` : "the phone's default voice";
      // the recorded voice says every game line; the phone's voice only says family names
      using.textContent = recorded
        ? `Speaking with: ${recorded} (a recorded voice, works offline). Family names use ${phone}, chosen below.`
        : chosen
          ? `Speaking with: ${phone}.`
          : '';
      const british = voices.some((v) => /^en[-_]GB/i.test(v.lang || ''));
      help.replaceChildren();
      if (!speech.speechAvailable()) {
        help.append(para('This browser has no text-to-speech, so the game will be quiet. Chrome on the phone has it.'));
      } else if (!voices.length || !british) {
        help.append(
          para(voices.length ? 'For a British voice, add one to the phone:' : 'No English voice found on this phone yet. To add one:'),
          h(
            'ol',
            {},
            h('li', { text: 'Open Settings > General management > Text-to-speech.' }),
            h('li', { text: 'Choose Speech Services by Google, then install English (United Kingdom).' }),
            h('li', { text: 'Close Tiny Taps and open it again.' }),
          ),
        );
      }
    };

    select.addEventListener('change', () => {
      st.voiceURI = select.value;
      speech.setSpeechOptions({ voiceURI: st.voiceURI });
      save();
      fillVoices();
      speech.say(VOICE_TEST);
    });

    const rateOut = h('span', { class: 'tt-muted' });
    const rateLabel = () => {
      const r = Number(st.rate) || DEFAULT_RATE;
      const c = Math.round(r * 100); // whole hundredths, so 0.75 and 0.85 compare exactly
      const note = c < 85 ? ' (slow)' : c === 100 ? ' (natural)' : c > 110 ? ' (quick)' : '';
      rateOut.textContent = `${r.toFixed(2)}${note}`;
    };
    const rate = h('input', { type: 'range', id: 'tt-p-rate', min: '0.6', max: '1.2', step: '0.05', 'aria-label': 'Speaking speed' });
    rate.value = String(Number(st.rate) || DEFAULT_RATE);
    rate.addEventListener('input', () => {
      st.rate = Number(rate.value);
      // a grown-up's own choice: main.js's one-time move of the old 0.9 default leaves it alone
      getState().meta.rateChosen = true;
      speech.setSpeechOptions({ rate: st.rate });
      rateLabel();
      save();
    });
    rate.addEventListener('change', () => speech.say('Digger!'));
    rateLabel();

    const test = h('button', { class: 'tt-btn', type: 'button', id: 'tt-p-test', text: 'Test the voice' });
    test.addEventListener('click', () => speech.say(VOICE_TEST));

    // Android lists its voices a little after the page starts
    const synth = 'speechSynthesis' in window ? window.speechSynthesis : null;
    if (synth && synth.addEventListener) {
      synth.addEventListener('voiceschanged', fillVoices);
      cleanups.push(() => synth.removeEventListener('voiceschanged', fillVoices));
    }
    later(fillVoices, 800);
    fillVoices();

    return card(
      'Voice',
      h('label', { class: 'tt-field' }, h('span', { text: 'Voice' }), select),
      using,
      h('label', { class: 'tt-field' }, h('span', {}, 'Speed ', rateOut), rate),
      para('0.75 to 0.85 is best for a little one learning to talk: slow and clear.', 'tt-muted'),
      h('div', { class: 'tt-btns' }, test),
      help,
    );
  }

  // ------------------------------------------------------------ talking practice

  function talkCard() {
    return card(
      'Talking practice',
      para('After a right answer the game asks "Can you say digger?", gives your child a moment to try, then says it.'),
      segmented('Talking practice', TALK, () => st.talk, (v) => {
        st.talk = v;
        save();
      }),
      para('Sometimes means every third right answer. Often means every time.', 'tt-muted'),
    );
  }

  // ------------------------------------------------------------ screen and sound

  function soundCard() {
    const vol = h('input', { type: 'range', id: 'tt-p-volume', min: '0', max: '1', step: '0.05', 'aria-label': 'Sound effects volume' });
    vol.value = String(Number.isFinite(Number(st.volume)) ? Number(st.volume) : 0.6);
    vol.addEventListener('input', () => {
      st.volume = Number(vol.value);
      setVolume(st.volume);
      save();
    });
    vol.addEventListener('change', () => sfx.ding());

    // music: rests while this area is open; a change of volume plays a short preview
    const mvol = h('input', { type: 'range', id: 'tt-p-music-volume', min: '0', max: '1', step: '0.05', 'aria-label': 'Music volume' });
    mvol.value = String(Number.isFinite(Number(st.musicVolume)) ? Number(st.musicVolume) : 0.35);
    let preview = 0;
    const endPreview = () => {
      clearTimeout(preview);
      preview = 0;
      stopMusic(0.5);
    };
    cleanups.push(endPreview);
    mvol.addEventListener('input', () => {
      st.musicVolume = Number(mvol.value);
      setMusicVolume(st.musicVolume);
      save();
    });
    mvol.addEventListener('change', () => {
      if (st.music === false) return;
      clearTimeout(preview);
      playTune('home');
      preview = setTimeout(endPreview, 4000);
    });
    return card(
      'Screen and sound',
      toggleRow('tt-p-captions', 'Captions (the spoken words on screen)', () => st.captions, (on) => {
        st.captions = on;
        save();
      }),
      toggleRow('tt-p-vibrate', 'Vibration', () => st.vibrate, (on) => {
        st.vibrate = on;
        save();
        if (on) vibrate(40);
      }),
      h('label', { class: 'tt-field' }, h('span', { text: 'Sound effects volume' }), vol),
      toggleRow('tt-p-music', 'Music', () => st.music !== false, (on) => {
        st.music = on;
        save();
        setMusicEnabled(on);
        if (!on) endPreview();
      }),
      h('label', { class: 'tt-field' }, h('span', { text: 'Music volume' }), mvol),
      para('Gentle tunes on Home, Car Wash, Dig Site and Bubbles, and a lullaby at bedtime. The music dips while the voice speaks, and the word games stay quiet.', 'tt-muted'),
      para('The voice follows the phone’s own volume buttons.', 'tt-muted'),
    );
  }

  // ------------------------------------------------------------ games

  function gamesCard() {
    return card(
      'Games',
      h('p', { class: 'tt-field' }, h('span', { text: 'Most pictures at once' })),
      segmented('Most pictures at once', [2, 3, 4].map((n) => [n, String(n)]), () => st.maxChoices, (v) => {
        st.maxChoices = v;
        save();
      }),
      para('The picture games start with 2 and add more as words are learned.', 'tt-muted'),
      h('p', { class: 'tt-field' }, h('span', { text: 'Dig site: scoops to fill the truck' })),
      segmented('Scoops to fill the truck', [3, 5, 10].map((n) => [n, String(n)]), () => st.countTo, (v) => {
        st.countTo = v;
        save();
      }),
    );
  }

  // ------------------------------------------------------------ packs on the home screen

  function packsCard() {
    const note = para('', 'tt-status');
    const rows = PACKS.map((pack) => {
      const id = `tt-p-pack-${pack.id}`;
      const box = h('input', { type: 'checkbox', id });
      box.checked = !(st.hiddenPacks || []).includes(pack.id);
      box.addEventListener('change', () => {
        const hidden = new Set(st.hiddenPacks || []);
        if (box.checked) hidden.delete(pack.id);
        else hidden.add(pack.id);
        if (PACKS.every((p) => hidden.has(p.id))) {
          box.checked = true; // keep at least one game on the home screen
          note.textContent = 'At least one game has to stay on the home screen.';
          return;
        }
        note.textContent = '';
        st.hiddenPacks = PACKS.filter((p) => hidden.has(p.id)).map((p) => p.id);
        save();
        app.changed('packs');
      });
      const icon = h('span', { class: 'tt-packicon' });
      icon.style.background = pack.bg || '#eef3f6';
      if (pack.icon) icon.innerHTML = svg(pack.icon);
      else icon.append(h('span', { class: 'emoji', text: pack.iconEmoji || '' }));
      return h('label', { class: 'tt-packrow', for: id }, icon, h('span', { text: pack.family ? `${pack.name} (shows with 2+ photos)` : pack.name }), box);
    });
    return card('Games on the home screen', ...rows, note);
  }

  // ------------------------------------------------------------ family photos

  function familyCard() {
    const list = h('div', { class: 'tt-photos' });
    const count = para('', 'tt-muted');
    const status = para('', 'tt-status');
    const draft = h('div', { hidden: true });
    const file = h('input', { type: 'file', accept: 'image/*', id: 'tt-p-file' });
    const add = h('button', { class: 'tt-btn primary', type: 'button', id: 'tt-p-add', text: 'Add a photo' });
    add.addEventListener('click', () => file.click());
    let thumbs = [];

    file.addEventListener('change', async () => {
      const picked = file.files && file.files[0];
      file.value = '';
      if (!picked) return;
      status.textContent = 'Getting the photo ready…';
      try {
        const blob = await resizePhoto(picked);
        status.textContent = '';
        showDraft(blob);
      } catch {
        status.textContent = 'That photo could not be opened. Please try another one.';
      }
    });

    function showDraft(blob) {
      const url = objectUrl(blob);
      const name = h('input', { type: 'text', id: 'tt-p-newname', maxlength: '30', autocomplete: 'off', enterkeyhint: 'done', placeholder: 'For example: Mummy' });
      const keep = h('button', { class: 'tt-btn go', type: 'button', id: 'tt-p-save', text: 'Save photo' });
      const cancel = h('button', { class: 'tt-btn', type: 'button', text: 'Cancel' });
      const close = () => {
        draft.hidden = true;
        draft.replaceChildren();
        dropUrl(url);
      };
      keep.addEventListener('click', async () => {
        if (!name.value.trim()) {
          status.textContent = 'Please type a name first. The game says it out loud.';
          name.focus();
          return;
        }
        keep.disabled = true;
        try {
          await addFamily(name.value, blob);
          app.changed('family');
          status.textContent = 'Saved.';
        } catch {
          status.textContent = 'The photo could not be saved. The phone may be short of space.';
        }
        close();
        renderList();
      });
      name.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') keep.click();
      });
      cancel.addEventListener('click', () => {
        close();
        status.textContent = '';
      });
      draft.replaceChildren(
        h(
          'div',
          { class: 'tt-newphoto' },
          h('img', { src: url, alt: '' }),
          h('label', { class: 'tt-field', for: 'tt-p-newname' }, h('span', { text: 'Who is it?' }), name),
          h('div', { class: 'tt-btns' }, keep, cancel),
        ),
      );
      draft.hidden = false;
      name.focus();
    }

    function photoRow(rec) {
      const url = objectUrl(rec.blob);
      thumbs.push(url);
      const name = h('input', { type: 'text', maxlength: '30', autocomplete: 'off', enterkeyhint: 'done', 'aria-label': 'Name' });
      name.value = rec.name;
      name.addEventListener('change', async () => {
        try {
          await renameFamily(rec.id, name.value);
          name.value = cleanName(name.value);
          app.changed('family');
          status.textContent = 'Name saved.';
        } catch {
          status.textContent = 'The name could not be saved.';
        }
      });
      const del = confirmButton('Delete', 'Tap again', async () => {
        try {
          await deleteFamily(rec.id);
          app.changed('family');
          status.textContent = 'Photo deleted.';
        } catch {
          status.textContent = 'The photo could not be deleted.';
        }
        renderList();
      });
      return h('div', { class: 'tt-photo' }, h('img', { src: url, alt: '' }), name, del);
    }

    async function renderList() {
      const records = await listFamily();
      for (const url of thumbs) dropUrl(url);
      thumbs = [];
      list.replaceChildren(...records.map(photoRow));
      const n = records.length;
      count.textContent =
        n >= 2 ? `${n} photos. The Family game is on the home screen.` : n === 1 ? 'Add one more photo to show the Family game.' : 'Add 2 or more photos to show the Family game.';
    }
    renderList();

    return card(
      'Family photos',
      para('Photos stay on this phone. They are made smaller and kept in the app, and never sent anywhere.'),
      h('div', { class: 'tt-btns' }, add),
      file,
      draft,
      status,
      list,
      count,
    );
  }

  // ------------------------------------------------------------ progress

  function progressCard() {
    const box = h('div');
    const word = (items, id) => (items.find((i) => i.id === id) || { word: id }).word;
    const listLine = (label, items, ids) => (ids.length ? h('p', { class: 'tt-words' }, h('b', { text: `${label}: ` }), ids.map((id) => word(items, id)).join(', ')) : null);

    async function render() {
      const progress = getState().progress || {};
      const records = PACKS.some((p) => p.family) ? await listFamily() : [];
      const rows = [];
      for (const pack of PACKS) {
        if (pack.kind !== 'find') continue;
        const items = pack.family ? records.map((r) => ({ id: r.id, word: r.name })) : pack.items || [];
        if (!items.length) continue;
        const ids = items.map((i) => i.id);
        const ps = progress[pack.id] ? normalise(progress[pack.id], ids.length, pack.initial) : null;
        const sum = summary(ps, ids);
        const counts = `${sum.known.length} known · ${sum.learning.length} learning · ${sum.new.length} new`;
        rows.push(
          h(
            'div',
            { class: 'tt-prog' },
            h('div', { class: 'tt-prog-head' }, h('span', { text: pack.name }), h('span', { class: 'tt-muted', text: ps ? counts : 'Not played yet' })),
            ps ? listLine('Known', items, sum.known) : null,
            ps ? listLine('Learning', items, sum.learning) : null,
            ps ? listLine('New', items, sum.new) : null,
            ps && sum.locked.length ? h('p', { class: 'tt-words', text: `Still to come: ${sum.locked.length} more words.` }) : null,
          ),
        );
      }
      box.replaceChildren(...rows);
    }
    render();

    const reset = confirmButton('Reset progress', 'Tap again to reset', async () => {
      resetProgress();
      app.changed('progress');
      await render();
    });

    return card(
      'Progress',
      para('A word is known after three right first tries in a row. New words join in as old ones are learned.', 'tt-muted'),
      box,
      h('div', { class: 'tt-btns' }, reset),
    );
  }

  // ------------------------------------------------------------ app pinning

  function pinCard() {
    return card(
      'Keep them in the app',
      para('Samsung phones can pin one app so little fingers can’t leave it:'),
      h(
        'ol',
        {},
        h('li', { text: 'Settings > Security and privacy > More security settings > Pin app: turn it on.' }),
        h('li', { text: 'Open Tiny Taps, then Recent apps. Tap the Tiny Taps icon at the top of its card and choose Pin this app.' }),
        h('li', { text: 'To unpin: hold Back and Recents together. With swipe gestures, swipe up from the bottom and hold.' }),
      ),
    );
  }

  // ------------------------------------------------------------ about

  function aboutCard() {
    const off = app.offline();
    const offlineText = !off.supported
      ? 'Offline: needs a secure (https) address.'
      : off.controlled
        ? 'Works offline: yes, everything it needs is saved on this phone.'
        : 'Works offline: getting ready. Open it once while connected.';
    const kept = para('Storage kept safe: checking…');
    if (navigator.storage && navigator.storage.persisted) {
      Promise.all([navigator.storage.persisted(), navigator.storage.estimate ? navigator.storage.estimate() : null])
        .then(([persisted, est]) => {
          const used = est && est.usage ? ` Using about ${Math.max(1, Math.round(est.usage / 1048576))} MB.` : '';
          kept.textContent = persisted
            ? `Storage kept safe: yes.${used}`
            : `Storage kept safe: no, so the phone could clear photos if it runs very low on space.${used}`;
        })
        .catch(() => {
          kept.textContent = 'Storage kept safe: unknown.';
        });
    } else {
      kept.textContent = 'Storage kept safe: unknown.';
    }

    const status = para('', 'tt-status');
    const btns = h('div', { class: 'tt-btns' });
    const check = h('button', { class: 'tt-btn', type: 'button', id: 'tt-p-update', text: 'Check for updates' });
    const restart = h('button', { class: 'tt-btn go', type: 'button', text: 'Restart now' });
    restart.addEventListener('click', () => app.restart());
    const showReady = () => {
      status.textContent = 'A new version is ready. Restart Tiny Taps to use it.';
      if (!restart.isConnected) btns.append(restart);
    };
    check.addEventListener('click', async () => {
      check.disabled = true;
      status.textContent = 'Checking…';
      const result = await app.checkForUpdates();
      check.disabled = false;
      if (result === 'ready') showReady();
      else if (result === 'latest') status.textContent = 'This is the latest version.';
      else if (result === 'offline') status.textContent = 'Could not reach the server. Try again when connected.';
      else status.textContent = 'Updates arrive once the app has been opened from its web address.';
    });
    btns.append(check);
    if (off.updateReady) showReady();

    return card(
      'About',
      h('p', {}, h('b', { text: `Tiny Taps ${app.version}` })),
      para(offlineText),
      kept,
      para('No accounts, adverts, links out or tracking. Progress and photos stay on this phone.', 'tt-muted'),
      btns,
      status,
    );
  }

  // ------------------------------------------------------------ mount

  const body = h(
    'div',
    { class: 'tt-p-body' },
    lockedCard(),
    limitCard(),
    voiceCard(),
    talkCard(),
    soundCard(),
    gamesCard(),
    packsCard(),
    familyCard(),
    progressCard(),
    pinCard(),
    aboutCard(),
  );
  host.replaceChildren(head, body);
  host.scrollTop = 0;
  back.focus({ preventScroll: true });

  return {
    destroy() {
      for (const fn of cleanups.splice(0)) {
        try {
          fn();
        } catch {
          /* keep closing */
        }
      }
      for (const url of [...urls]) dropUrl(url);
      speech.stop();
    },
  };
}
