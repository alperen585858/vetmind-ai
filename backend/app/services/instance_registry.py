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
import os
import socket
import sys
import threading
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from app.services.app_settings_store import AppSettingsStore

_log = logging.getLogger(__name__)

_HOST = socket.gethostname()[:40]
_START = uuid.uuid4().hex[:8]
INSTANCE_ID = f"{_HOST}:{os.getpid()}:{_START}"
HEARTBEAT_S = 30
# A runner is gone after this long without a beat (several missed beats, not one slow write).
STALE_AFTER_S = 120
_KEY = "runtime:instances"


def _windows_pid_exists(pid: int) -> bool:
    """``os.kill(pid, 0)`` only asks on POSIX; on Windows signal 0 is Ctrl+C, sent to the process."""
    if sys.platform != "win32":
        raise RuntimeError("Windows only")
    import ctypes

    synchronize, invalid_parameter, wait_timeout = 0x00100000, 87, 0x102
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.restype = ctypes.c_void_p
    kernel32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
    handle = kernel32.OpenProcess(synchronize, False, pid)
    if not handle:
        return ctypes.get_last_error() != invalid_parameter  # any other error: it exists, not ours to open
    try:
        # A finished process keeps its pid while somebody holds a handle to it.
        return kernel32.WaitForSingleObject(handle, 0) == wait_timeout
    finally:
        kernel32.CloseHandle(handle)


def this_process() -> str:
    """``INSTANCE_ID``, but right in a forked child too (an RQ worker forks one per job)."""
    return f"{_HOST}:{os.getpid()}:{_START}"


def pid_exists(pid: int) -> bool:
    if sys.platform == "win32":
        return _windows_pid_exists(pid)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except OSError:
        return True  # exists, owned by another user
    return True


def host_of(instance_id: str) -> str:
    return instance_id.rsplit(":", 2)[0]


def process_exited(instance_id: str | None, *, me: str) -> bool:
    """True when ``instance_id`` ran on this host and its process no longer exists.

    Asked of the operating system, not of a beat: a live process whose beat stalls is not exited,
    and after a quick restart the killed process is gone before its last beat goes stale. A
    restarted container gives the new process the old pid: an id with our pid that is not ours
    is that earlier process. Another host's process, an unreadable id or ``me``: False.
    """
    parts = (instance_id or "").rsplit(":", 2)
    if len(parts) != 3 or instance_id == me or parts[0] != _HOST:
        return False
    try:
        pid = int(parts[1])
    except ValueError:
        return False
    return pid > 0 and (pid == os.getpid() or not pid_exists(pid))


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
