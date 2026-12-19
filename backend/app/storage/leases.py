"""Time-limited leases so only one process runs a periodic job per interval.

``try_claim(name, ttl_s)`` succeeds for exactly one caller until the lease expires, across
every process sharing the database. Claiming is one conditional UPDATE (after making sure the
row exists), which both SQLite and PostgreSQL apply atomically. A crashed holder blocks
nobody for longer than ``ttl_s``. Memory mode keeps the leases in the process.
"""

from __future__ import annotations

import os
import socket
import threading
import time
import uuid
from typing import Callable

from app.storage.sql import SqlConnection


def process_holder_id() -> str:
    return f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:8]}"


class LeaseStore:
    def __init__(self, conn: SqlConnection | None = None, *, clock: Callable[[], float] = time.time) -> None:
        self._conn = conn
        self._clock = clock
        self._lock = threading.Lock()
        self._memory: dict[str, tuple[str, float]] = {}
        self.holder = process_holder_id()

    def try_claim(self, name: str, ttl_s: float) -> bool:
        """Take the lease ``name`` for ``ttl_s`` seconds if nobody holds an unexpired one."""
        now = self._clock()
        expires = now + max(ttl_s, 0.0)
        with self._lock:
            if self._conn is None:
                held = self._memory.get(name)
                if held is not None and held[1] > now:
                    return False
                self._memory[name] = (self.holder, expires)
                return True
            conn = self._conn
            try:
                conn.execute(
                    "INSERT INTO job_leases (name, holder, expires_at) VALUES (?, ?, ?) "
                    "ON CONFLICT (name) DO NOTHING",
                    (name, "", 0.0),
                )
                cur = conn.execute(
                    "UPDATE job_leases SET holder = ?, expires_at = ? WHERE name = ? AND expires_at <= ?",
                    (self.holder, expires, name, now),
                )
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            return cur.rowcount == 1

    def purge_expired(self, prefix: str) -> None:
        """Drop expired leases whose name starts with ``prefix`` (one-off names, e.g. used tickets)."""
        now = self._clock()
        with self._lock:
            if self._conn is None:
                for name in [n for n, (_, exp) in self._memory.items() if n.startswith(prefix) and exp <= now]:
                    del self._memory[name]
                return
            try:
                self._conn.execute(
                    "DELETE FROM job_leases WHERE SUBSTR(name, 1, ?) = ? AND expires_at <= ?",
                    (len(prefix), prefix, now),
                )
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise

    def holder_of(self, name: str) -> str | None:
        with self._lock:
            if self._conn is None:
                held = self._memory.get(name)
                return held[0] if held else None
            row = self._conn.execute("SELECT holder FROM job_leases WHERE name = ?", (name,)).fetchone()
            return (row["holder"] or None) if row else None

    def close(self) -> None:
        with self._lock:
            if self._conn is not None:
                self._conn.close()
