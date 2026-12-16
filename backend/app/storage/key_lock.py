"""A lock per key (one PACS study, one upload) that also holds across processes.

Every process takes an in-process lock for the key first, so its own threads queue
without opening database connections. With PostgreSQL it then takes a session-level
advisory lock on a short-lived connection of its own: another API worker or server
holding the same key waits, a different key never does (#345). SQLite and memory
storage run in one process, where the in-process lock is the whole story.
"""

from __future__ import annotations

import threading
from contextlib import contextmanager
from typing import Any, Iterator

# hashtextextended: 64-bit hash of the key, the advisory lock's identifier.
_LOCK = "SELECT pg_advisory_lock(hashtextextended(%s, 0))"
_UNLOCK = "SELECT pg_advisory_unlock(hashtextextended(%s, 0))"


class KeyLock:
    def __init__(self, postgres_url: str | None = None, *, connect_timeout_s: int = 10) -> None:
        self._url = postgres_url
        self._timeout = connect_timeout_s
        self._guard = threading.Lock()
        self._locks: dict[str, tuple[threading.Lock, int]] = {}

    @property
    def across_processes(self) -> bool:
        return self._url is not None

    def is_held(self, key: str) -> bool:
        """Whether a thread of this process holds or waits for ``key``."""
        with self._guard:
            return key in self._locks

    def _acquire_local(self, key: str) -> threading.Lock:
        with self._guard:
            lock, users = self._locks.get(key, (threading.Lock(), 0))
            self._locks[key] = (lock, users + 1)
        lock.acquire()
        return lock

    def _release_local(self, key: str, lock: threading.Lock) -> None:
        lock.release()
        with self._guard:
            _, users = self._locks[key]
            if users <= 1:
                del self._locks[key]  # no table of every key ever locked
            else:
                self._locks[key] = (lock, users - 1)

    @contextmanager
    def hold(self, key: str) -> Iterator[None]:
        lock = self._acquire_local(key)
        try:
            if self._url is None:
                yield
                return
            import psycopg

            with psycopg.connect(self._url, autocommit=True, connect_timeout=self._timeout) as conn:
                conn.execute(_LOCK, (key,))
                try:
                    yield
                finally:
                    # Closing the session would release it too; unlock explicitly anyway.
                    conn.execute(_UNLOCK, (key,))
        finally:
            self._release_local(key, lock)


def inbox_key(*, clinic_id: str | None, owner: str | None, study_uid: str | None, ingest_id: str | None) -> str:
    """One key per PACS study of a clinic (and vet), else per upload."""
    if study_uid:
        return f"pacs:{clinic_id or '-'}:{owner or '-'}:{study_uid}"
    return f"ingest:{ingest_id or '-'}"


def record_inbox_key(record: Any, ingest_id: str) -> str:
    """The key of a stored ingestion (``None`` when it is gone): the same one PACS takes for
    the study's parts. Clinic, owner and study UID never change after the first part."""
    if record is None:
        return inbox_key(clinic_id=None, owner=None, study_uid=None, ingest_id=ingest_id)
    study = getattr(record, "study", None)
    return inbox_key(
        clinic_id=record.clinic_id,
        owner=record.owner_subject,
        study_uid=study.study_instance_uid if study else None,
        ingest_id=ingest_id,
    )
