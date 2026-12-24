"""English finding sentences built from parts with known answers (see the Turkish twin,
tests/test_reading_rules_combinations.py). Every combination of two or three parts is read; a
reading that contradicts the parts' answers fails, a missed one does not. Synthetic text only."""

from __future__ import annotations

import random

import pytest

from app.models.reading_consistency import ASPECTS, finding_reading, wider_side
from app.schemas.enums import FindingStatus
from app.schemas.findings import EvidenceReference, Finding

N, A, Q = "normal", "abnormal", "?"
# part: (symmetry, size, midline, wider side); None = says nothing about it; Q = open
F = {
    "the lateral ventricles are symmetric": (N, None, None, None),
    "the lateral ventricles are asymmetric": (A, None, None, Q),
    "the right lateral ventricle is wider": (A, Q, None, "sağ"),
    "the left lateral ventricle is larger than the right": (A, Q, None, "sol"),
    "the left lateral ventricle is dilated": (Q, A, None, Q),
    "the ventricular system is dilated": (None, A, None, None),
    "ventricular size is normal": (None, N, None, None),
    "the midline is straight": (None, None, N, None),
    "the midline is shifted to the right": (None, None, A, None),
    "no midline shift is seen": (None, None, N, None),
    "no mass effect": (None, None, None, None),
    "mass effect is not seen": (None, None, None, None),
    "no asymmetry is seen": (N, None, None, None),
    "symmetry is preserved": (N, None, None, None),
    "there is no hydrocephalus": (None, N, None, None),
    "the left side is narrower": (A, None, None, "sağ"),
    "the right side is wide": (Q, Q, None, Q),
    "there is no significant dilatation": (None, N, None, None),
    "no lesion is seen": (None, None, None, None),
    "the right is not wider": (Q, Q, None, None),
    "the width is increased": (None, A, None, None),
    "the left lateral ventricle is compressed": (A, None, None, "sağ"),
    "follow-up is recommended": (None, None, None, None),
    "it should be followed up": (None, None, None, None),
    "clinical correlation is recommended": (None, None, None, None),
    "ventricular size is above normal limits": (None, A, None, None),
    "ventricular width is normal": (None, N, None, None),
    "there is a shift to the left": (None, None, A, None),
    "the lateral ventricles are wider on the right": (Q, Q, None, Q),
    "the lateral ventricles are not symmetric, the right is wider": (A, Q, None, "sağ"),
    "the right lateral ventricle is not wider than the left": (Q, Q, None, None),
    "the left lateral ventricle is enlarged": (Q, A, None, "sol"),
    "the midline has not shifted": (None, None, N, None),
    "normal in width": (None, N, None, None),
    "the midline is shifted to the left": (None, None, A, None),
    "the lateral ventricles are enlarged": (None, A, None, None),
    "the midline is not in place and is shifted to the right": (None, None, A, None),
    "the lateral ventricles are mildly above normal size": (None, A, None, None),
    "the right lateral ventricle is not seen to be wider than the left": (Q, Q, None, None),
    "the lateral ventricles are asymmetric, no mass effect is seen": (A, None, None, Q),
    "the lateral ventricles are enlarged and there is no midline shift": (None, A, N, None),
    "the lateral ventricles are asymmetric, the left is larger": (A, None, None, "sol"),
    "the lateral ventricles are dilated, more on the left": (Q, A, None, Q),
    "the midline is shifted to the left, follow-up is recommended": (None, None, A, None),
    "follow-up is recommended for midline shift": (None, None, Q, None),
    "the midline is shifted to the left and follow-up is recommended": (None, None, A, None),
    "the lateral ventricles are asymmetric and follow-up is recommended": (A, None, None, Q),
    "the lateral ventricles are dilated, mucosal thickening in the right maxillary sinus": (None, A, None, Q),
    "the lateral ventricles are dilated, less on the left": (Q, A, None, Q),
    "the lateral ventricles are dilated, 12 mm on the left and 15 mm on the right": (Q, A, None, Q),
    "the lateral ventricles are dilated, right frontal mass": (None, A, None, Q),
    "the lateral ventricles are not dilated": (None, N, None, None),
    "the lateral ventricles are at the upper limit of normal": (None, N, None, None),
    "the right lateral ventricle is as wide as the left": (N, None, None, None),
    "the midline is preserved without shift": (None, None, N, None),
    "the midline is not displaced": (None, None, N, None),
    "hydrocephalus cannot be excluded": (None, Q, None, None),
    "midline shift cannot be ruled out": (None, None, Q, None),
    "the lateral ventricles cannot be assessed": (Q, Q, None, Q),
    "the fourth ventricle is dilated": (None, None, None, None),
    "the right kidney is enlarged": (None, None, None, None),
    "the left frontal lobe is larger": (None, None, None, None),
    "L7-S1 listhesis": (None, None, Q, None),
    "possible mild asymmetry": (A, None, None, Q),
    "the lateral ventricles are dilated, R > L": (A, A, None, "sağ"),
    "the lateral ventricles are symmetric and normal in size": (N, N, None, None),
    "no dilatation or asymmetry of the lateral ventricles": (N, N, None, None),
    "the lateral ventricles do not appear enlarged": (None, N, None, None),
    "the midline structures do not deviate": (None, None, N, None),
    # audit round 1: other ways of denying, being unsure, or speaking of a previous study
    "negative for midline shift": (None, None, N, None),
    "absence of lateral ventricular asymmetry": (N, None, None, None),
    "midline shift is ruled out": (None, None, N, None),
    "midline shift is unlikely": (None, None, N, None),
    "midline shift and herniation are absent": (None, None, N, None),
    "midline shift is no longer seen": (None, None, N, None),
    "midline shift: negative": (None, None, N, None),
    "cannot rule out midline shift": (None, None, Q, None),
    "unable to assess the midline": (None, None, Q, None),
    "it is unclear whether the lateral ventricles are dilated": (Q, Q, Q, Q),
    "midline shift has resolved": (None, None, Q, None),
    "midline shift is suspected but not confirmed": (None, None, Q, None),
    "the left lateral ventricle is not larger than the right": (Q, None, None, None),
    "the left lateral ventricle is not compressed": (Q, None, None, None),
    "the lateral ventricles are not symmetrically dilated": (A, A, None, Q),
    # audit round 2: denials and doubts the rules do not know give nothing, never a shift
    "midline shift is not found": (None, None, N, None),
    "midline shift is lacking": (None, None, N, None),
    "nothing to suggest midline shift": (None, None, N, None),
    "midline shift is not a concern": (None, None, Q, None),
    "midline shift is not ruled out": (None, None, Q, None),
    "midline shift can not be confirmed": (None, None, Q, None),
    "midline shift is not certain": (None, None, Q, None),
    "midline shift is indeterminate": (None, None, Q, None),
    "midline shift is nonexistent": (None, None, Q, None),
    "the right lateral ventricle is twice as wide as the left": (A, None, None, "sağ"),
    "the lateral ventricles are not clearly dilated": (Q, Q, None, Q),
    "the midline is shifted due to a stable mass": (None, None, A, None),
}
SEPARATORS = (", ", " and ", "; ", " but ", ". ", " while ")


def _finding(text: str) -> Finding:
    return Finding(
        finding_id="x",
        finding_code="VENTRICLE",
        description=text,
        anatomical_location="Brain",
        finding_status=FindingStatus.UNCERTAIN,
        source_model="vlm-vision-v1",
        evidence_references=[EvidenceReference(evidence_id="e-x", description="slice", series_instance_uid="s-x")],
    )


def _answer(values: list[str | None]) -> str | None:
    if Q in values:
        return Q
    given = {v for v in values if v is not None}
    return given.pop() if len(given) == 1 else (Q if given else None)


def _sentences(count: int, seed: int):
    rng = random.Random(seed)
    for _ in range(count):
        keys = rng.sample(list(F), rng.choice([2, 3]))
        text = keys[0][0].upper() + keys[0][1:]
        for key in keys[1:]:
            text += rng.choice(SEPARATORS) + key
        yield text + ".", keys


@pytest.mark.parametrize("seed", [5, 11])
def test_no_combination_of_known_english_parts_is_read_the_wrong_way(seed: int, monkeypatch: pytest.MonkeyPatch) -> None:
    import app.models.reading_consistency as rc

    monkeypatch.setattr(rc, "ENGLISH_READINGS", True)  # switched off in the product; the rules are tested on
    wrong: list[tuple[str, str, str | None, str]] = []
    for text, keys in _sentences(4000, seed=seed):
        finding = _finding(text)
        for i, aspect in enumerate(ASPECTS):
            answer = _answer([F[k][i] for k in keys])
            got = finding_reading(finding, aspect)
            if answer != Q and got is not None and got != answer:
                wrong.append((aspect.key, str(answer), got, text))
        sides = [F[k][3] for k in keys]
        if Q not in sides:
            named = {s for s in sides if s}
            answer = named.pop() if len(named) == 1 else ("none" if not named else None)
            got = wider_side(finding)
            if answer is not None and got is not None and got != answer:
                wrong.append(("wider_side", answer, got, text))
    assert wrong[:10] == []
