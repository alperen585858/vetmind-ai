"""Case AI chat: each question is one LLM call, so questions are limited per user."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import app.api.cases as cases_api
import app.llm.case_chat as chat
from app.security.rate_limit import Limit
from tests.test_phase6_e2e_journey import _demo_upload_confirm_analyze


def test_questions_over_the_limit_get_429_and_reach_no_model(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    cid = _demo_upload_confirm_analyze(client)
    calls: list[str] = []

    def answer(case, question, history, settings, **_kwargs):  # noqa: ANN001, ANN003, ANN202
        calls.append(question)
        return "Cevap.", "test"

    monkeypatch.setattr(chat, "answer_case_question", answer)
    monkeypatch.setattr(cases_api, "AI_CHAT_PER_USER", Limit(2, 600))

    # A case the user cannot open does not use up a question.
    assert client.post("/api/v1/cases/case-missing/ai-chat", json={"message": "?"}).status_code == 404
    for n in (1, 2):
        res = client.post(f"/api/v1/cases/{cid}/ai-chat", json={"message": f"Soru {n}"})
        assert res.status_code == 200, res.text
    refused = client.post(f"/api/v1/cases/{cid}/ai-chat", json={"message": "Soru 3"})
    assert refused.status_code == 429
    assert refused.json()["detail"]["code"] == "ai_chat_rate_limited"
    assert int(refused.headers["Retry-After"]) > 0
    assert calls == ["Soru 1", "Soru 2"]
    limiter = client.app.state.container.rate_limiter  # type: ignore[attr-defined]
    buckets = [hits for (scope, _key), (_window, hits) in limiter._hits.items() if scope == "ai_chat_user"]
    assert [len(b) for b in buckets] == [2]  # the refused question is not counted
    chat_turns = client.get(f"/api/v1/cases/{cid}/ai-chat").json()
    assert [t["content"] for t in chat_turns if t["role"] == "user"] == ["Soru 1", "Soru 2"]
