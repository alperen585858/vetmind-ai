from __future__ import annotations

from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

from app.llm import usage
from app.llm.chat_providers import OpenAICompatibleProvider
from app.llm.interfaces import LLMUnavailableError
from app.llm.usage import UsageLedger, summarize, tokens_from_body

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


@pytest.fixture
def ledger(monkeypatch: pytest.MonkeyPatch) -> UsageLedger:
    fresh = UsageLedger(None)
    monkeypatch.setattr(usage, "_ledger", fresh)
    monkeypatch.delenv("VETMIND_LLM_PRICE_IN_PER_M", raising=False)
    monkeypatch.delenv("VETMIND_LLM_PRICE_OUT_PER_M", raising=False)
    return fresh


def test_tokens_from_each_provider_shape() -> None:
    assert tokens_from_body({"usage": {"prompt_tokens": 120, "completion_tokens": 30}}) == (120, 30)
    assert tokens_from_body({"usage": {"input_tokens": 50, "output_tokens": 9}}) == (50, 9)
    assert tokens_from_body({"usageMetadata": {"promptTokenCount": 7, "candidatesTokenCount": 3}}) == (7, 3)
    assert tokens_from_body({"choices": []}) == (0, 0)
    assert tokens_from_body(None) == (0, 0)


def test_summary_totals_and_cost(ledger: UsageLedger, monkeypatch: pytest.MonkeyPatch) -> None:
    ledger.record(kind="report", provider="gemini", model="m1", input_tokens=1000, output_tokens=200, duration_ms=800, at=NOW)
    ledger.record(kind="vision", provider="gemini", model="m1", input_tokens=3000, output_tokens=100, duration_ms=1200, at=NOW - timedelta(days=2))
    ledger.record(kind="report", provider="gemini", model="m1", ok=False, duration_ms=400, at=NOW - timedelta(days=3))
    ledger.record(kind="report", provider="gemini", model="old", input_tokens=9, at=NOW - timedelta(days=20))

    s = ledger.summary(now=NOW)
    assert s["today"] == {"calls": 1, "input_tokens": 1000, "output_tokens": 200, "cost_usd": None}
    assert s["week"]["calls"] == 3 and s["week"]["input_tokens"] == 4000
    assert s["failure_rate"] == pytest.approx(1 / 3, abs=1e-3)
    assert s["avg_duration_ms"] == 800
    assert s["pricing_configured"] is False
    assert len(s["daily"]) == 14 and s["daily"][-1]["date"] == "2026-12-01"
    assert {(m["kind"], m["model"]) for m in s["models"]} == {("report", "m1"), ("vision", "m1")}

    monkeypatch.setenv("VETMIND_LLM_PRICE_IN_PER_M", "0.10")
    monkeypatch.setenv("VETMIND_LLM_PRICE_OUT_PER_M", "0.40")
    priced = summarize(ledger.records(), now=NOW)
    assert priced["pricing_configured"] is True
    assert priced["today"]["cost_usd"] == pytest.approx(0.0001 + 0.00008)


def test_ledger_survives_restart(tmp_path) -> None:
    path = tmp_path / "usage.jsonl"
    UsageLedger(path).record(kind="report", provider="gemini", model="m1", input_tokens=5, output_tokens=2)
    again = UsageLedger(path)
    assert [(r.model, r.input_tokens) for r in again.records()] == [("m1", 5)]


def test_provider_call_is_recorded(ledger: UsageLedger) -> None:
    def handler(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"choices": [], "usage": {"prompt_tokens": 42, "completion_tokens": 8}})

    provider = OpenAICompatibleProvider(
        model_id="gemini-test", base_url="http://llm.local", provider_id="gemini", transport=httpx.MockTransport(handler)
    )
    provider._post("http://llm.local/chat/completions", {"model": "gemini-test"}, {})
    (rec,) = ledger.records()
    assert (rec.kind, rec.provider, rec.model, rec.input_tokens, rec.output_tokens, rec.ok) == ("report", "gemini", "gemini-test", 42, 8, True)


def test_failed_call_is_recorded(ledger: UsageLedger) -> None:
    provider = OpenAICompatibleProvider(
        model_id="gemini-test", base_url="http://llm.local", provider_id="gemini",
        transport=httpx.MockTransport(lambda _r: httpx.Response(500)),
    )
    with pytest.raises(LLMUnavailableError):
        provider._post("http://llm.local/chat/completions", {"model": "gemini-test"}, {})
    (rec,) = ledger.records()
    assert rec.ok is False and rec.input_tokens == 0


def test_usage_endpoint_is_admin_only(client: TestClient, ledger: UsageLedger) -> None:
    ledger.record(kind="report", provider="gemini", model="m1", input_tokens=10, output_tokens=5)
    assert client.get("/api/v1/admin/llm-usage", headers={"X-VetMind-Demo-Role": "vet"}).status_code == 403
    res = client.get("/api/v1/admin/llm-usage", headers={"X-VetMind-Demo-Role": "admin"})
    assert res.status_code == 200
    assert res.json()["today"]["input_tokens"] == 10
