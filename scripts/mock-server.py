#!/usr/bin/env python3
"""Tiny local API used for manual QA of Yame (stdlib only)."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
import base64
import json
import time

COOKIE_NAME = "yame" + "_demo"

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAWklEQVR42u3PMQEAAAgDoJnc"
    "6BpjDyRgkjRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJ"
    "kiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJkiRJ0iN9AAAB6zM3GQAAAABJRU5ErkJggg=="
)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        print("[mock]", fmt % args)

    def _send(self, status, body, headers=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, indent=2).encode()
            content_type = "application/json; charset=utf-8"
        elif isinstance(body, str):
            body = body.encode()
            content_type = "text/plain; charset=utf-8"
        else:
            content_type = "application/octet-stream"
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Mock-Server", "yame")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(length) if length else b""

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/v1/customers":
            self._send(
                200,
                {
                    "object": "list",
                    "data": [
                        {
                            "id": "cus_N9x2kP",
                            "object": "customer",
                            "email": "ada@example.com",
                            "name": "Ada Lovelace",
                            "created": 1766102400,
                            "metadata": {"plan": "pro", "seats": 12},
                            "livemode": False,
                        },
                        {
                            "id": "cus_P1m7Qa",
                            "object": "customer",
                            "email": "grace@example.com",
                            "name": "Grace Hopper",
                            "created": 1766098800,
                            "metadata": {"plan": "team", "seats": 42},
                            "livemode": False,
                        },
                    ],
                    "has_more": False,
                    "url": "/v1/customers",
                },
            )
        elif path == "/v1/payments":
            self._send(
                200,
                {
                    "object": "list",
                    "data": [
                        {
                            "id": "pi_3Nk2f",
                            "object": "payment_intent",
                            "amount": 4200,
                            "currency": "usd",
                            "status": "succeeded",
                            "customer": "cus_N9x2kP",
                        },
                        {
                            "id": "pi_3Nk9c",
                            "object": "payment_intent",
                            "amount": 1299,
                            "currency": "usd",
                            "status": "processing",
                            "customer": "cus_P1m7Qa",
                        },
                    ],
                    "has_more": False,
                },
            )
        elif path == "/v1/health":
            self._send(
                200,
                {"status": "ok", "service": "acme-pay", "version": "1.4.2", "region": "us-east-1"},
            )
        elif path == "/json":
            self._send(200, {"ok": True, "hello": "yame", "query": parse_qs(parsed.query)})
        elif path.startswith("/delay/"):
            seconds = float(path.rsplit("/", 1)[-1])
            time.sleep(min(seconds, 30))
            self._send(200, {"slept": seconds})
        elif path == "/redirect":
            self._send(302, "", {"Location": "/json"})
        elif path == "/cookies":
            self._send(
                200,
                {"cookies": "set"},
                {
                    "Set-Cookie": f"{COOKIE_NAME}=ok; Path=/; HttpOnly; SameSite=Lax",
                },
            )
        elif path == "/image":
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(PNG)))
            self.end_headers()
            self.wfile.write(PNG)
        elif path == "/empty":
            self._send(204, b"")
        else:
            self._send(
                200,
                {
                    "method": "GET",
                    "path": path,
                    "query": parse_qs(parsed.query),
                    "headers": dict(self.headers),
                },
            )

    def do_POST(self):
        body = self._read_body()
        try:
            parsed = json.loads(body) if body else None
        except Exception:
            parsed = None
        if urlparse(self.path).path == "/v1/customers":
            payload = parsed if isinstance(parsed, dict) else {}
            self._send(
                201,
                {
                    "id": "cus_N9x2kP",
                    "object": "customer",
                    "email": payload.get("email", "ada@example.com"),
                    "name": payload.get("name", "Ada Lovelace"),
                    "created": 1766102400,
                    "metadata": payload.get("metadata", {"plan": "pro", "seats": 12}),
                    "livemode": False,
                },
                {
                    "Set-Cookie": f"{COOKIE_NAME}=ok; Path=/; HttpOnly; SameSite=Lax",
                    "Request-Id": "req_8f2a91c4e0",
                    "X-RateLimit-Limit": "100",
                    "X-RateLimit-Remaining": "97",
                },
            )
            return
        self._send(
            201,
            {
                "method": self.command,
                "path": urlparse(self.path).path,
                "json": parsed,
                "raw": body.decode("utf-8", "replace") if not parsed else None,
                "contentType": self.headers.get("Content-Type"),
                "authorization": self.headers.get("Authorization"),
            },
            {"Set-Cookie": "last_post=1; Path=/"},
        )

    def do_PUT(self):
        self._send(200, {"method": "PUT", "raw": self._read_body().decode("utf-8", "replace")})

    def do_PATCH(self):
        self._send(200, {"method": "PATCH", "raw": self._read_body().decode("utf-8", "replace")})

    def do_DELETE(self):
        self._send(204, b"")


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 8787), Handler)
    print("Yame mock API on http://127.0.0.1:8787")
    server.serve_forever()