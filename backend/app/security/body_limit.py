"""Request body size limits per path (ASGI middleware).

nginx accepts up to 520 MB so a full DICOM study fits, and that limit applies to every
``/api/`` path. Without a per-path cap, a few huge bodies sent to an unauthenticated
endpoint such as ``/auth/login`` are parsed in memory and can exhaust the server. JSON
bodies here are small: a report is a few KB, the largest legitimate one is the bulk
knowledge-base import (500 passages of at most 50 000 characters).

The limit follows the path, not the Content-Type: a client cannot raise its allowance by
labelling a login request as a file upload. Bodies without Content-Length (chunked) are
counted while they stream and cut off once over the limit.
"""

from __future__ import annotations

import json
from typing import Any, Awaitable, Callable

MiB = 1024 * 1024

DEFAULT_LIMIT = 8 * MiB
# File uploads enforce their own per-file and total limits inside the endpoint.
UPLOAD_LIMIT = 520 * MiB
PATH_LIMITS: tuple[tuple[str, int], ...] = (
    ("/api/v1/dicom/upload", UPLOAD_LIMIT),
    # DICOMweb STOW-RS from a clinic's PACS (app/api/pacs.py); the key is checked before parsing.
    ("/api/v1/dicomweb/studies", UPLOAD_LIMIT),
    ("/api/v1/documents/upload", UPLOAD_LIMIT),
    ("/api/v1/rag/documents/bulk", 64 * MiB),
)

Scope = dict[str, Any]
Message = dict[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]


def limit_for(path: str) -> int:
    for prefix, limit in PATH_LIMITS:
        if path == prefix or path.startswith(prefix + "/"):
            return limit
    return DEFAULT_LIMIT


class _TooLarge(Exception):
    pass


def _body(limit: int) -> bytes:
    return json.dumps(
        {
            "detail": {
                "code": "payload_too_large",
                "message": f"Request body exceeds {limit // MiB} MB for this endpoint.",
            }
        }
    ).encode()


class BodySizeLimitMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = limit_for(scope.get("path", ""))
        declared = next((v for k, v in scope.get("headers", []) if k == b"content-length"), None)
        if declared is not None:
            try:
                too_big = int(declared) > limit
            except ValueError:
                too_big = True  # malformed length: refuse rather than guess
            if too_big:
                await _reject(send, limit)
                return

        received = 0
        started = False

        async def counted_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise _TooLarge
            return message

        async def tracked_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, counted_receive, tracked_send)
        except _TooLarge:
            if not started:
                await _reject(send, limit)


async def _reject(send: Send, limit: int) -> None:
    body = _body(limit)
    await send(
        {
            "type": "http.response.start",
            "status": 413,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode()),
                (b"cache-control", b"no-store"),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})
