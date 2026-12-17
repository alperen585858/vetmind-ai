"""#368: the clinic team page counts every visible case per radiologist and per sending vet."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from app.schemas.enums import CaseLifecycleStatus as S
from tests.conftest import make_payload

NOW = datetime(2026, 12, 17, 12, 0, tzinfo=timezone.utc)


def _seed(container, monkeypatch) -> None:
    monkeypatch.setattr("app.services.case_listing.utcnow", lambda: NOW)
    base = container.cases.create_case(make_payload())
    rows = [
        # (case_id, reviewer, sender, status, due)
        (base.case_id, None, "vet-b@x.test", S.CANCELLED, None),  # cancelled draft: never counted
        ("case-late", "Rad-A@x.test", "vet-a@x.test", S.AWAITING_REVIEW, NOW - timedelta(hours=2)),
        ("case-soon", "rad-a@x.test", "vet-a@x.test", S.REVISION_REQUESTED, NOW + timedelta(hours=3)),
        ("case-later", "rad-a@x.test", "vet-b@x.test", S.AWAITING_REVIEW, NOW + timedelta(days=2)),
        ("case-done", "rad-a@x.test", "vet-a@x.test", S.APPROVED, NOW - timedelta(days=3)),
        ("case-b", "rad-b@x.test", "Vet-B@x.test", S.REJECTED, NOW - timedelta(days=1)),
        ("case-free", None, "vet-a@x.test", S.AWAITING_REVIEW, NOW - timedelta(hours=1)),
        ("case-new", None, "vet-b@x.test", S.ANALYZING, None),
    ]
    for case_id, reviewer, sender, status, due in rows:
        case = base.model_copy(deep=True)
        if case_id != base.case_id:
            case._row_version = None
        case.case_id = case_id
        case.created_at = NOW - timedelta(days=5) + timedelta(minutes=len(case_id))
        case.updated_at = case.created_at
        case.status = status
        case.assigned_reviewer_id = reviewer
        case.owner_subject = sender
        case.review_due_at = due
        container.repo.save_case(case)


def _counts(row: dict) -> tuple[int, int, int, int, int]:
    return (row["total"], row["open"], row["overdue"], row["due_soon"], row["approved"])


def test_counts_per_radiologist_and_vet(container, monkeypatch) -> None:
    _seed(container, monkeypatch)
    team = container.cases.team_workload(principal=None)
    rads = {r["id"]: r for r in team["reviewers"]}
    assert set(rads) == {"rad-a@x.test", "rad-b@x.test"}  # "Rad-A" and "rad-a" are one person
    assert _counts(rads["rad-a@x.test"]) == (4, 3, 1, 1, 1)
    assert _counts(rads["rad-b@x.test"]) == (1, 0, 0, 0, 0)
    vets = {r["email"]: r for r in team["senders"]}
    assert _counts(vets["vet-a@x.test"]) == (4, 3, 2, 1, 1)
    assert _counts(vets["vet-b@x.test"]) == (3, 2, 0, 0, 0)  # the cancelled draft is left out
    assert team["unassigned_open"] == 2
    assert team["overdue"] == 2  # case-late and the unassigned case-free


def test_lists_are_the_right_cases_in_the_right_order(container, monkeypatch) -> None:
    _seed(container, monkeypatch)
    team = container.cases.team_workload(principal=None, per_person=2)
    rads = {r["id"]: r for r in team["reviewers"]}
    # Open cases only, least time left first, at most per_person.
    assert [c.case_id for c in rads["rad-a@x.test"]["open_cases"]] == ["case-late", "case-soon"]
    assert rads["rad-b@x.test"]["open_cases"] == []
    # Unassigned open cases: a case with a due time before one without.
    assert [c.case_id for c in team["unassigned_cases"]] == ["case-free", "case-new"]
    vets = {r["email"]: r for r in team["senders"]}
    assert len(vets["vet-a@x.test"]["recent"]) == 2
    # "Vet-B" and "vet-b" are one vet: newest first across both spellings, cancelled left out.
    assert [c.case_id for c in vets["vet-b@x.test"]["recent"]] == ["case-later", "case-new"]
    assert "cancelled" not in {c.status for r in team["senders"] for c in r["recent"]}


def test_endpoint_shape(client, container, monkeypatch) -> None:
    _seed(container, monkeypatch)
    res = client.get("/api/v1/cases/team", params={"per_person": 1})
    assert res.status_code == 200, res.text
    body = res.json()
    assert set(body) == {"reviewers", "senders", "unassigned_open", "unassigned_cases", "overdue"}
    assert all(len(r["open_cases"]) <= 1 for r in body["reviewers"])
    assert client.get("/api/v1/cases/team", params={"per_person": 99}).status_code == 422
