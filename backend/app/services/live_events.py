"""Live updates over Server-Sent Events (SSE).

- ``LiveEventBroker`` fans events out to the connected browsers of given subjects.
  Publishers are plain sync service methods (FastAPI runs them in a threadpool), so
  ``publish`` is thread-safe and hands events to each subscriber's asyncio loop.
- ``StreamTicketService`` issues short-lived, single-use tickets. ``EventSource`` cannot
  send an ``Authorization`` header, so the browser first asks for a ticket with its JWT
  and then opens ``/api/v1/live/stream?ticket=…``. The JWT never appears in a URL.

Events carry ids and display data only — message bodies go to participants, nothing is
logged. One process delivers to its own streams; with several API processes a shared bus
(``services/live_event_bus.py``, VETMIND_LIVE_EVENT_BUS=db) carries each event to the others,
and stream tickets are signed and claimed in the shared lease table, so a ticket from one
process opens a stream on another.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import secrets
import threading
import time
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Awaitable, Callable

HEARTBEAT_S = 15.0
QUEUE_MAX = 200
# Open streams per user (tabs, devices). One more closes the oldest instead of piling up.
MAX_STREAMS_PER_SUBJECT = 8
_CLOSE = {"type": "closed", "reason": "too_many_streams"}


@dataclass
class _Subscriber:
    subject: str
    loop: asyncio.AbstractEventLoop
    queue: asyncio.Queue
    dropped: bool = False
    closed: bool = False


class LiveEventBroker:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subs: dict[str, list[_Subscriber]] = {}
        # Shared bus to the other API processes (live_event_bus.DbLiveEventBus), or None.
        self.bus: Any = None
        # Subjects online on other processes (instance_registry.online_elsewhere), or None.
        self.online_elsewhere: Callable[[], set[str]] | None = None

    def subscribe(self, subject: str) -> _Subscriber:
        sub = _Subscriber(subject=subject, loop=asyncio.get_running_loop(), queue=asyncio.Queue(QUEUE_MAX))
        with self._lock:
            subs = self._subs.setdefault(subject, [])
            subs.append(sub)
            evicted = subs[:-MAX_STREAMS_PER_SUBJECT] if len(subs) > MAX_STREAMS_PER_SUBJECT else []
            del subs[: len(evicted)]
        for old in evicted:
            try:
                old.loop.call_soon_threadsafe(self._close, old)
            except RuntimeError:  # loop closed — that stream is already gone
                continue
        return sub

    @staticmethod
    def _close(sub: _Subscriber) -> None:
        sub.closed = True
        if sub.queue.full():
            sub.queue.get_nowait()  # make room so the close reaches the stream now
        sub.queue.put_nowait(_CLOSE)

    def unsubscribe(self, sub: _Subscriber) -> None:
        with self._lock:
            subs = self._subs.get(sub.subject, [])
            if sub in subs:
                subs.remove(sub)
            if not subs:
                self._subs.pop(sub.subject, None)

    def is_online(self, subject: str) -> bool:
        with self._lock:
            if self._subs.get(subject):
                return True
        return self.online_elsewhere is not None and subject in self.online_elsewhere()

    def online_subjects(self) -> set[str]:
        """Subjects with a stream open on this process."""
        with self._lock:
            return {s for s, subs in self._subs.items() if subs}

    def publish(self, subjects: set[str] | list[str], event: dict[str, Any]) -> int:
        """Send ``event`` to every open stream of ``subjects``. Returns streams reached here;
        with a shared bus the other processes deliver to theirs."""
        wanted = {s for s in subjects if s}
        if self.bus is not None and wanted:
            self.bus.publish(wanted, event)
        return self.deliver_local(wanted, event)

    def deliver_local(self, subjects: set[str] | list[str], event: dict[str, Any]) -> int:
        """Send ``event`` to this process's open streams of ``subjects``."""
        with self._lock:
            targets = [s for subj in set(subjects) if subj for s in self._subs.get(subj, [])]
        for sub in targets:
            try:
                sub.loop.call_soon_threadsafe(self._offer, sub, event)
            except RuntimeError:  # loop closed — the stream is going away
                continue
        return len(targets)

    @staticmethod
    def _offer(sub: _Subscriber, event: dict[str, Any]) -> None:
        try:
            sub.queue.put_nowait(event)
        except asyncio.QueueFull:
            # Slow client: tell it to resync instead of growing memory.
            sub.dropped = True


@dataclass(frozen=True)
class StreamIdentity:
    subject: str
    role: str
    clinic_id: str | None


_TICKET_PREFIX = "st"
_TICKET_LEASE = "sse-ticket:"


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


@dataclass
class StreamTicketService:
    """Single-use stream tickets. Without ``leases`` they live in this process; with a shared
    lease store (several API processes) they are signed with ``secret`` and claimed once in it."""

    ttl_seconds: int = 60
    clock: Callable[[], float] = time.monotonic
    secret: str | None = None
    leases: Any = None
    _tickets: dict[str, tuple[StreamIdentity, float]] = field(default_factory=dict)
    _lock: threading.Lock = field(default_factory=threading.Lock)

    @property
    def shared(self) -> bool:
        return bool(self.secret) and self.leases is not None

    def _sign(self, payload: str) -> str:
        key = hashlib.sha256(f"vetmind-stream-ticket|{self.secret}".encode()).digest()
        return _b64(hmac.new(key, f"{_TICKET_PREFIX}.{payload}".encode(), hashlib.sha256).digest())

    def issue(self, identity: StreamIdentity) -> str:
        if self.shared:
            body = {
                "sub": identity.subject,
                "role": identity.role,
                "cid": identity.clinic_id,
                "exp": time.time() + self.ttl_seconds,
                "n": secrets.token_hex(12),
            }
            payload = _b64(json.dumps(body, separators=(",", ":")).encode())
            return f"{_TICKET_PREFIX}.{payload}.{self._sign(payload)}"
        raw = secrets.token_urlsafe(24)
        now = self.clock()
        with self._lock:
            # Drop expired tickets while we are here.
            for key in [k for k, (_, exp) in self._tickets.items() if exp <= now]:
                del self._tickets[key]
            self._tickets[raw] = (identity, now + self.ttl_seconds)
        return raw

    def consume(self, raw: str) -> StreamIdentity | None:
        if self.shared:
            return self._consume_signed(raw)
        with self._lock:
            entry = self._tickets.pop(raw, None)
        if entry is None:
            return None
        identity, expires = entry
        return identity if expires > self.clock() else None

    def _consume_signed(self, raw: str) -> StreamIdentity | None:
        try:
            prefix, payload, sig = raw.split(".")
        except ValueError:
            return None
        if prefix != _TICKET_PREFIX or not hmac.compare_digest(self._sign(payload), sig):
            return None
        try:
            body = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        except ValueError:
            return None
        if float(body.get("exp", 0)) <= time.time():
            return None
        if not self.leases.try_claim(_TICKET_LEASE + str(body.get("n")), self.ttl_seconds + 60):
            return None  # already used, here or on another process
        self.leases.purge_expired(_TICKET_LEASE)
        return StreamIdentity(subject=str(body["sub"]), role=str(body["role"]), clinic_id=body.get("cid"))


def format_sse(event: dict[str, Any]) -> str:
    name = str(event.get("type", "message"))
    data = json.dumps(event, ensure_ascii=False, default=str)
    return f"event: {name}\ndata: {data}\n\n"


async def event_stream(
    broker: LiveEventBroker,
    subject: str,
    *,
    is_disconnected: Callable[[], Awaitable[bool]],
    heartbeat_s: float = HEARTBEAT_S,
) -> AsyncIterator[str]:
    """Yield SSE frames for ``subject`` until the client goes away."""
    sub = broker.subscribe(subject)
    try:
        yield "retry: 3000\n\n"
        yield format_sse({"type": "ready"})
        while True:
            if await is_disconnected():
                break
            if sub.dropped:
                sub.dropped = False
                yield format_sse({"type": "resync"})
            try:
                event = await asyncio.wait_for(sub.queue.get(), timeout=heartbeat_s)
            except asyncio.TimeoutError:
                if sub.closed:
                    break
                yield ": ping\n\n"
                continue
            yield format_sse(event)
            if event is _CLOSE:
                break
    finally:
        broker.unsubscribe(sub)
