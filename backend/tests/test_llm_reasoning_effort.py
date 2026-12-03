"""reasoning_effort: Ollama thinking models must not spend the output budget on hidden reasoning."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest

from app.llm.chat_providers import OpenAICompatibleProvider
from app.settings import load_settings
from tests.test_llm_chat_providers import _openai_transport, _report_json, _request
from tests.test_vlm_batch_retry import _REPLY, _adapter_and_case


@pytest.mark.parametrize(
    ("provider", "raw", "expected"),
    [
        ("ollama", None, "none"),  # default for local thinking models
        ("gemini", None, None),  # other providers: not sent unless asked
        ("ollama", "low", "low"),
        ("gemini", "none", "none"),
        ("ollama", "", None),  # empty = do not send
        ("ollama", "maximum", None),  # unknown value is not sent
    ],
)
def test_reasoning_effort_setting(
    monkeypatch: pytest.MonkeyPatch, provider: str, raw: str | None, expected: str | None
) -> None:
    monkeypatch.setenv("VETMIND_LLM_PROVIDER", provider)
    if raw is None:
        monkeypatch.delenv("VETMIND_LLM_REASONING_EFFORT", raising=False)
    else:
        monkeypatch.setenv("VETMIND_LLM_REASONING_EFFORT", raw)
    assert load_settings().llm_reasoning_effort == expected


@pytest.mark.parametrize("effort", ["none", None])
def test_report_request_carries_reasoning_effort_only_when_set(effort: str | None) -> None:
    request, _, _ = _request()
    captured: dict = {}
    provider = OpenAICompatibleProvider(
        model_id="qwen3.5:9b",
        base_url="http://localhost:11434/v1",
        provider_id="ollama",
        json_mode="object",
        reasoning_effort=effort,
        transport=_openai_transport(json.dumps(_report_json(request.generation)), captured),
    )
    provider.generate(request)
    assert captured["body"].get("reasoning_effort") == effort
    assert ("reasoning_effort" in captured["body"]) is (effort is not None)


def test_vlm_request_carries_reasoning_effort(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    adapter, case = _adapter_and_case(tmp_path)
    adapter._reasoning_effort = "none"
    bodies: list[dict] = []

    class FakeClient:
        def __init__(self, **_kw: object) -> None:
            pass

        def __enter__(self) -> FakeClient:
            return self

        def __exit__(self, *_exc: object) -> None:
            return None

        def post(self, url: str, json: dict, headers: dict) -> httpx.Response:  # noqa: A002
            bodies.append(json)
            reply = {"choices": [{"message": {"content": __import__("json").dumps(_REPLY)}}]}
            return httpx.Response(200, json=reply, request=httpx.Request("POST", url))

    monkeypatch.setattr("app.models.vlm_vision.httpx.Client", FakeClient)
    adapter.analyze(case)
    assert bodies and all(b.get("reasoning_effort") == "none" for b in bodies)
