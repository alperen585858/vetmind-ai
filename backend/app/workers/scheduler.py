"""Periodic background jobs of the API process (Initiative 1, phase C).

The expert SLA sweep (backfill due dates, warn about reports running late) used to run inside
whichever request happened to come in after the interval: that user waited for a scan of every
open case. It now runs on this thread. With several workers the job lease
(``app.storage.leases``) makes one of them run it per interval; the others skip.

A failing run is logged and retried on the next tick; it never stops the thread.
"""

from __future__ import annotations

import logging
import threading
from typing import Any

_log = logging.getLogger(__name__)


class BackgroundScheduler:
    def __init__(self, container: Any, *, tick_s: float | None = None) -> None:
        self._container = container
        interval = float(container.settings.sla_sweep_interval_s)
        # Tick faster than the interval so a lease freed by another worker is picked up soon;
        # the lease, not the tick, decides how often the sweep actually runs.
        self._tick_s = tick_s if tick_s is not None else max(1.0, min(interval / 4, 15.0))
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.runs = 0
        self.failures = 0

    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def start(self) -> None:
        if self.running:
            return
        self._stop.clear()
        self._container.cases.sla_sweep_in_background = True
        self._thread = threading.Thread(target=self._run, name="vetmind-scheduler", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 5.0) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout)
        self._thread = None
        # Requests take over again (throttled) if the thread is gone.
        self._container.cases.sla_sweep_in_background = False

    def run_once(self) -> int:
        try:
            # An analysis left by a process that died after this one started (#118, --reload).
            self._container.analysis.recover_stale_jobs()
        except Exception:
            _log.exception("closing analyses of stopped processes failed; retrying on the next tick")
        try:
            # An analysis whose result could not be stored (database away when it ended).
            self._container.analysis.settle_unsaved_runs()
        except Exception:
            _log.exception("storing late analysis results failed; retrying on the next tick")
        try:
            emitted = int(self._container.cases.sweep_sla_if_due(background=True))
            self.runs += 1
            return emitted
        except Exception:
            self.failures += 1
            _log.exception("background SLA sweep failed; retrying on the next tick")
            return 0

    def _run(self) -> None:
        while not self._stop.is_set():
            self.run_once()
            self._stop.wait(self._tick_s)
