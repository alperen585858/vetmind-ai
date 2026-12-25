"""The analysis says when the vision model's own reading fields and its text disagree.

Synthetic findings only. Such a finding gives no reading to the cross-slice check (it is ignored,
not trusted); the expert sees how often it happened in the analysis warnings.
"""

from __future__ import annotations

import pytest

from app.models.mock_vision import MockBrainMriModel
from app.models.normalizer import normalize_outputs
from app.models.reading_consistency import field_text_disagreements
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, FindingStatus, MockScenario, Modality, Species
from app.schemas.findings import Finding, StructuredFindings


def _finding(fid: str, desc: str, location: str = "lateral ventrikül", code: str = "VENTRICLE_ASYMMETRY", **fields: str) -> Finding:
    return Finding(
        finding_id=fid,
        finding_code=code,
        description=desc,
        anatomical_location=location,
        finding_status=FindingStatus.SUSPECTED,
        source_model="vlm",
        **fields,
    )


def _output(findings: list[Finding]) -> StructuredFindings:
    case = CaseRecord(
        case_id="case-1",
        patient_name="Sentetik",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        scenario=MockScenario.BRAIN_MRI_SUSPECTED,
    )
    return MockBrainMriModel().analyze(case).model_copy(update={"findings": findings})


def _warning(out: StructuredFindings) -> list[str]:
    return [w for w in out.warnings if "alanında" in w and "kendi metni" in w]


@pytest.mark.parametrize(
    "finding",
    [
        # field against the finding's own Turkish text
        _finding("a", "Lateral ventriküller simetrik.", ventricle_symmetry="ASYMMETRIC"),
        _finding("b", "Lateral ventriküller genişlemiş.", ventricle_size="NORMAL"),
        _finding("c", "Sağ lateral ventrikül sola göre daha geniş.", wider_ventricle="LEFT"),
        _finding("d", "Orta hat sağa kaymış.", "orta hat", "MIDLINE_SHIFT", midline_shift="ABSENT"),
        # fields against each other
        _finding("e", "Sentetik değerlendirme.", ventricle_symmetry="SYMMETRIC", wider_ventricle="RIGHT"),
        _finding("f", "Sentetik değerlendirme.", ventricle_symmetry="ASYMMETRIC", wider_ventricle="NONE"),
        # symmetric field, the text names a wider side
        _finding("g", "Sağ lateral ventrikül daha geniş.", ventricle_symmetry="SYMMETRIC"),
    ],
)
def test_a_finding_whose_fields_disagree_with_its_text_or_each_other_is_counted(finding: Finding) -> None:
    assert field_text_disagreements([finding]) == 1


@pytest.mark.parametrize(
    "finding",
    [
        _finding("a", "Lateral ventriküller simetrik.", ventricle_symmetry="SYMMETRIC"),
        _finding("b", "Sol lateral ventrikül daha geniş.", wider_ventricle="LEFT", ventricle_symmetry="ASYMMETRIC"),
        _finding("c", "Lateral ventriküller simetrik.", wider_ventricle="NONE"),
        _finding("d", "Lateral ventriküller simetrik."),  # no fields at all
        _finding("e", "Lateral ventriküller simetrik.", ventricle_symmetry="UNCLEAR"),
        _finding("f", "The lateral ventricles are asymmetric.", ventricle_symmetry="ASYMMETRIC"),  # English text is not read
        # a field on a finding about something else is ignored, not a disagreement
        _finding("g", "Frontal lobda kitle.", "frontal lob", "MASS", ventricle_size="ENLARGED"),
    ],
)
def test_agreeing_missing_unclear_or_stray_fields_are_not_counted(finding: Finding) -> None:
    assert field_text_disagreements([finding]) == 0


def test_the_analysis_warns_how_many_findings_disagreed_with_their_own_text() -> None:
    findings = [
        _finding("a", "Lateral ventriküller simetrik.", ventricle_symmetry="ASYMMETRIC"),
        _finding("b", "Sentetik değerlendirme.", ventricle_symmetry="SYMMETRIC", wider_ventricle="RIGHT"),
        _finding("c", "Lateral ventriküller genişlemiş.", ventricle_size="ENLARGED"),
    ]
    (warning,) = _warning(normalize_outputs([_output(findings)]))
    assert "2 bulguda" in warning and "okuma alınmadı" in warning


def test_no_warning_without_a_disagreement_or_without_fields() -> None:
    agreeing = [_finding("a", "Lateral ventriküller simetrik.", ventricle_symmetry="SYMMETRIC")]
    plain = [_finding("b", "Lateral ventriküller simetrik.")]
    assert _warning(normalize_outputs([_output(agreeing)])) == []
    assert _warning(normalize_outputs([_output(plain)])) == []
