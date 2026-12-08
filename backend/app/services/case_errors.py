"""Errors of the case store that callers handle (kept apart to avoid import cycles)."""

from __future__ import annotations

import logging
import random
import time
from typing import Callable, TypeVar

T = TypeVar("T")
_log = logging.getLogger(__name__)


class ConcurrentCaseUpdate(RuntimeError):
    """The case changed after it was read; the write was refused (nothing was lost).

    Raised by ``save_case`` when the stored row version differs from the one the object was
    read at. ``CaseService.mutate_case`` re-reads and retries; elsewhere the API answers 409.
    """

    def __init__(self, case_id: str) -> None:
        super().__init__(f"Case {case_id} was changed by someone else; reload and try again.")
        self.case_id = case_id


def retry_on_conflict(fn: Callable[[], T], *, attempts: int = 8, what: str = "case write") -> T:
    """Run ``fn`` (which re-reads the case itself) again when its save hits a concurrent change.

    Back-off is jittered and short (a few ms, doubling): conflicts come from requests touching the
    same case at the same moment, which finish quickly.
    """
    for attempt in range(attempts):
        try:
            return fn()
        except ConcurrentCaseUpdate:
            if attempt == attempts - 1:
                _log.warning("%s: still contended after %d attempts", what, attempts)
                raise
            time.sleep(random.uniform(0, 0.004 * 2**attempt))
    raise AssertionError("unreachable")
