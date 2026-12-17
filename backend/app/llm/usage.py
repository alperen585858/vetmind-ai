"""Token, time and cost ledger for every outbound LLM / VLM call.

Each HTTP call to a model provider adds one record (model, input/output tokens, duration, ok).
Records live in memory and are appended to a JSONL file so the admin page survives restarts.
Nothing here calls a model, and no prompt or patient text is stored: only counts.

Cost is shown only when the admin sets prices (USD per 1M tokens) with
VETMIND_LLM_PRICE_IN_PER_M / VETMIND_LLM_PRICE_OUT_PER_M; without them cost stays None
instead of a guessed number.
"""

from __future__ import annotations

import json
import logging
import os
import threading
from collections import deque
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

_log = logging.getLogger(__name__)

MAX_RECORDS = 20_000
KEEP_DAYS = 30


@dataclass(frozen=True)
class UsageRecord:
    at: str  # ISO-8601 UTC
    kind: str  # "report" (text LLM) or "vision" (VLM reading images)
    provider: str
    model: str
    input_tokens: int
    output_tokens: int
    duration_ms: int
    ok: bool


def tokens_from_body(body: Any) -> tuple[int, int]:
    """(input, output) tokens from an OpenAI-, Anthropic- or Gemini-style response; (0, 0) if absent."""
    if not isinstance(body, dict):
        return 0, 0
    usage = body.get("usage")
    if isinstance(usage, dict):
        inp = usage.get("prompt_tokens", usage.get("input_tokens", 0))
        out = usage.get("completion_tokens", usage.get("output_tokens", 0))
        return _int(inp), _int(out)
    meta = body.get("usageMetadata")
    if isinstance(meta, dict):
        return _int(meta.get("promptTokenCount", 0)), _int(meta.get("candidatesTokenCount", 0))
    return 0, 0


def _int(v: Any) -> int:
    return v if isinstance(v, int) and v > 0 else 0


def _price(name: str) -> Optional[float]:
    raw = os.getenv(name, "").strip()
    if not raw:
        return None
    try:
        value = float(raw)
    except ValueError:
        return None
    return value if value >= 0 else None


def _default_path() -> Optional[Path]:
    raw = os.getenv("VETMIND_LLM_USAGE_LOG", "").strip()
    if raw:
        return Path(raw)
    if os.getenv("VETMIND_STORAGE", "").strip().lower() == "memory":
        return None  # tests / throwaway runs: keep it in memory only
    return Path(__file__).resolve().parents[2] / "data" / "usage" / "llm_usage.jsonl"


class UsageLedger:
    def __init__(self, path: Optional[Path] = None) -> None:
        self._path = path
        self._lock = threading.Lock()
        self._records: deque[UsageRecord] = deque(maxlen=MAX_RECORDS)
        self._load()

    def _load(self) -> None:
        if self._path is None or not self._path.exists():
            return
        cutoff = datetime.now(timezone.utc) - timedelta(days=KEEP_DAYS)
        try:
            with self._path.open(encoding="utf-8") as fh:
                for line in fh:
                    try:
                        rec = UsageRecord(**json.loads(line))
                        if datetime.fromisoformat(rec.at) >= cutoff:
                            self._records.append(rec)
                    except (ValueError, TypeError):
                        continue
        except OSError:
            _log.warning("LLM usage log could not be read: %s", self._path, exc_info=True)

    def record(
        self,
        *,
        kind: str,
        provider: str,
        model: str,
        input_tokens: int = 0,
        output_tokens: int = 0,
        duration_ms: int = 0,
        ok: bool = True,
        at: Optional[datetime] = None,
    ) -> None:
        rec = UsageRecord(
            at=(at or datetime.now(timezone.utc)).isoformat(),
            kind=kind,
            provider=provider or "",
            model=model or "",
            input_tokens=max(0, int(input_tokens)),
            output_tokens=max(0, int(output_tokens)),
            duration_ms=max(0, int(duration_ms)),
            ok=bool(ok),
        )
        with self._lock:
            self._records.append(rec)
            if self._path is not None:
                try:
                    self._path.parent.mkdir(parents=True, exist_ok=True)
                    with self._path.open("a", encoding="utf-8") as fh:
                        fh.write(json.dumps(asdict(rec)) + "\n")
                except OSError:
                    _log.warning("LLM usage log could not be written: %s", self._path, exc_info=True)

    def records(self) -> list[UsageRecord]:
        with self._lock:
            return list(self._records)

    def summary(self, *, days: int = 14, now: Optional[datetime] = None) -> dict[str, Any]:
        return summarize(self.records(), days=days, now=now)


def _cost(inp: int, out: int, price_in: Optional[float], price_out: Optional[float]) -> Optional[float]:
    if price_in is None or price_out is None:
        return None
    return round(inp / 1_000_000 * price_in + out / 1_000_000 * price_out, 6)


def summarize(records: Iterable[UsageRecord], *, days: int = 14, now: Optional[datetime] = None) -> dict[str, Any]:
    """Totals for today / last 7 days, a daily series, and a per-model breakdown."""
    now = now or datetime.now(timezone.utc)
    today = now.date()
    price_in = _price("VETMIND_LLM_PRICE_IN_PER_M")
    price_out = _price("VETMIND_LLM_PRICE_OUT_PER_M")

    series: dict[str, dict[str, int]] = {
        (today - timedelta(days=i)).isoformat(): {"input_tokens": 0, "output_tokens": 0, "calls": 0}
        for i in range(days - 1, -1, -1)
    }
    window = {"today": {"calls": 0, "input": 0, "output": 0}, "week": {"calls": 0, "input": 0, "output": 0}}
    models: dict[tuple[str, str], dict[str, Any]] = {}
    week_ms: list[int] = []
    week_failed = 0

    for r in records:
        try:
            at = datetime.fromisoformat(r.at)
        except ValueError:
            continue
        day = at.astimezone(timezone.utc).date()
        age = (today - day).days
        if age < 0:
            continue
        key = day.isoformat()
        if key in series:
            series[key]["input_tokens"] += r.input_tokens
            series[key]["output_tokens"] += r.output_tokens
            series[key]["calls"] += 1
        if age == 0:
            window["today"]["calls"] += 1
            window["today"]["input"] += r.input_tokens
            window["today"]["output"] += r.output_tokens
        if age < 7:
            window["week"]["calls"] += 1
            window["week"]["input"] += r.input_tokens
            window["week"]["output"] += r.output_tokens
            week_ms.append(r.duration_ms)
            if not r.ok:
                week_failed += 1
            m = models.setdefault(
                (r.kind, r.model),
                {"kind": r.kind, "provider": r.provider, "model": r.model, "calls": 0, "input_tokens": 0, "output_tokens": 0, "_ms": 0},
            )
            m["calls"] += 1
            m["input_tokens"] += r.input_tokens
            m["output_tokens"] += r.output_tokens
            m["_ms"] += r.duration_ms

    def totals(w: dict[str, int]) -> dict[str, Any]:
        return {
            "calls": w["calls"],
            "input_tokens": w["input"],
            "output_tokens": w["output"],
            "cost_usd": _cost(w["input"], w["output"], price_in, price_out),
        }

    model_rows = []
    for m in sorted(models.values(), key=lambda x: -(x["input_tokens"] + x["output_tokens"])):
        ms = m.pop("_ms")
        m["avg_duration_ms"] = round(ms / m["calls"]) if m["calls"] else 0
        m["cost_usd"] = _cost(m["input_tokens"], m["output_tokens"], price_in, price_out)
        model_rows.append(m)

    week_calls = window["week"]["calls"]
    return {
        "today": totals(window["today"]),
        "week": totals(window["week"]),
        "avg_duration_ms": round(sum(week_ms) / len(week_ms)) if week_ms else 0,
        "failure_rate": round(week_failed / week_calls, 4) if week_calls else 0.0,
        "pricing_configured": price_in is not None and price_out is not None,
        "daily": [{"date": d, **v} for d, v in series.items()],
        "models": model_rows,
    }


_ledger: Optional[UsageLedger] = None
_ledger_lock = threading.Lock()


def usage_ledger() -> UsageLedger:
    global _ledger
    if _ledger is None:
        with _ledger_lock:
            if _ledger is None:
                _ledger = UsageLedger(_default_path())
    return _ledger


def record_call(**kwargs: Any) -> None:
    """Best-effort: a ledger problem must never break an analysis."""
    try:
        usage_ledger().record(**kwargs)
    except Exception:  # noqa: BLE001
        _log.warning("LLM usage could not be recorded", exc_info=True)


def spent_today_usd(*, now: Optional[datetime] = None) -> Optional[float]:
    """Today's (UTC) cost in this process's ledger, or None without configured prices."""
    price_in = _price("VETMIND_LLM_PRICE_IN_PER_M")
    price_out = _price("VETMIND_LLM_PRICE_OUT_PER_M")
    if price_in is None or price_out is None:
        return None
    today = (now or datetime.now(timezone.utc)).date().isoformat()
    inp = out = 0
    for r in usage_ledger().records():
        if r.at[:10] == today:
            inp += r.input_tokens
            out += r.output_tokens
    return _cost(inp, out, price_in, price_out)


def budget_refusal(*, now: Optional[datetime] = None) -> Optional[str]:
    """Why no new outbound call may be made, or None.

    VETMIND_LLM_DAILY_BUDGET_USD caps today's spend (with VETMIND_LLM_PRICE_*_PER_M set). The
    count is this process's ledger, so with several workers each one keeps its own count.
    Without a budget or prices nothing is refused.
    """
    budget = _price("VETMIND_LLM_DAILY_BUDGET_USD")
    if budget is None:
        return None
    spent = spent_today_usd(now=now)
    if spent is None or spent < budget:
        return None
    return (
        f"Günlük yapay zekâ bütçesi doldu ({spent:.2f} / {budget:.2f} USD, "
        "VETMIND_LLM_DAILY_BUDGET_USD). Yeni dış model çağrısı yapılmadı; bütçe yarın yenilenir."
    )
