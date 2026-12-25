"""Ventricle and midline readings the vision model answers as fields (synthetic data only)."""

from __future__ import annotations

import pytest

from app.models.structured_readings import field_reading, field_side, normalize_field, reading_fields
from app.models.vlm_vision import OpenAiCompatibleVlmVisionModel, _dedupe_findings
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, FindingStatus, Modality, Species
from app.schemas.findings import Finding
from app.storage.quarantine import QuarantineStore


@pytest.mark.parametrize(
    "field,raw,expected",
    [
        ("ventricle_symmetry", "ASYMMETRIC", "ASYMMETRIC"),
        ("ventricle_symmetry", "symmetrical", "SYMMETRIC"),
        ("ventricle_symmetry", "Asimetrik", "ASYMMETRIC"),
        ("ventricle_size", "dilated", "ENLARGED"),
        ("ventricle_size", "GENİŞLEMİŞ", "ENLARGED"),
        ("ventricle_size", " normal ", "NORMAL"),
        ("wider_ventricle", "Sağ", "RIGHT"),
        ("wider_ventricle", "left", "LEFT"),
        ("wider_ventricle", "none", "NONE"),
        ("midline_shift", "none", "ABSENT"),
        ("midline_shift", "present", "PRESENT"),
        ("midline_shift", "not-assessable", "UNCLEAR"),
        ("midline_shift", "BELİRSİZ", "UNCLEAR"),
    ],
)
def test_a_models_answer_becomes_the_fields_own_word(field: str, raw: str, expected: str) -> None:
    assert normalize_field(field, raw) == expected


@pytest.mark.parametrize(
    "field,raw",
    [
        ("ventricle_symmetry", "mildly asymmetric"),
        ("ventricle_size", "PRESENT"),  # another field's word
        ("wider_ventricle", "both"),
        ("midline_shift", True),
        ("midline_shift", ""),
        ("ventricle_size", None),
        ("ventricle_symmetry", 1),
    ],
)
def test_an_answer_outside_the_list_counts_as_not_given(field: str, raw: object) -> None:
    assert normalize_field(field, raw) is None


def test_a_finding_without_the_keys_gets_no_fields() -> None:
    assert set(reading_fields({"description": "x"}).values()) == {None}


def _finding(fid: str = "f1", desc: str = "Sentetik bulgu", **fields: str) -> Finding:
    return Finding(
        finding_id=fid,
        finding_code="VENTRICLE_ASYMMETRY",
        description=desc,
        anatomical_location="lateral ventrikül",
        finding_status=FindingStatus.SUSPECTED,
        source_model="vlm",
        **fields,
    )


def test_field_readings_use_the_checks_words() -> None:
    f = _finding(ventricle_symmetry="ASYMMETRIC", ventricle_size="NORMAL", wider_ventricle="LEFT", midline_shift="ABSENT")
    assert field_reading(f, "lateral_ventricle_symmetry") == "abnormal"
    assert field_reading(f, "lateral_ventricle_size") == "normal"
    assert field_reading(f, "midline_shift") == "normal"
    assert field_side(f) == "sol"


def test_unclear_or_none_gives_no_reading() -> None:
    f = _finding(ventricle_symmetry="UNCLEAR", wider_ventricle="UNCLEAR", midline_shift="UNCLEAR")
    assert field_reading(f, "lateral_ventricle_symmetry") is None
    assert field_reading(f, "midline_shift") is None
    assert field_reading(f, "lateral_ventricle_size") is None
    assert field_side(f) is None
    assert field_side(_finding(wider_ventricle="NONE")) is None


def test_unclear_symmetry_does_not_hide_what_the_wider_side_says() -> None:
    assert field_reading(_finding(ventricle_symmetry="UNCLEAR", wider_ventricle="NONE"), "lateral_ventricle_symmetry") == "normal"
    assert field_reading(_finding(ventricle_symmetry="UNCLEAR", wider_ventricle="RIGHT"), "lateral_ventricle_symmetry") == "abnormal"


def test_symmetric_with_a_wider_side_gives_neither() -> None:
    f = _finding(ventricle_symmetry="SYMMETRIC", wider_ventricle="RIGHT")
    assert field_reading(f, "lateral_ventricle_symmetry") is None
    assert field_side(f) is None


def _adapter(tmp_path) -> OpenAiCompatibleVlmVisionModel:
    return OpenAiCompatibleVlmVisionModel(
        model_id="vlm-vision-v1",
        chat_model_id="vlm-test",
        base_url="https://example.test/v1",
        api_key="test-key",
        quarantine=QuarantineStore(tmp_path / "q"),
        timeout_s=5.0,
    )


def _case() -> CaseRecord:
    return CaseRecord(
        case_id="synthetic-readings",
        patient_name="Synthetic",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
    )


def test_the_mapper_keeps_checked_fields_and_drops_the_rest(tmp_path) -> None:
    parsed = {
        "execution_status": "success",
        "findings": [
            {
                "finding_code": "VENTRICLE_ASYMMETRY",
                "description": "Sol lateral ventrikül sağdan geniş.",
                "anatomical_location": "lateral ventrikül",
                "ventricle_symmetry": "asymmetric",
                "ventricle_size": "huge",
                "wider_ventricle": "LEFT",
                "midline_shift": "UNCLEAR",
            },
            {"finding_code": "MASS", "description": "Sentetik kitle.", "anatomical_location": "beyin"},
        ],
    }
    out = _adapter(tmp_path)._map_response(_case(), parsed, sent=[])
    first, second = out.findings
    assert (first.ventricle_symmetry, first.ventricle_size, first.wider_ventricle, first.midline_shift) == (
        "ASYMMETRIC",
        None,
        "LEFT",
        "UNCLEAR",
    )
    assert (second.ventricle_symmetry, second.ventricle_size, second.wider_ventricle, second.midline_shift) == (
        None,
        None,
        None,
        None,
    )


def test_duplicates_merge_only_with_the_same_fields() -> None:
    a = _finding("a", ventricle_symmetry="ASYMMETRIC", wider_ventricle="LEFT")
    b = _finding("b", "Daha uzun sentetik açıklama", ventricle_symmetry="ASYMMETRIC", wider_ventricle="LEFT")
    (merged,) = _dedupe_findings([a, b])
    assert (merged.description, merged.ventricle_symmetry, merged.wider_ventricle) == ("Daha uzun sentetik açıklama", "ASYMMETRIC", "LEFT")
    c = _finding("c", ventricle_symmetry="ASYMMETRIC", wider_ventricle="LEFT", ventricle_size="ENLARGED")
    assert [f.finding_id for f in _dedupe_findings([a, c])] == ["a", "c"]


def test_duplicates_with_opposite_fields_stay_apart() -> None:
    a = _finding("a", wider_ventricle="LEFT")
    b = _finding("b", wider_ventricle="RIGHT")
    c = _finding("c", wider_ventricle="UNCLEAR")
    out = _dedupe_findings([a, b, c])
    assert [f.wider_ventricle for f in out] == ["LEFT", "RIGHT", "UNCLEAR"]


def test_the_prompt_asks_for_the_fields_and_names_its_new_version() -> None:
    from app.models.vlm_prompt import _SYSTEM_PROMPT, VLM_PROMPT_VERSION

    for key in ("ventricle_symmetry", "ventricle_size", "wider_ventricle", "midline_shift"):
        assert f'"{key}"' in _SYSTEM_PROMPT
    assert VLM_PROMPT_VERSION != "vlm-v5-spine-detail"


# --- the cross-slice check -------------------------------------------------------------------

from app.models.reading_consistency import (  # noqa: E402
    ASPECTS,
    check_readings,
    detect_reading_conflicts,
    field_check_reading,
    finding_reading,
    wider_side,
)


def _aspect(key: str):
    return next(a for a in ASPECTS if a.key == key)


def test_english_findings_with_opposite_fields_raise_a_conflict() -> None:
    # The English text rules are off (#546); the fields carry the reading in any language.
    a = _finding("a", "Mild asymmetry of the lateral ventricles, the left is wider.", ventricle_symmetry="ASYMMETRIC", wider_ventricle="LEFT")
    b = _finding("b", "The lateral ventricles look alike on this slice.", ventricle_symmetry="SYMMETRIC", wider_ventricle="NONE")
    c = _finding("c", "The right lateral ventricle appears wider.", wider_ventricle="RIGHT")
    keys = {c.group_key for c in detect_reading_conflicts([a, b, c])}
    assert keys == {"reading:lateral_ventricle_symmetry", "reading:lateral_ventricle_wider_side"}


def test_english_findings_without_fields_still_raise_nothing() -> None:
    a = _finding("a", "Marked asymmetry of the lateral ventricles.")
    b = _finding("b", "The lateral ventricles are symmetric.")
    assert detect_reading_conflicts([a, b]) == []


def test_a_field_against_its_own_text_gives_no_reading() -> None:
    f = _finding("a", "Lateral ventriküller simetrik.", ventricle_symmetry="ASYMMETRIC")
    assert finding_reading(f, _aspect("lateral_ventricle_symmetry")) is None
    g = _finding("b", "Sol lateral ventrikül daha geniş.", wider_ventricle="RIGHT")
    assert wider_side(g) is None


def test_a_field_that_agrees_with_its_text_or_stands_alone_reads() -> None:
    f = _finding("a", "Lateral ventriküller asimetrik.", ventricle_symmetry="ASYMMETRIC")
    assert finding_reading(f, _aspect("lateral_ventricle_symmetry")) == "abnormal"
    g = _finding("b", "Orta hat sentetik kesitte izlendi.", midline_shift="ABSENT")
    assert finding_reading(g, _aspect("midline_shift")) == "normal"


def test_an_unclear_field_leaves_the_text_reading() -> None:
    f = _finding("a", "Lateral ventriküller asimetrik.", ventricle_symmetry="UNCLEAR")
    assert finding_reading(f, _aspect("lateral_ventricle_symmetry")) == "abnormal"


def test_a_ventricle_field_on_a_fourth_ventricle_finding_is_not_about_the_lateral_ones() -> None:
    fourth = _finding("a", "4. ventrikül genişlemiş.", ventricle_size="ENLARGED")
    fourth = fourth.model_copy(update={"anatomical_location": "dördüncü ventrikül"})
    lateral = _finding("b", "Lateral ventriküller normal boyutta.", ventricle_size="NORMAL")
    assert finding_reading(fourth, _aspect("lateral_ventricle_size")) is None
    assert detect_reading_conflicts([fourth, lateral]) == []


def test_the_slice_trace_points_each_batch_at_its_own_finding_when_opposite_fields_stay_apart() -> None:
    from app.models.reading_trace import ReadingTraceBuilder, SliceLink

    a = _finding("a", "Lateral ventriküller simetrik.", ventricle_symmetry="SYMMETRIC")
    b = _finding("b", "Lateral ventriküller asimetrik.", ventricle_symmetry="ASYMMETRIC")
    kept = _dedupe_findings([a, b])
    assert [f.finding_id for f in kept] == ["a", "b"]
    builder = ReadingTraceBuilder([[], []])
    builder.read(0, "vlm-test", [(a, SliceLink(image=None, named=False), False)])
    builder.read(1, "vlm-test", [(b, SliceLink(image=None, named=False), False)])
    builder.merged(kept)
    first, second = (batch.findings[0] for batch in builder.build().batches)
    assert (first.output_index, first.description) == (0, None)
    assert (second.output_index, second.description) == (1, None)


def test_a_later_answer_merges_into_the_kept_finding_it_agrees_with() -> None:
    a = _finding("a", wider_ventricle="LEFT")
    b = _finding("b", wider_ventricle="RIGHT")
    c = _finding("c", "Daha uzun sentetik açıklama", wider_ventricle="RIGHT")
    out = _dedupe_findings([a, b, c])
    assert [(f.finding_id, f.wider_ventricle) for f in out] == [("a", "LEFT"), ("b", "RIGHT")]
    assert out[1].description == "Daha uzun sentetik açıklama"


def test_asymmetric_with_neither_side_wider_gives_neither() -> None:
    f = _finding(ventricle_symmetry="ASYMMETRIC", wider_ventricle="NONE")
    assert field_reading(f, "lateral_ventricle_symmetry") is None
    assert field_side(f) is None


def _other(fid: str, code: str, location: str, desc: str, **fields: str) -> Finding:
    return _finding(fid, desc, **fields).model_copy(update={"finding_code": code, "anatomical_location": location})


def test_fields_on_a_finding_about_something_else_give_no_reading() -> None:
    mass = _other("m", "MASS", "frontal lob", "Frontal lobda kitle lezyonu.", ventricle_size="NORMAL", midline_shift="ABSENT")
    for key in ("lateral_ventricle_symmetry", "lateral_ventricle_size", "midline_shift"):
        assert finding_reading(mass, _aspect(key)) is None
    enlarged = _finding("v", "Lateral ventriküller genişlemiş.", ventricle_size="ENLARGED")
    shift = _other("s", "MIDLINE_SHIFT", "orta hat", "Orta hat sağa kaymış.", midline_shift="PRESENT", ventricle_size="NORMAL")
    assert finding_reading(shift, _aspect("lateral_ventricle_size")) is None
    assert detect_reading_conflicts([mass, enlarged, shift]) == []


def test_fields_read_on_a_finding_about_the_structure_in_either_language() -> None:
    en = _other("e", "MASS", "left frontal lobe", "Left frontal mass with midline shift to the right.", midline_shift="PRESENT")
    tr = _other("t", "MASS", "sol frontal lob", "Sol frontal kitle, orta hat sağa kaymış.", midline_shift="PRESENT")
    assert finding_reading(en, _aspect("midline_shift")) == "abnormal"
    assert finding_reading(tr, _aspect("midline_shift")) == "abnormal"
    lat = _other("l", "VENTRICLE_ENLARGEMENT", "lateral ventricles", "Both lateral ventricles look large.", ventricle_size="ENLARGED")
    assert finding_reading(lat, _aspect("lateral_ventricle_size")) == "abnormal"


def test_a_wider_side_field_against_a_symmetric_text_gives_no_side_and_the_reverse() -> None:
    f = _finding("a", "Lateral ventriküller simetrik.", wider_ventricle="RIGHT")
    assert wider_side(f) is None
    g = _finding("b", "Sol lateral ventrikül daha geniş.", ventricle_symmetry="SYMMETRIC")
    assert finding_reading(g, _aspect("lateral_ventricle_symmetry")) is None


def test_a_midline_field_on_a_spine_finding_gives_no_reading() -> None:
    disc = _other("d", "DISC_PROTRUSION", "lomber omurga", "L4-L5 orta hat disk protrüzyonu.", midline_shift="PRESENT")
    brain = _other("b", "MIDLINE", "beyin", "Orta hat korunmuş.")
    assert finding_reading(disc, _aspect("midline_shift")) is None
    assert detect_reading_conflicts([disc, brain]) == []


def test_the_same_stray_fields_on_a_finding_about_something_else_merge() -> None:
    a = _other("a", "MASS", "frontal lob", "Frontal lobda kitle.", midline_shift="PRESENT")
    b = _other("b", "MASS", "frontal lob", "Frontal lobda kitle lezyonu.", midline_shift="PRESENT")
    assert [f.finding_id for f in _dedupe_findings([a, b])] == ["a"]


def test_symmetric_in_one_answer_and_a_wider_side_in_another_stay_apart_and_conflict() -> None:
    a = _finding("a", "Lateral ventriküller.", ventricle_symmetry="SYMMETRIC")
    b = _finding("b", "Lateral ventriküller.", wider_ventricle="LEFT")
    out = _dedupe_findings([a, b])
    assert [f.finding_id for f in out] == ["a", "b"]
    assert {c.group_key for c in detect_reading_conflicts(out)} == {"reading:lateral_ventricle_symmetry"}
    c = _finding("c", "Lateral ventriküller.", ventricle_symmetry="ASYMMETRIC")
    d = _finding("d", "Lateral ventriküller.", wider_ventricle="NONE")
    assert [f.finding_id for f in _dedupe_findings([c, d])] == ["c", "d"]


def test_a_neither_side_field_against_a_text_naming_a_wider_side_gives_no_side() -> None:
    f = _finding("a", "Sağ lateral ventrikül daha geniş.", wider_ventricle="NONE")
    assert wider_side(f) is None


def test_a_wider_side_field_alone_reads_as_asymmetric_and_neither_as_symmetric() -> None:
    assert field_reading(_finding(wider_ventricle="RIGHT"), "lateral_ventricle_symmetry") == "abnormal"
    assert field_reading(_finding(wider_ventricle="NONE"), "lateral_ventricle_symmetry") == "normal"
    assert field_reading(_finding(wider_ventricle="UNCLEAR"), "lateral_ventricle_symmetry") is None


@pytest.mark.parametrize(
    "fields,description",
    [
        ({"ventricle_symmetry": "SYMMETRIC", "wider_ventricle": "RIGHT"}, "Sağ lateral ventrikül sola göre daha geniş."),
        ({"ventricle_symmetry": "ASYMMETRIC", "wider_ventricle": "NONE"}, "Lateral ventriküller asimetrik."),
    ],
)
def test_fields_that_contradict_each_other_give_no_reading_and_the_text_is_not_read(fields, description) -> None:
    f = _finding("a", description, **fields)
    assert finding_reading(f, _aspect("lateral_ventricle_symmetry")) is None
    assert wider_side(f) is None


@pytest.mark.parametrize(
    "code,location,description",
    [
        ("DISC", "Spine", "Midline disc extrusion at the lumbar spine"),
        ("DISC", "Lumbar spine", "Midline disc bulge"),
        ("HERNIATION", "Spinal cord", "Midline herniation of the nucleus pulposus"),
        ("DISC", "Spine", "Midline protrusion at T13-L1"),
        ("MASS", "Abdomen", "Midline abdominal mass"),
    ],
)
def test_a_midline_field_on_an_english_spine_or_body_finding_gives_no_reading(code, location, description) -> None:
    f = _other("s", code, location, description, midline_shift="PRESENT")
    assert finding_reading(f, _aspect("midline_shift")) is None


def test_a_ventricle_field_on_a_heart_finding_is_not_about_the_brain() -> None:
    heart = _other("h", "VENTRICLE-X", "kalp", "Sol ventrikül hipertrofisi.", ventricle_size="ENLARGED")
    assert finding_reading(heart, _aspect("lateral_ventricle_size")) is None


def test_no_merge_loses_a_reading_any_answer_gave() -> None:
    import itertools
    import random

    values = {
        "ventricle_symmetry": [None, "UNCLEAR", "SYMMETRIC", "ASYMMETRIC"],
        "ventricle_size": [None, "UNCLEAR", "NORMAL", "ENLARGED"],
        "wider_ventricle": [None, "UNCLEAR", "LEFT", "RIGHT", "NONE"],
        "midline_shift": [None, "UNCLEAR", "ABSENT", "PRESENT"],
    }
    combos = [dict(zip(values, c)) for c in itertools.product(*values.values())]
    rng = random.Random(0)
    keys = ("lateral_ventricle_symmetry", "lateral_ventricle_size", "midline_shift")

    def readings(findings):
        out = {k: {finding_reading(f, _aspect(k)) for f in findings} - {None} for k in keys}
        out["side"] = {wider_side(f) for f in findings} - {None}
        return out

    for _ in range(3000):
        answers = [
            _finding(f"x{i}", rng.choice(_TEXTS), **{k: v for k, v in rng.choice(combos).items() if v})
            for i in range(rng.randint(2, 4))
        ]
        into: dict[str, str] = {}
        out = _dedupe_findings(answers, into)
        by_id = {f.finding_id: f for f in out}
        for answer in answers:
            # every answer with fields reads exactly as the finding it went to (answers without
            # fields merge as on main: test_answers_without_fields_merge_as_before...)
            if any(getattr(answer, k) not in (None, "UNCLEAR") for k in values):  # UNCLEAR reads as empty
                assert check_readings(by_id[into[answer.finding_id]]) == check_readings(answer)


_TEXTS = [
    "Lateral ventriküller ve orta hat.",
    "Orta hat yerinde, kayma izlenmedi.",
    "Lateral ventriküller simetrik, normal boyutta.",
    "Sağ lateral ventrikül daha geniş, ventriküller genişlemiş.",
    "Sol lateral ventrikül sağdan geniş; orta hat sağa kaymış.",
    "The lateral ventricles and the midline were assessed on this slice.",
    "Sentetik değerlendirme.",
]


def test_answers_without_fields_merge_as_before_even_when_the_text_would_read_differently() -> None:
    a = _finding("a", "Orta hat yerinde, kayma izlenmedi.")
    b = _finding("b", "Lateral ventriküller simetrik, normal boyutta.")
    assert [f.finding_id for f in _dedupe_findings([a, b])] == ["a"]


def test_answers_with_the_same_fields_stay_apart_when_the_kept_text_would_change_a_reading() -> None:
    fields = {"ventricle_symmetry": "SYMMETRIC", "ventricle_size": "NORMAL", "wider_ventricle": "NONE", "midline_shift": "ABSENT"}
    a = _finding("a", "Orta hat yerinde, kayma izlenmedi.", **fields)
    b = _finding("b", "Lateral ventriküller simetrik, normal boyutta.", **fields)
    assert finding_reading(a, _aspect("midline_shift")) == "normal"
    out = _dedupe_findings([a, b])
    assert [f.finding_id for f in out] == ["a", "b"]


@pytest.mark.parametrize(
    "location,description",
    [("Karın", "Orta hat kitle"), ("Karın boşluğu", "Orta hatta kitle"), ("Batın", "Orta hat lezyonu"),
     ("Pelvis", "Orta hat kitle"), ("Mesane", "Orta hat duvar kalınlaşması"), ("Mediasten", "Orta hat kitle"),
     ("Boyun", "Orta hat şişlik")],
)
def test_a_midline_field_on_a_turkish_body_finding_gives_no_reading(location: str, description: str) -> None:
    f = _other("k", "MASS", location, description, midline_shift="PRESENT")
    assert finding_reading(f, _aspect("midline_shift")) is None


@pytest.mark.parametrize(
    "location,description",
    [("Thorax", "Ventricular septal defect"), ("Toraks", "Ventriküler septal defekt")],
)
def test_a_ventricle_field_on_a_septal_defect_is_not_about_the_brain(location: str, description: str) -> None:
    f = _other("v", "VENTRICLE-ENLARGEMENT", location, description, ventricle_size="ENLARGED")
    assert finding_reading(f, _aspect("lateral_ventricle_size")) is None


@pytest.mark.parametrize("text", ["Mid-line shift to the right.", "Mid line shift to the right."])
def test_a_midline_field_counts_on_mid_line_spellings(text: str) -> None:
    f = _other("m", "MASS", "brain", text, midline_shift="PRESENT")
    assert finding_reading(f, _aspect("midline_shift")) == "abnormal"



@pytest.mark.parametrize(
    "description",
    [
        "Midline shift to the left with subfalcine herniation",
        "Mass effect with midline shift and subfalcine herniation",
        "Falx bulging to the right, midline shifted",
        "Midline shift with protrusion of cerebellum",
        "Midline shift, cervical region not assessed",
    ],
)
def test_a_brain_midline_finding_naming_herniation_or_a_body_word_still_counts(description: str) -> None:
    shifted = _other("a", "MIDLINE-SHIFT", "Brain", description, midline_shift="PRESENT")
    kept = _other("b", "MIDLINE-SHIFT", "Brain", "The midline is preserved", midline_shift="ABSENT")
    assert finding_reading(shifted, _aspect("midline_shift")) == "abnormal"
    assert detect_reading_conflicts([shifted, kept]) != []


def test_a_stray_unclear_field_on_a_mass_does_not_keep_two_answers_apart() -> None:
    a = _other("a", "MASS", "frontal lob", "Frontal lobda kitle.")
    b = _other("b", "MASS", "frontal lob", "Frontal lobda kitle lezyonu.", ventricle_symmetry="UNCLEAR")
    assert [f.finding_id for f in _dedupe_findings([a, b])] == ["a"]


def test_the_trace_follows_the_merge_record_when_two_kept_findings_share_key_and_fields() -> None:
    from app.models.reading_trace import ReadingTraceBuilder, SliceLink

    fields = {"ventricle_symmetry": "SYMMETRIC", "ventricle_size": "NORMAL", "wider_ventricle": "NONE", "midline_shift": "ABSENT"}
    a = _finding("a", "Orta hat yerinde, kayma izlenmedi.", **fields)
    b = _finding("b", "Lateral ventriküller simetrik, normal boyutta.", **fields)
    c = _finding("c", "Lateral ventriküller simetrik, normal boyutta.", **fields)
    into: dict[str, str] = {}
    kept = _dedupe_findings([a, b, c], into)
    assert [f.finding_id for f in kept] == ["a", "b"] and into["c"] == "b"
    link = SliceLink(image=None, named=False)
    builder = ReadingTraceBuilder([[], []])
    builder.read(0, "vlm-test", [(a, link, False), (b, link, False)])
    builder.read(1, "vlm-test", [(c, link, False)])
    builder.merged(kept, into)
    second = builder.build().batches[1].findings[0]
    assert second.output_index == 1  # without the record it would guess the first, index 0



def test_a_stray_field_that_would_count_on_the_merged_text_keeps_the_answers_apart() -> None:
    a = _other("a", "BRAIN-MASS", "Beyin", "Frontal lobda kitle.", midline_shift="PRESENT")
    b = _other("b", "BRAIN-MASS", "Beyin", "Frontal lobda kitle; orta hat kayması izlenmiyor, ventrikül sistemi normal.")
    assert finding_reading(b, _aspect("midline_shift")) == "normal"
    into: dict[str, str] = {}
    out = _dedupe_findings([a, b], into)
    by_id = {f.finding_id: f for f in out}
    assert finding_reading(by_id[into["b"]], _aspect("midline_shift")) == "normal"


def test_stray_fields_never_add_a_reading_neither_answer_gave() -> None:
    x0 = _finding("x0", "Orta hat yerinde, kayma izlenmiyor.", ventricle_symmetry="ASYMMETRIC", ventricle_size="ENLARGED", wider_ventricle="LEFT")
    x1 = _finding("x1", "The lateral ventricles are asymmetric with the left wider.", midline_shift="ABSENT")
    into: dict[str, str] = {}
    out = _dedupe_findings([x0, x1], into)
    by_id = {f.finding_id: f for f in out}
    for answer in (x0, x1):
        assert check_readings(by_id[into[answer.finding_id]]) == check_readings(answer)


@pytest.mark.parametrize(
    "location,description",
    [
        ("Kalp", "Kalp gölgesi orta hattan sağa kaymış, sağ ventrikül belirgin."),
        ("Heart", "Cardiac silhouette shifted from the midline; right ventricle enlarged."),
        ("Heart", "Right ventricular enlargement with midline cardiac shift"),
        ("Mediastinum", "Mediastinal shift away from the midline; left ventricle small"),
        ("Karın", "Orta hatta kitle; ventriküloperitoneal şant"),
        ("Cord", "Midline cord lesion"),
        ("Neck", "Trachea deviated from midline"),
    ],
)
def test_a_midline_field_on_a_body_finding_naming_a_ventricle_adds_nothing(location: str, description: str) -> None:
    # The field does not count; whatever the Turkish text rules read stays as on main.
    f = _other("h", "MASS", location, description, midline_shift="PRESENT")
    assert field_check_reading(f, "midline_shift") is None
    plain = _other("h", "MASS", location, description)
    assert finding_reading(f, _aspect("midline_shift")) == finding_reading(plain, _aspect("midline_shift"))


def test_a_symmetric_field_against_a_text_naming_a_wider_side_gives_no_side() -> None:
    f = _finding("a", "Sağ lateral ventrikül sola göre daha geniş.", ventricle_symmetry="SYMMETRIC")
    g = _finding("b", "Sol lateral ventrikül daha geniş.")
    assert check_readings(f) == (None, None, None, None)
    assert not any("wider_side" in c.key for c in detect_reading_conflicts([f, g]))



@pytest.mark.parametrize(
    "location,description",
    [
        ("Frontal lobe", "Mass with midline shift and herniation"),
        ("Left temporal lobe", "Midline shift to the right with uncal herniation"),
        ("Posterior fossa", "Midline shift with tonsillar herniation"),
        ("Cerebellum", "Cerebellar mass with midline shift and herniation through the foramen"),
        ("Cranium", "Midline shift with bulging"),
        ("Parietal lobe", "Midline shift with extrusion of tissue"),
        ("Sol temporal lob", "Orta hat sağa kaymış, unkal herniasyon"),
    ],
)
def test_a_lobe_fossa_or_cerebellum_finding_naming_herniation_keeps_its_midline_field(location: str, description: str) -> None:
    f = _other("a", "MASS-EFFECT", location, description, midline_shift="PRESENT")
    assert field_check_reading(f, "midline_shift") == "abnormal"



def test_a_stray_field_answer_never_hands_a_reading_to_another_answer() -> None:
    a1 = _other("a1", "VLM-FINDING", "Beyin", "Ventriküller simetrik.")
    a2 = _other("a2", "VLM-FINDING", "Beyin", "Ventriküller simetrik ve normal boyutta.", ventricle_symmetry="SYMMETRIC", ventricle_size="NORMAL")
    a3 = _other("a3", "VLM-FINDING", "Beyin", "Sol lateral ventrikül sağ lateral ventriküle oranla daha geniş, lateral ventriküller asimetrik.")
    for order in ([a1, a2, a3], [a2, a1, a3], [a2, a3, a1]):
        into: dict[str, str] = {}
        by_id = {f.finding_id: f for f in _dedupe_findings(order, into)}
        assert check_readings(by_id[into["a2"]]) == check_readings(a2)


def test_no_merge_changes_any_reading_with_stray_and_counting_fields_mixed() -> None:
    import random

    rng = random.Random(1)
    values = {
        "ventricle_symmetry": [None, "UNCLEAR", "SYMMETRIC", "ASYMMETRIC"],
        "ventricle_size": [None, "NORMAL", "ENLARGED"],
        "wider_ventricle": [None, "LEFT", "RIGHT", "NONE"],
        "midline_shift": [None, "ABSENT", "PRESENT"],
    }
    codes = ["VLM-FINDING", "VENTRICLE-ASYMMETRY", "MASS"]
    for _ in range(3000):
        code = rng.choice(codes)
        answers = []
        for i in range(rng.randint(2, 4)):
            fields = {k: rng.choice(v) for k, v in values.items()} if rng.random() < 0.6 else {}
            answers.append(_other(f"x{i}", code, "Beyin", rng.choice(_TEXTS + ["Ventriküller simetrik.", "Frontal lobda kitle."]),
                                  **{k: v for k, v in fields.items() if v}))
        into: dict[str, str] = {}
        by_id = {f.finding_id: f for f in _dedupe_findings(answers, into)}
        for answer in answers:
            if any(getattr(answer, k) not in (None, "UNCLEAR") for k in values):  # UNCLEAR reads as empty
                assert check_readings(by_id[into[answer.finding_id]]) == check_readings(answer)


@pytest.mark.parametrize(
    "description",
    [
        "Beyin ve servikal omurilik değerlendirildi; orta hat sağa kaymış.",
        "Frontal lobda kitle, orta hat kayması; omur korpusları normal",
    ],
)
def test_a_finding_naming_the_spine_itself_ignores_its_midline_field_even_next_to_a_brain_word(description: str) -> None:
    # When in doubt the field is ignored and the text rules read the finding as on main: no
    # reading is ever added.
    f = _other("a", "VLM-FINDING", "BRAIN", description, midline_shift="PRESENT")
    assert field_check_reading(f, "midline_shift") is None
    plain = _other("a", "VLM-FINDING", "BRAIN", description)
    assert finding_reading(f, _aspect("midline_shift")) == finding_reading(plain, _aspect("midline_shift"))


@pytest.mark.parametrize(
    "location,description,value",
    [
        ("Lomber omurga L4-L5", "Orta hatta disk ekstrüzyonu, serebrospinal sıvı sinyali kaybı.", "PRESENT"),
        ("Lumbar spine", "Midline disc extrusion with loss of cerebrospinal fluid signal.", "ABSENT"),
        ("Omurga", "Orta hat disk, beyin omurilik sıvısı kaybı.", "PRESENT"),
        ("Cervical spine", "Midline disc extrusion; medulla oblongata compressed", "PRESENT"),
        ("Spinal cord", "Midline lesion, brain stem not involved", "PRESENT"),
    ],
)
def test_a_spine_finding_naming_csf_or_the_brainstem_takes_no_midline_field(location: str, description: str, value: str) -> None:
    f = _other("s", "IVDD", location, description, midline_shift=value)
    assert field_check_reading(f, "midline_shift") is None


@pytest.mark.parametrize(
    "location,description",
    [("", "Midline shift of the esophagus"), ("", "Tracheal midline shift"), ("Göğüs", "Orta hat kayması"),
     ("Akciğer", "Orta hat kayması"), ("", "Midline shift toward the left hemithorax"), ("Larynx", "Midline shift")],
)
def test_a_midline_field_on_a_chest_or_neck_finding_does_not_count(location: str, description: str) -> None:
    f = _other("a", "MASS", location, description, midline_shift="PRESENT")
    assert field_check_reading(f, "midline_shift") is None


def test_septum_pellucidum_does_not_make_a_ventricle_finding_a_heart_finding() -> None:
    f = _other("a", "VENTRICLE-ENLARGEMENT", "Beyin", "Ventriküller genişlemiş, septum pellucidum ince.", ventricle_size="ENLARGED")
    assert field_check_reading(f, "lateral_ventricle_size") == "abnormal"



@pytest.mark.parametrize(
    "location,description",
    [
        ("Omurga", "Kraniyal torakal orta hat disk"),
        ("Spine", "Cranial cervical midline disc herniation"),
        ("Spine", "midline disc extrusion cranial to T13"),
        ("Cranial abdomen", "midline mass effect, midline shift of stomach"),
        ("Cranial thorax", "midline shift"),
        ("Cranial mediastinum", "midline shift to the right"),
        ("Thorax", "Right middle lung lobe consolidation with midline shift of the mediastinum"),
        ("Akciğer", "sağ orta lob konsolidasyonu, orta hat kayması"),
        ("Abdomen", "liver lobe, midline shift"),
        ("Boyun", "tonsil, orta hat şişlik"),
        ("Chest", "midline shift"),
        ("Chest wall", "midline mass"),
        ("Diaphragm", "midline shift"),
        ("Rib cage", "midline"),
    ],
)
def test_body_words_that_also_name_a_brain_part_elsewhere_do_not_make_a_brain_finding(location: str, description: str) -> None:
    f = _other("a", "MASS", location, description, midline_shift="PRESENT")
    assert field_check_reading(f, "midline_shift") is None


def test_a_spine_finding_with_a_midline_field_raises_no_conflict_with_a_brain_finding() -> None:
    spine = _other("s", "DISC-EXTRUSION", "Omurga", "Kraniyal torakal omurgada orta hat disk ekstrüzyonu", midline_shift="PRESENT")
    brain = _other("b", "MIDLINE", "Beyin", "Orta hat yerinde", midline_shift="ABSENT")
    assert detect_reading_conflicts([spine, brain]) == []
