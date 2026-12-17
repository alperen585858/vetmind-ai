"""A VLM reads study pixels itself, so it gets the same pixel gate as a local model: without the
case's consent and source permission no image leaves, and the image catalog it is sent never
carries the study's real DICOM UIDs."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.dicom.fixtures import brain_mri_study_files
from app.main import create_app
from app.services.repository import InMemoryCaseRepository
from app.settings import Settings
from tests.fake_ollama import FakeOllamaServer, OllamaState, local_model

QWEN = "qwen3-vl:4b-instruct"
REPLY = json.dumps({"execution_status": "success", "warnings": [], "findings": [{
    "finding_code": "MASS-SUSPECT", "description": "Şüpheli lezyon.", "anatomical_location": "beyin",
    "finding_status": "suspected", "source_image_index": 1}]})


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in ("VETMIND_TRUSTED_MODEL_ORIGINS", "VETMIND_LOCAL_MODELS_ONLY", "VETMIND_OLLAMA_REQUIRE_NO_CLOUD"):
        monkeypatch.delenv(name, raising=False)


def _run(tmp_path: Path, *, consent: bool, permission: bool) -> tuple[list[dict], dict, dict]:
    state = OllamaState(models=[local_model(QWEN, "1" * 64)], chat_content=REPLY)
    with FakeOllamaServer(state) as srv:
        url = f"{srv.url}/v1"
        settings = Settings(
            storage_backend="memory", sqlite_path=tmp_path / "u", quarantine_root=tmp_path / "q",
            analyze_gate_path=tmp_path / "g", async_analyze_delay_ms=0, vlm_enabled=True,
            vlm_models_json=json.dumps([{"id": "vlm-qwen", "provider": "ollama", "model": QWEN, "endpoint": url}]),
        )
        client = TestClient(create_app(AppContainer(repo=InMemoryCaseRepository(), settings=settings)))
        files = brain_mri_study_files(3)
        up = client.post("/api/v1/dicom/upload", data={"patient_name": "Sentetik", "species": "canine"},
                         files=[("files", (n, d, "application/dicom")) for n, d in files])
        assert up.status_code == 201, up.text
        conf = client.post(f"/api/v1/dicom/ingestions/{up.json()['ingest_id']}/confirm", json={
            "accept_suggestion": True, "imaging_source_permission_verified": permission,
            "imaging_analysis_consent_verified": consent})
        assert conf.status_code == 200, conf.text
        case_id = conf.json()["case_id"]
        body = client.post(f"/api/v1/cases/{case_id}/analyze").json()
        case = client.get(f"/api/v1/cases/{case_id}").json()
        return srv.sent("/chat/completions"), body, case


@pytest.mark.parametrize("consent,permission", [(False, True), (True, False), (False, False)])
def test_no_image_goes_to_a_vlm_without_consent_and_permission(tmp_path, consent, permission) -> None:
    sent, body, _case = _run(tmp_path, consent=consent, permission=permission)
    assert sent == [], "the VLM was asked although the case has no consent/permission"
    routed = (body.get("job") or {}).get("routed_model_ids") or []
    assert "vlm-qwen" not in routed


def test_with_consent_the_vlm_reads_but_never_sees_the_real_uids(tmp_path) -> None:
    sent, body, case = _run(tmp_path, consent=True, permission=True)
    assert sent, "with consent and permission the VLM is used"
    text = json.dumps(sent, ensure_ascii=False)
    uids = set()
    for series in (case.get("dicom_study") or {}).get("series") or []:
        uids.add(series.get("series_instance_uid"))
        for inst in series.get("instances") or []:
            uids.add(inst.get("sop_instance_uid"))
    uids.discard(None)
    assert uids, "fixture should give the case DICOM UIDs"
    leaked = sorted(u for u in uids if u in text)
    assert not leaked, f"real DICOM UIDs were sent to the model: {leaked[:3]}"
    assert body["outcome"] in {"success", "partial"}, body

