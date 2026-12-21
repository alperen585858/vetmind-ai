"""The clinic corrects a sent imaging case's region or modality before a specialist starts.

The old AI result came from the model of the old choice: it is cleared, so it cannot reach
the specialist or come back after a failed new run, and a new analysis is queued.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.clock import utcnow
from app.container import AppContainer
from app.main import create_app
from app.schemas.case import ImagingClassificationCorrection
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, Modality
from app.services.imaging_correction import apply_classification_correction
from app.services.repository import InMemoryCaseRepository
from app.settings import Settings


def _client(tmp_path: Path) -> TestClient:
    settings = Settings(
        storage_backend="memory",
        sqlite_path=Path("unused.sqlite3"),
        quarantine_root=tmp_path / "q",
        auth_enabled=True,
        auth_api_key="test-api-key",
        jwt_secret="test-secret-region-correction",
        tenant_isolation=True,
        async_analyze_delay_ms=0,
    )
    return TestClient(create_app(AppContainer(repo=InMemoryCaseRepository(), settings=settings)))


def _hdr(client: TestClient, email: str) -> dict[str, str]:
    res = client.post("/api/v1/auth/login", json={"email": email, "password": "demo1234"})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def _sent_imaging_case(client: TestClient, vet: dict[str, str]) -> str:
    """A synthetic MR brain case, analysed and waiting for the specialist, marked as imaging."""
    body = {"patient_name": "Pax", "species": "canine", "breed": "Golden", "modality": "MR",
            "anatomical_region": "BRAIN"}
    res = client.post("/api/v1/cases", json=body, headers=vet)
    assert res.status_code in (200, 201), res.text
    case_id = res.json()["case_id"]
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=vet).status_code == 200
    container = client.app.state.container  # type: ignore[attr-defined]
    case = container.repo.get_case(case_id)
    assert case.status == CaseLifecycleStatus.AWAITING_REVIEW and case.draft_report is not None
    case.dicom_ingest_id = "ing-synthetic"
    case.assigned_reviewer_id = "expert@demo.local"
    container.repo.save_case(case)
    return case_id


def _fix(region: str = "CERVICAL", modality: str = "MR") -> dict[str, str]:
    return {"modality": modality, "anatomical_region": region, "reason": "Yanlış bölge seçildi"}


def _repo_case(client: TestClient, case_id: str):  # noqa: ANN202
    return client.app.state.container.repo.get_case(case_id)  # type: ignore[attr-defined]


def test_the_correction_clears_the_old_ai_result_and_leaves_the_review_list(tmp_path: Path) -> None:
    client = _client(tmp_path)
    case = _repo_case(client, _sent_imaging_case(client, _hdr(client, "vet@demo.local")))
    payload = ImagingClassificationCorrection(
        modality=Modality.MR, anatomical_region=AnatomicalRegion.CERVICAL, reason="Yanlış bölge"
    )
    change = apply_classification_correction(case, payload)
    assert change == "MR/BRAIN → MR/CERVICAL"
    assert case.anatomical_region == AnatomicalRegion.CERVICAL
    assert case.classification_source == "veterinarian"
    assert case.draft_report is None and case.structured_findings is None and case.model_conflicts is None
    assert case.status == CaseLifecycleStatus.FAILED


@pytest.mark.parametrize(
    ("change", "code"),
    [
        ({"anatomical_region": AnatomicalRegion.BRAIN}, "no_change"),
        ({"modality": Modality.XR, "anatomical_region": AnatomicalRegion.BRAIN}, "xr_thorax_only"),
        ({"anatomical_region": AnatomicalRegion.THORAX}, "mr_ct_no_thorax"),
    ],
)
def test_a_refused_correction_leaves_the_case_untouched(tmp_path: Path, change: dict, code: str) -> None:
    client = _client(tmp_path)
    case = _repo_case(client, _sent_imaging_case(client, _hdr(client, "vet@demo.local")))
    before = case.model_dump()
    payload = ImagingClassificationCorrection(
        modality=change.get("modality", Modality.MR), anatomical_region=change["anatomical_region"], reason="Deneme"
    )
    with pytest.raises(HTTPException) as err:
        apply_classification_correction(case, payload)
    assert err.value.detail["code"] == code
    assert case.model_dump() == before


def test_vet_corrects_the_region_a_new_analysis_starts_and_the_specialist_is_told(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _hdr(client, "vet@demo.local")
    expert = _hdr(client, "expert@demo.local")
    case_id = _sent_imaging_case(client, vet)

    assert client.post(f"/api/v1/cases/{case_id}/classification/correct", json=_fix(), headers=expert).status_code == 403
    res = client.post(f"/api/v1/cases/{case_id}/classification/correct", json=_fix(), headers=vet)
    assert res.status_code == 202, res.text
    assert res.json()["case_id"] == case_id
    case = _repo_case(client, case_id)
    assert case.anatomical_region == AnatomicalRegion.CERVICAL
    assert case.latest_job_id == res.json()["job_id"]
    corrected = [a for a in case.activity if a.kind == "classification_corrected"]
    assert corrected and "MR/BRAIN → MR/CERVICAL" in (corrected[0].detail or "")
    told = client.get("/api/v1/notifications", headers=expert).json()
    items = told["items"] if isinstance(told, dict) else told
    assert any(n["kind"] == "classification_corrected" and n.get("case_id") == case_id for n in items)


def test_no_correction_once_a_specialist_started_or_for_another_clinic(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _hdr(client, "vet@demo.local")
    case_id = _sent_imaging_case(client, vet)
    container = client.app.state.container  # type: ignore[attr-defined]

    case = container.repo.get_case(case_id)
    own = (case.clinic_id, case.owner_subject)
    case.clinic_id, case.owner_subject = "another-clinic", "another-vet"
    container.repo.save_case(case)
    assert client.post(f"/api/v1/cases/{case_id}/classification/correct", json=_fix(), headers=vet).status_code == 404

    case = container.repo.get_case(case_id)
    case.clinic_id, case.owner_subject = own
    case.review_started_at = utcnow()
    container.repo.save_case(case)
    res = client.post(f"/api/v1/cases/{case_id}/classification/correct", json=_fix(), headers=vet)
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "classification_locked"
    assert container.repo.get_case(case_id).anatomical_region == AnatomicalRegion.BRAIN


def test_an_older_case_a_specialist_edited_without_the_start_marker_is_locked(tmp_path: Path) -> None:
    """Cases from before review_started_at existed: an edited draft also counts as started."""
    from datetime import timedelta

    client = _client(tmp_path)
    vet = _hdr(client, "vet@demo.local")
    case_id = _sent_imaging_case(client, vet)
    container = client.app.state.container  # type: ignore[attr-defined]
    case = container.repo.get_case(case_id)
    assert case.draft_report is not None and case.review_started_at is None
    case.draft_report.updated_at = case.draft_report.created_at + timedelta(minutes=5)
    container.repo.save_case(case)
    res = client.post(f"/api/v1/cases/{case_id}/classification/correct", json=_fix(), headers=vet)
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "classification_locked"


def test_a_case_without_images_is_corrected_on_the_document_path_not_here(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _hdr(client, "vet@demo.local")
    case_id = _sent_imaging_case(client, vet)
    case = _repo_case(client, case_id)
    case.dicom_ingest_id = None
    client.app.state.container.repo.save_case(case)  # type: ignore[attr-defined]
    res = client.post(f"/api/v1/cases/{case_id}/classification/correct", json=_fix(), headers=vet)
    assert res.status_code == 409 and res.json()["detail"]["code"] == "classification_locked"
