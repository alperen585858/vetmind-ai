"""scripts/vlm_bench.py measures the real slice-reading request, with drawn images only."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from typing import Any

import pytest

from app.models import vlm_vision
from tests import fake_ollama
from tests.fake_ollama import FakeOllamaServer, OllamaState, local_model

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "vlm_bench.py"
ANSWER = json.dumps({"findings": [], "systematic_review": [{"region": "brain", "status": "normal"}]})


@pytest.fixture
def bench(monkeypatch: pytest.MonkeyPatch):  # noqa: ANN201
    spec = importlib.util.spec_from_file_location("vlm_bench", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, "vlm_bench", module)  # dataclasses look their module up
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, "UNLOAD_WAIT_S", 0)
    answer = fake_ollama.answer

    def with_memory(state: OllamaState, method: str, path: str, body: Any) -> tuple[int, Any]:
        """The two endpoints only this script uses: what is loaded, and unloading."""
        reply = answer(state, method, path, body)
        if path == "/api/ps":
            memory = {"size": 10e9, "size_vram": 7.5e9, "context_length": 16384}
            return 200, {"models": [{"name": m["name"], **memory} for m in state.models]}
        if path == "/api/generate" and any(m["name"] == body["model"] for m in state.models):
            return 200, {"done": True}
        return reply

    monkeypatch.setattr(fake_ollama, "answer", with_memory)
    return module


def _run(bench: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, state: OllamaState, models: str) -> tuple[int, list[Any]]:
    """The whole script against a real HTTP server that answers like Ollama."""
    out = tmp_path / "out.json"
    with FakeOllamaServer(state) as srv:
        monkeypatch.setattr(sys, "argv", [
            "vlm_bench.py", "--models", models, "--base-url", f"{srv.url}/v1", "--batches", "1", "--images", "2",
            "--edge", "64", "--timeout", "10", "--json", str(out),
        ])
        code = bench.main()
    return code, json.loads(out.read_text(encoding="utf-8"))


def _state(**kw: Any) -> OllamaState:
    models = [local_model("good:1"), local_model("bad:1")]
    return OllamaState(**{"models": models, "chat_content": ANSWER, **kw})


def test_sends_drawn_slices_through_the_real_request(
    bench: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str],
) -> None:
    ledger = vlm_vision.record_call
    card = iter((0.5, 11.0))
    monkeypatch.setattr(bench, "card_used_gb", lambda: next(card))
    state = _state()
    code, (r,) = _run(bench, monkeypatch, tmp_path, state, "good:1")
    assert code == 0 and (r["readable"], r["batches"], len(r["batch_s"]), r["card_gb"]) == (2, 2, 1, 10.5)
    assert "| 10.5 | 10.0 | 75% |" in capsys.readouterr().out
    chats = [b for _m, p, b in state.requests if p.endswith("/chat/completions")]
    images = [part for part in chats[0]["messages"][-1]["content"] if part["type"] == "image_url"]
    assert len(chats) == 2 and len(images) == 2
    assert sum(p == "/api/generate" for _m, p, _b in state.requests) == 2  # unloaded before and after
    assert vlm_vision.record_call is ledger


@pytest.mark.parametrize("models", ["missing:1,good:1", "good:1,missing:1"])
def test_a_missing_model_does_not_stop_the_others(
    bench: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, models: str,
) -> None:
    code, results = _run(bench, monkeypatch, tmp_path, _state(), models)
    by_name = {r["model"]: r for r in results}
    assert code == 1 and by_name["good:1"]["readable"] == 2
    assert by_name["missing:1"]["readable"] == 0 and by_name["missing:1"]["errors"]


@pytest.mark.parametrize("broken", [
    {"quota_spent": {"bad:1"}}, {"chat_content": "{}"}, {"chat_content": "no json"}, {"cloud_disabled": False},
])
def test_a_failed_model_has_no_speed_or_memory(
    bench: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, broken: dict[str, Any],
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(bench, "card_used_gb", lambda: 1.0)
    code, (r,) = _run(bench, monkeypatch, tmp_path, _state(**broken), "bad:1")
    assert code == 1 and (r["readable"], len(r["errors"])) == (0, 2)
    assert (r["load_s"], r["batch_s"], r["card_gb"]) == (None, [], None)
    assert "| bad:1 | - | - | - | - | - |" in capsys.readouterr().out
