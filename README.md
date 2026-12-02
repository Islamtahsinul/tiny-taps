# Tiny Taps

**A gentle first-words game for toddlers who love diggers, car washes and tools.** Every tap names something out loud, then the game pauses so the child can try the word. There are no fail states, no buzzers and no timers: a wrong tap is still a lesson.

![Tiny Taps on a phone: the home screen with big picture tiles for Car wash, Dig site, Bubbles and the word packs](docs/images/home.png)

## What is it?

A small offline game for a phone, for toddlers (around two) who are learning to speak English. The voice and spellings are British English. It's installed from the browser to the phone's home screen and works with no internet after the first visit.

- **Play:** Car wash (scrub, rinse, shine and count the sparkles), Dig site (count the scoops into the truck) and Bubbles (pop and name).
- **"Where's the ...?"** word packs: Diggers, Tools, Things that go, Animals, Colours, Shapes, Food, My things and Family (photos added by a grown-up, kept on the phone). A learning model starts with 3 words and brings in new ones as the old ones are learned.
- **Talking practice:** "Can you say digger?", then a pause long enough for a small child to try.
- **Grown-ups' area:** hold the gear for 3 seconds. Time limit (10 minutes by default, then a calm "all done" screen that stays locked), voice and speed, talking practice, captions, packs, family photos and progress.
- **Private:** no accounts, no analytics, no ads, no links out. The pictures are its own drawings and the phone's emoji, the sounds and music are made in the app, and the voice is the phone's own text-to-speech. Family photos never leave the phone.

## What it looks like

| Car wash | Where's the ...? |
|---|---|
| ![A digger in the car wash, being scrubbed with a sponge: foam and mud splats on its tracks](docs/images/carwash.png) | ![Two big pictures to choose from, a tractor and a digger, with "Can you find the digger?" underneath](docs/images/find.png) |

## Try it

**On a phone, nothing to install:** [islamtahsinul.github.io/tiny-taps](https://islamtahsinul.github.io/tiny-taps/)

1. Open the link in Chrome (Android) or Safari (iPhone).
2. Add it to the home screen: Chrome menu ⋮ → **Add to home screen**, or Safari share button → **Add to Home Screen**.
3. Open it from the home screen and tap the big play button. After this first visit it works offline.
4. Set it up for your child: hold the gear (top corner) for 3 seconds to open the grown-ups' area.

Tip: in the phone's settings, pick a good offline British English voice (on Android: Settings → Text-to-speech output). The game only uses voices that work offline.

**On your own computer** (for trying it out or changing it):

1. Install [Python](https://www.python.org/) 3.10 or newer.
2. Click the green **Code** button on this page, then **Download ZIP**, and unzip it.
3. Double-click `run.bat` (Windows), or run `python serve.py` in the folder. It opens `http://127.0.0.1:8792/`.

Use the browser's phone view (in Chrome: F12, then the phone icon, about 384 x 832) for the real feel.

---

## Technical details

A static PWA: plain JavaScript ES modules, no build step and no dependencies. Everything the phone needs is in `web/`.

| Path | What |
|---|---|
| `web/` | The app: `index.html`, `js/` (games, learning model, speech, music), `css/`, `icons/`, `sw.js` (offline cache), `manifest.json` |
| `serve.py` | Local dev server: 127.0.0.1 only, production security headers, Host check, GET/HEAD only, strict path mapping, `--self-test` |
| `tests/` | `node --test "tests/*.test.mjs"` (Node 22+) |
| `tools/qa.mjs` | Plays the real app end to end in headless Chrome or Edge, portrait and landscape |
| `tools/drive.mjs` | Headless phone driver used by the QA script (see the top of the file) |
| `tools/harness/` | Dev pages for one game, the art sheet and the music (`/_harness/?game=digsite`) |
| `tools/voice/` | Optional: record your own voice clips (see below) |

```
node --test "tests/*.test.mjs"
python -B serve.py --self-test
node tools/qa.mjs
```

### Host it yourself

Serve the `web/` folder from any static web host over **HTTPS** (the offline cache and "add to home screen" need HTTPS). `web/index.html` carries a Content-Security-Policy meta tag. If your host can send headers, send the same ones as `serve.py` (`HEADERS` near the top), which adds `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, a locked-down `Permissions-Policy` and `Cross-Origin-Opener-Policy`.

When you change any file in `web/`, bump the version in `VERSION`, `web/sw.js` and `web/js/main.js` (the tests check they match) so phones pick up the new files.

### A recorded voice (optional)

By default every line is spoken by the phone's own offline voice. `tools/voice/make_voice.py` can record every fixed line once with an Azure AI Speech neural voice and ship the clips with the app (`web/voice/*.ogg`, `web/js/voicebank.js`). You need your own Azure Speech key in an env file (`AZURE_SPEECH_KEY=...` and `AZURE_SPEECH_REGION=...`, default `~/tts-tools/azure-speech.env`, or `--env PATH`), plus Python with `numpy` and `soundfile`. Only the game's fixed lines are sent; family names are always said by the phone's own voice. Check the speech service's terms before you publish recorded clips.

Code comments sometimes refer to sections of the original design notes ("CONTRACT 8.1", "BRIEF D-04"); those notes aren't part of this repo.

## Licence

MIT, see `LICENSE`.
