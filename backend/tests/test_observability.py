"""Request IDs, 500 answers, Prometheus metrics, JSON logs and Sentry scrubbing."""

from __future__ import annotations

import json
import logging
from dataclasses import replace
from pathlib import Path

from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.observability import JsonFormatter, _scrub_event, metrics_allowed
from app.services.repository import InMemoryCaseRepository
from app.settings import Settings


def _app(tmp_path: Path, **overrides: object) -> TestClient:
    settings = Settings(
        storage_backend="memory",
        sqlite_path=Path("unused-memory.sqlite3"),
        quarantine_root=tmp_path / "quarantine",
        analyze_gate_path=tmp_path / "analyze_gate.count",
    )
    container = AppContainer(repo=InMemoryCaseRepository(), settings=replace(settings, **overrides))
    return TestClient(create_app(container), raise_server_exceptions=False)


def test_every_answer_carries_a_request_id(client: TestClient) -> None:
    res = client.get("/api/v1/health")
    rid = res.headers.get("X-Request-ID")
    assert rid and len(rid) >= 8
    assert client.get("/api/v1/health").headers["X-Request-ID"] != rid


def test_safe_incoming_request_id_is_kept_unsafe_one_replaced(client: TestClient) -> None:
    kept = client.get("/api/v1/health", headers={"X-Request-ID": "nginx-abc12345"})
    assert kept.headers["X-Request-ID"] == "nginx-abc12345"
    bad = client.get("/api/v1/health", headers={"X-Request-ID": "x\" onload=alert(1) <script>"})
    assert bad.headers["X-Request-ID"] != "x\" onload=alert(1) <script>"


def test_request_id_is_exposed_to_the_browser(client: TestClient) -> None:
    res = client.get("/api/v1/health", headers={"Origin": "http://localhost:5173"})
    assert "x-request-id" in res.headers.get("access-control-expose-headers", "").lower()


def test_unhandled_error_returns_api_shape_with_request_id(tmp_path: Path) -> None:
    client = _app(tmp_path)

    @client.app.get("/api/v1/_boom")
    def boom() -> None:
        raise RuntimeError("secret detail that must not leak")

    res = client.get("/api/v1/_boom")
    assert res.status_code == 500
    detail = res.json()["detail"]
    assert detail["code"] == "internal_error"
    assert detail["request_id"] and res.headers["X-Request-ID"] == detail["request_id"]
    assert "secret detail" not in res.text


def test_metrics_off_by_default(client: TestClient) -> None:
    assert client.get("/metrics").status_code == 404


def test_metrics_use_route_templates_and_token(tmp_path: Path) -> None:
    client = _app(tmp_path, metrics_enabled=True, metrics_token="t0ken")
    client.get("/api/v1/cases/case-does-not-exist")
    assert client.get("/metrics").status_code == 401
    res = client.get("/metrics", headers={"Authorization": "Bearer t0ken"})
    assert res.status_code == 200
    body = res.text
    assert "vetmind_http_requests_total" in body
    assert 'route="/api/v1/cases/{case_id}"' in body
    assert "case-does-not-exist" not in body
    assert "vetmind_build_info" in body


def test_protected_mode_needs_a_metrics_token() -> None:
    assert metrics_allowed(enabled=True, deployment_mode="demo", token=None)
    assert not metrics_allowed(enabled=True, deployment_mode="protected", token=None)
    assert metrics_allowed(enabled=True, deployment_mode="protected", token="t")
    assert not metrics_allowed(enabled=False, deployment_mode="demo", token="t")


def test_json_log_line_has_request_id_and_extras() -> None:
    record = logging.LogRecord("vetmind.access", logging.INFO, __file__, 1, "GET %s", ("/x",), None)
    record.request_id = "rid-12345678"
    record.status = 200
    data = json.loads(JsonFormatter().format(record))
    assert data["message"] == "GET /x"
    assert data["request_id"] == "rid-12345678"
    assert data["status"] == 200
    assert data["level"] == "INFO"


def test_sentry_event_is_scrubbed() -> None:
    event = {
        "request": {
            "url": "https://x/api/v1/cases",
            "data": {"patient_name": "Pax"},
            "cookies": {"session": "s"},
            "query_string": "token=abc",
            "headers": {"Authorization": "Bearer x", "Cookie": "a=b", "User-Agent": "ua"},
        },
        "user": {"email": "vet@example.com"},
    }
    out = _scrub_event(event)
    assert "data" not in out["request"] and "cookies" not in out["request"] and "query_string" not in out["request"]
    assert out["request"]["headers"] == {"User-Agent": "ua"}
    assert "user" not in out
