"""Finding side vs where its box lies on the image (DICOM orientation, no model call)."""

from types import SimpleNamespace

import pytest

from app.imaging.laterality import side_of_box
from app.schemas.enums import FindingStatus
from app.schemas.findings import BoundingBoxEvidence, EvidenceReference, Finding
from app.validation.image_side import check_image_sides, image_side_mismatches

# Transverse plane, standard display: rows run toward patient LEFT (+x), columns toward posterior.
AXIAL = "1\\0\\0\\0\\1\\0"
# Same plane flipped left–right on the scanner.
AXIAL_FLIPPED = "-1\\0\\0\\0\\1\\0"
# Sagittal: rows run anterior–posterior, columns head–foot; left–right is through the plane.
SAGITTAL = "0\\1\\0\\0\\0\\-1"
# Dorsal plane, rotated so the left–right axis runs down the image.
ROTATED = "0\\1\\0\\1\\0\\0"


@pytest.mark.parametrize(
    ("iop", "box", "want"),
    [
        (AXIAL, (10, 100, 60, 140), "RIGHT"),  # low column index = patient right on standard display
        (AXIAL, (200, 100, 240, 140), "LEFT"),
        (AXIAL_FLIPPED, (10, 100, 60, 140), "LEFT"),
        (AXIAL, (100, 100, 150, 140), None),  # crosses the midline
        (AXIAL, (115, 100, 125, 140), None),  # inside the central band
        (SAGITTAL, (10, 100, 60, 140), None),
        (ROTATED, (100, 200, 140, 240), "LEFT"),  # down the image = +x = patient left
        (None, (10, 100, 60, 140), None),
        ("garbage", (10, 100, 60, 140), None),
    ],
)
def test_side_of_box(iop, box, want):
    assert side_of_box(iop, columns=256, rows=256, box=box) == want


def _finding(fid, *, laterality="UNKNOWN", description="Kitle", box=(200, 100, 240, 140), sop="1.2.3", status="pending"):
    ev = EvidenceReference(
        evidence_id=f"ev-{fid}",
        description="AI box",
        evidence_type="bbox",
        sop_instance_uid=sop,
        bbox=BoundingBoxEvidence(x_min=box[0], y_min=box[1], x_max=box[2], y_max=box[3]),
        review_status=status,
    )
    return Finding(
        finding_id=fid,
        finding_code="mass",
        description=description,
        anatomical_location="frontal lob",
        finding_status=FindingStatus.SUSPECTED,
        source_model="vlm",
        laterality=laterality,
        evidence_references=[ev],
    )


def _case(iop=AXIAL):
    frame = SimpleNamespace(sop_instance_uid="1.2.3", image_orientation_patient=iop, rows=256, columns=256)
    return SimpleNamespace(model_input=SimpleNamespace(series=[SimpleNamespace(frames=[frame])]))


def test_flags_a_box_on_the_other_side():
    findings = SimpleNamespace(findings=[_finding("a", laterality="RIGHT")])  # box at columns 200–240 = left
    warnings = check_image_sides(findings, _case())
    assert warnings == [
        "Image check: finding F1 says right but its marked region is on the patient's left side of the image "
        "(DICOM orientation) — verify on the images."
    ]


def test_reads_the_side_from_the_description_and_uses_the_draft_alias():
    findings = SimpleNamespace(findings=[_finding("a"), _finding("b", description="Sağ frontal lobda kitle")])
    warnings = check_image_sides(findings, _case(), {"F7": "b"})
    assert len(warnings) == 1 and "finding F7 says right" in warnings[0]


def test_stays_quiet_when_it_cannot_tell():
    agree = SimpleNamespace(findings=[_finding("a", laterality="LEFT")])
    assert image_side_mismatches(agree, _case()) == []
    bilateral = SimpleNamespace(findings=[_finding("a", description="Bilateral kitle", laterality="UNKNOWN")])
    assert image_side_mismatches(bilateral, _case()) == []
    sagittal = SimpleNamespace(findings=[_finding("a", laterality="RIGHT")])
    assert image_side_mismatches(sagittal, _case(SAGITTAL)) == []
    rejected = SimpleNamespace(findings=[_finding("a", laterality="RIGHT", status="rejected")])
    assert image_side_mismatches(rejected, _case()) == []
    unknown_frame = SimpleNamespace(findings=[_finding("a", laterality="RIGHT", sop="9.9")])
    assert image_side_mismatches(unknown_frame, _case()) == []
    assert check_image_sides(None, _case()) == [] and check_image_sides(agree, None) == []


def test_the_report_validator_runs_the_image_check_on_real_case_records() -> None:
    """Wiring: ReportValidator → check_image_sides with the real CaseRecord / ImagingModelInput schema."""
    from app.models.mock_vision import MockBrainMriModel
    from app.schemas.case import CaseRecord
    from app.schemas.enums import AnatomicalRegion, MockScenario, Modality, Species
    from app.schemas.model_input import ImagingModelInput, ModelInputFrameRef, ModelInputSeriesRef
    from app.validation.report_validator import ReportValidator
    from tests.test_llm_grounding import _report

    frame = ModelInputFrameRef(
        sop_instance_uid="1.2.3", series_instance_uid="9.9", rows=256, columns=256, image_orientation_patient=AXIAL
    )
    case = CaseRecord(
        case_id="c1",
        patient_name="Pax",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        scenario=MockScenario.BRAIN_MRI_SUSPECTED,
        model_input=ImagingModelInput(
            case_id="c1",
            species=Species.CANINE,
            modality=Modality.MR,
            anatomical_region=AnatomicalRegion.BRAIN,
            series=[ModelInputSeriesRef(series_instance_uid="9.9", frames=[frame])],
        ),
    )
    findings = MockBrainMriModel().analyze(case).model_copy(update={"case_id": "c1"})
    findings.findings = [_finding("find-1", laterality="RIGHT")]  # box at columns 200–240 = patient left
    result = ReportValidator().validate(_report("Sol frontal kitle [F1].", "Kitle olası [F1]."), findings, case)
    assert any(w.startswith("Image check: finding F1 says right") for w in result.warnings)
