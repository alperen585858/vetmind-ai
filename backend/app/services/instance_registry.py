"""Which API processes are alive, so one process never closes another's running analysis.

With the thread job backend an analysis lives in the process that started it. A process that
starts again used to fail every open job in the shared database, also the ones other replicas
were still running (#118 assumed one process). Each process now has an id (``INSTANCE_ID``),
stamps every job it starts with it (``AnalysisJob.runner_id``) and records a heartbeat in the
shared app-settings store; a starting process closes only jobs whose runner has stopped beating.
A beat also carries who has a live stream open on that process, so "online" in messages holds
across processes (up to one beat late).
"""

from __future__ import annotations

import logging
import threading
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from app.services.app_settings_store import AppSettingsStore
from app.workers.process_id import INSTANCE_ID, process_exited

_log = logging.getLogger(__name__)

HEARTBEAT_S = 30
# A runner is gone after this long without a beat (several missed beats, not one slow write).
STALE_AFTER_S = 120
_KEY = "runtime:instances"


class InstanceRegistry:
    def __init__(self, store: AppSettingsStore, *, instance_id: str = INSTANCE_ID,
                 clock: Callable[[], datetime] | None = None) -> None:
        self._store = store
        self.instance_id = instance_id
        self._clock = clock or (lambda: datetime.now(timezone.utc))
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        # Subjects with an open live stream on this process (set by the container), or None.
        self.online_here: Callable[[], set[str]] | None = None
        self._remote_cache: tuple[datetime, set[str]] | None = None

    def _beats(self) -> dict[str, dict[str, Any]]:
        row = self._store.get(_KEY) or {}
        out: dict[str, dict[str, Any]] = {}
        for key, value in row.items():
            if isinstance(value, str):  # older format: the time only
                value = {"at": value}
            if isinstance(value, dict) and _parse(value.get("at")) is not None:
                out[key] = value
        return out

    def beat(self) -> None:
        """Record this process as alive; forget instances silent for a day."""
        now = self._clock()
        beats = {
            k: v for k, v in self._beats().items()
            if k != self.instance_id and now - _parse(v["at"]) < timedelta(days=1)  # type: ignore[operator]
        }
        mine: dict[str, Any] = {"at": now.isoformat()}
        if self.online_here is not None:
            mine["online"] = sorted(self.online_here())
        beats[self.instance_id] = mine
        self._store.set(_KEY, beats, updated_by=None)

    def _fresh(self, record: dict[str, Any] | None) -> bool:
        at = _parse(record.get("at")) if record else None
        return at is not None and self._clock() - at < timedelta(seconds=STALE_AFTER_S)

    def alive(self, instance_id: str | None) -> bool:
        """True while ``instance_id`` beat within STALE_AFTER_S. This process is always alive."""
        if not instance_id:
            return False
        if instance_id == self.instance_id:
            return True
        return self._fresh(self._beats().get(instance_id))

    def exited_here(self, instance_id: str | None) -> bool:
        """True when ``instance_id`` ran on this host and is gone (see ``process_exited``)."""
        return process_exited(instance_id, me=self.instance_id)

    def others_alive(self) -> bool:
        return any(self._fresh(v) for k, v in self._beats().items() if k != self.instance_id)

    def online_elsewhere(self) -> set[str]:
        """Subjects with a live stream on another live process (read at most once a beat)."""
        now = self._clock()
        if self._remote_cache and now - self._remote_cache[0] < timedelta(seconds=HEARTBEAT_S):
            return self._remote_cache[1]
        subjects: set[str] = set()
        for key, record in self._beats().items():
            if key != self.instance_id and self._fresh(record):
                subjects.update(s for s in record.get("online") or [] if isinstance(s, str))
        self._remote_cache = (now, subjects)
        return subjects

    def start(self) -> None:
        """Beat now and then every HEARTBEAT_S on a daemon thread (idempotent)."""
        if self._thread is not None:
            return
        self.beat()

        def _loop() -> None:
            while not self._stop.wait(HEARTBEAT_S):
                try:
                    self.beat()
                except Exception:  # noqa: BLE001 — a missed beat must not kill the process
                    _log.warning("instance heartbeat failed", exc_info=True)

        self._thread = threading.Thread(target=_loop, name="instance-heartbeat", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        """Stop beating and say so: whoever starts next need not wait for the beat to go stale."""
        self._stop.set()
        if self._thread is None:
            return
        self._thread.join(timeout=2)
        try:
            beats = self._beats()
            if beats.pop(self.instance_id, None) is not None:
                self._store.set(_KEY, beats, updated_by=None)
        except Exception as exc:  # noqa: BLE001 — shutting down; the beat goes stale by itself
            _log.warning("could not remove the heartbeat (%s)", type(exc).__name__)


def _parse(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        at = datetime.fromisoformat(value)
    except ValueError:
        return None
    return at if at.tzinfo else at.replace(tzinfo=timezone.utc)
