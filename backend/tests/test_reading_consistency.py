"""Opposite readings of one structure across the study's slice batches (#183).

Descriptions follow the wording local VLMs wrote on real brain MR studies.
"""

from __future__ import annotations

from app.llm.gateway import build_generation_input, conflict_notes
from app.llm.prompts import _conflicts_block
from app.models.mock_vision import MockBrainMriModel
from app.models.normalizer import normalize_outputs
from app.models.reading_consistency import (
    ASPECTS,
    certain_reading,
    detect_reading_conflicts,
    finding_reading,
    wider_side,
)
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, FindingStatus, MockScenario, Modality, Species
from app.schemas.findings import EvidenceReference, Finding

SYMMETRY, SIZE, MIDLINE = ASPECTS


def _f(fid: str, desc: str, code: str = "VENTRICLE-SYMMETRY", location: str = "Beyin", series: str = "") -> Finding:
    return Finding(
        finding_id=fid,
        finding_code=code,
        description=desc,
        anatomical_location=location,
        finding_status=FindingStatus.UNCERTAIN,
        source_model="vlm-vision-v1",
        evidence_references=[
            EvidenceReference(evidence_id=f"e-{fid}", description="kesit", series_instance_uid=series or f"s-{fid}")
        ],
    )


def test_symmetry_readings() -> None:
    cases = {
        "Lateral ventriküller simetrik ve normal boyutta görünür; orta hat kayması yok.": "normal",
        "Lateral ventriküllerde simetri korunmuş.": "normal",
        "Lateral ventriküller simetrik ve normal boyuttadır; genişleme veya asimetri yok.": "normal",
        "Lateral ventriküllerde hafif asimetri izleniyor; sağ taraf daha geniş görünüyor.": "abnormal",
        "Lateral ventriküller simetrik değil; sağ lateral ventrikül genişlemiş.": "abnormal",
        "Sağ lateral ventrikülde simetri bozukluğu var.": "abnormal",
        # Unreadable clause says nothing; the next clause decides.
        "Lateral ventriküllerin simetrisi bu seride net değerlendirilemiyor; hafif asimetrik görünüm mevcut.": "abnormal",
        "Lateral ventriküllerin boyutu ve simetrisi değerlendirilemiyor; görüntü kalitesi düşük.": None,
        # Says both ways itself: already hedged, not one side of a conflict.
        "Bazı kesitlerde lateral ventriküllerde asimetri var ancak diğer kesitlerde simetri korunmuştur.": None,
    }
    for desc, expected in cases.items():
        assert finding_reading(_f("x", desc), SYMMETRY) == expected, desc


def test_checklist_label_is_not_read_as_a_finding() -> None:
    f = _f(
        "x",
        "Lateral ventriküller (boyut, simetri): IMG-2'de sağ lateral ventrikül hafifçe geniş; sol taraf daha dar.",
        code="CHECKLIST-SUSPECTED",
        location="Lateral ventriküller (boyut, simetri)",
    )
    assert finding_reading(f, SYMMETRY) == "abnormal"
    assert wider_side(f) == "sağ"  # "sol taraf daha dar" points at the right one


def test_size_and_midline_readings_respect_negation() -> None:
    assert finding_reading(_f("a", "Lateral ventriküller FLAIR'de orta derecede geniş görünür."), SIZE) == "abnormal"
    assert finding_reading(_f("b", "Lateral ventriküllerin boyutları hafifçe artmış."), SIZE) == "abnormal"
    assert finding_reading(_f("c", "Lateral ventriküllerin boyutları normal sınırlar içinde."), SIZE) == "normal"
    assert finding_reading(_f("d", "Belirgin dilatasyon izlenmemektedir; lateral ventriküller."), SIZE) == "normal"
    # Relative width is symmetry, not size.
    assert finding_reading(_f("e", "Sağ lateral ventrikül daha geniş."), SIZE) is None
    assert finding_reading(_f("f", "Orta hat kayması veya sulkus silinmesi izlenmedi.", code="MIDLINE"), MIDLINE) == "normal"
    assert finding_reading(_f("g", "Orta hatta minimal kayma izlenmektedir.", code="MIDLINE"), MIDLINE) == "abnormal"


def test_a_negation_with_its_ending_is_a_negation() -> None:
    assert finding_reading(_f("a", "Lateral ventriküllerde asimetri yoktur."), SYMMETRY) == "normal"
    assert finding_reading(_f("b", "Lateral ventriküllerde genişleme yoktur."), SIZE) == "normal"
    assert finding_reading(_f("c", "Orta hat kayması yoktur.", code="MIDLINE"), MIDLINE) == "normal"


CERTAIN = [
    ("lateral_ventricle_symmetry", "asimetrik", [
        "Lateral ventriküllerde asimetri izleniyor.",
        "Lateral ventriküllerde hafif asimetri izleniyor; sağ taraf daha geniş görünüyor.",
        "Lateral ventriküllerde asimetri izleniyor, kitle etkisi yoktur.",
        "Lateral ventriküller simetrik değildir.",
        "Sağ lateral ventrikül daha geniş.",
    ]),
    ("lateral_ventricle_symmetry", "simetrik", [
        "Lateral ventriküller simetrik.",
        "Lateral ventriküller simetriktir.",
        "Lateral ventriküllerde simetri korunmuş.",
        "Lateral ventriküller simetrik ve normal boyutta görünür; orta hat kayması yok.",
        "Lateral ventriküller simetrik ve normal boyuttadır; genişleme veya asimetri yok.",
        "Lateral ventriküllerde asimetri yoktur.",
        "Lateral ventriküllerde asimetri mevcut değildir.",
        "Lateral ventriküllerde asimetri veya kitle etkisi yok.",
    ]),
    ("lateral_ventricle_size", "genişlemiş", [
        "Lateral ventriküller genişlemiş.",
        "Lateral ventriküller FLAIR'de orta derecede geniş görünür.",
        "Lateral ventriküllerin boyutları hafifçe artmış.",
        "Lateral ventriküller simetriktir. Lateral ventriküllerde hafif dilatasyon mevcuttur.",
    ]),
    ("lateral_ventricle_size", "normal boyutta", [
        "Lateral ventriküllerin boyutları normal sınırlar içinde.",
        "Lateral ventriküller simetrik; boyutları normal sınırlar içinde.",
        "Lateral ventriküllerde genişleme izlenmedi.",
    ]),
    ("midline_shift", "kayma var", ["Orta hatta minimal kayma izlenmektedir.", "Orta hat sola kaymış."]),
    ("midline_shift", "kayma yok", [
        "Orta hat kayması veya sulkus silinmesi izlenmedi.", "Orta hat kayması yoktur.", "Orta hat korunmuştur.",
        "Orta hatta kayma mevcut değildir.",
    ]),
    ("lateral_ventricle_wider_side", "sağ daha geniş", [
        "Sağ lateral ventrikül daha geniş.",
        "Sağ lateral ventrikül sol tarafa göre hafifçe daha geniş.",
        "Sağ lateral ventrikül sola göre hafif daha geniş.",
        "Lateral ventriküllerde asimetri izleniyor; sol taraf daha dar.",
        "Sağ lateral ventrikül daha geniştir, kitle etkisi yoktur.",
        "Sağ lateral ventrikül soluna göre daha geniş görünüm gösterir.",
    ]),
]


def test_plain_findings_give_a_certain_reading() -> None:
    for key, reading, texts in CERTAIN:
        for text in texts:
            assert certain_reading(_f("x", text), key) == reading, text


def test_a_doubtful_finding_gives_no_certain_reading() -> None:
    doubtful = {
        "lateral_ventricle_symmetry": [
            "Lateral ventriküller asimetrik olmakla birlikte kitle etkisi yoktur.",
            "Lateral ventriküllerde asimetri olmasına karşın kitle etkisi yok.",
            "Lateral ventriküllerde asimetri bulunurken kitle etkisi yoktur.",
            "Lateral ventriküllerde hafif asimetri, kitle etkisi yok.",
            "Lateral ventriküllerdeki asimetri dışında patoloji yok.",
            "Lateral ventriküllerdeki asimetri belirgin değil.",
            "Lateral ventriküller simetrik olmayan görünümdedir.",
            "Lateral ventriküller simetrik izlenmemektedir.",
            "Lateral ventriküllerde simetri kaybı var.",
            "Lateral ventriküllerde asimetri?",
            "Lateral ventriküllerde asimetri olabilir.",
            "Lateral ventriküllerde asimetrik görünüm yok.",
            "Her iki lateral ventrikül daha geniş görünümdedir.",
            "Lateral ventriküllerde belirgin asimetri yok.",
            "Lateral ventriküller belirgin asimetrik değildir.",
            "Lateral ventriküller daha simetrik izleniyor.",
            "Lateral ventriküllerde asimetri var. Artefakt ile uyumludur.",
            "Lateral ventriküller simetrik ancak sağ taraf hafif geniş.",
            "Lateral ventriküller simetrik. Sağ taraf hafif geniş.",
            "Lateral ventriküllerde asimetri izleniyor. Gerçek bir bulgu olmayabilir.",
            "Lateral ventriküllerde hafif asimetri izleniyor. Bu kesin değildir.",
            "Lateral ventriküllerde asimetri izleniyor ancak değerlendirme sınırlıdır.",
            "Lateral ventriküllerde asimetri izleniyor. Belirgin değil.",
            "Lateral ventriküllerin simetrisi değerlendirilemiyor; hafif asimetrik görünüm.",
            "Lateral ventriküller bazı kesitlerde asimetrik, diğerlerinde simetrik.",
            "Lateral ventriküller simetrik. Lateral ventriküllerde asimetri var.",
            "Lateral ventriküller izleniyor. Hipokampusta asimetri izleniyor. Asimetri belirgin.",
            "Sağ lateral ventrikül daha geniş olmakla birlikte kayma yoktur.",
        ],
        "lateral_ventricle_size": [
            "Lateral ventriküller geniş olmakla birlikte basınç bulgusu yoktur.",
            "Dilate lateral ventriküllerde kanama yoktur.",
            "Dilate lateral ventriküllerde asimetri veya genişleme yoktur.",
            "Lateral ventriküller genişlememiştir.",
            "Lateral ventriküller genişlemiş ve asimetrik değildir.",
            "Lateral ventriküller genişlemiş, asimetrik değildir.",
            "Lateral ventriküllerin boyutu normal sınırların üzerinde.",
            "Lateral ventriküller simetrik; sulkuslar genişlemiş.",
            "Lateral ventriküller izlendi. 3. ventrikül genişlemiş.",
            "Lateral ventriküller izlendi, üçüncü ventrikül genişlemiş.",
            "Sağ lateral ventrikül normal boyutta.",
            "Sol lateral ventrikülde genişleme yok.",
            "Lateral ventriküllerde belirgin genişleme izlenmemektedir.",
            "Sağ lateral ventrikül soluna göre geniş.",
        ],
        "midline_shift": [
            "Orta hat kayması olmaksızın lateral ventriküller simetriktir.",
            "Orta hat korunmamıştır.",
            "Orta hatta sola kayma yok.",
            "Orta hat yapıları değerlendirilemedi.",
            "Orta hatta kayma ekarte edilemez.",
            "Orta hatta belirgin kayma yok.",
            "Orta hat korunmuş. Septum pellucidum sola deviye.",
        ],
        "lateral_ventricle_wider_side": [
            "Sağ lateral ventrikül daha geniş değildir.",
            "Sağ lateral ventrikülde asimetri izleniyor.",
            "Sol lateral ventrikül genişlemiş.",
            "Lateral ventriküller simetrik, sol taraf daha geniş.",
            "Lateral ventriküller izlendi. Sağ frontal lob daha geniş.",
        ],
    }
    for key, texts in doubtful.items():
        for text in texts:
            assert certain_reading(_f("x", text), key) is None, (key, text)


def test_the_place_a_finding_is_filed_under_counts_too() -> None:
    size = "lateral_ventricle_size"
    for place in ("Sol lateral ventrikül", "Sol frontal lob, lateral ventrikül komşuluğu", "Lateral ventriküller, olası"):
        assert certain_reading(_f("x", "Genişleme yok.", location=place), size) is None, place
    assert certain_reading(_f("x", "Sol lateral ventrikül (boyut, simetri): genişleme yok."), size) is None
    for place in ("Beyin", "Lateral ventriküller", "Lateral ventriküller (boyut, simetri)", "brain"):
        text = "Lateral ventriküllerde genişleme yok."
        assert certain_reading(_f("x", text, location=place), size) == "normal boyutta", place
    assert certain_reading(_f("x", "Genişlemiş.", location="Sağ lateral ventrikül"), size) == "genişlemiş"


def test_the_status_of_a_finding() -> None:
    finding = _f("x", "Lateral ventriküller asimetrik.")
    key = "lateral_ventricle_symmetry"
    unsure = finding.model_copy(update={"uncertainty_note": "Kesit eğik olabilir."})  # status: uncertain
    assert certain_reading(unsure, key) == "asimetrik"
    assert certain_reading(finding.model_copy(update={"finding_status": FindingStatus.NOT_ASSESSED}), key) is None


def test_an_alternative_is_not_a_reading() -> None:
    text = "Lateral ventriküllerde asimetri veya herniasyon izleniyor."
    assert certain_reading(_f("x", text), "lateral_ventricle_symmetry") is None


def test_the_warnings_keep_their_wide_detection() -> None:
    assert finding_reading(_f("a", "Lateral ventriküllerde hafif asimetri, kitle etkisi mevcut."), SYMMETRY) == "abnormal"
    assert wider_side(_f("b", "Sağ lateral ventrikülde hafif genişleme ile asimetri.")) == "sağ"


def test_third_and_fourth_ventricles_are_not_the_lateral_ones() -> None:
    f = _f("x", "3. ve 4. ventrikül normal boyut ve simetrik.", code="VENTRICLE-SIZE")
    assert finding_reading(f, SYMMETRY) is None


def test_wider_side_ignores_the_reference_side() -> None:
    assert wider_side(_f("a", "Sağ lateral ventrikül sol tarafa göre hafifçe daha geniş.")) == "sağ"
    assert wider_side(_f("b", "Sağ lateral ventrikül soluna göre daha geniş görünüm gösterir.")) == "sağ"
    assert wider_side(_f("c", "Lateral ventriküllerde sağ ve sol boyutlarda hafif asimetri; solda daha geniş.")) == "sol"
    assert wider_side(_f("d", "Lateral ventriküller simetrik; sağ-sol boyut farkı yok.")) is None


def test_opposite_readings_across_series_become_one_conflict_each() -> None:
    findings = [
        _f("f1", "Lateral ventriküller simetrik; boyutları normal sınırlar içinde."),
        _f("f2", "Lateral ventriküllerde hafif asimetri izleniyor; sağ taraf daha geniş görünüyor."),
        _f("f3", "Lateral ventriküller simetrik ve normal boyutlarda görünüyor.", code="VENTRICLE-SIZE"),
        _f("f4", "Lateral ventriküllerde asimetrik boyut farkı var; solda daha geniş görünüm."),
        _f("f5", "Beyin sapında T2 hiperintensite.", code="BRAINSTEM-SIGNAL"),
    ]
    conflicts = detect_reading_conflicts(findings)
    assert [c.group_key for c in conflicts] == [
        "reading:lateral_ventricle_symmetry",
        "reading:lateral_ventricle_wider_side",
    ]
    symmetry, side = conflicts
    assert symmetry.readings == {"asimetrik": ["f2", "f4"], "simetrik": ["f1", "f3"]}
    assert side.readings == {"sağ daha geniş": ["f2"], "sol daha geniş": ["f4"]}
    assert "opposing_readings" in symmetry.reason_codes
    assert findings[4].conflict_group_id is None


def test_agreeing_readings_raise_nothing() -> None:
    findings = [
        _f("f1", "Lateral ventriküller simetrik."),
        _f("f2", "Lateral ventriküller simetrik ve normal boyutta."),
    ]
    assert detect_reading_conflicts(findings) == []


def _case() -> CaseRecord:
    return CaseRecord(
        case_id="c-183",
        patient_name="x",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        scenario=MockScenario.BRAIN_MRI_SUSPECTED,
    )


def test_draft_sees_the_conflict_first_with_its_own_finding_aliases() -> None:
    case = _case()
    out = MockBrainMriModel().analyze(case)
    out = out.model_copy(
        update={
            "findings": [
                _f("f1", "Lateral ventriküller simetrik.", series="s1"),
                _f("f2", "Lateral ventriküllerde hafif asimetri; sağ taraf daha geniş.", series="s2"),
            ]
        }
    )
    merged = normalize_outputs([out])
    assert merged.potential_conflicts[0].group_key == "reading:lateral_ventricle_symmetry"
    assert {f.conflict_group_id for f in merged.findings} == {"reading-1"}

    notes = conflict_notes(merged)
    assert notes[0].endswith("lateral ventrikül simetrisi: asimetrik [F2] / simetrik [F1]")

    gen = build_generation_input(case, merged)
    block = _conflicts_block(gen)
    assert block is not None and "zıt okuma" in block and "ONE sentence" in block


def test_findings_list_tags_each_side_of_an_opposite_reading() -> None:
    from app.llm.prompts import _findings_block, build_aliases

    case = _case()
    out = MockBrainMriModel().analyze(case).model_copy(
        update={
            "findings": [
                _f("f1", "Lateral ventriküller simetrik.", series="s1"),
                _f("f2", "Lateral ventriküllerde hafif asimetri; sağ taraf daha geniş.", series="s2"),
                _f("f3", "Beyin sapında T2 hiperintensite.", code="BRAINSTEM-SIGNAL", series="s3"),
            ]
        }
    )
    gen = build_generation_input(case, normalize_outputs([out]))
    assert gen.opposing_readings == [[["f2"], ["f1"]]]
    lines = _findings_block(gen, build_aliases(gen)).splitlines()
    tagged = [ln for ln in lines if "OPPOSITE READING (C1)" in ln]
    assert len(tagged) == 2 and not any("hiperintensite" in ln for ln in tagged)


def _draft(findings: str, impression: str):
    from tests.test_llm_grounding import _report

    r = _report(findings, impression, {"F1": "f1", "F2": "f2", "F3": "f3"})
    r.generation.opposing_readings = [[["f1"], ["f2", "f3"]]]
    return r


def test_grounding_flags_a_reading_stated_alone() -> None:
    from app.llm.grounding import check_grounding

    r = _draft(
        "- Sağ lateral ventrikül daha geniş görünmektedir [F1].\n"
        "- Lateral ventrikül simetrisi kesitler arasında farklı değerlendirilmiştir: bazı kesitlerde asimetrik [F1], "
        "diğerlerinde simetrik [F2, F3].",
        "Bulgular asimetrik ventrikülomegali ile uyumlu olabilir [F1].",
    )
    flagged = [w for w in check_grounding(r) if "opposite readings" in w]
    assert len(flagged) == 2  # the plain findings line and the impression; the both-sides line is fine
    assert all("F2, F3" in w for w in flagged)


def test_grounding_is_quiet_when_both_readings_are_given() -> None:
    from app.llm.grounding import check_grounding

    r = _draft(
        "- Lateral ventrikül simetrisi kesitler arasında farklıdır: asimetrik [F1], simetrik [F2, F3].",
        "Ventrikül simetrisi kesitler arasında tutarsız okunmuştur; uzman kontrolü gerekir [F1, F2].",
    )
    assert not [w for w in check_grounding(r) if "opposite readings" in w]
