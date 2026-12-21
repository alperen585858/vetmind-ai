"""The one place that says what "now" is (timezone-aware UTC) and what day it is in the clinic."""

from __future__ import annotations

import threading
from datetime import datetime, timedelta, timezone

_lock = threading.Lock()
_last: datetime | None = None
_TICK = timedelta(microseconds=1)
# Turkey keeps UTC+3 all year. Records are stored in UTC; documents, days and months follow the clinic.
CLINIC_TZ = timezone(timedelta(hours=3))


def _wall() -> datetime:
    return datetime.now(timezone.utc)


def utcnow() -> datetime:
    """Never the same value twice in this process, never earlier than the last one.

    Two records created back to back can read the same wall-clock value (Windows clock
    ticks are coarse), and every "created before / after" rule would then call them
    equal: a prior study would vanish from its later case. A tie moves on by 1 µs.
    """
    global _last
    now = _wall()
    with _lock:
        if _last is not None and now <= _last:
            now = _last + _TICK
        _last = now
    return now


def clinic_time(value: datetime | None = None) -> datetime:
    """``value`` (or now) as the clinic's clock shows it; a value without a zone is UTC."""
    at = value if value is not None else _wall()
    return (at if at.tzinfo is not None else at.replace(tzinfo=timezone.utc)).astimezone(CLINIC_TZ)
