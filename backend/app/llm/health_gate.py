"""Is a preferred model server usable right now?

Requests only read the last result (``ready``). The check (health + compatibility) runs in
``refresh``, called by a background watcher at most once per ``recheck_s``, so a slow or
unreachable server never holds up a report. A failure seen while using the server marks it down
until the next successful check.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable

log = logging.getLogger(__name__)


class HealthGate:
    def __init__(
        self,
        name: str,
        check: Callable[[], None],
        *,
        recheck_s: float = 60.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.name = name
        self._check = check
        self._recheck_s = recheck_s
        self._clock = clock
        self._lock = threading.Lock()
        self._ready = False
        self._reason = "not checked yet"
        self._checked_at: float | None = None
        self._checking = False

    def ready(self) -> bool:
        """Last known state; never runs the check."""
        return self._ready

    def refresh(self) -> bool:
        """Run the check if it is due (not run before, or ``recheck_s`` since the last one)."""
        with self._lock:
            due = self._checked_at is None or self._clock() - self._checked_at >= self._recheck_s
            if not due or self._checking:
                return self._ready
            self._checking = True
        try:
            self._check()
            ok, reason = True, ""
        except Exception as exc:  # noqa: BLE001 - any failure means "do not use it yet"
            ok, reason = False, f"{type(exc).__name__}: {exc}"[:300]
        with self._lock:
            if ok != self._ready:
                log.warning("Preferred %s server is now %s. %s", self.name, "in use" if ok else "not used", reason)
            self._ready, self._reason = ok, reason
            self._checked_at = self._clock()
            self._checking = False
            return self._ready

    def mark_down(self, reason: str) -> None:
        with self._lock:
            if self._ready:
                log.warning("Preferred %s server failed in use; using the fallback. %s", self.name, reason)
            self._ready, self._reason = False, reason[:300]
            self._checked_at = self._clock()

    @property
    def is_ready(self) -> bool:
        return self._ready

    def status(self) -> dict[str, object]:
        return {"name": self.name, "ready": self._ready, "reason": self._reason}
