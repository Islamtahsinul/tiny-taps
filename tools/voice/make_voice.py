"""Record the app's voice: one clip per fixed line, in one natural British voice.

    <python with numpy + soundfile> -I tools/voice/make_voice.py [--dry-run] [--only-new]
        [--env PATH] [--cache DIR] [--voice en-GB-MaisieNeural] [--name Maisie]

Run from the project root. The lines come from tools/voice/lines.mjs (`lines()`), and the noise
spellings from web/js/speech.js (`SAY_AS`); both are read through Node, so nothing is copied.

Each line's audio is fetched once from Azure AI Speech and kept in a cache outside the repo
(default ~/tts-tools/cache/<voice>/), keyed by voice + spoken text, so a re-run only sends
lines that are new or changed. Lines are sent in batches with long pauses between them, and the
reply is cut at those pauses; a batch that doesn't cut into exactly its line count is re-sent
one line per request. Only the app's fixed lines are ever sent: family names are typed on the
phone and never reach this tool.

Writes:
  web/voice/<id>.ogg   Ogg Opus, 24 kHz mono, silence trimmed (id = sha1 of the line, 10 hex)
  web/js/voicebank.js  { line: file } for speech.js
  web/sw.js            the ASSETS list, so the clips are cached for offline play
and deletes clips that no line uses any more.

The Azure key is read from an env file (default ~/tts-tools/azure-speech.env) with
AZURE_SPEECH_KEY=... and AZURE_SPEECH_REGION=...; it is never printed or written anywhere.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from xml.sax.saxutils import escape

import numpy as np
import soundfile as sf

ROOT = os.getcwd()
WEB = os.path.join(ROOT, "web")
VOICE_DIR = os.path.join(WEB, "voice")
SR = 24000
FORMAT = "riff-24khz-16bit-mono-pcm"
BATCH = 20  # lines per request
GAP_MS = 1600  # pause between lines in a batch (sentence pauses are ~0.3-0.6 s)
MIN_CUT_MS = 1100  # a silence this long is a cut between lines
PACE_S = 3.5  # seconds between requests (the free tier allows about 20 a minute)
LEAD_MS, TAIL_MS = 30, 120  # silence kept around each clip
OPUS_LEVEL = 0.94  # libsndfile compression level: about 24 kbps, plenty for speech


def fail(msg: str) -> None:
    print(f"make_voice: {msg}", file=sys.stderr)
    sys.exit(1)


def node_json(code: str):
    r = subprocess.run(["node", "--input-type=module", "-e", code], cwd=ROOT, capture_output=True, text=True, encoding="utf-8")
    if r.returncode != 0:
        fail(f"node failed:\n{r.stderr[-1500:]}")
    return json.loads(r.stdout)


def load_inputs():
    data = node_json(
        "import { lines } from './tools/voice/lines.mjs';"
        "import { SAY_AS } from './web/js/speech.js';"
        "console.log(JSON.stringify({ lines: lines(), sayAs: SAY_AS }));"
    )
    lines = data["lines"]
    if not lines or len(set(lines)) != len(lines):
        fail("lines() returned nothing or duplicates")
    return lines, data["sayAs"]


def spoken(text: str, say_as: dict) -> str:
    def sub(m):
        w = m.group(0)
        r = say_as.get(w.lower())
        if not r:
            return w
        return r[0].upper() + r[1:] if w[0].isupper() else r
    return re.sub(r"[A-Za-z']+", sub, text)


def clip_id(line: str) -> str:
    return hashlib.sha1(line.encode("utf-8")).hexdigest()[:10]


def cache_key(voice: str, text: str) -> str:
    return hashlib.sha1(f"{voice}\n{FORMAT}\n{text}".encode("utf-8")).hexdigest()


def read_env(path: str) -> tuple[str, str]:
    if not os.path.isfile(path):
        fail(f"no key file at {path} (see the docstring)")
    vals = {}
    with open(path, encoding="utf-8-sig") as f:
        for raw in f:
            line = raw.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                vals[k.strip()] = v.strip().strip('"').strip("'")
    key, region = vals.get("AZURE_SPEECH_KEY", ""), vals.get("AZURE_SPEECH_REGION", "")
    if not key or key.startswith("<") or not re.fullmatch(r"[a-z0-9]+", region or ""):
        fail(f"{path} needs AZURE_SPEECH_KEY=<key> and AZURE_SPEECH_REGION=<region, e.g. uksouth>")
    return key, region


def synth(key: str, region: str, voice: str, texts: list[str]) -> np.ndarray:
    body = "".join(
        escape(t) + (f'<break time="{GAP_MS}ms"/>' if i < len(texts) - 1 else "") for i, t in enumerate(texts)
    )
    ssml = (
        '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-GB">'
        f'<voice name="{voice}">{body}</voice></speak>'
    )
    req = urllib.request.Request(
        f"https://{region}.tts.speech.microsoft.com/cognitiveservices/v1",
        data=ssml.encode("utf-8"),
        method="POST",
        headers={
            "Ocp-Apim-Subscription-Key": key,
            "Content-Type": "application/ssml+xml",
            "X-Microsoft-OutputFormat": FORMAT,
            "User-Agent": "tinytaps-voice-tool",
        },
    )
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                audio, sr = sf.read(io.BytesIO(r.read()), dtype="float32")
            if sr != SR:
                fail(f"unexpected sample rate {sr}")
            return audio if audio.ndim == 1 else audio[:, 0]
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504):
                wait = float(e.headers.get("Retry-After") or 0) or 10 * (attempt + 1)
                print(f"  HTTP {e.code}, retrying in {wait:.0f} s", flush=True)
                time.sleep(wait)
                continue
            if e.code in (401, 403):
                fail(f"Azure refused the key (HTTP {e.code}); check the key and region in the env file")
            fail(f"Azure HTTP {e.code}: {e.read()[:300]!r}")
        except urllib.error.URLError as e:
            print(f"  network error ({e.reason}), retrying", flush=True)
            time.sleep(5 * (attempt + 1))
    fail("Azure kept failing; try again later")


def silent_runs(audio: np.ndarray) -> list[tuple[int, int]]:
    """(start, end) sample ranges of silence, from 10 ms frame energies."""
    hop = SR // 100
    n = len(audio) // hop
    if n == 0:
        return []
    frames = audio[: n * hop].reshape(n, hop)
    rms = np.sqrt((frames**2).mean(axis=1) + 1e-12)
    quiet = rms < max(1e-4, rms.max() * 10 ** (-42 / 20))
    runs, start = [], None
    for i, q in enumerate(quiet):
        if q and start is None:
            start = i
        elif not q and start is not None:
            runs.append((start * hop, i * hop))
            start = None
    if start is not None:
        runs.append((start * hop, n * hop))
    return runs


def trim(seg: np.ndarray) -> np.ndarray:
    runs = silent_runs(seg)
    a, b = 0, len(seg)
    if runs and runs[0][0] == 0:
        a = runs[0][1]
    if runs and runs[-1][1] >= len(seg) - SR // 100:
        b = runs[-1][0]
    a = max(0, a - SR * LEAD_MS // 1000)
    b = min(len(seg), b + SR * TAIL_MS // 1000)
    return seg[a:b]


def plausible(seg: np.ndarray, text: str) -> bool:
    # a clip's length per letter must look like speech, so a wrong cut can't shift lines
    per_char = len(seg) / SR / max(4, len(text))
    return 0.02 <= per_char <= 0.3


def split(audio: np.ndarray, count: int) -> list[np.ndarray] | None:
    if count == 1:
        return [trim(audio)]
    runs = silent_runs(audio)
    inner = [r for r in runs if r[0] > 0 and r[1] < len(audio)]
    long = [r for r in inner if (r[1] - r[0]) * 1000 // SR >= MIN_CUT_MS]
    if len(long) != count - 1:
        return None
    cuts, prev = [], 0
    for s, e in long:
        cuts.append(audio[prev : (s + e) // 2])
        prev = (s + e) // 2
    cuts.append(audio[prev:])
    segs = [trim(c) for c in cuts]
    return segs if all(len(s) > SR // 10 for s in segs) else None


def encode(seg: np.ndarray) -> bytes:
    peak = float(np.abs(seg).max()) or 1.0
    if peak > 0.97:
        seg = seg * (0.97 / peak)
    b = io.BytesIO()
    sf.write(b, seg.astype(np.float32), SR, format="OGG", subtype="OPUS", compression_level=OPUS_LEVEL)
    return b.getvalue()


def write_bank(voice: str, name: str, clips: dict[str, str]) -> None:
    body = ",\n".join(f"  {json.dumps(k, ensure_ascii=False)}: {json.dumps(v)}" for k, v in sorted(clips.items()))
    src = (
        "// GENERATED by tools/voice/make_voice.py - do not edit by hand.\n"
        "// The recorded voice: each fixed line the app says, mapped to its clip under web/voice/.\n"
        "// Lines that are not here (family names) use the phone's own voice.\n\n"
        f"export const VOICE = {{ name: {json.dumps(name)}, id: {json.dumps(voice)}, dir: 'voice/' }};\n\n"
        f"export const CLIPS = {{\n{body}{',' if body else ''}\n}};\n"
    )
    with open(os.path.join(WEB, "js", "voicebank.js"), "w", encoding="utf-8", newline="\n") as f:
        f.write(src)


def write_assets() -> None:
    files = []
    for dp, _dirs, fns in os.walk(WEB):
        for fn in fns:
            rel = os.path.relpath(os.path.join(dp, fn), WEB).replace(os.sep, "/")
            if rel != "sw.js":
                files.append(rel)
    entries = ["./"] + sorted(files)
    path = os.path.join(WEB, "sw.js")
    src = open(path, encoding="utf-8").read()
    block = "const ASSETS = [\n" + "".join(f"  '{e}',\n" for e in entries) + "];"
    new, n = re.subn(r"^const ASSETS = \[[\s\S]*?^\];", lambda _m: block, src, count=1, flags=re.M)
    if n != 1:
        fail("could not find `const ASSETS = [...]` in web/sw.js")
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(new)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--dry-run", action="store_true", help="count and plan only; send nothing, write nothing")
    ap.add_argument("--env", default=os.path.expanduser("~/tts-tools/azure-speech.env"))
    ap.add_argument("--cache", default=None)
    ap.add_argument("--voice", default="en-GB-MaisieNeural")
    ap.add_argument("--name", default="Maisie")
    a = ap.parse_args()
    if not os.path.isfile(os.path.join(ROOT, "web", "sw.js")):
        fail("run from the project root")
    cache = a.cache or os.path.expanduser(f"~/tts-tools/cache/{a.voice}")

    lines, say_as = load_inputs()
    todo = {}  # cache key -> spoken text
    plan = []  # (line, cache key)
    for line in lines:
        text = spoken(line, say_as)
        ck = cache_key(a.voice, text)
        plan.append((line, ck))
        if not os.path.isfile(os.path.join(cache, ck + ".wav")):
            todo[ck] = text
    chars = sum(len(t) for t in todo.values())
    ids = [clip_id(l) for l in lines]
    if len(set(ids)) != len(ids):
        fail("two lines share a clip id; lengthen the id")
    print(f"{len(lines)} lines, {len(todo)} to record ({chars} characters, about {-(-len(todo) // BATCH)} requests)")
    if a.dry_run:
        return 0

    if todo:
        key, region = read_env(a.env)
        os.makedirs(cache, exist_ok=True)
        items = list(todo.items())
        for i in range(0, len(items), BATCH):
            batch = items[i : i + BATCH]
            print(f"  batch {i // BATCH + 1}/{-(-len(items) // BATCH)}: {len(batch)} lines", flush=True)
            segs = split(synth(key, region, a.voice, [t for _k, t in batch]), len(batch))
            time.sleep(PACE_S)
            if segs is not None and not all(plausible(sg, t) for sg, (_k, t) in zip(segs, batch)):
                segs = None
            if segs is None:
                print("    the batch didn't cut cleanly; sending its lines one by one", flush=True)
                segs = []
                for _k, t in batch:
                    segs.append(split(synth(key, region, a.voice, [t]), 1)[0])
                    time.sleep(PACE_S)
            for (ck, _t), seg in zip(batch, segs):
                sf.write(os.path.join(cache, ck + ".wav"), seg, SR, subtype="PCM_16")

    os.makedirs(VOICE_DIR, exist_ok=True)
    clips, keep, total = {}, set(), 0
    for line, ck in plan:
        fn = clip_id(line) + ".ogg"
        # the Ogg encoder picks a random stream serial, so keep each encoding in the cache:
        # re-runs then copy identical bytes and the site bundle stays reproducible
        enc = os.path.join(cache, f"{ck}-q{OPUS_LEVEL}.ogg")
        if not os.path.isfile(enc):
            seg, _sr = sf.read(os.path.join(cache, ck + ".wav"), dtype="float32")
            with open(enc, "wb") as f:
                f.write(encode(seg))
        data = open(enc, "rb").read()
        out = os.path.join(VOICE_DIR, fn)
        if not os.path.isfile(out) or open(out, "rb").read() != data:
            with open(out, "wb") as f:
                f.write(data)
        clips[line] = fn
        keep.add(fn)
        total += len(data)
    stale = [fn for fn in os.listdir(VOICE_DIR) if fn not in keep]
    for fn in stale:
        os.remove(os.path.join(VOICE_DIR, fn))
    write_bank(a.voice, a.name, clips)
    write_assets()
    print(f"wrote {len(clips)} clips ({total / 1e6:.1f} MB), removed {len(stale)} stale; updated voicebank.js and sw.js ASSETS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
