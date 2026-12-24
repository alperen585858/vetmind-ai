"""Opposite readings of one structure across the study's slice batches (#183).

Descriptions follow the wording local VLMs wrote on real brain MR studies.
"""

from __future__ import annotations

import pytest

from app.llm.gateway import build_generation_input, conflict_notes
from app.llm.prompts import _conflicts_block
from app.models.mock_vision import MockBrainMriModel
from app.models.normalizer import normalize_outputs
from app.models.reading_consistency import ASPECTS, detect_reading_conflicts, finding_reading, wider_side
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


def test_a_denial_with_a_copula_suffix_reads_as_normal() -> None:
    """#485: "yoktur" / "değildir" deny like "yok" / "değil" (was read as the abnormal reading)."""
    midline = next(a for a in ASPECTS if a.key == "midline_shift")
    symmetry = ASPECTS[0]
    assert finding_reading(_f("f1", "Orta hat kayması yoktur.", code="MIDLINE"), midline) == "normal"
    assert finding_reading(_f("f3", "Lateral ventriküller simetrik değildir."), symmetry) == "abnormal"
    assert finding_reading(_f("f4", "Lateral ventriküllerde asimetri yoktur."), symmetry) == "normal"


# Midline wordings the school models wrote on the phantom benchmark (#524), and the app's own
# prompt example ("orta hat şifti izlenmedi"): none of them was read before.
MIDLINE_NORMAL = (
    "İncelenen kesitte orta hat şifti izlenmedi.",
    "Orta hat düzdür, şift izlenmemektedir.",
    "Orta hat düzgün görünüyor.",
    "Orta hat düzgün, şift izlenmiyor.",
    "Orta hat yapısı korunmuş, belirgin bir şift izlenmiyor.",
    "Orta hat yapısı düzdür, belirgin bir kayma izlenmemektedir.",
    "Orta hat (falx) orta hatta yerleşmiştir; kayma izlenmemektedir.",
    "Orta hat simetrik ve yerinde.",
    "Orta hat: belirgin kayma yok.",
)
MIDLINE_SHIFTED = (
    "Orta hat sağa kaymış.",
    "Orta hat şifti mevcut.",
    "Orta hatta sola şift izlenmektedir.",
    "Orta hat yapılarında sağa doğru kayma.",
)


def test_the_midline_is_read_the_way_models_write_it() -> None:
    for text in MIDLINE_NORMAL:
        assert finding_reading(_f("n", text, code="MIDLINE"), MIDLINE) == "normal", text
    for text in MIDLINE_SHIFTED:
        assert finding_reading(_f("s", text, code="MIDLINE"), MIDLINE) == "abnormal", text


def test_new_midline_words_make_no_false_readings() -> None:
    # "düzensiz" is not "düz".
    assert finding_reading(_f("a", "Orta hat konturu düzensiz.", code="MIDLINE"), MIDLINE) is None
    # Not about the midline: a slipped vertebra, a shift elsewhere.
    assert finding_reading(_f("b", "L7-S1 düzeyinde kayma izlenmektedir.", code="SPINE", location="Lomber"), MIDLINE) is None
    # Ventricle symmetry next to the midline is not a midline reading.
    assert finding_reading(_f("c", "Orta hat yakınında lateral ventriküller simetrik.", code="MIDLINE"), MIDLINE) is None
    # A sentence that says both keeps saying both: no single reading.
    assert finding_reading(_f("d", "Orta hat düzgün; ancak sola şift izlenmektedir.", code="MIDLINE"), MIDLINE) is None


def test_a_midline_read_both_ways_in_model_words_is_a_conflict() -> None:
    findings = [
        _f("f1", "Orta hat düzdür, şift izlenmemektedir.", code="MIDLINE", location="Orta hat (şift)"),
        _f("f2", "Orta hat sağa kaymış.", code="MIDLINE", location="Orta hat (şift)"),
    ]
    (conflict,) = detect_reading_conflicts(findings)
    assert conflict.group_key == "reading:midline_shift"
    assert conflict.readings == {"kayma var": ["f2"], "kayma yok": ["f1"]}


def test_a_denied_midline_word_is_not_read_as_no_shift() -> None:
    """Audit: "orta hat düz değil" said "kayma yok", the opposite of what it says."""
    for text in (
        "Orta hat düz değil.",
        "Orta hat düzgün değildir.",
        "Orta hat simetrik değil.",
        "Orta hat korunmamış.",
        "Orta hat normal değil.",
        "Orta hat yerinde değildir.",
    ):
        assert finding_reading(_f("a", text, code="MIDLINE"), MIDLINE) is None, text


def test_only_the_midline_itself_sits_between_orta_hat_and_its_reading() -> None:
    # Ventricles after "orta hat" are the ventricles' reading, not the midline's.
    assert finding_reading(_f("a", "Orta hat ventriküller simetrik.", code="MIDLINE"), MIDLINE) is None
    assert finding_reading(_f("b", "Orta hat çizgisi düzgün.", code="MIDLINE"), MIDLINE) == "normal"


def test_a_shift_elsewhere_in_a_midline_finding_is_not_a_midline_shift() -> None:
    assert finding_reading(_f("a", "Orta hat düzdür, L7-S1 kayma mevcut.", code="MIDLINE"), MIDLINE) == "normal"
    assert finding_reading(_f("b", "Orta hat: ventrikül asimetrisi, lomber kayma mevcut.", code="MIDLINE"), MIDLINE) is None
    assert finding_reading(_f("c", "Orta hat şiftsiz.", code="MIDLINE"), MIDLINE) == "normal"
    # "T2" is a sequence, not a thoracic vertebra: the shift stays the midline's.
    assert finding_reading(_f("d", "Orta hat, T2 sekansta sağa kaymış.", code="MIDLINE"), MIDLINE) == "abnormal"
    assert finding_reading(_f("e", "Orta hat korunmuş, T12-L1 kayma.", code="MIDLINE"), MIDLINE) == "normal"


def test_gozlemlenmemektedir_denies_like_gozlenmiyor() -> None:
    """qwen3.5 on the normal phantom: read as a shift because this denial was not known."""
    text = "Falx cerebri izlenmektedir; orta hat kayması veya sulkus silinmesi gözlemlenmemektedir."
    assert finding_reading(_f("a", text, code="MIDLINE"), MIDLINE) == "normal"
    assert finding_reading(_f("b", "Lateral ventriküllerde genişleme tespit edilmedi."), SIZE) == "normal"
    # Not a denial: "gözlemlenmektedir".
    assert finding_reading(_f("c", "Orta hatta sağa kayma gözlemlenmektedir.", code="MIDLINE"), MIDLINE) == "abnormal"


def test_a_denied_shift_verb_is_no_shift() -> None:
    """Audit of #525: "kayma" is a prefix of "kaymamış", so the denial read as a shift."""
    for text in (
        "Orta hat kaymamış.",
        "Orta hat kaymamıştır.",
        "Orta hat sağa kaymamıştır.",
        "Orta hat kaymamaktadır.",
        "Orta hat kaymadı.",
        "Orta hat kaymıyor.",
        "Orta hat kaymaz konumda.",
        "Orta hat şift göstermiyor.",
        "Orta hatta şift göstermemektedir.",
        "Orta hat belirgin şift olmaksızın düzdür.",
    ):
        assert finding_reading(_f("n", text, code="MIDLINE"), MIDLINE) == "normal", text


def test_a_shift_verb_still_reads_as_a_shift() -> None:
    for text in (
        "Orta hat kaymış.",
        "Orta hat sola kaymıştır.",
        "Orta hat sağa kaydı.",
        "Orta hat kayması mevcut.",
        "Orta hatta kayma izlenmektedir.",
        # The denial is about the mass effect, before the shift.
        "Orta hat: kitle etkisi olmaksızın sola şift.",
    ):
        assert finding_reading(_f("s", text, code="MIDLINE"), MIDLINE) == "abnormal", text


def test_two_words_before_degil_still_deny_the_normal_word() -> None:
    assert finding_reading(_f("a", "Orta hat normal konumda değil.", code="MIDLINE"), MIDLINE) is None


def test_olmaksizin_after_a_shift_does_not_deny_the_shift() -> None:
    """Audit: "olmaksızın" denied every shift word before it in the clause."""
    for text in (
        "Orta hat sağa kaymış, belirgin kitle etkisi olmaksızın.",
        "Orta hat sola şift ile kitle etkisi olmaksızın.",
        "Orta hat sağa kaymış ve herniasyon olmaksızın izlenmektedir.",
    ):
        assert finding_reading(_f("s", text, code="MIDLINE"), MIDLINE) == "abnormal", text
    assert finding_reading(_f("n", "Orta hat kayma olmaksızın yerinde.", code="MIDLINE"), MIDLINE) == "normal"
    assert finding_reading(_f("k", "Orta hat kaymasız.", code="MIDLINE"), MIDLINE) == "normal"


def test_advice_after_a_finding_does_not_hide_the_finding() -> None:
    """Audit: a hedge word dropped the whole clause, so a real shift before "takip önerilir" was lost."""
    assert finding_reading(_f("a", "Orta hat sola kaymış, takip önerilir.", code="MIDLINE"), MIDLINE) == "abnormal"
    assert finding_reading(_f("b", "Orta hat açısından şift izlenmedi.", code="MIDLINE"), MIDLINE) == "normal"
    assert finding_reading(_f("c", "Lateral ventriküller simetrik, takip edilen hastada değişiklik yok."), SYMMETRY) == "normal"
    assert wider_side(_f("d", "Sağ lateral ventrikül daha geniş, kontrol önerilir.")) == "sağ"
    # The hedge itself still says nothing.
    assert finding_reading(_f("e", "Orta hat kayması dışlanamaz.", code="MIDLINE"), MIDLINE) is None
    assert finding_reading(_f("f", "Lateral ventrikül genişliği takip edilmelidir."), SIZE) is None


def test_a_denied_widening_is_not_an_enlargement_nor_a_wider_side() -> None:
    """Audit round 2: "genişlememiş" read as "genişlemiş", and "sağ daha geniş değil" as the right wider."""
    for text in ("Sağ lateral ventrikül genişlememiş.", "Lateral ventriküller genişlememiştir.", "Lateral ventriküller genişlemedi."):
        assert finding_reading(_f("a", text), SIZE) == "normal", text
    assert wider_side(_f("b", "Sağ lateral ventrikül genişlememiş.")) is None
    assert wider_side(_f("c", "Lateral ventriküller simetrik, sağ daha geniş değil.")) is None
    assert finding_reading(_f("c", "Lateral ventriküller simetrik, sağ daha geniş değil."), SIZE) is None
    # An undenied comparison still names its side.
    assert wider_side(_f("d", "Lateral ventriküller genişlemiş, sağ daha geniş.")) == "sağ"
    assert finding_reading(_f("d", "Lateral ventriküller genişlemiş, sağ daha geniş."), SIZE) == "abnormal"


def test_the_side_compared_with_is_not_the_wider_side() -> None:
    """Audit round 3: "Sol ventrikül sağ lateral ventrikülden daha geniş" read as the right wider."""
    cases = {
        "Sol ventrikül sağ lateral ventrikülden daha geniş.": "sol",
        "Sağ ventrikül sol lateral ventrikülden daha dar.": "sol",
        "Sağ lateral ventrikül, sol lateral ventriküle kıyasla geniş.": "sağ",
        "Sol lateral ventrikül sağ lateral ventriküle oranla daha geniş.": "sol",
        "Sağ lateral ventrikül sola nazaran daha geniş.": "sağ",
        "Sağ lateral ventrikülden sol daha geniş.": "sol",
    }
    for text, side in cases.items():
        assert wider_side(_f("a", text)) == side, text
    assert finding_reading(_f("b", "Sağ lateral ventrikül, sol lateral ventriküle kıyasla geniş."), SYMMETRY) == "abnormal"
    assert finding_reading(_f("b", "Sağ lateral ventrikül, sol lateral ventriküle kıyasla geniş."), SIZE) is None
    assert finding_reading(_f("c", "Lateral ventrikül simetrisi bozulmamıştır."), SYMMETRY) == "normal"


def test_denied_narrowing_unequal_width_and_increased_width_read_the_right_way() -> None:
    """Audit round 4: "daralmamış" read as asymmetric, "eşit olmayan" as symmetric, "genişliği artmış" as nothing."""
    assert finding_reading(_f("a", "Sağ lateral ventrikül daralmamıştır."), SYMMETRY) is None
    assert finding_reading(_f("b", "Lateral ventrikül genişlikleri eşit olmayan görünümde."), SYMMETRY) == "abnormal"
    assert finding_reading(_f("c", "Lateral ventriküller benzer genişlikte olmayan görünümde."), SYMMETRY) == "abnormal"
    assert finding_reading(_f("d", "Lateral ventriküller eşit genişlikte."), SYMMETRY) == "normal"
    assert finding_reading(_f("e", "Lateral ventriküllerin genişliği artmış."), SIZE) == "abnormal"
    assert finding_reading(_f("f", "Lateral ventrikül genişliğinde artış izlenmektedir."), SIZE) == "abnormal"
    assert finding_reading(_f("g", "Lateral ventriküllerin genişliği artmamış."), SIZE) == "normal"
    assert wider_side(_f("h", "Sağ lateral ventrikül genişliği artmıştır.")) == "sağ"
    assert wider_side(_f("i", "Sağ lateral ventrikül genişliği soldan fazla.")) == "sağ"
    assert wider_side(_f("j", "Sağ ventrikül sola göre daha geniş.")) == "sağ"


def test_above_normal_is_enlarged_and_either_side_names_no_side() -> None:
    """Audit round 5: "genişliği normalden fazla" read as normal size."""
    for text in (
        "Ventrikül genişlikleri normalden fazla.",
        "Lateral ventrikül genişliği normal değerlerin üzerinde.",
        "Lateral ventrikül genişliği normal sınırın üstünde.",
        "Lateral ventrikül genişliği yaşa göre normalden belirgin artmış.",
        "Lateral ventrikül genişliği normalden geniş.",
    ):
        assert finding_reading(_f("a", text, code="VENTRICLE-SIZE"), SIZE) == "abnormal", text
    for text in ("Lateral ventrikül genişliği normal.", "Lateral ventrikül genişliği normal sınırlarda."):
        assert finding_reading(_f("b", text), SIZE) == "normal", text
    assert wider_side(_f("c", "Sağ veya sol lateral ventrikül genişlemiş.")) is None
    assert wider_side(_f("d", "Sağ lateral ventrikül genişliği solunkinden fazla değil.")) is None
    assert finding_reading(_f("e", "Sağ lateral ventrikül, soldan fazla genişlememiş."), SYMMETRY) is None


def test_above_normal_with_words_between_denied_sides_and_statement_commas() -> None:
    """Audit round 6, and the comma case found while checking it against main."""
    for text in (
        "Lateral ventrikül genişliği normal sınırların hafif üzerinde.",
        "Lateral ventrikül genişliği normal değerlerin belirgin üzerinde.",
        "Lateral ventrikül genişliği normal ölçüleri aşıyor.",
        "Lateral ventrikül boyutu normal genişlikten fazla.",
    ):
        assert finding_reading(_f("a", text, code="VENTRICLE-SIZE"), SIZE) == "abnormal", text
    assert finding_reading(_f("b", "Lateral ventrikül genişliği normal sınırlar içinde."), SIZE) == "normal"
    for text in (
        "Sağ lateral ventrikül soldan daha geniş izlenmemektedir.",
        "Sağ lateral ventrikül sol ventrikülden daha geniş olmayıp simetrik.",
    ):
        assert wider_side(_f("c", text)) is None, text
    # A comma part that is a statement of its own keeps its reading; a list item is denied with the rest.
    assert finding_reading(_f("d", "Lateral ventriküller asimetrik, kitle etkisi izlenmedi."), SYMMETRY) == "abnormal"
    assert finding_reading(_f("e", "Orta hat sola kaymış, kitle etkisi izlenmedi.", code="MIDLINE"), MIDLINE) == "abnormal"
    assert finding_reading(_f("f", "Lateral ventriküllerde asimetri, kitle etkisi veya şift izlenmedi."), SYMMETRY) == "normal"
    assert finding_reading(_f("g", "Lateral ventrikül boyutları artmamış, kitle etkisi izlenmedi."), SIZE) == "normal"
    assert finding_reading(_f("h", "Lateral ventriküller sağa kaymış, orta hat kayması yok.", code="MIDLINE"), MIDLINE) is None


def test_a_denial_does_not_reach_back_over_olup_or_a_finished_statement() -> None:
    """Audit round 7: "… olmayıp" later in the sentence turned an earlier shift or enlargement into normal."""
    assert finding_reading(_f("a", "Sola şift mevcut ve ventriküller simetrik olmayıp sağ geniş.", code="MIDLINE"), MIDLINE) == "abnormal"
    assert finding_reading(_f("b", "Lateral ventriküller genişlemiş olup kitle etkisi olmayıp sola şift mevcut."), SIZE) == "abnormal"
    assert finding_reading(_f("c", "Lateral ventriküller simetrik olmayıp sol daha geniş."), SYMMETRY) == "abnormal"
    assert wider_side(_f("d", "Lateral ventriküller simetrik olmayıp sol daha geniş.")) == "sol"
    assert wider_side(_f("e", "Orta hat sola kaymış olup lateral ventriküller simetrik olmayıp sağ daha geniş.")) == "sağ"
    # A denied list is still denied as a whole.
    assert finding_reading(_f("f", "Lateral ventriküllerde genişleme ve asimetri yok."), SYMMETRY) == "normal"


def test_where_the_parts_name_no_side_main_s_side_rule_still_reads() -> None:
    """Audit round 13: phrasings main read the side of ("asimetrik, sol daha belirgin") were lost."""
    assert wider_side(_f("a", "Lateral ventriküller asimetrik, sol daha belirgin.")) == "sol"
    assert wider_side(_f("b", "Lateral ventriküller geniş, sol tarafta daha belirgin görülmektedir.")) == "sol"
    assert wider_side(_f("c", "Ventriküller geniş, sağ ventrikül sola göre belirgin.", code="VENTRICLE")) == "sağ"
    assert wider_side(_f("d", "Lateral ventriküller geniş, sol tarafta daha belirgin, orta hat sola kaymış.")) == "sol"
    # Not where main read the wrong side: less, equal, a shift direction, two sides by degree.
    for text in (
        "Lateral ventriküller geniş, sağ tarafta daha az belirgin.",
        "Sağ ventrikül sol kadar geniş.",
        "Lateral ventriküller geniş, orta hat sola kaymış.",
        "Lateral ventriküller geniş, sol tarafta hafif, sağ tarafta belirgin.",
        "Lateral ventriküller geniş, sağ tarafta belirgin, sol da hafif genişlemiş.",
    ):
        assert wider_side(_f("e", text)) is None, text


def test_advice_after_a_finding_keeps_the_finding() -> None:
    """Audit round 13: "… olduğundan kontrol önerilir" dropped the finding with the advice."""
    assert finding_reading(_f("a", "Orta hat sola kaymış olması nedeniyle kontrol önerilir.", code="MIDLINE"), MIDLINE) == "abnormal"
    assert finding_reading(_f("b", "Sağ lateral ventrikül daha geniş olduğundan takip önerilir."), SYMMETRY) == "abnormal"
    assert finding_reading(_f("c", "Lateral ventriküller dilate olduğundan kontrol önerilir."), SIZE) == "abnormal"
    # Advice about a possibility is still no finding.
    assert finding_reading(_f("d", "Orta hat kayması açısından kontrol önerilir.", code="MIDLINE"), MIDLINE) is None


def test_a_lesion_side_or_advice_with_icin_does_not_change_the_reading() -> None:
    """Audit round 14: a mass's side read as the wider ventricle once the shift was set aside, and
    "… için … önerilir" with no comma dropped the finding before it."""
    for text in (
        "Sağ frontal kitle, orta hat sola kaymış, lateral ventriküller asimetrik.",
        "Sağ hemisferde infarkt, orta hat sola kaymış, ventriküller geniş.",
    ):
        assert wider_side(_f("a", text)) is None, text
    assert finding_reading(_f("b", "Orta hat sola kaymış olduğundan klinik korelasyon için kontrol önerilir.", code="MIDLINE"), MIDLINE) == "abnormal"
    assert finding_reading(_f("c", "Lateral ventriküller belirgin genişlemiş hidrosefali nedeniyle tedavi için nöroşirürji önerilir."), SIZE) == "abnormal"
    assert finding_reading(_f("d", "Orta hat kayması için ileri görüntüleme önerilir.", code="MIDLINE"), MIDLINE) is None


# --- English findings (VETMIND_LLM_REPORT_LANGUAGE=en) ---------------------------------------


@pytest.fixture
def english_on(monkeypatch: pytest.MonkeyPatch) -> None:
    """The English rules are switched off in the product; these tests read them switched on."""
    import app.models.reading_consistency as rc

    monkeypatch.setattr(rc, "ENGLISH_READINGS", True)


def test_english_findings_give_no_reading_while_the_english_rules_are_off() -> None:
    """Audit round 4: "There is no mass effect, midline shift or herniation." read as a shift even
    with the word list. Off, an English finding gives no reading and no conflict; an English
    description under a Turkish location is no longer read by the Turkish rules ("not dilated"
    was read as dilated on main)."""
    symmetry, size, midline = ASPECTS
    text = "There is no mass effect, midline shift or herniation."
    assert finding_reading(_f("x", text, location="Brain"), midline) is None
    assert finding_reading(_f("x", "The lateral ventricles are not dilated.", location="Lateral ventriküller"), size) is None
    a = _f("a", "The lateral ventricles are symmetric.", series="s1")
    b = _f("b", "The right lateral ventricle is wider than the left.", series="s2")
    assert finding_reading(a, symmetry) is None and wider_side(b) is None
    assert detect_reading_conflicts([a, b]) == []
    # Turkish reads as before.
    assert finding_reading(_f("x", "Lateral ventriküller simetrik."), symmetry) == "normal"
    # Audit round 5: a Turkish and an English sentence that disagree gave the Turkish reading alone
    # and a new conflict. A finding with an English sentence now gives nothing at all.
    mixed = _f("m", "Lateral ventriküllerin boyutları normal. The lateral ventricles are normal in size, but marked dilatation is present.", series="s1")
    dilated = _f("d", "Lateral ventriküller belirgin genişlemiş.", series="s2")
    assert finding_reading(mixed, size) is None
    assert detect_reading_conflicts([mixed, dilated]) == []
    # "mid-line" stays as on main for the draft text while English is off.
    from app.models.reading_consistency import mentions_structure

    assert mentions_structure("Mid-line shift of 5 mm.", "midline_shift") is False


def test_english_findings_that_disagree_across_slices_become_a_conflict(english_on: None) -> None:
    findings = [
        _f("a", "The lateral ventricles are symmetric. No midline shift.", location="Brain", series="s1"),
        _f("b", "The right lateral ventricle is wider than the left. The midline is shifted to the left.", location="Brain", series="s2"),
        _f("c", "The left lateral ventricle is larger than the right.", location="Brain", series="s3"),
    ]
    by_key = {c.group_key: c for c in detect_reading_conflicts(findings)}
    assert set(by_key) == {"reading:lateral_ventricle_symmetry", "reading:midline_shift", "reading:lateral_ventricle_wider_side"}
    assert by_key["reading:lateral_ventricle_symmetry"].readings == {"asimetrik": ["b", "c"], "simetrik": ["a"]}
    assert by_key["reading:lateral_ventricle_wider_side"].readings == {"sağ daha geniş": ["b"], "sol daha geniş": ["c"]}


def test_english_denials_read_as_normal_not_as_the_word_they_deny(english_on: None) -> None:
    symmetry, size, midline = ASPECTS
    # The Turkish "dilat" would read "not dilated" as enlarged.
    assert finding_reading(_f("x", "The lateral ventricles are not dilated."), size) == "normal"
    assert finding_reading(_f("x", "No dilatation or asymmetry of the lateral ventricles."), size) == "normal"
    assert finding_reading(_f("x", "No dilatation or asymmetry of the lateral ventricles."), symmetry) == "normal"
    assert finding_reading(_f("x", "The lateral ventricles are not symmetric."), symmetry) == "abnormal"
    assert finding_reading(_f("x", "The midline structures do not deviate."), midline) == "normal"
    assert finding_reading(_f("x", "Midline shift: no."), midline) == "normal"
    assert finding_reading(_f("x", "NO MIDLINE SHIFT."), midline) == "normal"


def test_english_side_comes_from_the_ventricle_not_from_another_structure(english_on: None) -> None:
    assert wider_side(_f("x", "The lateral ventricles are asymmetric, left larger than right.")) == "sol"
    assert wider_side(_f("x", "Compression of the left lateral ventricle.")) == "sağ"
    assert wider_side(_f("x", "Lateral ventricles asymmetric (right > left).")) == "sağ"
    assert wider_side(_f("x", "The lateral ventricles are asymmetric due to a right frontal mass.")) is None
    assert wider_side(_f("x", "The right olfactory bulb is larger; the lateral ventricles are symmetric.")) is None
    assert wider_side(_f("x", "The right lateral ventricle is not wider than the left.")) is None


def test_english_hedges_and_unreadable_clauses_give_no_reading(english_on: None) -> None:
    symmetry, size, midline = ASPECTS
    assert finding_reading(_f("x", "Midline shift cannot be excluded."), midline) is None
    assert finding_reading(_f("x", "Further imaging is recommended to rule out midline shift."), midline) is None
    assert finding_reading(_f("x", "The lateral ventricles cannot be assessed due to motion."), symmetry) is None
    # A doubt in the same finding leaves the firm part unread too (audit round 3: "the midline is
    # preserved; however, a subtle shift cannot be excluded" read as no shift).
    assert finding_reading(_f("x", "The lateral ventricles are dilated, hydrocephalus cannot be excluded."), size) is None
    assert finding_reading(_f("x", "The midline is preserved but shifted to the left."), midline) is None
    assert finding_reading(_f("x", "No midline shift, asymmetric lateral ventricles."), symmetry) is None  # open


def test_english_rules_do_not_read_a_turkish_clause(english_on: None) -> None:
    symmetry, size, midline = ASPECTS
    # Turkish wording keeps the Turkish reading; mixed text the Turkish rules miss is read in English.
    assert finding_reading(_f("x", "Orta hat kayması izlenmedi."), midline) == "normal"
    assert finding_reading(_f("x", "Lateral ventriküller symmetric."), symmetry) == "normal"
    assert finding_reading(_f("x", "Lateral ventriküller normal."), size) is None


def test_english_denials_in_other_words_and_unsure_findings_never_read_as_a_shift(english_on: None) -> None:
    """Audit round 1: each of these read as the opposite, or as a firm reading of a doubt."""
    symmetry, size, midline = ASPECTS
    for text in (
        "Negative for midline shift.",
        "Absence of midline shift.",
        "Midline shift is ruled out.",
        "Midline shift is unlikely.",
        "Midline shift and herniation are absent.",
        "Midline shift: negative.",
        "Midline shift is no longer seen.",
    ):
        assert finding_reading(_f("x", text, location="Brain"), midline) == "normal", text
    for text in (
        "Cannot rule out midline shift.",
        "Unable to assess midline shift.",
        "It is unclear whether the midline is shifted.",
        "Midline shift has resolved.",
        "Midline shift is suspected but not confirmed.",
        "Midline shift (mm): 0.",
    ):
        assert finding_reading(_f("x", text, location="Brain"), midline) is None, text
    assert finding_reading(_f("x", "Absence of lateral ventricular asymmetry."), symmetry) == "normal"
    assert finding_reading(_f("x", "The left lateral ventricle is not smaller than the right."), symmetry) is None
    assert finding_reading(_f("x", "The left lateral ventricle is not compressed."), symmetry) is None
    assert finding_reading(_f("x", "The lateral ventricles are not symmetrically dilated."), size) == "abnormal"


def test_english_words_of_doubt_or_denial_the_rules_do_not_know_give_no_reading(english_on: None) -> None:
    """Audit round 2: each of these read as the opposite, or as a firm reading of a doubt."""
    symmetry, size, midline = ASPECTS
    for text in ("Midline shift is not found.", "Midline shift is lacking.", "Nothing to suggest midline shift."):
        assert finding_reading(_f("x", text, location="Brain"), midline) == "normal", text
    for text in (
        "Midline shift is not ruled out.",
        "Midline shift is not a concern.",
        "Midline shift cannot be confirmed.",
        "Midline shift is not certain.",
        "Midline shift is impossible to assess.",
        "Midline shift, if any, is mild.",
        "Midline shift may not be present.",
        "Midline shift is nonexistent.",
    ):
        assert finding_reading(_f("x", text, location="Brain"), midline) is None, text
    twice = _f("x", "The right lateral ventricle is twice as wide as the left.")
    assert finding_reading(twice, symmetry) == "abnormal"
    assert wider_side(twice) == "sağ"
    assert wider_side(_f("x", "The left lateral ventricle is 50% as wide as the right.")) == "sağ"
    elliptic = _f("x", "The right lateral ventricle is not dilated, the left is.")
    assert finding_reading(elliptic, size) is None
    assert finding_reading(_f("x", "The lateral ventricles are three times normal size."), size) != "normal"
    # "stable" is not in the list of known words: the finding is left unread, not read as no shift.
    assert finding_reading(_f("x", "The midline is shifted due to a stable mass.", location="Brain"), midline) is None


def test_an_english_finding_with_a_word_the_rules_do_not_know_or_half_a_claim_gives_no_reading(english_on: None) -> None:
    """Audit round 3: exceptions, other structures and open contrasts read as the opposite."""
    symmetry, size, midline = ASPECTS
    for text, aspect in (
        ("The lateral ventricles are of normal size apart from the right.", size),
        ("The right lateral ventricle is normal in size, unlike the left.", size),
        ("The left lateral ventricle is normal in size; the right is not.", size),
        ("The lateral ventricles are symmetric, but the right occipital horn is enlarged.", symmetry),
        ("The right lateral ventricle is normal in size, while the left lateral ventricle is prominent.", size),
        ("The lateral ventricles are normal in size. The temporal horns are dilated.", size),
        ("The falx is off midline.", midline),
        ("The midline is not shifted to the right but to the left.", midline),
        ("Midline shift is absent on slice 3 but present on slice 5.", midline),
        ("The midline is preserved; however, a subtle shift cannot be excluded.", midline),
        ("The lateral ventricles are less than symmetric.", symmetry),
        ("The lateral ventricles are symmetric?", symmetry),
    ):
        assert finding_reading(_f("x", text, location="Brain"), aspect) is None, text
    assert finding_reading(_f("x", "The left lateral ventricle is not dilated; neither is the right."), size) == "normal"
