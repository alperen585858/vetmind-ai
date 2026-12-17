"""/api/v1/ready answers 200 only when the database answers; /health stays liveness."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.settings import Settings


def _client(tmp_path: Path, **kw) -> TestClient:
    base = dict(storage_backend="sqlite", sqlite_path=tmp_path / "db.sqlite3", quarantine_root=tmp_path / "q",
                analyze_gate_path=tmp_path / "g")
    base.update(kw)
    return TestClient(create_app(AppContainer(settings=Settings(**base))))


def test_ready_when_the_database_answers(tmp_path) -> None:
    res = _client(tmp_path).get("/api/v1/ready")
    assert res.status_code == 200 and res.json() == {"status": "ready"}


def test_not_ready_when_the_database_is_gone(tmp_path, monkeypatch) -> None:
    client = _client(tmp_path)
    from app.storage import sql

    def broken(self, *_a, **_k):  # noqa: ANN001
        raise sql.DatabaseUnavailableError(self.url if hasattr(self, "url") else "db", RuntimeError("down"))

    monkeypatch.setattr(sql.SqlConnection, "execute", broken)
    res = client.get("/api/v1/ready")
    assert res.status_code == 503 and res.json() == {"status": "not_ready", "failed": ["database"]}
    assert client.get("/api/v1/health").status_code == 200  # liveness is unaffected
