"""Spent-quota registry behind the "image analysis quota" warning."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from app.llm import quota_status


@pytest.fixture(autouse=True)
def _fresh(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:  # noqa: ANN001
    monkeypatch.setenv("VETMIND_QUOTA_STATUS_FILE", str(tmp_path / "q.json"))
    quota_status.reset_for_tests()
    yield
    quota_status.reset_for_tests()


NOW = datetime(2026, 12, 1, 19, 0, tzinfo=timezone.utc)


def test_status_ok_fallback_blocked() -> None:
    assert quota_status.vision_status("flash", ["lite"], now=NOW)["state"] == "ok"
    quota_status.mark_exhausted("flash", retry_after_s=3600, now=NOW)
    st = quota_status.vision_status("flash", ["lite"], now=NOW)
    assert st["state"] == "fallback" and st["fallback_model"] == "lite"
    st = quota_status.vision_status("flash", [], now=NOW)
    assert st["state"] == "blocked"
    assert st["blocked_until"] == (NOW + timedelta(hours=1)).isoformat()
    # The block lapses on its own, and a successful call clears it early.
    assert quota_status.vision_status("flash", [], now=NOW + timedelta(hours=2))["state"] == "ok"
    quota_status.clear("flash")
    assert quota_status.vision_status("flash", [], now=NOW)["state"] == "ok"


def test_blocks_survive_a_restart() -> None:
    quota_status.mark_exhausted("flash", now=NOW)
    quota_status.reset_for_tests()  # new process: reloads from the file
    assert quota_status.blocked_until("flash", now=NOW) == NOW + quota_status.DEFAULT_BLOCK


def test_vlm_marks_model_on_spent_quota(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:  # noqa: ANN001
    import httpx

    from app.models.vlm_vision import VlmQuotaExhaustedError
    from tests.test_vlm_batch_retry import _adapter_and_case

    adapter, case = _adapter_and_case(tmp_path)

    class _Client:
        def __init__(self, *a, **k) -> None: ...
        def __enter__(self):  # noqa: ANN204
            return self
        def __exit__(self, *a) -> None: ...
        def post(self, *a, **k):  # noqa: ANN002, ANN003, ANN201
            return httpx.Response(429, text='{"quotaId": "GenerateRequestsPerDay", "retryDelay": "600s"}')

    monkeypatch.setattr("app.models.vlm_vision.httpx.Client", _Client)
    with pytest.raises(VlmQuotaExhaustedError):
        adapter._call_vlm(case, [], insist=False)
    assert quota_status.blocked_until("gemini-test") is not None


def test_quota_endpoint_reports_ok_without_vlm(client) -> None:  # noqa: ANN001
    res = client.get("/api/v1/analysis/quota")
    assert res.status_code == 200
    assert res.json()["state"] == "ok"
