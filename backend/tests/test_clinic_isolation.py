"""#349: three clinics, and no path of the API shows one clinic's case data to another.

The world: clinics A, B and C, each with a vet, a case that went through the real flow
(DICOM upload, confirm, analysis) and a patient record. Every name, case id, ingest id and
patient id of a clinic is a marker that must never appear in another clinic's responses.

Two checklists keep it complete:
- every GET path with an id in it (``{case_id}``, ``{ingest_id}`` ...) is called with the
  other clinics' ids automatically; a new kind of id fails until it is resolved here;
- every GET path without an id is either read and searched for the other clinics'
  markers, or listed as not case data with a reason; a new path fails until it is placed.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

import pytest
from fastapi.testclient import TestClient

from tests.test_phase6_e2e_journey import _auth_client, _hdr, _token

STRONG = "Iso-Clinic-C-2026!"


@dataclass
class Clinic:
    key: str
    clinic_id: str
    vet: str
    patient: str
    token: str = ""
    case_id: str = ""
    ingest_id: str = ""
    patient_id: str = ""
    job_id: str = ""
    markers: list[str] = field(default_factory=list)


CLINICS = (
    Clinic("a", "clinic-demo-a", "vet@demo.local", "IsoPamukA"),
    Clinic("b", "clinic-demo-b", "vet-b@demo.local", "IsoKarabasB"),
    Clinic("c", "clinic-demo-c", "vet-c@iso.local", "IsoBoncukC"),
)


def _open_case(client: TestClient, clinic: Clinic) -> None:
    headers = _hdr(clinic.token)
    up = client.post(
        "/api/v1/dicom/demo/brain_mri",
        data={"patient_name": clinic.patient, "species": "canine", "clinical_history": "Synthetic isolation test."},
        headers=headers,
    )
    assert up.status_code == 201, up.text
    clinic.ingest_id = up.json()["ingest_id"]
    conf = client.post(
        f"/api/v1/dicom/ingestions/{clinic.ingest_id}/confirm",
        json={
            "accept_suggestion": True,
            "imaging_source_permission_verified": True,
            "imaging_analysis_consent_verified": True,
        },
        headers=headers,
    )
    assert conf.status_code == 200, conf.text
    clinic.case_id = conf.json()["case_id"]
    assert client.post(f"/api/v1/cases/{clinic.case_id}/analyze", headers=headers).status_code == 200
    case = client.get(f"/api/v1/cases/{clinic.case_id}", headers=headers)
    clinic.job_id = case.json().get("latest_job_id") or ""
    assert clinic.job_id, case.text
    pat = client.post("/api/v1/patients", json={"name": clinic.patient, "species": "canine"}, headers=headers)
    assert pat.status_code == 201, pat.text
    clinic.patient_id = pat.json()["patient_id"]
    clinic.markers = [clinic.patient, clinic.case_id, clinic.ingest_id, clinic.patient_id]


@pytest.fixture(scope="module")
def world(tmp_path_factory) -> tuple[TestClient, dict[str, Clinic]]:
    client = _auth_client(tmp_path_factory.mktemp("isolation"))
    admin = _hdr(_token(client, "admin@demo.local"))
    staff = {"email": "vet-c@iso.local", "password": STRONG, "role": "vet", "clinic_id": "clinic-demo-c"}
    assert client.post("/api/v1/admin/users", json=staff, headers=admin).status_code == 201
    clinics = {c.key: Clinic(c.key, c.clinic_id, c.vet, c.patient) for c in CLINICS}
    for clinic in clinics.values():
        password = STRONG if clinic.key == "c" else "demo1234"
        res = client.post("/api/v1/auth/login", json={"email": clinic.vet, "password": password})
        assert res.status_code == 200, res.text
        clinic.token = res.json()["access_token"]
        _open_case(client, clinic)
    return client, clinics


def _openapi_gets(client: TestClient) -> list[str]:
    return [path for path, ops in client.app.openapi()["paths"].items() if "get" in ops]


# --- paths with an id -------------------------------------------------------------------


# How to fill each kind of path parameter with another clinic's object. A new kind fails
# test_every_path_parameter_is_known until it is added here.
def _fill(path: str, other: Clinic) -> str:
    values = {
        "case_id": other.case_id,
        "ingest_id": other.ingest_id,
        "patient_id": other.patient_id,
        # Ids under a case: any value, the case itself must already be refused.
        "version": "1",
        "index": "0",
        "evidence_id": "ev-1",
        "kind": "dicom",
        "thread_id": f"case:{other.case_id}",
        "job_id": other.job_id,
        "email": other.vet,
    }
    return re.sub(r"\{(\w+)(?::[^}]*)?\}", lambda m: values[m.group(1)], path)


# Paths whose id is not owned by a clinic: who may call them is tested elsewhere.
ID_PATHS_NOT_CLINIC_DATA = {
    "/api/v1/auth/users/{email}/sessions": "admin only; user sessions, no case data",
}


def test_every_path_parameter_is_known(world) -> None:
    client, clinics = world
    known = {
        "case_id",
        "ingest_id",
        "patient_id",
        "version",
        "index",
        "evidence_id",
        "kind",
        "thread_id",
        "job_id",
        "email",
    }
    found = {name for path in _openapi_gets(client) for name in re.findall(r"\{(\w+)", path)}
    assert found <= known, f"new path parameter(s) {found - known}: say how another clinic's id is filled in"


@pytest.mark.parametrize("viewer,owner", [(v, o) for v in "abc" for o in "abc" if v != o])
def test_no_id_path_opens_another_clinics_object(world, viewer: str, owner: str) -> None:
    client, clinics = world
    me, other = clinics[viewer], clinics[owner]
    leaks = []
    for path in _openapi_gets(client):
        if "{" not in path or path in ID_PATHS_NOT_CLINIC_DATA:
            continue
        url = _fill(path, other)
        res = client.get(url, headers=_hdr(me.token))
        # The refusal may repeat the id that was asked for; the patient's name never.
        if res.status_code < 400 or other.patient in res.text:
            leaks.append(f"{url} -> {res.status_code}")
    assert not leaks, "another clinic's object was served:\n" + "\n".join(leaks)


# --- paths without an id ----------------------------------------------------------------

# Read as every clinic's vet and searched for the other clinics' markers.
CASE_DATA = {
    "/api/v1/cases",
    "/api/v1/cases/dashboard",
    "/api/v1/cases/worklist",
    "/api/v1/care/overview",
    "/api/v1/clinic/insights",
    "/api/v1/clinic/monthly-report",
    "/api/v1/clinic/stats",
    "/api/v1/notifications",
    "/api/v1/messages/threads",
    "/api/v1/messages/recipients",
    "/api/v1/patients",
    "/api/v1/pacs/inbox",
    "/api/v1/peer-review/queue",
    "/api/v1/peer-review/results",
    "/api/v1/feedback",
    "/api/v1/feedback/export",
    "/api/v1/llm/feedback",
    "/api/v1/llm/feedback/export",
    "/api/v1/llm/warning-feedback",
    "/api/v1/models/review-summary",
    "/api/v1/lessons",
    "/api/v1/rag/documents",
    "/api/v1/rag/search",
    "/api/v1/admin/audit",
    "/api/v1/admin/audit/export.csv",
    "/api/v1/admin/audit/summary",
    "/api/v1/admin/radiologist-payouts",
    "/api/v1/admin/radiologist-assignment",
    "/api/v1/admin/users",
    "/api/v1/admin/retention/plan",
    "/api/v1/patients/backfill",
}

NOT_CASE_DATA = {
    "/api/v1/health": "liveness",
    "/api/v1/auth/me": "the caller's own account",
    "/api/v1/auth/status": "auth mode",
    "/api/v1/auth/mfa/status": "the caller's own 2FA state",
    "/api/v1/settings/me": "the caller's own settings",
    "/api/v1/admin/architecture": "static architecture description",
    "/api/v1/admin/llm-usage": "token counts per model, no case ids",
    "/api/v1/admin/mfa-policy": "policy flags",
    "/api/v1/admin/radiologist-payouts/settings": "rates",
    "/api/v1/analysis/quota": "the caller's own quota",
    "/api/v1/dicom/eval/latest": "offline evaluation file, synthetic/reference data",
    "/api/v1/llm/eval/latest": "offline evaluation file",
    "/api/v1/llm/eval/reference/latest": "offline evaluation file",
    "/api/v1/llm/status": "model configuration",
    "/api/v1/llm/warning-checks": "list of check kinds",
    "/api/v1/labels/catalog": "label vocabulary",
    "/api/v1/models/readiness": "model availability",
    "/api/v1/pacs/connection": "the clinic's own key status",
    "/api/v1/pacs/status": "the clinic's own connection status",
    "/api/v1/peer-review/policy": "sampling settings",
    "/api/v1/live/stream": "SSE needs a one-time ticket; per-subject events are tested in test_live_messaging",
}


def test_every_path_without_an_id_is_placed(world) -> None:
    client, _ = world
    unplaced = {p for p in _openapi_gets(client) if "{" not in p} - CASE_DATA - set(NOT_CASE_DATA)
    assert not unplaced, (
        f"new GET path(s) {sorted(unplaced)}: add to CASE_DATA (checked) or NOT_CASE_DATA (with a reason)"
    )
    gone = (CASE_DATA | set(NOT_CASE_DATA)) - set(_openapi_gets(client))
    assert not gone, f"listed but no longer served: {sorted(gone)}"


@pytest.mark.parametrize("viewer", ["a", "b", "c"])
def test_no_list_shows_another_clinics_case(world, viewer: str) -> None:
    client, clinics = world
    me = clinics[viewer]
    foreign = [m for k, c in clinics.items() if k != viewer for m in c.markers]
    params = {"/api/v1/rag/search": {"q": "Iso"}}
    leaks = []
    for path in sorted(CASE_DATA):
        res = client.get(path, params=params.get(path, {}), headers=_hdr(me.token))
        assert res.status_code < 500, f"{path} -> {res.status_code}"
        seen = [m for m in foreign if m in res.text]
        if seen:
            leaks.append(f"{path} ({res.status_code}): {seen}")
    assert not leaks, "another clinic's data in a list:\n" + "\n".join(leaks)


def test_each_clinic_still_sees_its_own_case(world) -> None:
    """The checks above would pass on an API that shows nothing: each vet sees their own."""
    client, clinics = world
    for clinic in clinics.values():
        own = client.get("/api/v1/cases", headers=_hdr(clinic.token))
        assert own.status_code == 200 and clinic.case_id in own.text
        assert client.get(f"/api/v1/cases/{clinic.case_id}", headers=_hdr(clinic.token)).status_code == 200
        assert clinic.patient in client.get("/api/v1/patients", headers=_hdr(clinic.token)).text


def test_world_is_three_clinics(world) -> None:
    _, clinics = world
    assert {c.clinic_id for c in clinics.values()} == {"clinic-demo-a", "clinic-demo-b", "clinic-demo-c"}
    assert len({c.case_id for c in clinics.values()}) == 3
