"""A capital "İ" in a location text does not hide a left/right conflict between models."""

from __future__ import annotations

from app.llm.consistency import place_without_sides
from app.models.normalizer import detect_potential_conflicts, location_key
from tests.test_conflict_ontology import _f


def test_dotted_capital_i_is_a_plain_i() -> None:
    assert location_key("C5-C6 İntervertebral disk") == location_key("C5-C6 intervertebral disk")
    assert place_without_sides("Sol İntervertebral foramen") == place_without_sides("sağ intervertebral foramen")


def test_left_and_right_under_a_dotted_capital_are_a_conflict() -> None:
    a = _f("a", "IVDD", model="m1", location="C5-C6 İntervertebral disk", laterality="LEFT")
    b = _f("b", "IVDD", model="m2", location="C5-C6 intervertebral disk", laterality="RIGHT")
    assert detect_potential_conflicts([a, b])
