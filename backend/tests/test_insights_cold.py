"""Initiative 1, D: cold clinic insights read only the cases that can move them.

A random clinic history spread over three years (reviews, approvals, critical results, follow-ups
and their control studies): insights built from ``insight_cases`` must equal insights built
from every visible case, while the old, settled part of the history is not loaded at all.
"""

from __future__ import annotations

import random
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

from app.auth.principal import AuthPrincipal
from app.container import AppContainer
from app.schemas.case import CaseRecord, CriticalFinding, FollowUpPlan
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, Modality, Species
from app.services.case_columns import CaseQuery, activity_at, apply_query, care_open, case_columns
from app.services.clinic_insights import build_clinic_insights
from app.services.repository import InMemoryCaseRepository
from app.services.sqlite_repository import SqliteCaseRepository

NOW = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)
OWNER = AuthPrincipal(subject="owner@a.local", role="clinic_owner", via="jwt", clinic_id="clinic-a")
STATUSES = [
    CaseLifecycleStatus.APPROVED,
    CaseLifecycleStatus.APPROVED,
    CaseLifecycleStatus.APPROVED,
    CaseLifecycleStatus.AWAITING_REVIEW,
    CaseLifecycleStatus.MANUAL_REVIEW,
    CaseLifecycleStatus.CANCELLED,
    CaseLifecycleStatus.CREATED,
]


def _history(n: int, seed: int) -> list[CaseRecord]:
    rnd = random.Random(seed)
    out: list[CaseRecord] = []
    for i in range(n):
        created = NOW - timedelta(days=rnd.uniform(0, 3 * 365))
        status = rnd.choice(STATUSES)
        case = CaseRecord(
            case_id=f"case-{i:05d}",
            patient_name=f"Synthetic {i % 40}",
            species=Species.CANINE,
            modality=Modality.MR,
            anatomical_region=rnd.choice([AnatomicalRegion.BRAIN, AnatomicalRegion.THORAX]),
            status=status,
            clinic_id=rnd.choice(["clinic-a", "clinic-a", "clinic-b"]),
            owner_subject="vet@a.local",
            assigned_reviewer_id=rnd.choice(["expert@a.local", "expert2@a.local", None]),
            # Most cases are linked to a patient record (#108); some older ones are not.
            patient_id=f"pat-{rnd.randint(1, 120)}" if rnd.random() < 0.85 else None,
            created_at=created,
            review_due_at=created + timedelta(days=2) if status != CaseLifecycleStatus.APPROVED else None,
        )
        case.priority = rnd.choice(["normal", "urgent", "stat"])
        if status == CaseLifecycleStatus.APPROVED:
            case.awaiting_review_since = created + timedelta(hours=rnd.uniform(0, 5))
            case.report_available_at = created + timedelta(hours=rnd.uniform(6, 300))
            if rnd.random() < 0.3:
                case.critical_finding = CriticalFinding(
                    note="synthetic",
                    flagged_by="expert@a.local",
                    flagged_at=case.report_available_at,
                    acknowledged_at=case.report_available_at + timedelta(minutes=30) if rnd.random() < 0.6 else None,
                )
            if rnd.random() < 0.4:
                weeks = rnd.randint(1, 30)
                due = (case.report_available_at + timedelta(weeks=weeks)).date()
                case.follow_up = FollowUpPlan(
                    due_date=due,
                    weeks=weeks,
                    set_by="expert@a.local",
                    set_at=case.report_available_at,
                    dismissed_at=NOW - timedelta(days=1) if rnd.random() < 0.2 else None,
                )
        out.append(case)
    return out


@pytest.mark.parametrize("store", ["memory", "sqlite"])
@pytest.mark.parametrize("seed", [1, 2, 3])
def test_cold_insights_equal_full_history_and_skip_old_cases(tmp_path: Path, store: str, seed: int) -> None:
    repo = InMemoryCaseRepository() if store == "memory" else SqliteCaseRepository(tmp_path / "s.sqlite3")
    container = AppContainer(repo=repo)
    history = _history(600, seed)
    for case in history:
        repo.save_case(case)

    def insights(cases):
        return build_clinic_insights(
            cases, clinic_id="clinic-a", display_name=lambda s: s, radiologists=["expert@a.local"], now=NOW
        ).model_dump()

    since = NOW - timedelta(days=90)
    every = container.cases.list_cases(principal=OWNER)
    bounded = container.cases.insight_cases(principal=OWNER, since=since)
    assert insights(bounded) == insights(every)
    loaded = {c.case_id for c in bounded}
    assert loaded <= {c.case_id for c in every}
    # Settled past (older than the windows, not under review, nothing open, no follow-up on the
    # patient) is never read; an old clinic history is mostly that.
    with_plan = {c.patient_id for c in history if c.follow_up is not None}
    settled = {
        c.case_id
        for c in history
        if activity_at(c) < since.isoformat()
        and c.status not in (CaseLifecycleStatus.AWAITING_REVIEW, CaseLifecycleStatus.MANUAL_REVIEW)
        and not care_open(c)
        and c.patient_id
        and c.patient_id not in with_plan
    }
    assert settled and not (settled & loaded)


def test_activity_at_is_the_latest_insight_date() -> None:
    case = CaseRecord(
        case_id="case-1",
        patient_name="Pisi",
        species=Species.FELINE,
        modality=Modality.CT,
        anatomical_region=AnatomicalRegion.THORAX,
        status=CaseLifecycleStatus.APPROVED,
        created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
    )
    assert activity_at(case) == "2026-01-01T00:00:00+00:00"
    case.report_available_at = datetime(2026, 1, 3, 9, tzinfo=timezone.utc)
    assert activity_at(case) == "2026-01-03T09:00:00+00:00"
    case.follow_up = FollowUpPlan(due_date=date(2026, 6, 1), weeks=21, set_by="expert@a.local")
    assert activity_at(case) == "2026-06-01T00:00:00+00:00"
    assert case_columns(case)["activity_at"] == activity_at(case)
    repo = InMemoryCaseRepository()
    repo.save_case(case)
    assert repo.query_cases(CaseQuery(active_after="2026-05-01T00:00:00+00:00"))
    assert not repo.query_cases(CaseQuery(active_after="2026-07-01T00:00:00+00:00"))


def test_patients_since_matches_in_sql_and_in_memory(tmp_path: Path) -> None:
    history = _history(300, 9)
    repo = SqliteCaseRepository(tmp_path / "s.sqlite3")
    for case in history:
        repo.save_case(case)
    pairs = (("pat-3", (NOW - timedelta(days=200)).isoformat()), ("pat-7", (NOW - timedelta(days=20)).isoformat()))
    for query in (CaseQuery(patients_since=pairs), CaseQuery(patients_since=()), CaseQuery(active_after=NOW.isoformat())):
        assert [c.case_id for c in repo.query_cases(query)] == [c.case_id for c in apply_query(query, history)]
