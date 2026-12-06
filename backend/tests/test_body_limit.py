"""Per-path request body limits (app/security/body_limit.py)."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.security.body_limit import DEFAULT_LIMIT, UPLOAD_LIMIT, MiB, limit_for


def test_limits_follow_the_path_not_the_content_type() -> None:
    assert limit_for("/api/v1/auth/login") == DEFAULT_LIMIT
    assert limit_for("/api/v1/dicom/upload") == UPLOAD_LIMIT
    assert limit_for("/api/v1/documents/upload") == UPLOAD_LIMIT
    assert limit_for("/api/v1/rag/documents/bulk") == 64 * MiB
    # A look-alike path does not inherit the upload allowance.
    assert limit_for("/api/v1/dicom/uploadx") == DEFAULT_LIMIT
    assert limit_for("/api/v1/dicom/ingests/x") == DEFAULT_LIMIT


def test_declared_oversize_login_is_refused_before_parsing(client: TestClient) -> None:
    r = client.post(
        "/api/v1/auth/login",
        content=b"{}",
        headers={"Content-Type": "application/json", "Content-Length": str(DEFAULT_LIMIT + 1)},
    )
    assert r.status_code == 413
    assert r.json()["detail"]["code"] == "payload_too_large"


def test_multipart_label_does_not_raise_the_login_limit(client: TestClient) -> None:
    r = client.post(
        "/api/v1/auth/login",
        content=b"x",
        headers={"Content-Type": "multipart/form-data; boundary=x", "Content-Length": str(DEFAULT_LIMIT + 1)},
    )
    assert r.status_code == 413


def test_streamed_body_without_length_is_cut_off(client: TestClient) -> None:
    def chunks():
        block = b" " * MiB
        for _ in range(DEFAULT_LIMIT // MiB + 2):
            yield block

    r = client.post("/api/v1/auth/login", content=chunks(), headers={"Content-Type": "application/json"})
    assert r.status_code in (400, 413)  # never parsed, never a login attempt
    assert r.status_code != 422


def test_normal_requests_pass(client: TestClient) -> None:
    r = client.post("/api/v1/auth/login", json={"email": "nobody@example.com", "password": "x"})
    assert r.status_code != 413
    assert client.get("/api/v1/health").status_code == 200


def test_malformed_length_is_refused(client: TestClient) -> None:
    r = client.post("/api/v1/auth/login", content=b"{}", headers={"Content-Length": "abc", "Content-Type": "application/json"})
    assert r.status_code in (400, 413)


@pytest.mark.parametrize("path", ["/api/v1/dicom/upload", "/api/v1/documents/upload"])
def test_upload_paths_keep_their_large_allowance(client: TestClient, path: str) -> None:
    r = client.post(path, content=b"x", headers={"Content-Type": "multipart/form-data; boundary=x", "Content-Length": str(10 * MiB)})
    assert r.status_code != 413
