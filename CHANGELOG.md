# Changelog

## 1.1.0 (27 Nov 2026), first public release

This public copy ships **without recorded voice clips**: every line is spoken by the phone's own offline voice. `tools/voice/make_voice.py` can record your own (see README).

### Voice and music

- Optional recorded voice: `tools/voice/make_voice.py` records every fixed line the app says once (about 1,000 lines) and the app caches the clips for offline play. A clip that can't play falls back to the phone's voice for that line, so nothing is ever silent. Family names are always said by the phone's own voice.
- Noise words a speech engine reads letter by letter get a spoken spelling (the drill's "Brrr" is said "Burrr"); the caption keeps the fun spelling.
- Speaking speed is now normal (1.0) by default; the grown-ups' slider still changes it.
- **Music:** soft toy-instrument tunes made in the app (no audio files): Twinkle Twinkle on a music box at Home, Row, Row, Row Your Boat on a xylophone in Car Wash, the Digger March on a marimba in Dig Site, Floating Bubbles on a kalimba, and the Sleepy Stars lullaby (twice, then fading away) at Sleep. The music dips under every spoken line and comes back gently; the word games and the grown-ups' area stay quiet. Grown-ups get a Music switch and a volume.

### Privacy and security

- The phone's own voice only ever uses on-device voices: voices that need the internet are never offered or chosen, so a family name can't leave the phone.
- `web/index.html` carries the Content-Security-Policy as a meta tag, for static hosts that can't send headers.
- `tests/serve.test.mjs` runs the dev server's self-test in `node --test`.

### Tools

- `tools/qa.mjs` plays the app end to end (two taps on the house, the pack name said first, the wind-down at the time limit).
- `tools/drive.mjs`: per-call timeouts, a clean browser shutdown, `--reduced-motion` and `--clips` (play recorded clips at their real length).
- `/_harness/voice.html` plays every recorded line; `/_harness/music.html` auditions the tunes and instruments. The offline cache never serves harness pages old files.

## 1.0.0 (26 Nov 2026)

First version.

### Games

- **Car wash:** choose a vehicle out of three, then scrub the mud, rinse the foam and tap five sparkles while the game counts out loud. Taps alone finish every step (two taps clear a mud splat; rubbing is a bonus). The wheels always get muddy, for "Wash the wheels!".
- **Dig site:** each tap runs one scoop into the truck, counted out loud. A tap during a scoop queues one more, and a tap during the swing back turns the arm straight round. A full truck drives off with a star and a new one reverses in ("Beep, beep, beep!").
- **Bubbles:** pop rising bubbles and hear what was inside. Every 10 pops a golden bubble brings "Hooray!" and a star.
- **"Where's the ...?"** in 9 packs: Diggers, Tools, Things that go, Animals, Colours, Shapes, Food, My things and Family (2 or more photos). The first visit shows the words, then rounds of 2 to 4 pictures. A learning model starts with 3 words and brings in new ones as old ones are learned.
  - A right answer brings praise, the word's fun line and, every 3rd time by default, talking practice: "Can you say digger?", a 4-second pause with a breathing picture and a soft chime, then "Digger!".
  - A wrong tap names what was tapped ("That's the tractor."), asks again and points at the answer from the first miss. There is no "wrong" sound.
- Stars for every round, wash, truck and golden bubble; a celebration every 5 stars.

### Platform

- Start screen, Home grid of pack tiles that fits portrait and landscape without scrolling. A Home tap says the pack's name.
- The house leaves a game only on a clean tap followed by a second tap within 3 seconds (the first one makes it wiggle). Android Back works the same way.
- Session limit (10 minutes by default; Off/5/10/15/20/30). At the limit play winds down: Sleep comes after the next star, after 2 more minutes at most, or at once at Home. Sleep stays locked across reloads until a grown-up unlocks it, or for 60 minutes.
- Grown-ups' area behind a 3-second hold on the gear: time limit, "Rest time now", "5 more minutes", voice picker and speed, talking practice, captions, volume, vibration, packs, family photos (resized and kept on the phone), progress and reset, app-pinning steps, version and update check.
- Captions of every spoken line for the grown-up, placed clear of the game and Home tiles.
- Installable PWA with a service worker that caches every app file; fully offline after the first visit. Wake lock while playing; long-press, zoom and pull-to-refresh blocked.
- Reduced-motion support throughout.

### Known limits

- Phone speech voices differ: pick a good offline British English voice in the phone's text-to-speech settings.
