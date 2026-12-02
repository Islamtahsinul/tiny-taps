#!/usr/bin/env node
// Headless phone-sized browser driver for Tiny Taps QA (Node 22+, Edge or Chrome).
//
//   node tools/drive.mjs --url http://127.0.0.1:8792/ --steps steps.json [--out qa/shots]
//        [--width 384 --height 832 --dpr 1] [--landscape] [--browser edge|chrome] [--real-speech]
//        [--reduced-motion] [--clips]
//   node tools/drive.mjs --url ... --steps '[{"shot":"start.png"}]'
//
// Emulates a typical Android phone (384 x 832 CSS px, touch). Unless --real-speech is given, the page's
// speechSynthesis is replaced by a fast stub that records every line in window.__spoken
// (about 40 ms per word), so flows run quickly and tests can check what was said. The stub
// also sets window.__ttTtsOnly, so speech.js skips the recorded clips and every line goes
// through the stub. With --clips the recorded clips play at their real length (muted) and
// speech.js logs each clip line in window.__spoken too.
//
// Steps (run in order):
//   {"wait": 500}                      sleep
//   {"tap": "css selector"}            touch the centre of the first match (fails if none)
//   {"tapAt": [x, y]}                  touch at CSS px
//   {"drag": {"from": [x,y], "to": [x,y], "ms": 600, "steps": 12}}
//   {"hold": {"at": [x,y], "ms": 3200}} or {"hold": {"sel": "...", "ms": 3200}}
//   {"eval": "js expression"}          result (awaited) is recorded; {"eval": ..., "as": "name"}
//                                      fails after 30 s unless {"timeout": ms} is given (plus a
//                                      2 s grace, so Chrome's own timeout can stop a runaway
//                                      synchronous script first)
//   {"waitFor": "js expression", "timeout": 8000}   poll until truthy
//   {"shot": "name.png"}               screenshot into --out
//   {"reload": true}  {"offline": true|false}  {"rotate": "landscape"|"portrait"}
// Prints one JSON report: console errors/warnings, exceptions, CSP violations, failed
// requests, HTTP >= 400, step results. Exit code 1 if a step failed or the page threw.
// Every CDP call has a client-side timeout (an eval whose promise never settles fails its step
// instead of hanging the run).
//
// Clean-up: each run uses a fresh Chrome profile, %TEMP%\tinytaps-cdp-<pid>-XXXXXX. At the end
// the browser's whole process tree is stopped, the script waits until every process in it has
// gone, then deletes the profile, retrying for up to 15 s. If that still fails, the report gets
// a "cleanup" field. Folders left by runs that were killed or crashed are deleted at the start
// of the next run (the "swept" field), but never a folder that a live run or browser is using.

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync, readlinkSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir, constants } from 'node:os';
import { join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith('--')) continue;
  const k = argv[i].slice(2);
  const next = argv[i + 1];
  if (next !== undefined && !next.startsWith('--')) {
    args[k] = next;
    i++;
  } else args[k] = true;
}

const url = args.url || 'http://127.0.0.1:8792/';
let width = +(args.width || 384);
let height = +(args.height || 832);
if (args.landscape) [width, height] = [Math.max(width, height), Math.min(width, height)];
const dpr = +(args.dpr || 1);
const outDir = resolve(String(args.out || 'qa/shots'));
let steps = [];
if (args.steps) {
  const s = String(args.steps);
  steps = JSON.parse(s.trim().startsWith('[') ? s : readFileSync(s, 'utf8'));
}

const browsers = {
  edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
};
const exe = browsers[args.browser || 'chrome'] || browsers.chrome;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WIN = process.platform === 'win32';

// ---------------------------------------------------------------- profile clean-up helpers
// Why so careful: on Windows, Chrome's helper processes (GPU, network, crash handler) take a
// moment to die after taskkill, and a helper or the virus scanner can keep profile files open
// for a few seconds more. Node 24's rmSync doesn't really wait between its retries on Windows
// (maxRetries 20 / retryDelay 250 gives up after about 0.2 s, not 5 s), which is how profiles
// were left behind before. So this waits for the processes and retries with real sleeps.

const PREFIX = 'tinytaps-cdp-';
const STALE_MS = 10 * 60 * 1000; // folders without an owner PID in the name: delete when older
const RETRYABLE = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);

function alive(pid) {
  try {
    process.kill(pid, 0); // signal 0 only tests that the process exists
    return true;
  } catch (e) {
    return e.code === 'EPERM'; // it exists but belongs to someone else
  }
}

async function waitGone(pids, ms) {
  const until = Date.now() + ms;
  while (pids.some(alive) && Date.now() < until) await sleep(100);
}

// Deletes a folder, retrying while files are still held open. Returns null or the last error.
async function removeDir(dir, ms) {
  const until = Date.now() + ms;
  for (;;) {
    try {
      await rm(dir, { recursive: true, force: true });
      return null;
    } catch (e) {
      if (!RETRYABLE.has(e.code) || Date.now() >= until) return e;
      await sleep(250);
    }
  }
}

// True while a browser is running on this profile. On Windows, Chrome keeps <profile>/lockfile
// open without delete sharing (unlinking it fails with EBUSY); elsewhere SingletonLock is a
// symlink to "<host>-<pid>".
function browserHolds(dir) {
  if (WIN) {
    try {
      unlinkSync(join(dir, 'lockfile'));
    } catch (e) {
      return e.code !== 'ENOENT';
    }
    return false;
  }
  try {
    const m = /-(\d+)$/.exec(readlinkSync(join(dir, 'SingletonLock')));
    return !!m && alive(+m[1]);
  } catch {
    return false;
  }
}

// PIDs of chrome.exe / msedge.exe processes started with this profile. Last resort only: it
// costs a PowerShell start (about a second). The path goes in through the environment, so
// it needs no quoting.
function profileProcesses(dir) {
  const ps = "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='msedge.exe'\" | " +
    'Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($env:TT_PROFILE.ToLower()) } | ' +
    'ForEach-Object { $_.ProcessId }';
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8', windowsHide: true, timeout: 15000, env: { ...process.env, TT_PROFILE: dir },
  });
  return String(r.stdout || '').split(/\s+/).filter(Boolean).map(Number).filter((p) => p > 0 && p !== process.pid);
}

// Deletes tinytaps-cdp-* folders left by earlier runs that were killed before their own
// clean-up (killing node also kills its Chrome, but leaves the profile). A folder is skipped
// while its owner run is alive or a browser still holds it; folders without an owner PID in
// the name (older drive.mjs versions, other QA scripts) must also be older than 10 minutes.
async function sweepStale() {
  const swept = [];
  let names = [];
  try {
    names = readdirSync(tmpdir()).filter((n) => n.startsWith(PREFIX));
  } catch {
    return swept;
  }
  for (const name of names) {
    const dir = join(tmpdir(), name);
    try {
      const owner = /^tinytaps-cdp-(\d+)-/.exec(name);
      if (owner ? alive(+owner[1]) : Date.now() - statSync(dir).mtimeMs < STALE_MS) continue;
      if (browserHolds(dir)) continue;
      await rm(dir, { recursive: true, force: true });
      swept.push(name);
    } catch {
      /* gone already, or still locked: a later run tries again */
    }
  }
  return swept;
}

const swept = await sweepStale();
// The owner's PID is part of the name so a later run can tell this folder from a leftover.
const profile = mkdtempSync(join(tmpdir(), `${PREFIX}${process.pid}-`));
const proc = spawn(
  exe,
  [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-sync',
    `--window-size=${width},${height}`, '--hide-scrollbars', '--mute-audio', '--autoplay-policy=no-user-gesture-required',
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'pipe'] },
);
let stderr = '';
proc.stderr.on('data', (d) => (stderr += d.toString()));
proc.on('error', (e) => (stderr += String(e))); // e.g. browser not installed: reported, not thrown
const exited = new Promise((r) => proc.once('exit', r));

// Stops the browser and deletes its profile; resolves to null or the error that stopped the
// delete. Memoised, so a Ctrl+C during the final clean-up doesn't start a second one.
let shutdownP = null;
const shutdown = () => (shutdownP ??= (async () => {
  let tree = [];
  if (WIN && proc.pid && proc.exitCode === null) {
    // /T stops Chrome's helpers too (they outlive a plain kill on Windows). Its output names
    // each killed process first on its line: "... PID 123 (child process of PID 45) ...".
    const r = spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true });
    tree = [...String(r.stdout || '').matchAll(/^\D*?PID (\d+)/gm)].map((m) => +m[1]).filter((p) => p !== process.pid);
  } else if (!WIN) proc.kill();
  if (proc.pid) await Promise.race([exited, sleep(5000)]); // no pid: it never started
  await waitGone(tree, 5000); // TerminateProcess is asynchronous: wait until each one is gone
  let err = await removeDir(profile, 15000);
  if (err && WIN) {
    // A helper whose parent died first escapes taskkill /T; find it by its command line.
    const strays = profileProcesses(profile);
    for (const pid of strays) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    if (strays.length) {
      await waitGone(strays, 5000);
      err = await removeDir(profile, 5000);
    }
  }
  return err;
})());

// Ctrl+C or a polite kill still cleans up. (A hard kill of node also kills its Chrome through
// libuv's job object; the profile left behind is swept by the next run.)
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(sig, () => shutdown().finally(() => process.exit(128 + (constants.signals[sig] || 2))));
}

const SPEECH_STUB = `(() => {
  window.__spoken = [];
  class U { constructor(t) { this.text = t; this.onend = null; this.onerror = null; } }
  const stub = {
    speaking: false, pending: false, paused: false,
    _t: 0, _u: null,
    getVoices() { return [{ name: 'Stub UK', lang: 'en-GB', voiceURI: 'stub-uk', localService: true, default: true }]; },
    addEventListener() {}, removeEventListener() {},
    speak(u) {
      window.__spoken.push(u.text);
      this.speaking = true; this._u = u;
      const ms = 40 * String(u.text).split(/\\s+/).length;
      this._t = setTimeout(() => { this.speaking = false; this._u = null; u.onend && u.onend({}); }, ms);
    },
    cancel() { clearTimeout(this._t); const u = this._u; this._u = null; this.speaking = false; if (u && u.onerror) u.onerror({ error: 'interrupted' }); },
    pause() {}, resume() {},
  };
  Object.defineProperty(window, 'speechSynthesis', { value: stub, configurable: true });
  window.SpeechSynthesisUtterance = U;
})();`;

const CSP_HOOK = `document.addEventListener('securitypolicyviolation', (e) => console.error('CSP violation: ' + e.violatedDirective + ' ' + (e.blockedURI || '') + ' ' + (e.sourceFile || '') + ':' + (e.lineNumber || '')));`;

async function devtoolsPort() {
  const file = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 150; i++) {
    if (existsSync(file)) {
      try {
        const [port] = readFileSync(file, 'utf8').split('\n');
        if (port) return +port;
      } catch {
        /* file still locked */
      }
    }
    await sleep(100);
  }
  throw new Error('browser did not start: ' + stderr.slice(0, 400));
}

const out = { url, viewport: `${width}x${height}@${dpr}`, console: [], exceptions: [], csp: [], failedRequests: [], badResponses: [], steps: [], screenshots: [] };
if (swept.length) out.swept = swept; // leftover profiles from earlier runs, now deleted
let failed = false;

try {
  const port = await devtoolsPort();
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message));
      else res(msg.result);
    } else if (msg.method) for (const l of listeners) l(msg);
  };
  // Runtime.evaluate's own timeout does not cover awaitPromise, so race every call here.
  const send = (method, params = {}, ms = 30000) =>
    new Promise((res, rej) => {
      const i = ++id;
      const t = setTimeout(() => {
        pending.delete(i);
        rej(new Error(`${method} timed out after ${ms} ms`));
      }, ms);
      pending.set(i, { res: (v) => (clearTimeout(t), res(v)), rej: (e) => (clearTimeout(t), rej(e)) });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const reqs = new Map();
  listeners.push((m) => {
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'assert'].includes(m.params.type)) {
      const text = m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 500);
      (text.startsWith('CSP violation') ? out.csp : out.console).push({ type: m.params.type, text });
    } else if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      out.exceptions.push(((d.exception && d.exception.description) || d.text || '').slice(0, 800));
    } else if (m.method === 'Log.entryAdded' && ['error', 'warning'].includes(m.params.entry.level)) {
      const text = `${m.params.entry.text} ${m.params.entry.url || ''}`.slice(0, 500);
      (/Content Security Policy/i.test(text) ? out.csp : out.console).push({ type: `log-${m.params.entry.level}`, text });
    } else if (m.method === 'Network.requestWillBeSent') reqs.set(m.params.requestId, m.params.request.url);
    else if (m.method === 'Network.loadingFailed' && !m.params.canceled) {
      out.failedRequests.push({ url: (reqs.get(m.params.requestId) || '').slice(0, 300), error: m.params.errorText });
    } else if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) {
      out.badResponses.push({ url: m.params.response.url.slice(0, 300), status: m.params.response.status });
    }
  });
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await send('Page.enable');
  const metrics = () => send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: dpr, mobile: true,
    screenOrientation: width > height ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 },
  });
  await metrics();
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  if (args['reduced-motion']) {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  }
  await send('Emulation.setUserAgentOverride', {
    userAgent: 'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: (args['real-speech'] ? '' : SPEECH_STUB + (args.clips ? '' : 'window.__ttTtsOnly = true;')) + CSP_HOOK });

  const loaded = () => new Promise((r) => listeners.push((m) => m.method === 'Page.loadEventFired' && r()));
  let l = loaded();
  await send('Page.navigate', { url });
  await Promise.race([l, sleep(20000)]);
  await sleep(300);

  const evaluate = async (expr, ms = 30000) => {
    const r = await send('Runtime.evaluate', { expression: `(async () => (${expr}))()`, awaitPromise: true, returnByValue: true, timeout: ms }, ms + 2000);
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
    return r.result.value;
  };
  const touch = async (type, points) =>
    send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i, radiusX: 8, radiusY: 8, force: 1 })) });
  const centre = async (sel) => {
    const c = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    if (!c) throw new Error(`no element matches ${sel}`);
    return c;
  };

  for (const step of steps) {
    const rec = { step: JSON.stringify(step).slice(0, 200), ok: true };
    try {
      if (step.wait) await sleep(step.wait);
      else if (step.tap || step.tapAt) {
        const [x, y] = step.tap ? await centre(step.tap) : step.tapAt;
        await touch('touchStart', [[x, y]]);
        await sleep(60);
        await touch('touchEnd', []);
        rec.at = [Math.round(x), Math.round(y)];
      } else if (step.drag) {
        const { from, to, ms = 600, steps: n = 12 } = step.drag;
        await touch('touchStart', [from]);
        for (let i = 1; i <= n; i++) {
          await sleep(ms / n);
          await touch('touchMove', [[from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n]]);
        }
        await touch('touchEnd', []);
      } else if (step.hold) {
        const at = step.hold.sel ? await centre(step.hold.sel) : step.hold.at;
        await touch('touchStart', [at]);
        await sleep(step.hold.ms || 3200);
        await touch('touchEnd', []);
      } else if (step.eval) {
        rec.value = await evaluate(step.eval, step.timeout || 30000);
        if (step.as) rec.as = step.as;
      } else if (step.waitFor) {
        const until = Date.now() + (step.timeout || 8000);
        let v;
        while (!(v = await evaluate(step.waitFor))) {
          if (Date.now() > until) throw new Error(`timed out waiting for ${step.waitFor}`);
          await sleep(100);
        }
        rec.value = v;
      } else if (step.shot) {
        mkdirSync(outDir, { recursive: true });
        const shot = await send('Page.captureScreenshot', { format: 'png' });
        const p = join(outDir, step.shot);
        writeFileSync(p, Buffer.from(shot.data, 'base64'));
        out.screenshots.push(p);
      } else if (step.reload) {
        l = loaded();
        await send('Page.reload', { ignoreCache: false });
        await Promise.race([l, sleep(20000)]);
        await sleep(300);
      } else if ('offline' in step) {
        await send('Network.emulateNetworkConditions', { offline: !!step.offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      } else if (step.rotate) {
        const land = step.rotate === 'landscape';
        [width, height] = land ? [Math.max(width, height), Math.min(width, height)] : [Math.min(width, height), Math.max(width, height)];
        await metrics();
        await sleep(300);
      } else throw new Error('unknown step');
    } catch (e) {
      rec.ok = false;
      rec.error = String(e.message || e).slice(0, 400);
      failed = true;
    }
    out.steps.push(rec);
  }
  ws.close();
} catch (err) {
  out.fatal = String((err && err.stack) || err);
  failed = true;
} finally {
  const err = await shutdown();
  // Same wording as before (qa/integration/run.mjs matches "profile not deleted: <path>").
  if (err) out.cleanup = `profile not deleted: ${profile} (${err.code || err.message}); the next drive.mjs run deletes it`;
}
console.log(JSON.stringify(out, null, 2));
process.exit(failed || out.exceptions.length ? 1 : 0);
