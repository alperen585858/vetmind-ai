"""Cross-process analyze concurrency gate (thread + RQ workers on one host).

Process-local ``threading.Semaphore`` is insufficient when RQ spawns separate
processes. This gate uses an exclusive file lock + counter so sync and async
paths share one limit. Not a distributed cluster lock (no Redis required).
"""

from __future__ import annotations

import os
import threading
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Callable


@dataclass
class AnalyzeGate:
    """Try-acquire / release with no blocking wait (fail-fast like HTTP 429)."""

    max_concurrent: int
    path: Path
    _thread_lock: threading.Lock = threading.Lock()

    def __post_init__(self) -> None:
        self.max_concurrent = max(1, int(self.max_concurrent))
        self.path = Path(self.path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if not self.path.exists():
            self.path.write_text("0\n", encoding="utf-8")

    def try_acquire(self) -> bool:
        with self._thread_lock:
            return self._with_file_lock(self._try_inc)

    def release(self) -> None:
        with self._thread_lock:
            self._with_file_lock(self._dec)

    def reset(self) -> None:
        """Set the counter back to 0. Only safe when no process holds a slot (#118):
        a restart never releases the slots of the analyses it killed."""
        with self._thread_lock:
            self._with_file_lock(lambda f: self._write_count(f, 0))

    def _try_inc(self, f) -> bool:
        count = self._read_count(f)
        if count >= self.max_concurrent:
            return False
        self._write_count(f, count + 1)
        return True

    def _dec(self, f) -> None:
        count = self._read_count(f)
        self._write_count(f, max(0, count - 1))

    def _read_count(self, f) -> int:
        f.seek(0)
        raw = f.read().strip()
        if not raw:
            return 0
        try:
            return max(0, int(raw))
        except ValueError:
            return 0

    def _write_count(self, f, value: int) -> None:
        f.seek(0)
        f.truncate()
        f.write(f"{value}\n")
        f.flush()
        os.fsync(f.fileno())

    def _with_file_lock(self, fn):
        if os.name == "nt":
            return self._with_windows_lock(fn)
        import fcntl

        with open(self.path, "a+", encoding="utf-8") as f:
            fcntl.flock(f.fileno(), fcntl.LOCK_EX)
            try:
                return fn(f)
            finally:
                fcntl.flock(f.fileno(), fcntl.LOCK_UN)

    def _with_windows_lock(self, fn):
        # fcntl is POSIX-only; msvcrt byte-range lock on byte 0 gives the same exclusion.
        import msvcrt

        with open(self.path, "a+", encoding="utf-8") as f:
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_LOCK, 1)
            try:
                return fn(f)
            finally:
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)


class StartQueue:
    """Waiting line in front of the gate: background analyses start in the order they came.

    The order holds within one process. Several processes on one host share the gate's limit, and
    whichever asks first gets the free slot.
    """

    def __init__(self, gate: AnalyzeGate, *, poll_s: float = 0.5) -> None:
        self._gate = gate
        self._poll_s = poll_s
        self._waiting: deque[str] = deque()
        self._lock = threading.Lock()

    def join(self, job_id: str) -> None:
        """Take a place now; ``wait_turn`` for the same job then waits at that place."""
        with self._lock:
            if job_id not in self._waiting:
                self._waiting.append(job_id)

    def leave(self, job_id: str) -> None:
        """Give the place up: nobody is going to wait for this job."""
        with self._lock:
            if job_id in self._waiting:
                self._waiting.remove(job_id)

    def wait_turn(self, job_id: str, *, still_wanted: Callable[[], bool]) -> bool:
        """Block until ``job_id`` holds a slot (True; the caller releases it) or is not wanted any more."""
        self.join(job_id)
        try:
            while still_wanted():
                with self._lock:
                    first = self._waiting[0] == job_id
                if first and self._gate.try_acquire():
                    return True
                time.sleep(self._poll_s)
            return False
        finally:
            self.leave(job_id)


def build_analyze_gate(*, max_concurrent: int, path: Path | None) -> AnalyzeGate:
    if path is None:
        import tempfile

        # Isolated default for unit tests / ephemeral processes (not shared cluster lock).
        root = Path(tempfile.mkdtemp(prefix="vetmind-analyze-gate-")) / "analyze_gate.count"
    else:
        root = path
    return AnalyzeGate(max_concurrent=max_concurrent, path=root)
