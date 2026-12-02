// QA conformance tests (node --test "tests/*.test.mjs"). Static checks over web/ and the dev
// server, so a CSP or offline mistake fails here before anyone opens a browser:
// - no style="" attributes and no inline on*= handlers: in HTML, and in markup strings in JS
//   (SVG included), plus no setAttribute('style' | 'on...'), inline <script>/<style> or
//   javascript: URLs (CONTRACT 0.1, BRIEF D-10)
// - no external http(s) or protocol-relative URLs in web/ outside comments; the XML namespace
//   names (http://www.w3.org/2000/svg ...) are identifiers, never fetched (CONTRACT 0.2)
// - no fetch / XMLHttpRequest / WebSocket / EventSource / sendBeacon / eval / new Function in
//   web/js (sw.js is outside web/js: its cache-first fetch is the one allowed network call)
// - the CSP (and the other security headers) in serve.py equal deploy/Caddyfile's (skipped with
//   a message when there is no Caddyfile) (BRIEF D-10)
// - every import in web/js is relative and resolves to a real file, with exact letter case (most
//   web hosts' file systems are case-sensitive even where Windows isn't)
// - every file in web/ is in sw.js ASSETS (and every ASSETS entry exists), so offline play
//   has everything (CONTRACT 6.10)
// Browser behaviour is checked end to end by tools/qa.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'web');
const CADDYFILE = join(ROOT, 'deploy', 'Caddyfile');
const read = (abs) => readFileSync(abs, 'utf8');
const rel = (abs) => relative(ROOT, abs).split(sep).join('/');

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out.sort();
}

const webFiles = walk(WEB);
const ofType = (...exts) => webFiles.filter((f) => exts.some((e) => f.toLowerCase().endsWith(e)));
const jsFiles = ofType('.js', '.mjs');
const htmlFiles = ofType('.html', '.htm');
const cssFiles = ofType('.css');
const jsonFiles = ofType('.json', '.webmanifest');
const svgFiles = ofType('.svg');
const webJs = jsFiles.filter((f) => rel(f).startsWith('web/js/'));

// 1-based line number of a character offset
const lineAt = (src, i) => src.slice(0, i).split('\n').length;

// ---------------------------------------------------------------- a small JS lexer
// Splits a source into string literals (template text with ${} holes), code without comments
// (strings kept, for import specifiers) and code without comments or strings (for API use).
// Regex literals are told apart from division by the token before the slash.

const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);

export function lexJs(src) {
  const strings = []; // { text, line }
  let noComments = '';
  let codeOnly = '';
  const tpls = []; // open template literals: { text, line, depth }
  let inTpl = false;
  let prev = ''; // last significant code character
  let word = ''; // last identifier, for `return /re/`
  const regexOk = () => !prev || '(,=:[!&|?{};+-*%<>~^'.includes(prev) || (/[\w$]/.test(prev) && REGEX_AFTER_WORD.has(word));
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (inTpl) {
      const t = tpls[tpls.length - 1];
      if (c === '\\') {
        t.text += src.slice(i, i + 2);
        noComments += src.slice(i, i + 2);
        i += 2;
      } else if (c === '`') {
        strings.push({ text: t.text, line: t.line });
        tpls.pop();
        inTpl = false;
        noComments += c;
        codeOnly += '``';
        prev = '`';
        word = '';
        i++;
      } else if (c === '$' && d === '{') {
        t.text += '${}';
        t.depth = 0;
        inTpl = false;
        noComments += '${';
        codeOnly += '`${';
        prev = '{';
        i += 2;
      } else {
        t.text += c;
        noComments += c;
        i++;
      }
      continue;
    }
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      const nl = src.slice(i, stop).replace(/[^\n]/g, '');
      noComments += nl || ' ';
      codeOnly += nl || ' ';
      i = stop;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let text = '';
      while (j < n && src[j] !== c && src[j] !== '\n') {
        if (src[j] === '\\') {
          text += src.slice(j, j + 2);
          j += 2;
        } else text += src[j++];
      }
      strings.push({ text, line: lineAt(src, i) });
      noComments += src.slice(i, j + 1);
      codeOnly += c + c;
      prev = c;
      word = '';
      i = j + 1;
      continue;
    }
    if (c === '`') {
      tpls.push({ text: '', line: lineAt(src, i), depth: 0 });
      inTpl = true;
      noComments += c;
      i++;
      continue;
    }
    if (c === '/' && regexOk()) {
      let j = i + 1;
      let cls = false;
      while (j < n && src[j] !== '\n') {
        const ch = src[j];
        if (ch === '\\') j += 2;
        else {
          if (ch === '[') cls = true;
          else if (ch === ']') cls = false;
          else if (ch === '/' && !cls) break;
          j++;
        }
      }
      j++;
      while (j < n && /[a-z]/i.test(src[j])) j++;
      noComments += src.slice(i, j);
      codeOnly += '/re/';
      prev = ')'; // a regex is a value: a slash after it divides
      word = '';
      i = j;
      continue;
    }
    if (tpls.length && c === '{') tpls[tpls.length - 1].depth++;
    if (tpls.length && c === '}') {
      const t = tpls[tpls.length - 1];
      if (t.depth === 0) {
        inTpl = true; // back into the template's text
        noComments += c;
        codeOnly += '}`';
        i++;
        continue;
      }
      t.depth--;
    }
    if (/[\w$]/.test(c)) {
      let j = i;
      while (j < n && /[\w$]/.test(src[j])) j++;
      word = src.slice(i, j);
      noComments += word;
      codeOnly += word;
      prev = src[j - 1];
      i = j;
      continue;
    }
    if (!/\s/.test(c)) {
      prev = c;
      word = '';
    }
    noComments += c;
    codeOnly += c;
    i++;
  }
  return { strings, noComments, codeOnly };
}

const lexed = new Map(jsFiles.map((f) => [f, lexJs(read(f))]));
const stripHtmlComments = (s) => s.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
const stripCssComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));

test('the JS lexer tells strings, comments, templates and regexes apart', () => {
  const src = [
    "const a = '<b style=\"x\">'; // not a 'string' here",
    '/* block "comment" */ const b = `t ${c ? "in" : `nest ${d}`} end`;',
    'const r = /https?:\\/\\/x"y/g, q = a / 2 / 3;',
    "if (x) return /'/.test(y);",
  ].join('\n');
  const { strings, codeOnly, noComments } = lexJs(src);
  assert.deepEqual(strings.map((s) => s.text).sort(), ['<b style="x">', 'in', 'nest ${}', 't ${} end'].sort());
  assert.ok(strings.some((s) => s.text === '<b style="x">'));
  assert.ok(strings.some((s) => s.text === 't ${} end'));
  assert.ok(strings.some((s) => s.text === 'nest ${}'));
  assert.ok(!strings.some((s) => /string|comment|https/.test(s.text)), 'comments and regexes are not strings');
  assert.ok(!/comment|style/.test(codeOnly), 'code without comments or strings');
  assert.ok(/q = a \/ 2 \/ 3/.test(codeOnly), 'division stays code');
  assert.ok(noComments.includes("'<b style=\"x\">'") && !noComments.includes('block'), 'strings kept, comments gone');
});

// ---------------------------------------------------------------- CSP: style and handlers

// An attribute named style or on<event> inside markup: `<g style="..">`, `' onload=x'`.
const STYLE_ATTR = /(^|[\s"'/])style\s*=/i;
const HANDLER_ATTR = /(^|[\s"'/])on[a-z]+\s*=/i;
const JS_URL = /javascript\s*:/i;

test('no style="" attributes or inline on*= handlers in web/ HTML', () => {
  assert.ok(htmlFiles.length >= 1, 'web/ has its HTML page');
  const bad = [];
  for (const f of [...htmlFiles, ...svgFiles]) {
    const src = stripHtmlComments(read(f));
    for (const m of src.matchAll(/<[a-zA-Z][^>]*>/g)) {
      const tag = m[0];
      if (/\sstyle\s*=/i.test(tag)) bad.push(`${rel(f)}:${lineAt(src, m.index)} style attribute: ${tag.slice(0, 80)}`);
      if (/\son[a-z]+\s*=/i.test(tag)) bad.push(`${rel(f)}:${lineAt(src, m.index)} inline handler: ${tag.slice(0, 80)}`);
      if (/\s(href|src|action|formaction)\s*=\s*["']?\s*javascript:/i.test(tag)) bad.push(`${rel(f)}:${lineAt(src, m.index)} javascript: URL`);
    }
    for (const m of src.matchAll(/<style[\s>]/gi)) bad.push(`${rel(f)}:${lineAt(src, m.index)} <style> block (style-src 'self' blocks it)`);
    for (const m of src.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (!/\ssrc\s*=/i.test(m[1]) || m[2].trim()) bad.push(`${rel(f)}:${lineAt(src, m.index)} inline <script> (script-src 'self' blocks it)`);
    }
  }
  assert.deepEqual(bad, []);
});

test('no style="" attributes or inline on*= handlers in markup strings in web/ JS', () => {
  const bad = [];
  for (const f of jsFiles) {
    const { strings, noComments } = lexed.get(f);
    for (const s of strings) {
      if (STYLE_ATTR.test(s.text)) bad.push(`${rel(f)}:${s.line} style attribute in a string: ${s.text.slice(0, 90)}`);
      if (HANDLER_ATTR.test(s.text)) bad.push(`${rel(f)}:${s.line} inline handler in a string: ${s.text.slice(0, 90)}`);
      if (JS_URL.test(s.text)) bad.push(`${rel(f)}:${s.line} javascript: URL in a string`);
      if (/<script[\s>]/i.test(s.text)) bad.push(`${rel(f)}:${s.line} <script> in markup`);
      if (/<style[\s>]/i.test(s.text)) bad.push(`${rel(f)}:${s.line} <style> in markup`);
    }
    // the same attributes set from code are blocked (or inline) just the same
    for (const m of noComments.matchAll(/\.setAttribute(?:NS)?\s*\(\s*(?:[^,()]*,\s*)?(['"`])\s*(style|on[a-z]+)\s*\1/gi)) {
      bad.push(`${rel(f)}:${lineAt(noComments, m.index)} setAttribute('${m[2]}')`);
    }
  }
  assert.deepEqual(bad, []);
});

// ---------------------------------------------------------------- no network

// XML namespace names: identifiers in markup and createElementNS, never fetched.
const NAMESPACE = /^http:\/\/www\.w3\.org\/(2000\/svg|1999\/xlink|1999\/xhtml|XML\/1998\/namespace|2000\/xmlns\/?)$/;
const URL_RE = /\bhttps?:\/\/[^\s"'`)<>\\]+/gi;

function externalUrls(text) {
  return [...text.matchAll(URL_RE)].map((m) => m[0].replace(/[.,;]+$/, '')).filter((u) => !NAMESPACE.test(u));
}

test('no external http(s) URLs in web/ outside comments', () => {
  const bad = [];
  for (const f of jsFiles) {
    for (const s of lexed.get(f).strings) for (const u of externalUrls(s.text)) bad.push(`${rel(f)}:${s.line} ${u}`);
  }
  for (const f of [...htmlFiles, ...svgFiles]) {
    const src = stripHtmlComments(read(f));
    for (const u of externalUrls(src)) bad.push(`${rel(f)} ${u}`);
    for (const m of src.matchAll(/\s(?:src|href|srcset|action|poster|data)\s*=\s*["']?\s*\/\/[^\s"'>]+/gi)) bad.push(`${rel(f)}:${lineAt(src, m.index)} protocol-relative URL ${m[0].trim()}`);
  }
  for (const f of cssFiles) {
    const src = stripCssComments(read(f));
    for (const u of externalUrls(src)) bad.push(`${rel(f)} ${u}`);
    for (const m of src.matchAll(/url\(\s*["']?\s*\/\//gi)) bad.push(`${rel(f)}:${lineAt(src, m.index)} protocol-relative url()`);
    for (const m of src.matchAll(/@import\b/gi)) bad.push(`${rel(f)}:${lineAt(src, m.index)} @import (index.html links every stylesheet)`);
  }
  for (const f of jsonFiles) for (const u of externalUrls(read(f))) bad.push(`${rel(f)} ${u}`);
  assert.deepEqual(bad, []);
});

test('no fetch, XMLHttpRequest, WebSocket, eval or new Function in web/js', () => {
  assert.ok(webJs.length >= 10, 'web/js has the app modules');
  const FORBIDDEN = [
    [/\bfetch\s*\(/g, 'fetch('],
    [/\bXMLHttpRequest\b/g, 'XMLHttpRequest'],
    [/\bWebSocket\b/g, 'WebSocket'],
    [/\bWebTransport\b/g, 'WebTransport'],
    [/\bEventSource\b/g, 'EventSource'],
    [/\bsendBeacon\b/g, 'sendBeacon'],
    [/\bRTCPeerConnection\b/g, 'RTCPeerConnection'],
    [/\bimportScripts\s*\(/g, 'importScripts('],
    [/(^|[^.\w$])eval\s*\(/g, 'eval('],
    [/\bnew\s+Function\b/g, 'new Function'],
    [/(^|[^.\w$])Function\s*\(/g, 'Function('],
    [/\b(setTimeout|setInterval)\s*\(\s*['"`]/g, 'string timer (eval)'],
  ];
  const bad = [];
  for (const f of webJs) {
    const { codeOnly, noComments } = lexed.get(f);
    for (const [re, what] of FORBIDDEN) {
      // string timers need the string, so they're searched with strings kept
      const src = what.startsWith('string') ? noComments : codeOnly;
      for (const m of src.matchAll(re)) bad.push(`${rel(f)}:${lineAt(src, m.index)} ${what}`);
    }
  }
  assert.deepEqual(bad, []);
});

// ---------------------------------------------------------------- serve.py and the Caddyfile

// serve.py: CSP = ( "..." "..." ) and HEADERS = { "Name": value, ... }
function servePyHeaders() {
  const py = read(join(ROOT, 'serve.py'));
  const m = /^CSP\s*=\s*\(([\s\S]*?)^\)/m.exec(py) || /^CSP\s*=\s*((?:"[^"]*"\s*)+)$/m.exec(py);
  assert.ok(m, 'serve.py has a CSP = (...) string');
  const csp = [...m[1].matchAll(/"([^"]*)"|'([^']*)'/g)].map((x) => x[1] ?? x[2]).join('');
  const hm = /^HEADERS\s*=\s*\{([\s\S]*?)^\}/m.exec(py);
  assert.ok(hm, 'serve.py has a HEADERS = {...} table');
  const headers = {};
  for (const x of hm[1].matchAll(/^\s*["']([\w-]+)["']\s*:\s*(CSP|"[^"]*"|'[^']*')\s*,?\s*$/gm)) {
    headers[x[1].toLowerCase()] = x[2] === 'CSP' ? csp : x[2].slice(1, -1);
  }
  return { csp, headers };
}

// Header values set in a Caddyfile: `header [matcher] Name value` lines and the lines of a
// `header [matcher] { Name value }` block. Values may be "quoted", `backticked` or one bare
// word; a +, >, ? or ~ operator on the name is dropped. Comments (#) are ignored.
export function caddyHeaders(src) {
  const toks = []; // { v, q } with q = quoted; '\n' tokens end a line
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    if (c === '\n') {
      toks.push({ v: '\n' });
      i++;
    } else if (/\s/.test(c)) i++;
    else if (c === '#') while (i < src.length && src[i] !== '\n') i++;
    else if (c === '"' || c === '`') {
      let j = i + 1;
      let v = '';
      while (j < src.length && src[j] !== c) {
        if (c === '"' && src[j] === '\\' && j + 1 < src.length) {
          v += src[j + 1];
          j += 2;
        } else v += src[j++];
      }
      toks.push({ v, q: true });
      i = j + 1;
    } else {
      let j = i;
      while (j < src.length && !/[\s"`]/.test(src[j])) j++;
      toks.push({ v: src.slice(i, j) });
      i = j;
    }
  }
  const lines = [[]];
  for (const t of toks) if (t.v === '\n') lines.push([]); else lines[lines.length - 1].push(t);
  const entries = []; // { name, value, errors } where errors = inside a handle_errors block
  const bare = (t, v) => t && !t.q && t.v === v;
  const stack = []; // the directive that opened each { } block
  for (const line of lines) {
    if (!line.length) continue;
    const first = line[0];
    const errors = stack.includes('handle_errors');
    const push = (name, value) => entries.push({ name: name.v.replace(/^[+>?~]/, '').toLowerCase(), value: value.v, errors });
    if (bare(first, 'header')) {
      let rest = line.slice(1);
      if (rest[0] && !rest[0].q && /^[@/*]/.test(rest[0].v)) rest = rest.slice(1);
      if (bare(rest[rest.length - 1], '{')) rest = rest.slice(0, -1);
      if (rest.length >= 2) push(rest[0], rest[1]);
    } else if (stack[stack.length - 1] === 'header' && line.length >= 2 && !first.q && /^[+>?~]?[A-Za-z][\w-]*$/.test(first.v)) {
      push(first, line[1]);
    }
    for (const t of line) {
      if (bare(t, '{')) stack.push(first.q ? '' : first.v);
      else if (bare(t, '}')) stack.pop();
    }
  }
  return entries;
}

// name -> values, for the app's responses (errors = false) or the error pages (errors = true)
const headerMap = (entries, errors) => {
  const out = {};
  for (const e of entries) if (e.errors === errors) (out[e.name] ||= []).push(e.value);
  return out;
};

test('the Caddyfile header reader understands the usual forms', () => {
  const entries = caddyHeaders([
    ':8080 {',
    '  # header X-Not-Me "commented out"',
    '  header {',
    '    Content-Security-Policy "default-src \'self\'; img-src \'self\' data:"',
    '    X-Content-Type-Options nosniff',
    '    -Server',
    '  }',
    '  handle {',
    '    header @html >Referrer-Policy `no-referrer`',
    '    file_server',
    '  }',
    '  handle_errors {',
    '    header Content-Security-Policy "default-src \'none\'"',
    '  }',
    '}',
  ].join('\n'));
  const app = headerMap(entries, false);
  assert.deepEqual(app['content-security-policy'], ["default-src 'self'; img-src 'self' data:"]);
  assert.deepEqual(app['x-content-type-options'], ['nosniff']);
  assert.deepEqual(app['referrer-policy'], ['no-referrer']);
  assert.equal(app['x-not-me'], undefined);
  assert.equal(app['file_server'], undefined);
  assert.deepEqual(headerMap(entries, true)['content-security-policy'], ["default-src 'none'"]);
});

// Directive name -> its sources, so whitespace and order differences don't matter.
function cspMap(csp) {
  const out = {};
  for (const part of csp.split(';').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean)) {
    const [name, ...src] = part.split(' ');
    out[name.toLowerCase()] = src.sort().join(' ');
  }
  return out;
}

test('serve.py CSP keeps script and style to self and blocks the rest', () => {
  const { csp, headers } = servePyHeaders();
  const m = cspMap(csp);
  assert.equal(headers['content-security-policy'], csp, 'HEADERS sends the CSP');
  assert.equal(m['script-src'], "'self'");
  assert.equal(m['style-src'], "'self'");
  assert.equal(m['default-src'], "'self'");
  assert.equal(m['object-src'], "'none'");
  assert.equal(m['frame-ancestors'], "'none'");
  assert.equal(m['connect-src'], "'self'");
  for (const [name, src] of Object.entries(m)) {
    assert.ok(!/unsafe-inline|unsafe-eval|https?:|\*/.test(src), `${name} allows nothing unsafe or external: ${src}`);
  }
});

test('the CSP in serve.py equals deploy/Caddyfile\'s', (t) => {
  if (!existsSync(CADDYFILE)) {
    t.skip('no deploy/Caddyfile in this copy (host it your own way; see README); nothing to compare');
    return;
  }
  const { csp } = servePyHeaders();
  const entries = caddyHeaders(read(CADDYFILE));
  const app = headerMap(entries, false)['content-security-policy'] || [];
  assert.ok(app.length >= 1, 'deploy/Caddyfile sets a Content-Security-Policy header for the app (quoted value)');
  for (const value of app) {
    assert.deepEqual(cspMap(value), cspMap(csp), `Caddyfile CSP differs from serve.py:\n  caddy: ${value}\n  serve: ${csp}`);
  }
  // Error pages (handle_errors, plain text) may only be stricter: the same policy, or one
  // that starts from default-src 'none' and allows nothing unsafe or external.
  for (const value of headerMap(entries, true)['content-security-policy'] || []) {
    const m = cspMap(value);
    const same = JSON.stringify(m) === JSON.stringify(cspMap(csp));
    const stricter = m['default-src'] === "'none'" && Object.values(m).every((s) => !/unsafe-|https?:|\*|data:|blob:/.test(s));
    assert.ok(same || stricter, `handle_errors CSP is looser than serve.py's: ${value}`);
  }
});

test('the other security headers in serve.py equal deploy/Caddyfile\'s', (t) => {
  if (!existsSync(CADDYFILE)) {
    t.skip('no deploy/Caddyfile in this copy (host it your own way; see README); nothing to compare');
    return;
  }
  const { headers } = servePyHeaders();
  const caddy = headerMap(caddyHeaders(read(CADDYFILE)), false);
  const norm = (v) => String(v).trim().replace(/\s+/g, ' ').replace(/\s*([,;])\s*/g, '$1 ').toLowerCase();
  const diffs = [];
  // Cache-Control is a dev-server choice (no-cache), not a security header
  for (const [name, value] of Object.entries(headers)) {
    if (name === 'content-security-policy' || name === 'cache-control') continue;
    const got = caddy[name];
    if (!got) diffs.push(`${name}: missing from the Caddyfile (serve.py sends "${value}")`);
    else for (const g of got) if (norm(g) !== norm(value)) diffs.push(`${name}: Caddyfile "${g}" vs serve.py "${value}"`);
  }
  assert.deepEqual(diffs, []);
});

// ---------------------------------------------------------------- imports and offline assets

// True if the path exists with exactly this letter case, segment by segment from web/.
function existsExact(abs) {
  const parts = relative(WEB, abs).split(sep);
  if (parts[0] === '..') return false;
  let dir = WEB;
  for (const p of parts) {
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      return false;
    }
    if (!names.includes(p)) return false;
    dir = join(dir, p);
  }
  return true;
}

function importsOf(f) {
  const src = lexed.get(f).noComments;
  const out = [];
  const add = (m, spec, dynamic) => out.push({ spec, line: lineAt(src, m.index), dynamic });
  for (const m of src.matchAll(/\b(?:import|export)\s+(?:[\w$*{}\s,]+?)\s+from\s*(['"])([^'"]+)\1/g)) add(m, m[2], false);
  for (const m of src.matchAll(/\bimport\s*(['"])([^'"]+)\1/g)) add(m, m[2], false);
  for (const m of src.matchAll(/\bimport\s*\(\s*(['"`])([^'"`]+)\1\s*\)/g)) add(m, m[2], true);
  for (const m of src.matchAll(/\bimport\s*\(\s*(?!['"`])([^)]+)\)/g)) add(m, null, true); // a computed specifier
  return out;
}

test('every import in web/js is relative and resolves to a real file (exact case)', () => {
  const bad = [];
  let count = 0;
  for (const f of webJs) {
    for (const imp of importsOf(f)) {
      count++;
      const where = `${rel(f)}:${imp.line}`;
      if (imp.spec === null) {
        bad.push(`${where} import() with a computed specifier can't be checked`);
        continue;
      }
      if (!/^\.\.?\//.test(imp.spec)) {
        bad.push(`${where} "${imp.spec}" is not a relative ./ or ../ path`);
        continue;
      }
      if (!/\.m?js$/.test(imp.spec.replace(/\$\{\}$/, ''))) bad.push(`${where} "${imp.spec}" has no .js extension (browsers need the full file name)`);
      if (imp.spec.includes('${')) {
        // import(`./games/${file}.js`): at least one real file must fit the pattern
        const base = resolve(dirname(f), imp.spec.slice(0, imp.spec.indexOf('${'))).split(sep).join('/');
        const tail = imp.spec.slice(imp.spec.lastIndexOf('}') + 1);
        const fits = webFiles.map((w) => w.split(sep).join('/')).filter((w) => w.startsWith(base) && w.endsWith(tail));
        if (!fits.length) bad.push(`${where} no file fits "${imp.spec}"`);
        continue;
      }
      const target = resolve(dirname(f), imp.spec);
      if (!existsSync(target)) bad.push(`${where} "${imp.spec}" -> ${rel(target)} does not exist`);
      else if (!existsExact(target)) bad.push(`${where} "${imp.spec}" -> ${rel(target)} exists only with different letter case`);
    }
  }
  assert.ok(count >= 20, `found the app's imports (${count})`);
  assert.deepEqual(bad, []);
});

test('the computed game import (main.js) has a module for every pack', async () => {
  const main = lexed.get(join(WEB, 'js', 'main.js')).noComments;
  assert.ok(main.includes('import(`./games/${file}.js`)'), 'main.js loads games/<file>.js');
  const { PACKS } = await import(pathToFileURL(join(WEB, 'js', 'packs.js')).href);
  const missing = [];
  for (const p of PACKS) {
    const file = p.kind === 'find' ? 'find' : p.id;
    if (!existsExact(join(WEB, 'js', 'games', `${file}.js`))) missing.push(`${p.id} -> games/${file}.js`);
  }
  assert.deepEqual(missing, []);
});

test('every file index.html and manifest.json point at exists (exact case)', () => {
  const bad = [];
  for (const f of htmlFiles) {
    const src = stripHtmlComments(read(f));
    for (const m of src.matchAll(/\s(?:src|href)\s*=\s*["']([^"'#?]+)[^"']*["']/gi)) {
      const ref = m[1];
      if (/^[a-z]+:/i.test(ref) || ref === './') continue;
      const target = resolve(dirname(f), ref);
      if (!existsExact(target)) bad.push(`${rel(f)}:${lineAt(src, m.index)} ${ref}`);
    }
  }
  const manifest = JSON.parse(read(join(WEB, 'manifest.json')));
  for (const icon of manifest.icons || []) if (!existsExact(resolve(WEB, icon.src))) bad.push(`manifest.json icon ${icon.src}`);
  assert.deepEqual(bad, []);
});

function swAssets() {
  const m = /const ASSETS = \[([\s\S]*?)\];/.exec(read(join(WEB, 'sw.js')));
  assert.ok(m, 'sw.js has a `const ASSETS = [...]` list');
  return [...lexJs(m[1]).strings].map((s) => s.text);
}

test('every file in web/ is in sw.js ASSETS, and every entry is a real file', () => {
  const assets = swAssets();
  const files = webFiles.map((f) => relative(WEB, f).split(sep).join('/')).filter((f) => f !== 'sw.js');
  const listed = new Set(assets);
  const missing = files.filter((f) => !listed.has(f));
  assert.deepEqual(missing, [], 'files the service worker would not cache (offline play would break)');
  const extra = assets.filter((a) => a !== './' && !files.includes(a));
  assert.deepEqual(extra, [], 'ASSETS entries with no file (the install would fail)');
  const dupes = assets.filter((a, i) => assets.indexOf(a) !== i);
  assert.deepEqual(dupes, [], 'duplicate ASSETS entries');
  assert.ok(listed.has('./'), "ASSETS has './', the start page as navigations ask for it");
  assert.ok(!listed.has('sw.js'), 'sw.js does not cache itself');
});
