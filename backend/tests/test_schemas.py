import pytest
from pydantic import ValidationError

from app.schemas.enums import (
    AnatomicalRegion,
    FindingStatus,
    Modality,
    ModelExecutionStatus,
    SourceKind,
    Species,
)
from app.schemas.findings import FINDINGS_SCHEMA_VERSION, Finding, StructuredFindings
from app.schemas.report import DraftReport, GenerationMetadata, ReportSection


def test_structured_findings_requires_core_fields() -> None:
    with pytest.raises(ValidationError):
        StructuredFindings(  # type: ignore[call-arg]
            case_id="case-1",
        )


def test_structured_findings_preserves_uncertainty() -> None:
    payload = StructuredFindings(
        case_id="case-1",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        source_model_id="mock-brain-mri-v1",
        source_model_version="0.1.0",
        source_kind=SourceKind.MOCK,
        execution_status=ModelExecutionStatus.SUCCESS,
        no_findings_returned=True,
        absences_not_confirmed=True,
        findings=[],
    )
    assert payload.schema_version == FINDINGS_SCHEMA_VERSION
    assert payload.absences_not_confirmed is True
    assert payload.review_required is True
    assert payload.findings == []


def test_finding_status_does_not_include_absent() -> None:
    assert "absent" not in FindingStatus._value2member_map_


def test_draft_report_requires_sections() -> None:
    report = DraftReport(
        report_id="rpt-1",
        case_id="case-1",
        generation=GenerationMetadata(
            provider_id="mock-llm",
            model_id="mock-report-generator",
            model_version="0.1.0",
        ),
        technique=ReportSection(text="technique"),
        findings=ReportSection(text="findings", cited_finding_ids=["f1"]),
        impression=ReportSection(text="impression", cited_finding_ids=["f1"]),
        recommendations=ReportSection(text="recs"),
    )
    assert report.synthetic is True
    assert report.clinically_validated is False
    assert report.findings.cited_finding_ids == ["f1"]


def test_finding_model_roundtrip() -> None:
    finding = Finding(
        finding_id="f1",
        finding_code="MOCK-BRAIN-MASS-EFFECT",
        description="SYNTHETIC MOCK FINDING",
        anatomical_location="brain",
        finding_status=FindingStatus.SUSPECTED,
        source_model="mock-brain-mri-v1",
        synthetic=True,
    )
    assert finding.requires_review is True
    assert finding.synthetic is True
    # Schema default is False so REAL adapters are not labeled synthetic by omission.
    bare = Finding(
        finding_id="f2",
        finding_code="X",
        description="d",
        anatomical_location="brain",
        finding_status=FindingStatus.UNCERTAIN,
        source_model="adapter",
    )
    assert bare.synthetic is False


def _finding_payload(**extra: object) -> dict[str, object]:
    return {
        "finding_id": "f1",
        "finding_code": "VENTRICLE_ASYMMETRY",
        "description": "Sentetik bulgu",
        "anatomical_location": "lateral ventrikül",
        "finding_status": "suspected",
        "source_model": "vlm",
        **extra,
    }


def test_a_finding_stored_before_the_reading_fields_reads_with_them_empty() -> None:
    finding = Finding.model_validate(_finding_payload())
    assert (finding.ventricle_symmetry, finding.ventricle_size, finding.wider_ventricle, finding.midline_shift) == (
        None,
        None,
        None,
        None,
    )


def test_a_finding_keeps_the_readings_the_model_answered() -> None:
    stored = Finding.model_validate(
        _finding_payload(
            ventricle_symmetry="ASYMMETRIC", ventricle_size="ENLARGED", wider_ventricle="LEFT", midline_shift="UNCLEAR"
        )
    ).model_dump_json()
    again = Finding.model_validate_json(stored)
    assert (again.ventricle_symmetry, again.ventricle_size, again.wider_ventricle, again.midline_shift) == (
        "ASYMMETRIC",
        "ENLARGED",
        "LEFT",
        "UNCLEAR",
    )


@pytest.mark.parametrize(
    "field,value",
    [("ventricle_symmetry", "maybe"), ("ventricle_size", "big"), ("wider_ventricle", "both"), ("midline_shift", "yes")],
)
def test_a_reading_field_takes_only_its_own_answers(field: str, value: str) -> None:
    with pytest.raises(ValidationError):
        Finding.model_validate(_finding_payload(**{field: value}))
