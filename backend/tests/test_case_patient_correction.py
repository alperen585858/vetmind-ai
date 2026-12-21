"""The clinic corrects a case's patient details and history until the specialist decides."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.schemas.enums import Species
from app.services.repository import InMemoryCaseRepository
from app.settings import Settings


def _client(tmp_path: Path) -> TestClient:
    settings = Settings(
        storage_backend="memory",
        sqlite_path=Path("unused.sqlite3"),
        quarantine_root=tmp_path / "q",
        auth_enabled=True,
        auth_api_key="test-api-key",
        jwt_secret="test-secret-patient-correction",
        tenant_isolation=True,
        async_analyze_delay_ms=0,
    )
    return TestClient(create_app(AppContainer(repo=InMemoryCaseRepository(), settings=settings)))


def _hdr(client: TestClient, email: str) -> dict[str, str]:
    res = client.post("/api/v1/auth/login", json={"email": email, "password": "demo1234"})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def _case(client: TestClient, vet: dict[str, str]) -> str:
    body = {
        "patient_name": "Pax",
        "species": "canine",
        "breed": "Golden",
        "modality": "MR",
        "anatomical_region": "BRAIN",
        "clinical_history": "Synthetic history",
        "clinical_history_structured": {"complaint": "Synthetic complaint", "sex": "Erkek"},
    }
    res = client.post("/api/v1/cases", json=body, headers=vet)
    assert res.status_code in (200, 201), res.text
    return res.json()["case_id"]


def _patch(client: TestClient, case_id: str, body: dict, hdr: dict[str, str]):
    return client.patch(f"/api/v1/cases/{case_id}/patient-info", json=body, headers=hdr)


def test_vet_corrects_details_before_analysis_and_only_names_are_logged(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _hdr(client, "vet@demo.local")
    case_id = _case(client, vet)

    res = _patch(client, case_id, {
        "patient_name": "Paxie", "species": "feline", "breed": None, "weight_kg": 4.5,
        "complaint": "Corrected complaint", "clinical_history": "Corrected history",
    }, vet)
    assert res.status_code == 200, res.text
    case = res.json()
    assert case["patient_name"] == "Paxie"
    assert case["species"] == "feline"
    assert case["breed"] is None
    assert case["clinical_history"] == "Corrected history"
    structured = case["clinical_history_structured"]
    assert structured["weight_kg"] == 4.5
    assert structured["complaint"] == "Corrected complaint"
    assert structured["sex"] == "Erkek"  # not sent, not touched
    events = [e for e in case["activity"] if e["kind"] == "patient_info_updated"]
    assert len(events) == 1
    assert events[0]["detail"] == "patient_name, species, breed, weight_kg, complaint, clinical_history"
    assert "Paxie" not in str(events) and "Corrected" not in str(events)
    # The stored case keeps species as the enum the rest of the backend expects.
    stored = client.app.state.container.repo.get_case(case_id)  # type: ignore[attr-defined]
    assert isinstance(stored.species, Species) and stored.species is Species.FELINE
    # The model reads the corrected species, not the one the case was created with.
    assert stored.model_input is not None and stored.model_input.species is Species.FELINE

    # Sending the same values again changes nothing and logs nothing.
    again = _patch(client, case_id, {"patient_name": "Paxie"}, vet)
    assert again.status_code == 200
    assert len([e for e in again.json()["activity"] if e["kind"] == "patient_info_updated"]) == 1


def test_required_fields_cannot_be_cleared_and_unknown_fields_are_refused(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _hdr(client, "vet@demo.local")
    case_id = _case(client, vet)
    blank = _patch(client, case_id, {"patient_name": "   "}, vet)
    assert blank.status_code == 422
    assert blank.json()["detail"]["code"] == "field_required"
    assert _patch(client, case_id, {"species": None}, vet).status_code == 422
    assert _patch(client, case_id, {"modality": "CT"}, vet).status_code == 422


def test_species_is_fixed_once_the_analysis_ran_other_fields_still_change(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _hdr(client, "vet@demo.local")
    case_id = _case(client, vet)
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=vet).status_code == 200

    locked = _patch(client, case_id, {"patient_name": "Renamed", "species": "feline"}, vet)
    assert locked.status_code == 409
    assert locked.json()["detail"]["code"] == "species_locked"
    # A refused request changes nothing, not even the fields before the refused one.
    stored = client.app.state.container.repo.get_case(case_id)  # type: ignore[attr-defined]
    assert stored.patient_name == "Pax" and stored.species is Species.CANINE
    ok = _patch(client, case_id, {"species": "canine", "medications": "Synthetic drug"}, vet)
    assert ok.status_code == 200, ok.text
    assert ok.json()["clinical_history_structured"]["medications"] == "Synthetic drug"

    # The assigned specialist is told which fields changed (names only, no values).
    expert = _hdr(client, "expert@demo.local")
    claimed = client.patch(f"/api/v1/cases/{case_id}/assignment",
                           json={"assigned_reviewer_id": "expert@demo.local"}, headers=expert)
    assert claimed.status_code == 200, claimed.text
    again = _patch(client, case_id, {"medications": "Synthetic drug 2"}, vet)
    assert again.status_code == 200, again.text
    reviewer = "expert@demo.local"
    notes = client.get("/api/v1/notifications", headers=_hdr(client, reviewer))
    assert notes.status_code == 200, notes.text
    body = notes.json()
    items = body["items"] if isinstance(body, dict) else body
    changed = [n for n in items if n.get("title") == "Hasta bilgileri düzeltildi"]
    assert changed, items
    assert "medications" in changed[0]["body"] and "Synthetic" not in changed[0]["body"]


def test_nothing_changes_after_the_specialist_decided(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _hdr(client, "vet@demo.local")
    expert = _hdr(client, "expert@demo.local")
    case_id = _case(client, vet)
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=vet).status_code == 200
    review = client.post(f"/api/v1/cases/{case_id}/review", json={
        "reviewer_id": "expert@demo.local", "action": "approve", "edited_technique": "Teknik",
        "edited_findings": "Bulgular", "edited_impression": "Yorum", "edited_recommendations": "Öneri",
    }, headers=expert)
    assert review.status_code == 200, review.text

    res = _patch(client, case_id, {"patient_name": "Changed"}, vet)
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "case_locked"
    assert client.get(f"/api/v1/cases/{case_id}", headers=vet).json()["patient_name"] == "Pax"


def _review(client: TestClient, case_id: str, action: str) -> None:
    body = {"reviewer_id": "expert@demo.local", "action": action, "comment": "Synthetic decision."}
    res = client.post(f"/api/v1/cases/{case_id}/review", json=body, headers=_hdr(client, "expert@demo.local"))
    assert res.status_code == 200, res.text


def test_rejected_cancelled_and_immutable_cases_are_locked(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _hdr(client, "vet@demo.local")
    rejected = _case(client, vet)
    assert client.post(f"/api/v1/cases/{rejected}/analyze", headers=vet).status_code == 200
    _review(client, rejected, "reject")
    assert _patch(client, rejected, {"breed": "X"}, vet).json()["detail"]["code"] == "case_locked"

    cancelled = _case(client, vet)
    res = client.post(f"/api/v1/cases/{cancelled}/cancel", json={"reason": "Synthetic"}, headers=vet)
    assert res.status_code == 200, res.text
    assert _patch(client, cancelled, {"breed": "X"}, vet).json()["detail"]["code"] == "case_locked"

    frozen = _case(client, vet)
    assert client.post(f"/api/v1/cases/{frozen}/analyze", headers=vet).status_code == 200
    repo = client.app.state.container.repo  # type: ignore[attr-defined]
    case = repo.get_case(frozen)
    assert case.draft_report is not None
    case.draft_report = case.draft_report.model_copy(update={"immutable": True})
    repo.save_case(case)
    locked = _patch(client, frozen, {"breed": "X"}, vet)
    assert locked.status_code == 409 and locked.json()["detail"]["code"] == "case_locked"


def test_only_the_clinic_of_the_case_corrects_it(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _hdr(client, "vet@demo.local")
    case_id = _case(client, vet)

    expert = _patch(client, case_id, {"patient_name": "X"}, _hdr(client, "expert@demo.local"))
    assert expert.status_code == 403
    other = _patch(client, case_id, {"patient_name": "X"}, _hdr(client, "vet-b@demo.local"))
    # Another clinic is told the case does not exist (tenancy.assert_case_access).
    assert other.status_code == 404, other.text
    admin = _patch(client, case_id, {"breed": "Admin fix"}, _hdr(client, "admin@demo.local"))
    assert admin.status_code == 200, admin.text
    owner = _patch(client, case_id, {"breed": "Kangal"}, _hdr(client, "clinic-owner@demo.local"))
    assert owner.status_code == 200, owner.text
    assert client.patch(f"/api/v1/cases/{case_id}/patient-info", json={"breed": "Y"}).status_code == 401
