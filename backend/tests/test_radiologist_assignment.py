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
    from app.schemas.workflow import ManagedUser

    box.workflow_store.save_user(ManagedUser(email="expert-a2@demo.local", role="expert", clinic_id=CLINIC_A))
    _policy(box, balance_rest=True)
    busy = _case("busy")
    busy.assigned_reviewer_id = "expert@demo.local"
    box.repo.save_case(busy)
    case = _case("c5")
    apply_review_sla(case)
    assert case.assigned_reviewer_id == "expert-a2@demo.local"


def test_load_is_counted_in_the_store_not_by_loading_cases(
    box: AppContainer, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.schemas.workflow import ManagedUser

    box.workflow_store.save_user(ManagedUser(email="expert-a2@demo.local", role="expert", clinic_id=CLINIC_A))
    _policy(box, balance_rest=True)
    for i in range(2):  # stored with other capitals: still the same radiologist
        busy = _case(f"busy-{i}")
        busy.assigned_reviewer_id = "Expert-A2@Demo.local"
        box.repo.save_case(busy)
    done = _case("done", status=CaseLifecycleStatus.APPROVED)
    done.assigned_reviewer_id = "expert@demo.local"  # closed reviews are not load
    box.repo.save_case(done)

    def no_case_loading(*_a, **_kw):  # noqa: ANN002, ANN003, ANN202
        raise AssertionError("the assignment load must not load every open case")

    monkeypatch.setattr(box.repo, "query_cases", no_case_loading)
    assert box.radiologist_assigner._count_open_load() == {"expert-a2@demo.local": 2}
    case = _case("c6")
    apply_review_sla(case)
    assert case.assigned_reviewer_id == "expert@demo.local"


def test_case_without_clinic_is_not_offered_to_radiologists(box: AppContainer) -> None:
    # Under isolation only admins can open a case with no clinic: assigning it would
    # notify a radiologist about a case that then says "not found".
    _policy(box, balance_rest=True)
    case = _case("c-orphan", clinic=None)
    apply_review_sla(case)
    assert case.assigned_reviewer_id is None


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


def test_sla_sweep_reads_load_once_and_still_balances(box: AppContainer, monkeypatch: pytest.MonkeyPatch) -> None:
    _policy(box, balance_rest=True)
    for i in range(6):
        box.repo.save_case(_case(f"sweep-{i}", clinic=CLINIC_A))
    assigner = box.radiologist_assigner
    calls = {"load": 0, "users": 0}
    real_load, real_users = assigner._count_open_load, box.workflow_store.list_users

    def counting_load():
        calls["load"] += 1
        return real_load()

    def counting_users(*a, **kw):
        calls["users"] += 1
        return real_users(*a, **kw)

    monkeypatch.setattr(assigner, "_count_open_load", counting_load)
    monkeypatch.setattr(box.workflow_store, "list_users", counting_users)
    box.cases.backfill_and_emit_sla_warnings()
    assert calls == {"load": 1, "users": 1}
    picked = [box.repo.get_case(f"sweep-{i}").assigned_reviewer_id for i in range(6)]
    eligible = set(assigner.candidates(_case("probe", clinic=CLINIC_A)))
    assert set(picked) <= eligible and None not in picked
    counts = [picked.count(r) for r in eligible]
    assert max(counts) - min(counts) <= 1  # the batch counts its own picks
    # Outside a sweep nothing is cached: a later call sees fresh data.
    assigner.choose(_case("after", clinic=CLINIC_A))
    assert calls["load"] == 2


def test_a_radiologist_on_leave_gets_no_case_by_itself(box: AppContainer) -> None:
    from datetime import timedelta

    from app.clock import utcnow
    from app.schemas.workflow import ManagedUser

    today = utcnow().date()

    def second(away_until) -> None:  # type: ignore[no-untyped-def]
        box.workflow_store.save_user(
            ManagedUser(email="expert-a2@demo.local", role="expert", clinic_id=CLINIC_A, away_until=away_until)
        )

    def assigned(case_id: str) -> str | None:
        case = _case(case_id)
        apply_review_sla(case)
        return case.assigned_reviewer_id

    second(today)  # the last day still counts as away
    _policy(box, balance_rest=True, rules=[AssignmentRule(reviewer_id="expert-a2@demo.local")])
    assert assigned("l1") == "expert@demo.local"
    second(today - timedelta(days=1))  # back by itself, nothing to switch on
    assert assigned("l2") == "expert-a2@demo.local"

    second(today)
    first = box.workflow_store.get_user("expert@demo.local")
    assert first is not None
    box.workflow_store.save_user(first.model_copy(update={"away_until": today}))
    assert assigned("l3") is None  # everyone away: it waits in the queue
    # A person may still hand a case over on purpose.
    assert "expert-a2@demo.local" in box.radiologist_assigner.candidates(_case("l4"))


def test_the_clinic_owner_sets_and_ends_a_leave(box: AppContainer) -> None:
    from datetime import timedelta

    from app.clock import utcnow
    from app.schemas.workflow import ManagedUser

    for email, role in (("rad@clinic.local", "expert"), ("vet2@clinic.local", "vet")):
        box.workflow_store.save_user(ManagedUser(email=email, role=role, clinic_id=CLINIC_A))  # type: ignore[arg-type]
    case = _case("c-leave")
    box.repo.save_case(case)
    client = TestClient(create_app(box))
    owner, vet = _token(client, "clinic-owner@demo.local"), _token(client, "vet@demo.local")
    url = "/api/v1/clinic/staff/rad@clinic.local"
    day = (utcnow().date() + timedelta(days=5)).isoformat()

    assert client.patch(url, json={"away_until": day}, headers=vet).status_code == 403
    assert client.patch(url, json={"away_until": "2020-01-01"}, headers=owner).status_code == 422
    assert client.patch("/api/v1/clinic/staff/vet2@clinic.local", json={"away_until": day}, headers=owner).status_code == 422
    assert client.patch(url, json={"away_until": day}, headers=owner).json()["away_until"] == day
    people = client.get("/api/v1/cases/c-leave/assignable-reviewers", headers=owner).json()
    assert {p["email"]: p["away_until"] for p in people}["rad@clinic.local"] == day
    # Changing the name leaves the leave alone; only an explicit null ends it.
    assert client.patch(url, json={"display_name": "Dr. Deniz"}, headers=owner).json()["away_until"] == day
    assert client.patch(url, json={"away_until": None}, headers=owner).json()["away_until"] is None


def test_a_radiologist_sets_only_their_own_leave(box: AppContainer) -> None:
    from datetime import timedelta

    from app.auth.passwords import hash_password
    from app.clock import utcnow
    from app.schemas.workflow import ManagedUser

    people = {"rad@clinic.local": "expert", "rad2@clinic.local": "expert", "vet2@clinic.local": "vet"}
    for email, role in people.items():
        box.workflow_store.save_user(
            ManagedUser(email=email, role=role, clinic_id=CLINIC_A, password_hash=hash_password("demo1234"))  # type: ignore[arg-type]
        )
    box.workflow.sync_auth_directory()
    client = TestClient(create_app(box))

    url, day = "/api/v1/me/leave", (utcnow().date() + timedelta(days=5)).isoformat()
    me = _token(client, "rad@clinic.local")
    assert client.put(url, json={"away_until": day}, headers=me).json() == {"away_until": day, "locked": False}
    assert client.get(url, headers=me).json()["away_until"] == day
    other = box.workflow_store.get_user("rad2@clinic.local")
    assert other is not None and other.away_until is None

    # Nobody can be named in the request, the rules for the day are the owner's, and others have no leave.
    assert client.put(url, json={"away_until": day, "email": "rad2@clinic.local"}, headers=me).status_code == 422
    assert client.put(url, json={}, headers=me).status_code == 422
    assert client.put(url, json={"away_until": "2020-01-01"}, headers=me).status_code == 422
    assert client.put(url, json={"away_until": day}, headers=_token(client, "vet2@clinic.local")).status_code == 403
    assert client.put(url, json={"away_until": day}, headers=_token(client, "admin@demo.local")).status_code == 403
    assert client.put(url, json={"away_until": day}).status_code == 401
    demo = _token(client, "expert@demo.local")
    assert client.get(url, headers=demo).json() == {"away_until": None, "locked": True}
    assert client.put(url, json={"away_until": day}, headers=demo).status_code == 409

    assert client.put(url, json={"away_until": None}, headers=me).json()["away_until"] is None
    events = [e for e in box.audit.list_events(limit=50) if e["event_type"] == "account.leave_update"]
    assert len(events) == 2 and {e["actor"] for e in events} == {"rad@clinic.local"}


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


# ------------------------------------------------------------------ change one case's radiologist


def test_reassign_checks_the_radiologist_and_logs_the_change(box: AppContainer) -> None:
    client = TestClient(create_app(box))
    admin = _token(client, "admin@demo.local")
    case = _case("case-reassign1")
    case.assigned_reviewer_id = "expert@demo.local"
    box.repo.save_case(case)

    people = client.get("/api/v1/cases/case-reassign1/assignable-reviewers", headers=admin).json()
    assert [p["email"] for p in people] == ["expert@demo.local"]  # clinic B's radiologist cannot see it

    cross = client.post("/api/v1/cases/case-reassign1/reassign", json={"reviewer_id": "expert-b@demo.local"}, headers=admin)
    assert cross.status_code == 422

    # A case with no clinic is admin-only under isolation: no radiologist could open it.
    box.repo.save_case(_case("case-orphan", clinic=None))
    assert client.get("/api/v1/cases/case-orphan/assignable-reviewers", headers=admin).json() == []
    orphan = client.post("/api/v1/cases/case-orphan/reassign", json={"reviewer_id": "expert@demo.local"}, headers=admin)
    assert orphan.status_code == 422

    box.repo.save_case(_case("case-reassign2", clinic="clinic-demo-b"))
    ok = client.post(
        "/api/v1/cases/case-reassign2/reassign",
        json={"reviewer_id": "expert-b@demo.local", "reason": "İzinde"},
        headers=admin,
    )
    assert ok.status_code == 200, ok.text
    stored = box.repo.get_case("case-reassign2")
    assert stored is not None and stored.assigned_reviewer_id == "expert-b@demo.local"
    last = stored.activity[-1]
    assert last.kind == "radiologist_reassigned" and "İzinde" in (last.detail or "")
    # One timeline entry for the change, not an extra "radiologist_assigned" beside it.
    assert [e.kind for e in stored.activity].count("radiologist_assigned") == 0


def test_radiologist_cannot_take_a_colleagues_case(box: AppContainer) -> None:
    client = TestClient(create_app(box))
    expert = _token(client, "expert@demo.local")
    case = _case("case-colleague")
    case.assigned_reviewer_id = "colleague@demo.local"
    box.repo.save_case(case)
    res = client.post("/api/v1/cases/case-colleague/reassign", json={"reviewer_id": "expert@demo.local"}, headers=expert)
    assert res.status_code == 403
    assert res.json()["detail"]["code"] == "reassign_not_own_case"
    # Their own case they may hand on (here: to themselves, a no-op).
    case.assigned_reviewer_id = "expert@demo.local"
    box.repo.save_case(case)
    res = client.post("/api/v1/cases/case-colleague/reassign", json={"reviewer_id": "expert@demo.local"}, headers=expert)
    assert res.status_code == 200, res.text


def test_closed_cases_and_unknown_people_cannot_be_reassigned(box: AppContainer) -> None:
    client = TestClient(create_app(box))
    owner = _token(client, "clinic-owner@demo.local")
    box.repo.save_case(_case("case-done", status=CaseLifecycleStatus.APPROVED))
    res = client.post("/api/v1/cases/case-done/reassign", json={"reviewer_id": "expert@demo.local"}, headers=owner)
    assert res.status_code == 409
    box.repo.save_case(_case("case-open"))
    res = client.post("/api/v1/cases/case-open/reassign", json={"reviewer_id": "ghost@x.y"}, headers=owner)
    assert res.status_code == 422
    res = client.post("/api/v1/cases/case-open/reassign", json={"reviewer_id": "expert@demo.local"}, headers=owner)
    assert res.status_code == 200, res.text


def test_assignment_patch_only_accepts_radiologists_who_can_see_the_case(box: AppContainer) -> None:
    """PATCH /assignment used to take any string: another clinic's radiologist (or a typo)
    got the assignment notice with the patient's name for a case they cannot open."""
    client = TestClient(create_app(box))
    vet = _token(client, "vet@demo.local")
    box.repo.save_case(_case("case-patch1"))

    for bad in ("expert-b@demo.local", "ghost@x.y", "vet@demo.local"):
        res = client.patch("/api/v1/cases/case-patch1/assignment", json={"assigned_reviewer_id": bad}, headers=vet)
        assert res.status_code == 422, (bad, res.text)
    assert box.repo.get_case("case-patch1").assigned_reviewer_id is None
    assert not [n for n in box.notification_store.list_for("expert-b@demo.local") if n.case_id == "case-patch1"]

    ok = client.patch(
        "/api/v1/cases/case-patch1/assignment", json={"assigned_reviewer_id": " Expert@demo.local "}, headers=vet
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["assigned_reviewer_id"] == "expert@demo.local"

    # Priority-only updates and clearing the radiologist still work.
    res = client.patch("/api/v1/cases/case-patch1/assignment", json={"priority": "urgent"}, headers=vet)
    assert res.status_code == 200 and res.json()["assigned_reviewer_id"] == "expert@demo.local"
    res = client.patch("/api/v1/cases/case-patch1/assignment", json={"assigned_reviewer_id": ""}, headers=vet)
    assert res.status_code == 200 and res.json()["assigned_reviewer_id"] is None


def test_a_finished_analysis_keeps_the_assignment_and_starts_the_clock(box: AppContainer) -> None:
    """The radiologist who is told about a case is the one the stored case names, from the first second."""
    from app.schemas.case import CaseCreate
    from app.schemas.workflow import ManagedUser

    box.workflow_store.save_user(ManagedUser(email="expert-a2@demo.local", role="expert", clinic_id=CLINIC_A))
    _policy(box, balance_rest=True)
    experts = ("expert@demo.local", "expert-a2@demo.local")
    chosen = []
    for name in ("Pax", "Luna"):
        case = box.cases.create_case(
            CaseCreate(
                patient_name=name,
                species=Species.CANINE,
                modality=Modality.MR,
                anatomical_region=AnatomicalRegion.BRAIN,
                clinical_history="Nöbet öyküsü.",
            )
        )
        case.clinic_id = CLINIC_A
        box.repo.save_case(case)
        box.cases.analyze(case.case_id)
        stored = box.repo.get_case(case.case_id)
        assert stored is not None and stored.status == CaseLifecycleStatus.AWAITING_REVIEW
        assert stored.review_due_at is not None and stored.awaiting_review_since is not None
        told = [e for e in experts for n in box.notification_store.list_for(e) if n.case_id == case.case_id]
        assert told == [stored.assigned_reviewer_id]
        chosen.append(stored.assigned_reviewer_id)
    # The first case already counts as load when the second one is assigned.
    assert set(chosen) == set(experts)


def test_a_second_wait_that_runs_late_is_reported_again(box: AppContainer) -> None:
    from datetime import timedelta

    from app.clock import utcnow
    from app.review_sla import answer_review
    from app.schemas.case import ReviewFeedback
    from app.schemas.enums import ReviewAction

    def overdue_notices() -> int:
        return sum(n.kind == "sla_overdue" for n in box.notification_store.list_for("expert@demo.local"))

    case = _case("late-twice")
    case.assigned_reviewer_id = "expert@demo.local"
    case.awaiting_review_since = utcnow() - timedelta(days=9)
    box.repo.save_case(case)
    box.cases.backfill_and_emit_sla_warnings()
    box.cases.backfill_and_emit_sla_warnings()
    assert overdue_notices() == 1

    case = box.repo.get_case("late-twice")
    case.review_history.append(ReviewFeedback(reviewer_id="expert@demo.local", action=ReviewAction.REQUEST_REVISION))
    answer_review(case)
    apply_review_sla(case, now=utcnow() - timedelta(days=3))
    box.repo.save_case(case)
    box.cases.backfill_and_emit_sla_warnings()
    box.cases.backfill_and_emit_sla_warnings()
    assert overdue_notices() == 2
