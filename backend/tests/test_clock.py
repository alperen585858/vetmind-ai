"""Timestamps from app.clock are strictly increasing, even when the wall clock repeats."""

from datetime import datetime, timezone

import app.clock as clock
from tests.test_patients import _case, _patient

FROZEN = datetime(2026, 12, 16, 7, 44, 50, 336451, tzinfo=timezone.utc)


class _FrozenWallClock(datetime):
    """The wall clock returning one value, as a coarse Windows tick does for back-to-back calls."""

    @classmethod
    def now(cls, tz=None):  # type: ignore[override]
        return FROZEN


def test_utcnow_never_repeats_when_the_wall_clock_does(monkeypatch) -> None:
    monkeypatch.setattr(clock, "datetime", _FrozenWallClock)
    a, b, c = clock.utcnow(), clock.utcnow(), clock.utcnow()
    assert FROZEN <= a < b < c


def test_case_created_in_the_same_clock_tick_is_still_a_prior_study(client, monkeypatch) -> None:
    """#358: two cases stamped with one wall-clock value hid the first from the second's priors."""
    monkeypatch.setattr(clock, "datetime", _FrozenWallClock)
    pat = _patient(client)
    first = _case(client, patient_id=pat["patient_id"], patient_name="Pamuk", species="feline")
    second = _case(client, patient_id=pat["patient_id"], patient_name="Pamuk", species="feline")
    later = client.get(f"/api/v1/cases/{second['case_id']}/prior-studies").json()["studies"]
    assert [s["case_id"] for s in later] == [first["case_id"]]
