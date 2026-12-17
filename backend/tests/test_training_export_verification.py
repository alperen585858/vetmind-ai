"""P1.2 — acceptance ≠ expert verification; patient-level split."""

from __future__ import annotations

from datetime import datetime, timezone

from app.ml.training_export import (
    export_jsonl,
    iter_export_rows,
    patient_split_rows,
    set_expert_verification,
)
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, FindingStatus, Modality, ModelExecutionStatus, SourceKind, Species
from app.schemas.findings import EvidenceReference, Finding, StructuredFindings, StudyInfo


def _case(pid: str, *, verified: bool, accepted: bool = True) -> CaseRecord:
    ev = EvidenceReference(
        evidence_id=f"{pid}-ev",
        description="box",
        evidence_type="bbox",
        sop_instance_uid=f"sop-{pid}",
        series_instance_uid=f"ser-{pid}",
        frame_index=0,
        review_status="accepted" if accepted else "pending",
        reviewed_by="dr-accept",
        reviewed_at=datetime.now(timezone.utc),
        annotation_version="1",
        image_source=f"q/{pid}.dcm",
    )
    if verified:
        ev = set_expert_verification(ev, status="verified", expert_id="dr-verify")
    sf = StructuredFindings(
        case_id=f"case-{pid}",
        study=StudyInfo(study_id=f"case-{pid}", dicom_available=True, metadata_only=False),
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        source_model_id="vlm",
        source_model_version="1",
        source_kind=SourceKind.REAL,
        execution_status=ModelExecutionStatus.SUCCESS,
        findings=[
            Finding(
                finding_id=f"F-{pid}",
                finding_code="LESION",
                description="d",
                anatomical_location="brain",
                finding_status=FindingStatus.SUSPECTED,
                source_model="vlm",
                evidence_references=[ev],
            )
        ],
    )
    return CaseRecord(
        case_id=f"case-{pid}",
        patient_name=pid,
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        structured_findings=sf,
        training_opt_in=True,
    )


def test_export_excludes_unverified_even_if_accepted() -> None:
    cases = [_case("p1", verified=False, accepted=True), _case("p2", verified=True)]
    rows = iter_export_rows(cases, dataset_version="ds-1.0.0", policy="verified_only")
    assert len(rows) == 1
    assert rows[0].patient_id.startswith("anon-")
    assert " " not in rows[0].patient_id
    assert rows[0].acceptance_status == "accepted"
    assert rows[0].modality == "MR"
    assert rows[0].expert_verification_status == "verified"
    assert rows[0].expert_id == "dr-verify"
    assert rows[0].dataset_version == "ds-1.0.0"
    assert rows[0].annotation_version == "1"


def test_patient_split_no_leakage() -> None:
    cases = [_case(f"patient-{i}", verified=True) for i in range(20)]
    rows = iter_export_rows(cases, dataset_version="ds-1.0.0")
    splits = patient_split_rows(rows)
    train_ids = {r.patient_id for r in splits["train"]}
    test_ids = {r.patient_id for r in splits["test"]}
    assert train_ids.isdisjoint(test_ids)
    blob = export_jsonl(cases, dataset_version="ds-1.0.0")
    assert "ds-1.0.0" in blob


def test_export_skips_cases_not_marked_for_training() -> None:
    case = _case("p-unmarked", verified=True).model_copy(update={"training_opt_in": False})
    assert iter_export_rows([case], dataset_version="ds-1.0.0") == []


def _rejected(pid: str, *, by_expert: bool) -> CaseRecord:
    case = _case(pid, verified=False)
    ev = case.structured_findings.findings[0].evidence_references[0]
    if by_expert:
        ev = set_expert_verification(ev, status="rejected", expert_id="dr-verify")
    else:
        ev = ev.model_copy(update={"review_status": "rejected"})
    finding = case.structured_findings.findings[0].model_copy(update={"evidence_references": [ev]})
    sf = case.structured_findings.model_copy(update={"findings": [finding]})
    return case.model_copy(update={"structured_findings": sf})


def test_rejected_marks_are_never_exported_as_positives() -> None:
    cases = [_rejected("r1", by_expert=True), _rejected("r2", by_expert=False)]
    for policy in ("verified_only", "accepted_or_verified", "all"):
        assert iter_export_rows(cases, dataset_version="ds", policy=policy) == []


def test_rejected_marks_become_negatives_on_request() -> None:
    cases = [_case("p1", verified=True), _rejected("r1", by_expert=True), _rejected("r2", by_expert=False)]
    strict = iter_export_rows(cases, dataset_version="ds", policy="verified_only", include_negatives=True)
    assert sorted((r.case_id, r.label_value) for r in strict) == [("case-p1", 1), ("case-r1", 0)]
    loose = iter_export_rows(cases, dataset_version="ds", policy="all", include_negatives=True)
    assert sorted((r.case_id, r.label_value) for r in loose) == [("case-p1", 1), ("case-r1", 0), ("case-r2", 0)]


def test_expert_verification_outranks_a_reviewer_rejection() -> None:
    case = _case("v1", verified=True)
    ev = case.structured_findings.findings[0].evidence_references[0].model_copy(update={"review_status": "rejected"})
    finding = case.structured_findings.findings[0].model_copy(update={"evidence_references": [ev]})
    case = case.model_copy(
        update={"structured_findings": case.structured_findings.model_copy(update={"findings": [finding]})}
    )
    for policy in ("verified_only", "accepted_or_verified", "all"):
        rows = iter_export_rows([case], dataset_version="ds", policy=policy, include_negatives=True)
        assert [r.label_value for r in rows] == [1], policy


# ── Patient key: one animal, one key (no case id in it), no raw DICOM PatientID out ──

from app.schemas.dicom import DicomStudyMeta  # noqa: E402


def _rows(case: CaseRecord) -> list:
    return list(iter_export_rows([case], dataset_version="t", policy="verified_only"))


def test_two_studies_of_one_animal_share_one_patient_key() -> None:
    a, b = _case("a", verified=True), _case("b", verified=True)
    for c in (a, b):  # same registered patient, different cases and names on the request form
        c.patient_id, c.clinic_id = "pat-123", "clinic-a"
    assert _rows(a)[0].patient_id == _rows(b)[0].patient_id
    a2, b2 = _case("x", verified=True), _case("x", verified=True)
    a2.case_id, b2.case_id = "case-1", "case-2"  # same name, no registry: still one animal
    assert _rows(a2)[0].patient_id == _rows(b2)[0].patient_id


def test_the_raw_dicom_patient_id_never_leaves_and_is_clinic_scoped() -> None:
    a, b = _case("a", verified=True), _case("b", verified=True)
    for c, clinic in ((a, "clinic-a"), (b, "clinic-b")):
        c.clinic_id = clinic
        c.dicom_study = DicomStudyMeta.model_construct(
            patient_id_synthetic="CHIP-900111222333444", study_instance_uid="1.2.3", series=[])
    row_a, row_b = _rows(a)[0], _rows(b)[0]
    assert "CHIP" not in row_a.patient_id and row_a.patient_id.startswith("anon-")
    assert row_a.patient_id != row_b.patient_id  # the same DICOM id in two clinics is two animals
