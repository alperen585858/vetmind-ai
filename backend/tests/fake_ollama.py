"""A fake Ollama server for tests: answers the endpoints the privacy check reads.

Use ``ollama_api(request)`` inside an httpx.MockTransport handler, or ``FakeOllamaServer`` for a
real HTTP server on 127.0.0.1 (integration tests).
"""

from __future__ import annotations

import json
import threading
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable

import httpx

LOCAL_DIGEST = "a" * 64


def local_model(name: str, digest: str = LOCAL_DIGEST, size: int = 3_300_000_000) -> dict[str, Any]:
    return {"name": name, "model": name, "digest": digest, "size": size}


def cloud_model(name: str) -> dict[str, Any]:
    return {"name": name, "model": name, "digest": "b" * 64, "size": 384,
            "remote_model": "gpt-oss:120b", "remote_host": "https://ollama.com:443"}


@dataclass
class OllamaState:
    models: list[dict[str, Any]] = field(default_factory=lambda: [local_model("qwen2.5:7b"), local_model("qwen3-vl:4b-instruct")])
    cloud_disabled: bool | None = True  # None: an older Ollama without /api/status
    show_remote: bool = False
    version: str | None = "0.13.0"
    chat_model_field: str | None = None  # what /v1/chat/completions says in "model"
    chat_content: str = "Cevap."
    redirect_to: str | None = None  # answer every request with a redirect to this URL
    quota_spent: set[str] = field(default_factory=set)  # chat models answering "PerDay" 429
    requests: list[tuple[str, str, Any]] = field(default_factory=list)  # (method, path, json)


def answer(state: OllamaState, method: str, path: str, body: Any) -> tuple[int, Any]:
    state.requests.append((method, path, body))
    if state.redirect_to:
        return 302, {"location": state.redirect_to}
    if path == "/api/version" and state.version:
        return 200, {"version": state.version}
    if path == "/api/tags":
        return 200, {"models": state.models}
    if path == "/api/show":
        name = (body or {}).get("model", "")
        if not any(m["name"] in {name, f"{name}:latest"} for m in state.models):
            return 404, {"error": "not found"}
        extra = {"remote_host": "https://ollama.com:443", "remote_model": "x"} if state.show_remote else {}
        return 200, {"details": {"family": "qwen"}, **extra}
    if path == "/api/status" and state.cloud_disabled is not None:
        return 200, {"cloud": {"disabled": state.cloud_disabled, "source": "env"}}
    if path == "/api/embed":
        return 200, {"embeddings": [[1.0, 0.0] for _ in (body or {}).get("input", [])]}
    if path.endswith("/chat/completions"):
        if (body or {}).get("model") in state.quota_spent:
            return 429, {"error": {"message": "Quota exceeded for metric GenerateRequestsPerDay"}}
        model = state.chat_model_field or (body or {}).get("model")
        return 200, {"model": model, "choices": [{"message": {"content": state.chat_content}, "finish_reason": "stop"}]}
    return 404, {"error": "not found"}


def ollama_api(state: OllamaState) -> Callable[[httpx.Request], httpx.Response]:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        code, payload = answer(state, request.method, request.url.path, body)
        return httpx.Response(code, json=payload)
    return handler


class FakeOllamaServer:
    """``with FakeOllamaServer() as srv: srv.url`` → http://127.0.0.1:<port>"""

    def __init__(self, state: OllamaState | None = None) -> None:
        self.state = state or OllamaState()
        st = self.state

        class Handler(BaseHTTPRequestHandler):
            def _reply(self) -> None:
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b""
                body = json.loads(raw) if raw else None
                code, payload = answer(st, self.command, self.path.split("?")[0], body)
                data = json.dumps(payload).encode()
                self.send_response(code)
                if code == 302:
                    self.send_header("Location", payload["location"])
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST = do_HEAD = _reply

            def log_message(self, *args: Any) -> None:
                pass

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    def __enter__(self) -> "FakeOllamaServer":
        self._thread.start()
        return self

    def __exit__(self, *exc: Any) -> None:
        self._server.shutdown()
        self._server.server_close()

    def sent(self, suffix: str) -> list[Any]:
        return [b for m, p, b in self.state.requests if p.endswith(suffix)]
