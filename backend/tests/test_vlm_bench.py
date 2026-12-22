"""scripts/vlm_bench.py measures the real slice-reading request, with drawn images only."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from typing import Any

import pytest

from app.models import vlm_vision
from app.models.errors import ImagingAdapterError

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "vlm_bench.py"


@pytest.fixture
def bench(monkeypatch: pytest.MonkeyPatch):  # noqa: ANN201
    spec = importlib.util.spec_from_file_location("vlm_bench", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, "vlm_bench", module)  # dataclasses look their module up
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, "UNLOAD_WAIT_S", 0)
    return module


def _ollama(calls: list[str]) -> Any:
    def answer(_base: str, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
        calls.append(path)
        return {"models": [{"name": "m:1", "size": 10e9, "size_vram": 7.5e9, "context_length": 16384}]}

    return answer


def test_measures_time_tokens_and_memory(bench: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    ledger = vlm_vision.record_call
    calls: list[str] = []

    def answer(_self: Any, _case: Any, sent: list[Any], **_kw: Any) -> dict[str, Any]:
        assert len(sent) == 2 and sent[0].png != sent[1].png
        vlm_vision.record_call(input_tokens=8000, output_tokens=900)
        return {}

    monkeypatch.setattr(vlm_vision.OpenAiCompatibleVlmVisionModel, "_call_vlm", answer)
    monkeypatch.setattr(bench, "_ollama", _ollama(calls))
    card = iter((0.5, 11.0))
    monkeypatch.setattr(bench, "card_used_gb", lambda: next(card))
    r = bench.measure("m:1", provider="ollama", base_url="http://127.0.0.1:11434/v1", batches=2, images=2, edge=64,
                      timeout_s=5, reasoning_effort=None)
    assert (r.batches, r.readable, len(r.batch_s), r.input_tokens) == (3, 3, 2, 8000)
    assert r.gpu_share == 0.75 and r.context == 16384
    assert calls[0] == calls[-1] == "/api/generate"  # unloaded before and after: loading is timed, memory is free
    assert "| 10.5 | 10.0 | 75% | 8000 / 16384 | 900 | 3/3 |" in bench.render([r])
    assert vlm_vision.record_call is ledger


def test_an_answer_that_does_not_parse_is_counted_not_raised(bench: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(*_a: Any, **_kw: Any) -> dict[str, Any]:
        raise ImagingAdapterError("VLM response was not valid JSON.")

    monkeypatch.setattr(vlm_vision.OpenAiCompatibleVlmVisionModel, "_call_vlm", fail)
    r = bench.measure("m", provider="openai-compatible", base_url="http://127.0.0.1:9/v1", batches=1, images=1,
                      edge=64, timeout_s=5, reasoning_effort=None)
    assert (r.readable, r.batches, len(r.errors)) == (0, 2, 2)
    assert "| 0/2 |" in bench.render([r])
