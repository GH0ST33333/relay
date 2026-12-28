#!/usr/bin/env python3
"""Relay's local server. Python standard library only, so a Mac that has git needs nothing installed.

It serves four public files and nothing else, only to this computer, only at the one address the vault
belongs to. The address comes from package.json, which the app reads too, so the two can't disagree.

    python3 tools/serve.py           start
    python3 tools/serve.py --open    start, then open Relay in its own Chrome profile (macOS)
"""

import json
import os
import socket
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
with open(os.path.join(ROOT, "package.json"), encoding="utf-8") as f:
    ORIGIN = json.load(f)["config"]["vaultOrigin"]
HOST = urlsplit(ORIGIN).netloc
PORT = urlsplit(ORIGIN).port

FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/robots.txt": ("robots.txt", "text/plain; charset=utf-8"),
    "/dist/relay.js": ("dist/relay.js", "text/javascript; charset=utf-8"),
    "/dist/relay.css": ("dist/relay.css", "text/css; charset=utf-8"),
}

HEADERS = {
    # index.html carries the full policy; this adds the parts a page can't set for itself.
    "Content-Security-Policy": "frame-ancestors 'none'",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "X-Robots-Tag": "noindex, nofollow",
    # An old cached build must never open a newer vault.
    "Cache-Control": "no-store",
}


class Handler(BaseHTTPRequestHandler):
    server_version = "Relay"
    sys_version = ""

    def do_GET(self):
        host = self.headers.get("Host", "")
        # 127.0.0.1 is a different origin with a different, empty vault. Send it to the real one.
        if host in (f"127.0.0.1:{PORT}", f"[::1]:{PORT}"):
            self.reply(308, b"", "text/plain", {"Location": ORIGIN + "/"})
            return
        if host != HOST:
            self.reply(403, b"Relay only answers at " + ORIGIN.encode() + b"\n", "text/plain")
            return
        entry = FILES.get(urlsplit(self.path).path)
        if entry is None:
            self.reply(404, b"Not found\n", "text/plain")
            return
        try:
            with open(os.path.join(ROOT, entry[0]), "rb") as f:
                body = f.read()
        except FileNotFoundError:
            self.reply(500, b"Missing " + entry[0].encode() + b". Run: npm run build\n", "text/plain")
            return
        self.reply(200, body, entry[1])

    do_HEAD = do_GET

    def reply(self, status, body, content_type, extra=None):
        self.send_response(status)
        for key, value in {**HEADERS, **(extra or {})}.items():
            self.send_header(key, value)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def log_message(self, *_args):
        pass


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"


class Server6(Server):
    address_family = socket.AF_INET6

    def server_bind(self):
        self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
        super().server_bind()


def port_in_use():
    for family, address in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
        try:
            with socket.socket(family, socket.SOCK_STREAM) as probe:
                probe.settimeout(0.5)
                if probe.connect_ex((address, PORT)) == 0:
                    return True
        except OSError:
            continue
    return False


def open_browser():
    """A separate Chrome profile keeps other extensions and other projects away from the vault."""
    if sys.platform == "darwin" and os.path.isdir("/Applications/Google Chrome.app"):
        subprocess.run(["open", "-na", "Google Chrome", "--args", "--profile-directory=Relay", ORIGIN], check=False)
    else:
        print("Open that address in a browser profile you use only for Relay.")


def main():
    if port_in_use():
        # Never fall back to another port: that would be a different origin with an empty vault.
        print(f"Port {PORT} is already in use. If Relay is already running, just open {ORIGIN}")
        print("If not, quit whatever is using that port, then start Relay again.")
        return 1
    servers = [Server(("127.0.0.1", PORT), Handler)]
    try:
        # Taking the IPv6 side too stops another program from answering at the same address.
        servers.append(Server6(("::1", PORT), Handler))
    except OSError:
        pass
    for server in servers[1:]:
        threading.Thread(target=server.serve_forever, daemon=True).start()
    print(f"Relay is running at {ORIGIN}")
    print("Only this Mac can reach it. Leave this window open; press Control-C to stop.", flush=True)
    if "--open" in sys.argv:
        open_browser()
    try:
        servers[0].serve_forever()
    except KeyboardInterrupt:
        print("\nRelay stopped. Your vault stays in the browser, encrypted.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
