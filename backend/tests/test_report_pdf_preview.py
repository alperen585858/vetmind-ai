"""Live PDF preview of an unsaved draft: watermarked, nothing stored."""

from __future__ import annotations

from io import BytesIO

import pypdf
from fastapi.testclient import TestClient

from tests.test_report_versioning import _analyze


def _text(pdf: bytes) -> str:
    return " ".join(" ".join((p.extract_text() or "").split()) for p in pypdf.PdfReader(BytesIO(pdf)).pages)


def test_preview_uses_unsaved_text_and_is_watermarked(client: TestClient) -> None:
    case_id = _analyze(client)
    before = client.get(f"/api/v1/cases/{case_id}/report").json()
    res = client.post(
        f"/api/v1/cases/{case_id}/report/preview.pdf",
        json={"technique": "Teknik metin.", "findings": "Omurilik:\nT12–L1 düzeyinde sinyal artışı.",
              "impression": "- Miyelopati ile uyumlu.", "recommendations": "BOS analizi."},
    )
    assert res.status_code == 200, res.text
    assert res.headers["content-type"] == "application/pdf"
    text = _text(res.content)
    assert "T12–L1 düzeyinde sinyal artışı." in text
    assert "TASLAK ÖNİZLEME" in text
    assert "Taslak · onaylanmadı" in text
    # Preview stores nothing: the saved draft is unchanged.
    assert client.get(f"/api/v1/cases/{case_id}/report").json()["findings"] == before["findings"]


def test_preview_needs_a_draft(client: TestClient) -> None:
    from tests.conftest import make_payload

    case_id = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
    assert client.post(f"/api/v1/cases/{case_id}/report/preview.pdf", json={}).status_code == 409
