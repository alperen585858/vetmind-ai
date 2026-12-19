"""Shared bus for live (SSE) events between API processes, on the existing database.

A browser's stream is open on one process, but the event (a new message, a notification) can
happen on another. With VETMIND_LIVE_EVENT_BUS=db every process writes what it publishes to the
``live_events`` table and reads the other processes' rows about once a second, delivering them
to its own streams. No new service or dependency; rows are deleted after KEEP_S.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from typing import Any, Callable

from app.storage.sql import SqlConnection

_log = logging.getLogger(__name__)

POLL_S = 1.0
KEEP_S = 120.0
_BATCH = 500


class DbLiveEventBus:
    def __init__(
        self,
        conn: SqlConnection,
        *,
        origin: str,
        deliver: Callable[[set[str], dict[str, Any]], int],
        poll_s: float = POLL_S,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._conn = conn
        self._origin = origin
        self._deliver = deliver
        self._poll_s = poll_s
        self._clock = clock
        self._lock = threading.Lock()
        self._last_id: int | None = None
        self._last_purge = 0.0
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def publish(self, subjects: set[str], event: dict[str, Any]) -> None:
        """Hand the event to the other processes (this one delivered it already)."""
        with self._lock:
            try:
                self._conn.execute(
                    "INSERT INTO live_events (origin, subjects, event, created_at) VALUES (?, ?, ?, ?)",
                    (self._origin, json.dumps(sorted(subjects)), json.dumps(event, default=str), self._clock()),
                )
                self._conn.commit()
            except Exception:  # noqa: BLE001 — a live update is best effort; the page still refreshes
                self._conn.rollback()
                _log.warning("live event not shared with other processes", exc_info=True)

    def poll_once(self) -> int:
        """Deliver rows other processes wrote since the last poll. Returns how many."""
        with self._lock:
            try:
                if self._last_id is None:
                    # Start at the end: events from before this process started are stale.
                    row = self._conn.execute("SELECT MAX(id) AS m FROM live_events").fetchone()
                    self._last_id = int(row["m"] or 0) if row else 0
                    self._conn.commit()
                    return 0
                rows = self._conn.execute(
                    "SELECT id, origin, subjects, event FROM live_events WHERE id > ? ORDER BY id LIMIT ?",
                    (self._last_id, _BATCH),
                ).fetchall()
                now = self._clock()
                if now - self._last_purge > KEEP_S / 2:
                    self._conn.execute("DELETE FROM live_events WHERE created_at < ?", (now - KEEP_S,))
                    self._last_purge = now
                self._conn.commit()
            except Exception:  # noqa: BLE001
                self._conn.rollback()
                _log.warning("live event poll failed", exc_info=True)
                return 0
            if rows:
                self._last_id = int(rows[-1]["id"])
        delivered = 0
        for row in rows:
            if row["origin"] == self._origin:
                continue
            try:
                self._deliver(set(json.loads(row["subjects"])), json.loads(row["event"]))
                delivered += 1
            except (ValueError, TypeError):
                continue
        return delivered

    def start(self) -> None:
        if self._thread is not None:
            return
        self.poll_once()

        def _loop() -> None:
            while not self._stop.wait(self._poll_s):
                self.poll_once()

        self._thread = threading.Thread(target=_loop, name="live-event-bus", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
