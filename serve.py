"""Tiny Taps local dev server.

    python serve.py [--port 8792]
    python serve.py --self-test     check the request rules below on a spare loopback port, then exit

Serves web/ on http://127.0.0.1:8792/ with the security headers a real host should send
(see README: Host it yourself), so CSP mistakes show up here first. /_harness/ serves tools/harness/ (dev only: it is
never packaged). Loopback only: there is deliberately no option to listen anywhere else.

Request rules (anything else gets an error page, never a file from somewhere else):
- the Host header must be 127.0.0.1 or localhost (this stops DNS rebinding), and the target
  must be a plain path ("/x"), not a full URL;
- GET and HEAD only, and no directory listings;
- a path serves a file only if it names a real file or folder under web/ (or tools/harness/)
  exactly as it is on disk: no backslash, colon or control characters, the same letter case,
  no trailing dots or spaces, no symlinks out. Windows would otherwise treat "..\\x" and
  "C:\\x" as ways out of web/, and "X.HTML.", "x::$DATA" and "nul" as other names for files
  and devices. Letter case is strict because most web hosts run on Linux, where it matters.
"""

from __future__ import annotations

import argparse
import http.server
import os
import posixpath
import sys
import urllib.parse

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")
HARNESS = os.path.join(ROOT, "tools", "harness")
HOST = "127.0.0.1"

# The same headers belong on any server that hosts web/ (see README: Host it yourself).
CSP = (
    "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; script-src 'self'; "
    "style-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; font-src 'self'; "
    "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)
HEADERS = {
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cache-Control": "no-cache",
}
TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".png": "image/png",
    ".ogg": "audio/ogg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
}

# Characters none of our file names use but that Windows path parsing acts on: a second
# separator, the drive and stream colon, the other reserved filename characters, and control
# characters (a NUL would make os.* raise instead of answering 404).
_BAD_CHARS = frozenset('\\:*?"<>|\x7f' + "".join(map(chr, range(32))))


# The bases as the filesystem spells them (true letter case, junctions resolved), so the
# exact-match check in resolve() compares like with like.
WEB_REAL = os.path.realpath(WEB)
HARNESS_REAL = os.path.realpath(HARNESS)


def resolve(target: str) -> str | None:
    """The file or folder a request target names, or None (the caller answers 404).

    The decision is made on the real, canonical path, so nothing Windows does with odd names
    (case folding, short 8.3 names, trimming trailing dots and spaces, streams, devices,
    junctions) can make the server read anything outside web/ or tools/harness/."""
    path = urllib.parse.urlsplit(target).path
    try:
        path = urllib.parse.unquote(path, errors="strict")
    except UnicodeDecodeError:
        return None
    if not path.startswith("/") or any(c in _BAD_CHARS for c in path):
        return None
    wants_folder = path.endswith("/")
    # Resolve "." and ".." on the URL path itself. It starts with "/", so this can't climb above it.
    path = posixpath.normpath(path)
    if path == "/_harness" or path.startswith("/_harness/"):
        base, path = HARNESS_REAL, path[len("/_harness"):]
    else:
        base = WEB_REAL
    full = os.path.join(base, *[p for p in path.split("/") if p])
    try:
        real = os.path.realpath(full, strict=True)  # raises if it doesn't exist
        # It must be exactly the path asked for, and inside base. This refuses other letter
        # cases, short names, trimmed dots and spaces, streams and symlinks pointing anywhere.
        inside = real == full and os.path.commonpath([real, base]) == base
    except (OSError, ValueError):
        return None
    if not inside:
        return None
    if os.path.isdir(real):
        return real
    if os.path.isfile(real) and not wants_folder:
        return real
    return None  # a device such as NUL or CON, or a file asked for as a folder ("/x.js/")


class Handler(http.server.SimpleHTTPRequestHandler):
    server_version = "tinytaps-dev"
    sys_version = ""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=WEB, **kwargs)

    def end_headers(self):
        for k, v in HEADERS.items():
            self.send_header(k, v)
        super().end_headers()

    def guess_type(self, path):
        return TYPES.get(os.path.splitext(path)[1].lower(), "application/octet-stream")

    def translate_path(self, path):
        # None means "not found". http.server only calls this from send_head (below), which
        # answers 404 for None before the stdlib code ever sees it.
        return resolve(path)

    def send_head(self):
        if self.translate_path(self.path) is None:
            self.send_error(404, "File not found")
            return None
        return super().send_head()

    def list_directory(self, path):  # no directory listings
        self.send_error(404)
        return None

    def _request_ok(self) -> bool:
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]").lower()
        if host not in ("127.0.0.1", "localhost"):
            self.send_error(421, "Misdirected Request")
            return False
        # Plain paths only. A full URL ("GET http://other.example/js") would otherwise make the
        # stdlib's add-a-slash redirect for folders point at another site.
        if not self.path.startswith("/") or self.path.startswith("//"):
            self.send_error(400, "Bad Request")
            return False
        return True

    def do_GET(self):
        if self._request_ok():
            super().do_GET()

    def do_HEAD(self):
        if self._request_ok():
            super().do_HEAD()

    def _refuse(self):
        self.send_error(405, "Method Not Allowed")

    do_POST = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = _refuse

    def log_message(self, fmt, *args):
        if os.environ.get("TINYTAPS_LOG"):
            sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))


class Server(http.server.ThreadingHTTPServer):
    # socketserver's default backlog of 5 refuses connections when a page load and the
    # service worker's precache open ~25 sockets at once (integration r1, finding 4).
    request_queue_size = 64
    daemon_threads = True


# ---------------------------------------------------------------------------- self-test


def self_test() -> int:
    """Run the server on a spare loopback port and check every request rule above, including
    the Windows traversal repros from the security review (/..%5cVERSION, /C:%5cWindows...).
    Prints one line per failed check and a summary; returns the exit code (0 = all passed)."""
    import http.client
    import threading

    srv = Server((HOST, 0), Handler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    passed, failed = 0, []

    def request(method, target, host=f"{HOST}:{port}"):
        """(status, headers, body); a dropped connection or bad reply gives status "error ..."."""
        conn = http.client.HTTPConnection(HOST, port, timeout=10)
        try:
            conn.putrequest(method, target, skip_host=True, skip_accept_encoding=True)
            if host is not None:
                conn.putheader("Host", host)
            conn.endheaders()
            res = conn.getresponse()
            return res.status, {k.lower(): v for k, v in res.getheaders()}, res.read()
        except (OSError, http.client.HTTPException) as e:
            return f"error {type(e).__name__}", {}, b""
        finally:
            conn.close()

    def check(label, ok, detail=""):
        nonlocal passed
        if ok:
            passed += 1
        else:
            failed.append(f"FAIL {label}{': ' + detail if detail else ''}")

    def expect(method, target, status, **kw):
        got, headers, body = request(method, target, **kw)
        check(f"{method} {target} -> {status}", got == status, f"got {got}")
        return got, headers, body

    # 1. Every real file is served byte for byte, with the production headers and type.
    for base, prefix in ((WEB, "/"), (HARNESS, "/_harness/")):
        for folder, _dirs, files in os.walk(base):
            for name in files:
                disk = os.path.join(folder, name)
                url = prefix + urllib.parse.quote(os.path.relpath(disk, base).replace(os.sep, "/"))
                got, headers, body = expect("GET", url, 200)
                with open(disk, "rb") as f:
                    check(f"GET {url} body matches the file", got != 200 or body == f.read())
                check(f"GET {url} headers", all(headers.get(k.lower()) == v for k, v in HEADERS.items()))
                want_type = TYPES.get(os.path.splitext(name)[1].lower(), "application/octet-stream")
                check(f"GET {url} content type", headers.get("content-type") == want_type, headers.get("content-type", ""))
    _, _, body = expect("GET", "/", 200)
    with open(os.path.join(WEB, "index.html"), "rb") as f:
        check("GET / serves index.html", body == f.read())
    _, _, body = expect("HEAD", "/", 200)
    check("HEAD / has no body", body == b"")
    expect("GET", "/_harness/", 200)
    expect("GET", "/index.html?v=..%5c..%5cVERSION#x", 200)  # query and fragment are ignored
    _, headers, _ = expect("GET", "/_harness", 301)
    check("/_harness redirects to /_harness/", headers.get("location") == "/_harness/", headers.get("location", ""))

    # 2. Host header, request form, methods and listings.
    expect("GET", "/", 421, host="evil.example")
    expect("GET", "/", 421, host="127.0.0.1.evil.example:80")
    expect("GET", "/", 421, host=None)
    expect("GET", "/", 200, host="localhost")
    expect("GET", f"http://{HOST}:{port}/", 400)
    expect("GET", "http://evil.example/js", 400)
    for method in ("POST", "PUT", "DELETE", "PATCH", "OPTIONS"):
        expect(method, "/", 405)
    expect("TRACE", "/", 501)
    for target in ("/js/", "/js/games/", "/icons/", "/css/"):
        expect("GET", target, 404)  # folders without an index.html are never listed
    expect("GET", "/_harness/%2e%2e/", 200)  # ".." is resolved on the URL: this is just "/"

    # 3. Nothing outside web/ and tools/harness/, however it is spelled; Windows aliases and
    #    devices are refused too. Each of these must be a plain 404.
    drive, _ = os.path.splitdrive(ROOT)
    root_q = urllib.parse.quote(ROOT.replace(os.sep, "\\"), safe="")
    outside = [
        "/..%5cVERSION", "/..%5cserve.py", "/..%5c..%5c..%5cWindows%5cwin.ini",  # the review's repro
        "/C:%5cWindows%5cwin.ini", "/C:/Windows/win.ini", "/C:%2fWindows%2fwin.ini",
        "/c:%5cwindows%5cwin.ini", "/D:%5cx", "/C:VERSION", "/C:..%5cVERSION",
        f"/{root_q}%5cVERSION", f"/{urllib.parse.quote(drive)}%5c" if drive else "/%5c",
        "/js%5c..%5c..%5cVERSION", "/js/..%5c..%5cVERSION", "/%5c%5c127.0.0.1%5cC$%5cWindows%5cwin.ini",
        "/_harness/..%5c..%5c..%5cVERSION", "/_harness/..%5cdrive.mjs", "/_harness/%2e%2e%5cdrive.mjs",
        "/../VERSION", "/%2e%2e/VERSION", "/%2e%2e%2fVERSION", "/..%2f..%2fVERSION", "/js/../../VERSION",
        "/_harness/../../VERSION", "/_harness/../../serve.py", "/_harness/%2e%2e/drive.mjs",
        "/%c0%ae%c0%ae%5cVERSION", "/%ff", "/..%00/VERSION",  # overlong / invalid UTF-8, NUL
        "/index.html.", "/index.html%20", "/index.html..", "/index.html::$DATA", "/index.html%3a%3a$DATA",
        "/index.html:x", "/INDEX.HTML", "/Index.html", "/JS/main.js", "/js/MAIN.js", "/...", "/.%20/index.html",
        "/index.html/", "/js/main.js/", "/index.html%00", "/index.html%00.png", "/ind*.html", "/ind%3f.html",
        "/nul", "/NUL", "/nul.js", "/con", "/CON.txt", "/aux", "/prn", "/com1", "/lpt1", "/conin$",
        "/conout$", "/js/nul", "/_harness/nul",
    ]
    for target in outside:
        expect("GET", target, 404)
        expect("HEAD", target, 404)

    srv.shutdown()
    srv.server_close()
    for line in failed:
        print(line)
    bound = srv.server_address[0]
    print(f"serve.py self-test: {passed} passed, {len(failed)} failed (listened on {bound} only)")
    return 0 if not failed and bound == HOST else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--port", type=int, default=8792)
    ap.add_argument("--self-test", action="store_true", help="check the request rules on a spare port, then exit")
    a = ap.parse_args()
    if a.self_test:
        return self_test()
    srv = Server((HOST, a.port), Handler)
    print(f"Tiny Taps on http://{HOST}:{a.port}/  (harness: http://{HOST}:{a.port}/_harness/)  Ctrl+C to stop")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
