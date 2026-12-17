"""A daily spend cap stops new outside model calls once today's cost reaches it."""

from __future__ import annotations

from datetime import datetime, timezone

import pytest

from app.llm import usage


@pytest.fixture
def ledger(monkeypatch, tmp_path):
    led = usage.UsageLedger(tmp_path / "usage.jsonl")
    monkeypatch.setattr(usage, "_ledger", led)
    for name in ("VETMIND_LLM_PRICE_IN_PER_M", "VETMIND_LLM_PRICE_OUT_PER_M", "VETMIND_LLM_DAILY_BUDGET_USD"):
        monkeypatch.delenv(name, raising=False)
    return led


def _spend(led, inp: int, out: int) -> None:
    led.record(kind="report", provider="openai-compatible", model="m", input_tokens=inp, output_tokens=out,
               duration_ms=10, ok=True)


def test_no_budget_or_no_prices_refuses_nothing(ledger, monkeypatch) -> None:
    _spend(ledger, 10_000_000, 10_000_000)
    assert usage.budget_refusal() is None
    monkeypatch.setenv("VETMIND_LLM_DAILY_BUDGET_USD", "1")
    assert usage.budget_refusal() is None  # without prices the cost is unknown


def test_the_cap_refuses_once_reached(ledger, monkeypatch) -> None:
    monkeypatch.setenv("VETMIND_LLM_PRICE_IN_PER_M", "1")
    monkeypatch.setenv("VETMIND_LLM_PRICE_OUT_PER_M", "2")
    monkeypatch.setenv("VETMIND_LLM_DAILY_BUDGET_USD", "3")
    _spend(ledger, 1_000_000, 500_000)  # 1 + 1 = 2 USD
    assert usage.budget_refusal() is None
    _spend(ledger, 1_000_000, 0)  # +1 = 3 USD
    message = usage.budget_refusal()
    assert message and "VETMIND_LLM_DAILY_BUDGET_USD" in message
    tomorrow = datetime(2099, 1, 1, tzinfo=timezone.utc)
    assert usage.budget_refusal(now=tomorrow) is None  # a new day starts from zero


def test_a_report_call_is_not_sent_over_budget(ledger, monkeypatch) -> None:
    from app.llm.chat_providers import OpenAICompatibleProvider
    from app.llm.interfaces import LLMUnavailableError
    from tests.test_llm_chat_providers import _openai_transport

    monkeypatch.setenv("VETMIND_LLM_PRICE_IN_PER_M", "1")
    monkeypatch.setenv("VETMIND_LLM_PRICE_OUT_PER_M", "1")
    monkeypatch.setenv("VETMIND_LLM_DAILY_BUDGET_USD", "1")
    _spend(ledger, 2_000_000, 0)
    captured: dict = {}
    provider = OpenAICompatibleProvider(model_id="m", api_key="sk-test", transport=_openai_transport("{}", captured))
    with pytest.raises(LLMUnavailableError, match="bütçe"):
        provider._post("https://api.openai.com/v1/chat/completions", {"model": "m"}, {})
    assert "url" not in captured  # nothing was sent
