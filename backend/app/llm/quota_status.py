"""Which provider models have a spent quota, and until when.

The VLM adapter marks a model when the provider answers 429 for a daily / closed quota, and clears
it on the next successful call. The UI reads this before an analysis so the user learns at once
that image analysis cannot run (or runs on the fallback model) instead of after a long wait.
Only model ids and times are stored, never prompts or patient data.
"""

from __future__ import annotations

import json
import logging
import os
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

_log = logging.getLogger(__name__)

# Without a provider hint, assume the quota comes back within a day (Gemini resets daily).
DEFAULT_BLOCK = timedelta(hours=24)
_lock = threading.Lock()
_blocks: dict[str, datetime] | None = None


def _path() -> Optional[Path]:
    raw = os.getenv("VETMIND_QUOTA_STATUS_FILE", "").strip()
    if raw:
        return Path(raw)
    if os.getenv("VETMIND_STORAGE", "").strip().lower() == "memory":
        return None
    return Path(__file__).resolve().parents[2] / "data" / "usage" / "quota_status.json"


def _load() -> dict[str, datetime]:
    global _blocks
    if _blocks is None:
        _blocks = {}
        path = _path()
        if path is not None and path.is_file():
            try:
                for model, until in json.loads(path.read_text("utf-8")).items():
                    _blocks[str(model)] = datetime.fromisoformat(str(until))
            except (OSError, ValueError, AttributeError):
                _log.warning("quota status file unreadable; starting empty", exc_info=True)
    return _blocks


def _save(blocks: dict[str, datetime]) -> None:
    path = _path()
    if path is None:
        return
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({m: u.isoformat() for m, u in blocks.items()}), "utf-8")
    except OSError:
        _log.warning("quota status could not be saved", exc_info=True)


def mark_exhausted(model: str, *, retry_after_s: float | None = None, now: datetime | None = None) -> None:
    now = now or datetime.now(timezone.utc)
    until = now + (timedelta(seconds=retry_after_s) if retry_after_s else DEFAULT_BLOCK)
    with _lock:
        blocks = _load()
        blocks[model] = until
        _save(blocks)


def clear(model: str) -> None:
    with _lock:
        blocks = _load()
        if blocks.pop(model, None) is not None:
            _save(blocks)


def blocked_until(model: str, *, now: datetime | None = None) -> datetime | None:
    now = now or datetime.now(timezone.utc)
    with _lock:
        until = _load().get(model)
    return until if until and until > now else None


def vision_status(primary: str | None, fallbacks: Iterable[str] = (), *, now: datetime | None = None) -> dict[str, Any]:
    """``state``: "ok" | "fallback" (primary spent, a fallback is open) | "blocked" (every model spent)."""
    if not primary:
        return {"state": "ok", "model": None, "blocked_until": None, "fallback_model": None}
    chain = [primary, *[m for m in fallbacks if m and m != primary]]
    spent = {m: blocked_until(m, now=now) for m in chain}
    until = spent[primary]
    if until is None:
        return {"state": "ok", "model": primary, "blocked_until": None, "fallback_model": None}
    open_fallback = next((m for m in chain[1:] if spent[m] is None), None)
    return {
        "state": "fallback" if open_fallback else "blocked",
        "model": primary,
        "blocked_until": min(u for u in spent.values() if u).isoformat() if not open_fallback else until.isoformat(),
        "fallback_model": open_fallback,
    }


def reset_for_tests() -> None:
    global _blocks
    with _lock:
        _blocks = None
