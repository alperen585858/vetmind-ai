"""Expert response SLA: 24h urgent/STAT, 48h otherwise."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from app.review_sla import (
    WARN_WITHIN_HOURS,
    answer_review,
    apply_review_sla,
    clear_review_sla,
    later_wait_key,
    remaining_seconds,
    sla_hours_for,
)
from app.schemas.case import CaseRecord, CaseSummary
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, Modality, Species
from app.services.case_columns import summary_projection


def _case(**kwargs) -> CaseRecord:
    base = dict(
        case_id="case-sla-1",
        patient_name="Test",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.CERVICAL,
        status=CaseLifecycleStatus.AWAITING_REVIEW,
        priority="normal",
    )
    base.update(kwargs)
    return CaseRecord(**base)


def test_sla_hours_by_priority():
    assert sla_hours_for("stat") == 24
    assert sla_hours_for("urgent") == 24
    assert sla_hours_for("high") == 48
    assert sla_hours_for("normal") == 48


def test_apply_sets_24h_for_urgent():
    now = datetime(2026, 10, 29, 12, 0, tzinfo=timezone.utc)
    case = _case(priority="urgent")
    assert apply_review_sla(case, now=now) is True
    assert case.awaiting_review_since == now
    assert case.review_due_at == now + timedelta(hours=24)


def test_apply_sets_48h_for_normal():
    now = datetime(2026, 10, 29, 12, 0, tzinfo=timezone.utc)
    case = _case(priority="normal")
    apply_review_sla(case, now=now)
    assert case.review_due_at == now + timedelta(hours=48)


def test_priority_upgrade_shortens_due():
    now = datetime(2026, 10, 29, 12, 0, tzinfo=timezone.utc)
    case = _case(priority="normal")
    apply_review_sla(case, now=now)
    case.priority = "stat"
    apply_review_sla(case, now=now)
    assert case.review_due_at == now + timedelta(hours=24)


def test_clear_on_response():
    now = datetime(2026, 10, 29, 12, 0, tzinfo=timezone.utc)
    case = _case(priority="urgent")
    apply_review_sla(case, now=now)
    assert clear_review_sla(case) is True
    assert case.review_due_at is None


def test_warning_threshold_helper():
    assert WARN_WITHIN_HOURS == 6
    now = datetime(2026, 10, 29, 12, 0, tzinfo=timezone.utc)
    case = _case(priority="urgent", review_due_at=now + timedelta(hours=3))
    rem = remaining_seconds(case, now=now)
    assert rem is not None
    assert rem <= WARN_WITHIN_HOURS * 3600


# ── Per-priority response times (VETMIND_SLA_HOURS) ──

import pytest as _pytest  # noqa: E402

from app.review_sla import (  # noqa: E402
    parse_sla_hours,
    set_sla_hours,
    warn_within_hours,
)


@_pytest.fixture
def tiers():
    set_sla_hours(parse_sla_hours("stat=4,urgent=12,high=24,normal=48"))
    yield
    set_sla_hours(None)


def test_defaults_are_unchanged() -> None:
    set_sla_hours(None)
    assert [sla_hours_for(p) for p in ("stat", "urgent", "high", "normal", None)] == [24, 24, 48, 48, 48]
    assert warn_within_hours("stat") == 6 and warn_within_hours("normal") == 6


def test_tiers_set_each_priority_and_scale_the_warning(tiers) -> None:
    assert [sla_hours_for(p) for p in ("stat", "urgent", "high", "normal")] == [4, 12, 24, 48]
    assert warn_within_hours("stat") == 1 and warn_within_hours("urgent") == 3 and warn_within_hours("normal") == 6
    from datetime import datetime, timedelta, timezone

    from app.review_sla import compute_review_due_at

    t0 = datetime(2026, 12, 1, tzinfo=timezone.utc)
    assert compute_review_due_at(t0, "stat") == t0 + timedelta(hours=4)


@_pytest.mark.parametrize("raw", ["vip=2", "stat=soon", "stat=0", "stat=1000"])
def test_a_bad_setting_stops_start_up(raw) -> None:
    with _pytest.raises(ValueError):
        parse_sla_hours(raw)


def test_a_case_that_comes_back_after_an_answer_gets_a_new_wait():
    first = datetime(2026, 10, 20, 12, 0, tzinfo=timezone.utc)
    back = first + timedelta(days=5)
    case = _case()
    apply_review_sla(case, now=first)
    case.status = CaseLifecycleStatus.REVISION_REQUESTED
    answer_review(case)
    assert case.review_due_at is None
    case.status = CaseLifecycleStatus.AWAITING_REVIEW
    apply_review_sla(case, now=back)
    assert case.awaiting_review_since == back and case.review_due_at == back + timedelta(hours=48)
    # Only the return starts a clock: the next sweep leaves it alone.
    assert apply_review_sla(case, now=back + timedelta(hours=1)) is False


def test_analysing_again_without_an_answer_does_not_win_time():
    first = datetime(2026, 10, 20, 12, 0, tzinfo=timezone.utc)
    case = _case()
    apply_review_sla(case, now=first)
    case.status = CaseLifecycleStatus.ANALYZING
    apply_review_sla(case, now=first + timedelta(hours=40))  # a sweep while the analysis runs
    case.status = CaseLifecycleStatus.AWAITING_REVIEW
    apply_review_sla(case, now=first + timedelta(hours=41))
    assert case.review_due_at == first + timedelta(hours=48)


def test_a_revision_before_the_first_approval_keeps_the_report_time():
    from app.services.clinic_insights import _report_hours

    first = datetime(2026, 10, 20, 12, 0, tzinfo=timezone.utc)
    case = _case()
    apply_review_sla(case, now=first)
    assert later_wait_key(case) == ""
    answer_review(case)
    apply_review_sla(case, now=first + timedelta(days=4))
    assert case.review_due_at == first + timedelta(days=4, hours=48)
    assert later_wait_key(case) != ""
    case.report_available_at = first + timedelta(days=5)
    assert _report_hours(case) == 120


def test_a_new_wait_keeps_the_report_time_of_the_first_approval():
    from app.services.clinic_insights import _report_hours

    first = datetime(2026, 10, 20, 12, 0, tzinfo=timezone.utc)
    case = _case()
    apply_review_sla(case, now=first)
    case.report_available_at = first + timedelta(hours=6)
    answer_review(case)
    apply_review_sla(case, now=first + timedelta(days=9))
    assert _report_hours(case) == 6
    row = {k: v for k, v in summary_projection(case).items() if not k.startswith("_")}
    assert _report_hours(CaseSummary.model_validate(row)) == 6
