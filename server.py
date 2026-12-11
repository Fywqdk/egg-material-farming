#!/usr/bin/env python3
"""Small server for "Material Farming".

Serves the static files (the drop data is pre-built in data/materials.json) and
forwards one Egg, Inc. API call, /ei/bot_first_contact, to auxbrain.com to read
a player's epic research, ship stars and inventory (the browser cannot call it
directly because of CORS).

Uses only the standard library:  python3 server.py [port] [host]

Settings (environment variables, the command line wins):
  PORT         port to listen on (default 8000)
  HOST         address to listen on (default 127.0.0.1; use 0.0.0.0 in a container)
  TRUST_PROXY  number of reverse proxies in front that add X-Forwarded-For
               (default 0). Set it to 1 behind Pangolin/Traefik so rate limits
               apply per visitor rather than to the proxy.
"""
import collections
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
AUXBRAIN = "https://www.auxbrain.com"
ALLOWED_API = {"/ei/bot_first_contact"}
STATIC = {"/": "index.html", "/index.html": "index.html", "/app.js": "app.js", "/ei.proto": "ei.proto", "/data/materials.json": "data/materials.json"}
MAX_BODY = 64 * 1024  # the app's requests are a few hundred bytes
MAX_CONNECTIONS = 64  # requests handled at once; more are turned away
TRUST_PROXY = int(os.environ.get("TRUST_PROXY", "0"))

# Rate limits for the Egg, Inc. API, so the server can't be used to flood
# auxbrain.com from this IP. One lookup is one call.
RATE_WINDOW = 10 * 60
RATE_PER_CLIENT = 30
RATE_TOTAL = 300

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    # protobufjs builds its decoders with new Function(), hence 'unsafe-eval'
    "Content-Security-Policy": "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net 'unsafe-eval'; "
    "style-src 'self' 'unsafe-inline'; img-src 'self' data: https://eggincassets.pages.dev; "
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
}

class RateLimiter:
    """Sliding-window limits per client and in total."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.calls: dict[str, collections.deque] = {}
        self.total: collections.deque = collections.deque()

    def check(self, client: str) -> int:
        """Record a call; return 0 if allowed, else seconds until the next one is."""
        now = time.monotonic()
        with self.lock:
            q = self.calls.setdefault(client, collections.deque())
            for d in (q, self.total):
                while d and now - d[0] > RATE_WINDOW:
                    d.popleft()
            for d, limit in ((q, RATE_PER_CLIENT), (self.total, RATE_TOTAL)):
                if len(d) >= limit:
                    return int(RATE_WINDOW - (now - d[0])) + 1
            q.append(now)
            self.total.append(now)
            if len(self.calls) > 10_000:  # forget idle clients
                self.calls = {k: v for k, v in self.calls.items() if v}
            return 0


LIMITER = RateLimiter()


class Handler(SimpleHTTPRequestHandler):
    timeout = 30  # seconds a connection may sit idle (slow clients)

    def version_string(self) -> str:
        return "material-farming"

    def client_ip(self) -> str:
        if TRUST_PROXY:
            hops = [h.strip() for h in self.headers.get("X-Forwarded-For", "").split(",") if h.strip()]
            if len(hops) >= TRUST_PROXY:
                return hops[-TRUST_PROXY]  # added by our own proxy, not by the client
        return self.client_address[0]

    def address_string(self) -> str:  # used in the access log
        return self.client_ip()

    def _send(self, code: int, body: bytes, ctype: str, headers: dict | None = None) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in {**SECURITY_HEADERS, **(headers or {})}.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _text(self, code: int, msg: str, headers: dict | None = None) -> None:
        self._send(code, msg.encode(), "text/plain; charset=utf-8", headers)

    def do_GET(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        if path in STATIC:
            f = ROOT / STATIC[path]
            ctype = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json"}.get(
                f.suffix, "text/plain; charset=utf-8"
            )
            return self._send(200, f.read_bytes(), ctype)
        self._text(404, "Not found")

    def do_HEAD(self) -> None:  # same as GET without the body (never the file listing)
        self.do_GET()

    def do_POST(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        endpoint = path.removeprefix("/api")
        if not path.startswith("/api/") or endpoint not in ALLOWED_API:
            return self._text(404, "Not found")
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            return self._text(411, "Content-Length required")
        if length <= 0:
            return self._text(400, "Bad request")
        if length > MAX_BODY:
            return self._text(413, "Request too large")
        wait = LIMITER.check(self.client_ip())
        if wait:
            return self._text(429, f"Too many lookups – try again in {max(1, round(wait / 60))} min.", {"Retry-After": str(wait)})
        body = self.rfile.read(length)
        req = urllib.request.Request(
            AUXBRAIN + endpoint,
            data=body,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                self._send(r.status, r.read(), "text/plain")
        except urllib.error.HTTPError as e:
            self.log_error("api %s: HTTP %s", endpoint, e.code)
            self._text(e.code if 400 <= e.code < 600 else 502, f"Egg, Inc. server answered HTTP {e.code}")
        except Exception as e:  # noqa: BLE001
            self.log_error("api %s: %r", endpoint, e)
            self._text(502, "Could not reach the Egg, Inc. server – try again later.")


class Server(ThreadingHTTPServer):
    daemon_threads = True
    slots = threading.BoundedSemaphore(MAX_CONNECTIONS)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)  # busy: drop the connection
            return
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


if __name__ == "__main__":
    port = int(sys.argv[1] if len(sys.argv) > 1 else os.environ.get("PORT", "8000"))
    host = sys.argv[2] if len(sys.argv) > 2 else os.environ.get("HOST", "127.0.0.1")
    print(f"Listening on {host}:{port} – open http://localhost:{port}", flush=True)
    Server((host, port), Handler).serve_forever()
