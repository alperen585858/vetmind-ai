"""Expert response SLA: 24h urgent/STAT, 48h otherwise."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from app.review_sla import (
    WARN_WITHIN_HOURS,
    apply_review_sla,
    clear_review_sla,
    remaining_seconds,
    sla_hours_for,
)
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, Modality, Species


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
