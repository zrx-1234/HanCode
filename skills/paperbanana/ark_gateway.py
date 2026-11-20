#!/usr/bin/env python3
"""Local OpenAI-compatible gateway for the paperbanana skill (Windows-safe, stdlib only).

Why: the user's provider splits chat (VLM) and image generation across two
endpoints with two keys — e.g. Volcengine Ark: /api/coding/v3 (chat only) and
/api/v3 (images only). paperbanana's openai/openai_imagen providers share a
single OPENAI_BASE_URL + OPENAI_API_KEY, so one of the two halves always 404s.

This gateway presents ONE local OpenAI endpoint and routes by path:
  /chat/completions        -> CHAT_BASE_URL/chat/completions   (CHAT_API_KEY)
  /images/generations      -> IMAGE_BASE_URL/images/generations (IMAGE_API_KEY)
  /models                  -> merged listing from both upstreams
Everything else is proxied to CHAT_BASE_URL with the chat key.

Keys live in gateway.json (or .env-style env vars); the paperbanana .env only
points at http://127.0.0.1:<port>, so keys never appear in the agent's command
line or the HanCode command audit log.

Usage:
  python ark_gateway.py            # serve on 127.0.0.1:8123, config from gateway.json
  python ark_gateway.py --port 8124 --config gateway.json
Health check: GET /healthz  -> {"ok": true, ...}

Config file (gateway.json, same dir):
  {
    "chat_base_url":  "https://ark.cn-beijing.volces.com/api/coding/v3",
    "chat_api_key":   "ark-...",
    "image_base_url": "https://ark.cn-beijing.volces.com/api/v3",
    "image_api_key":  "ark-..."
  }
Env overrides: CHAT_BASE_URL / CHAT_API_KEY / IMAGE_BASE_URL / IMAGE_API_KEY.
"""

from __future__ import annotations

import argparse
import json
import os
import ssl
import sys
import threading
import urllib.error
import urllib.request
from pathlib import Path

DEFAULT_PORT = 8123
CONFIG_FILENAME = "gateway.json"

# Streaming responses (SSE) and image generations can run long.
TIMEOUT_SECONDS = 600


def load_config(path: Path) -> dict:
    config: dict = {}
    if path.is_file():
        try:
            config.update(json.loads(path.read_text(encoding="utf-8")))
        except (OSError, json.JSONDecodeError) as error:
            print(f"[gateway] warning: could not read {path}: {error}", file=sys.stderr)
    # Environment overrides win so CI/tests can inject values.
    for env_name, config_name in (
        ("CHAT_BASE_URL", "chat_base_url"),
        ("CHAT_API_KEY", "chat_api_key"),
        ("IMAGE_BASE_URL", "image_base_url"),
        ("IMAGE_API_KEY", "image_api_key"),
    ):
        if os.environ.get(env_name):
            config[config_name] = os.environ[env_name]
    for required in ("chat_base_url", "chat_api_key", "image_base_url", "image_api_key"):
        if not config.get(required):
            raise SystemExit(
                f"[gateway] config missing '{required}'. Fill {path} or set the matching env var."
            )
    for name in ("chat_base_url", "image_base_url"):
        config[name] = str(config[name]).rstrip("/")
    return config


def forward(request_body: bytes | None, headers: dict, url: str, api_key: str) -> "tuple[int, bytes, dict]":
    """POST/GET the upstream and return (status, body, response-headers)."""
    upstream_headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "Accept": headers.get("Accept", "application/json"),
        # SSE passthrough so streaming VLM responses survive the proxy.
        "Connection": "close",
    }
    method = "POST" if request_body is not None else "GET"
    http_request = urllib.request.Request(url, data=request_body, headers=upstream_headers, method=method)
    try:
        with urllib.request.urlopen(http_request, timeout=TIMEOUT_SECONDS) as response:
            return response.status, response.read(), dict(response.headers)
    except urllib.error.HTTPError as error:
        return error.code, error.read(), dict(error.headers or {})
    except urllib.error.URLError as error:
        payload = json.dumps({"error": {"message": f"gateway upstream unreachable: {error.reason}"}}).encode()
        return 502, payload, {"Content-Type": "application/json"}


def content_type(headers: dict) -> str:
    return headers.get("Content-Type", headers.get("content-type", "application/json"))


def normalize_image_request(body: bytes | None) -> bytes | None:
    """Ask upstreams for inline base64 (paperbanana parses b64_json only)."""
    if not body:
        return body
    try:
        payload = json.loads(body)
    except ValueError:
        return body
    if isinstance(payload, dict):
        payload.setdefault("response_format", "b64_json")
        body = json.dumps(payload).encode()
    return body


def normalize_image_response(payload: bytes) -> bytes:
    """Convert url-style image entries to b64_json by fetching the URL.

    OpenAI-compatible clients (paperbanana's openai_imagen among them) parse
    `data[].b64_json`; some gateways (Volcengine Ark seedream) answer with a
    temporary `url` instead. Download each url, base64-embed it, and keep the
    original fields intact so nothing else is lost.
    """
    try:
        payload_obj = json.loads(payload)
    except ValueError:
        return payload
    entries = payload_obj.get("data") if isinstance(payload_obj, dict) else None
    if not isinstance(entries, list):
        return payload
    changed = False
    import base64

    for entry in entries:
        if isinstance(entry, dict) and "b64_json" not in entry and entry.get("url"):
            try:
                with urllib.request.urlopen(urllib.request.Request(entry["url"], method="GET"), timeout=TIMEOUT_SECONDS) as response:
                    image_bytes = response.read()
                entry["b64_json"] = base64.b64encode(image_bytes).decode("ascii")
                changed = True
            except (urllib.error.URLError, OSError):
                # Leave the entry as-is; the client may still handle url mode.
                continue
    return json.dumps(payload_obj).encode() if changed else payload


class GatewayHandler():
    """Handler functions shared by http.server base classes (no inheritance needed)."""

    def handle_request(self, method: str) -> None:  # noqa: N802 - http.server lowercases
        pass


def build_handler(config: dict):
    from http.server import BaseHTTPRequestHandler

    class Handler(BaseHTTPRequestHandler):
        # http.server is single-threaded per request by default; long image
        # generations would block health checks. ThreadingHTTPServer (below)
        # gives each request its own thread, so a plain handler is fine.
        protocol_version = "HTTP/1.1"

        def _route(self, path: str):
            if path == "/healthz":
                body = json.dumps({"ok": True, "chat": config["chat_base_url"], "image": config["image_base_url"]}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if path == "/models":
                status_chat, body_chat, _ = forward(None, self.headers, f"{config['chat_base_url']}/models", config["chat_api_key"])
                status_img, body_img, _ = forward(None, self.headers, f"{config['image_base_url']}/models", config["image_api_key"])
                merged = []
                for chunk in (body_chat, body_img):
                    try:
                        merged.extend(json.loads(chunk).get("data", []))
                    except (ValueError, AttributeError):
                        pass
                body = json.dumps({"object": "list", "data": merged}).encode()
                self.send_response(200 if merged else max(status_chat, status_img))
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if path == "/chat/completions":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length) if length else None
                status, payload, headers = forward(body, dict(self.headers), f"{config['chat_base_url']}/chat/completions", config["chat_api_key"])
            elif path == "/images/generations":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length) if length else None
                body = normalize_image_request(body)
                status, payload, headers = forward(body, dict(self.headers), f"{config['image_base_url']}/images/generations", config["image_api_key"])
                if status == 200:
                    payload = normalize_image_response(payload)
            else:
                # Anything else (embeddings, etc.) goes to the chat upstream.
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length) if length else None
                status, payload, headers = forward(body, dict(self.headers), f"{config['chat_base_url']}{path}", config["chat_api_key"])
            self.send_response(status)
            for key, value in headers.items():
                if key.lower() in ("content-type", "content-length"):
                    self.send_header(key, value)
            if "Content-Length" not in {k.lower() for k in headers} and "content-length" not in headers:
                self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_GET(self):  # noqa: N802
            self._route(self.path.split("?")[0])

        def do_POST(self):  # noqa: N802
            self._route(self.path.split("?")[0])

        def log_message(self, format, *args):  # noqa: A002
            print(f"[gateway] {self.address_string()} {format % args}", file=sys.stderr)

    return Handler


def main() -> None:
    parser = argparse.ArgumentParser(description="Local OpenAI-compatible split-endpoint gateway")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--config", default=str(Path(__file__).parent / CONFIG_FILENAME))
    args = parser.parse_args()

    config = load_config(Path(args.config))

    from http.server import ThreadingHTTPServer

    server = ThreadingHTTPServer(("127.0.0.1", args.port), build_handler(config))
    print(
        f"[gateway] listening on http://127.0.0.1:{args.port}\n"
        f"[gateway]   chat  -> {config['chat_base_url']}\n"
        f"[gateway]   image -> {config['image_base_url']}",
        file=sys.stderr,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
