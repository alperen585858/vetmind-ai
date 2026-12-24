"""Cross-process analyze concurrency gate (thread + RQ workers on one host).

Process-local ``threading.Semaphore`` is insufficient when RQ spawns separate
processes. This gate uses an exclusive file lock + one line per held slot (who holds
it) so sync and async paths share one limit, and the slot of a process that died frees itself. Not a distributed cluster lock (no Redis required).
"""

from __future__ import annotations

import os
import threading
import time
from bisect import insort
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from app.services.instance_registry import host_of, process_exited, this_process


@dataclass
class AnalyzeGate:
    """Try-acquire / release with no blocking wait (fail-fast like HTTP 429)."""

    max_concurrent: int
    path: Path
    holder: Callable[[], str] = this_process
    _thread_lock: threading.Lock = threading.Lock()

    def __post_init__(self) -> None:
        self.max_concurrent = max(1, int(self.max_concurrent))
        self.path = Path(self.path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if not self.path.exists():
            self.path.touch()

    def try_acquire(self) -> bool:
        with self._thread_lock:
            return self._with_file_lock(self._try_inc)

    def release(self) -> None:
        """Give back one slot this process holds; without one nothing happens."""
        with self._thread_lock:
            self._with_file_lock(self._drop_mine)

    def held(self) -> int:
        with self._thread_lock:
            return self._with_file_lock(lambda f: len(self._read(f)))

    def reset(self) -> None:
        """Free every slot. Only safe when no process holds one (#118)."""
        with self._thread_lock:
            self._with_file_lock(lambda f: self._write(f, []))

    def forget_other_hosts(self, alive: Callable[[str], bool]) -> None:
        """Free the slots of processes on other hosts (a container that was replaced) that
        ``alive`` does not know; the operating system answers only for this host."""
        mine = host_of(self.holder())
        with self._thread_lock:
            strangers = {h for h in self._with_file_lock(self._read) if host_of(h) != mine}
            gone = {h for h in strangers if not alive(h)}
            if gone:
                self._with_file_lock(lambda f: self._write(f, [h for h in self._read(f) if h not in gone]))

    def _try_inc(self, f) -> bool:
        holders = self._read(f)
        if len(holders) >= self.max_concurrent:
            return False
        self._write(f, [*holders, self.holder()])
        return True

    def _drop_mine(self, f) -> None:
        holders = self._read(f)
        if self.holder() in holders:
            holders.remove(self.holder())
            self._write(f, holders)

    def _read(self, f) -> list[str]:
        """Who holds a slot, without processes of this host that are gone. A plain number (the
        format before) is dropped: the processes it counted ended with the update."""
        f.seek(0)
        me = self.holder()
        lines = [line.strip() for line in f.read().splitlines()]
        return [h for h in lines if h.count(":") >= 2 and not process_exited(h, me=me)]

    def _write(self, f, holders: list[str]) -> None:
        f.seek(0)
        f.truncate()
        f.write("".join(f"{h}\n" for h in holders))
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
        self._waiting: list[tuple[float, str]] = []  # (asked at, job id), first come first
        self._lock = threading.Lock()

    def join(self, job_id: str, *, asked_at: float | None = None) -> None:
        """Take a place now, by the time it was asked for; ``wait_turn`` then waits at that place."""
        with self._lock:
            if all(waiting != job_id for _, waiting in self._waiting):
                insort(self._waiting, (time.time() if asked_at is None else asked_at, job_id))

    def leave(self, job_id: str) -> None:
        """Give the place up: nobody is going to wait for this job."""
        with self._lock:
            self._waiting = [w for w in self._waiting if w[1] != job_id]

    def wait_turn(self, job_id: str, *, still_wanted: Callable[[], bool]) -> bool:
        """Block until ``job_id`` holds a slot (True; the caller releases it) or is not wanted any more."""
        self.join(job_id)
        try:
            while still_wanted():
                with self._lock:
                    first = bool(self._waiting) and self._waiting[0][1] == job_id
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
