"""Automatic radiologist assignment: admin rules, clinic boundaries, load balancing."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.review_sla import apply_review_sla, set_auto_assigner
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, Modality, Species
from app.services.radiologist_assignment import AssignmentPolicy, AssignmentRule
from app.services.repository import InMemoryCaseRepository
from app.settings import Settings

CLINIC_A = "clinic-demo-a"


@pytest.fixture
def box(tmp_path: Path) -> Iterator[AppContainer]:
    settings = Settings(
        storage_backend="memory",
        sqlite_path=tmp_path / "unused.sqlite3",
        quarantine_root=tmp_path / "q",
        auth_enabled=True,
        auth_api_key="test-api-key",
        jwt_secret="test-secret-assign",
        tenant_isolation=True,
        async_analyze_delay_ms=0,
    )
    container = AppContainer(repo=InMemoryCaseRepository(), settings=settings)
    yield container
    set_auto_assigner(None)  # the hook is process-wide; don't leak it into other tests


def _case(case_id: str, *, clinic: str | None = CLINIC_A, modality=Modality.MR, region=AnatomicalRegion.BRAIN,
          priority: str = "normal", status=CaseLifecycleStatus.AWAITING_REVIEW) -> CaseRecord:
    return CaseRecord(
        case_id=case_id,
        patient_name="Pax",
        species=Species.CANINE,
        modality=modality,
        anatomical_region=region,
        clinic_id=clinic,
        priority=priority,
        status=status,
    )


def _policy(box: AppContainer, **kwargs) -> None:
    box.radiologist_assigner.save_policy(AssignmentPolicy(enabled=True, **kwargs), actor="admin@demo.local")


def test_disabled_by_default_leaves_cases_unassigned(box: AppContainer) -> None:
    case = _case("c1")
    apply_review_sla(case)
    assert case.assigned_reviewer_id is None


def test_first_matching_rule_wins_and_is_logged(box: AppContainer) -> None:
    _policy(
        box,
        balance_rest=False,
        rules=[
            AssignmentRule(reviewer_id="expert@demo.local", modality="CT"),
            AssignmentRule(reviewer_id="expert@demo.local", modality="MR", anatomical_region="BRAIN"),
        ],
    )
    case = _case("c2")
    assert apply_review_sla(case) is True
    assert case.assigned_reviewer_id == "expert@demo.local"
    assert case.activity[-1].kind == "radiologist_assigned"
    assert "rule 2" in (case.activity[-1].detail or "")
    # No rule for XR thorax and balancing off: stays for manual assignment.
    other = _case("c3", modality=Modality.XR, region=AnatomicalRegion.THORAX)
    apply_review_sla(other)
    assert other.assigned_reviewer_id is None


def test_urgent_only_rule(box: AppContainer) -> None:
    _policy(box, balance_rest=False, rules=[AssignmentRule(reviewer_id="expert@demo.local", urgent_only=True)])
    normal, stat = _case("n"), _case("s", priority="stat")
    apply_review_sla(normal)
    apply_review_sla(stat)
    assert normal.assigned_reviewer_id is None and stat.assigned_reviewer_id == "expert@demo.local"


def test_never_assigns_across_clinics(box: AppContainer) -> None:
    # expert-b works for clinic B: under isolation they could not even open clinic A's case.
    _policy(box, balance_rest=True, rules=[AssignmentRule(reviewer_id="expert-b@demo.local")])
    case = _case("c4")
    apply_review_sla(case)
    assert case.assigned_reviewer_id == "expert@demo.local"  # rule skipped, balanced inside clinic A


def test_least_loaded_radiologist_gets_the_rest(box: AppContainer) -> None:
    _policy(box, balance_rest=True)
    busy = _case("busy", clinic=None)
    busy.assigned_reviewer_id = "expert@demo.local"
    box.repo.save_case(busy)
    case = _case("c5", clinic=None)  # unscoped case: every radiologist is a candidate
    apply_review_sla(case)
    assert case.assigned_reviewer_id == "expert-b@demo.local"


def test_manual_assignment_and_closed_cases_are_left_alone(box: AppContainer) -> None:
    _policy(box, balance_rest=True)
    manual = _case("m")
    manual.assigned_reviewer_id = "someone@clinic"
    apply_review_sla(manual)
    assert manual.assigned_reviewer_id == "someone@clinic"
    draft = _case("d", status=CaseLifecycleStatus.CREATED)
    apply_review_sla(draft)
    assert draft.assigned_reviewer_id is None


def test_auto_assigned_radiologist_is_notified_once(box: AppContainer) -> None:
    _policy(box, balance_rest=False, rules=[AssignmentRule(reviewer_id="expert@demo.local")])
    case = _case("notify-1", priority="urgent")
    apply_review_sla(case)
    box.repo.save_case(case)
    inbox = [n for n in box.notification_store.list_for("expert@demo.local") if n.case_id == "notify-1"]
    assert len(inbox) == 1 and inbox[0].kind == "urgent_assignment"
    assert inbox[0].link_path == "/vakalar/notify-1/calisma"


def test_clearing_the_radiologist_by_hand_sticks(box: AppContainer) -> None:
    from app.auth.principal import AuthPrincipal
    from app.schemas.case import CaseAssignmentUpdate

    _policy(box, balance_rest=True)
    case = _case("clear-1")
    apply_review_sla(case)
    assert case.assigned_reviewer_id == "expert@demo.local"
    box.repo.save_case(case)
    owner = AuthPrincipal(subject="admin@demo.local", role="admin", via="jwt", clinic_id=None)
    saved = box.cases.update_assignment("clear-1", CaseAssignmentUpdate(assigned_reviewer_id=""), principal=owner)
    assert saved.assigned_reviewer_id is None
    assert saved.activity[-1].kind == "radiologist_unassigned"
    # The periodic SLA pass does not pick someone again.
    box.cases.backfill_and_emit_sla_warnings()
    assert box.repo.get_case("clear-1").assigned_reviewer_id is None


def test_unknown_radiologist_is_rejected(box: AppContainer) -> None:
    with pytest.raises(ValueError):
        _policy(box, rules=[AssignmentRule(reviewer_id="ghost@nowhere")])


def _token(client: TestClient, email: str) -> dict[str, str]:
    res = client.post("/api/v1/auth/login", json={"email": email, "password": "demo1234"})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def test_admin_api_reads_and_saves_rules(box: AppContainer) -> None:
    client = TestClient(create_app(box))
    admin = _token(client, "admin@demo.local")
    data = client.get("/api/v1/admin/radiologist-assignment", headers=admin).json()
    assert data["policy"]["enabled"] is False
    assert {r["email"] for r in data["radiologists"]} == {"expert@demo.local", "expert-b@demo.local"}

    body = {"enabled": True, "balance_rest": True, "rules": [{"reviewer_id": "expert@demo.local", "modality": "MR"}]}
    saved = client.put("/api/v1/admin/radiologist-assignment", json=body, headers=admin)
    assert saved.status_code == 200, saved.text
    assert saved.json()["policy"]["rules"][0]["reviewer_id"] == "expert@demo.local"

    bad = client.put("/api/v1/admin/radiologist-assignment", json={**body, "rules": [{"reviewer_id": "x@y"}]}, headers=admin)
    assert bad.status_code == 422
    vet = _token(client, "vet@demo.local")
    assert client.get("/api/v1/admin/radiologist-assignment", headers=vet).status_code == 403
