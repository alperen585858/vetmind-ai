"""Spine MR reading (Mia thoracolumbar MR, 2026-12-01): series order, batches, findings hygiene."""

from __future__ import annotations

from app.imaging.mr_sequence import label_from_name
from app.models.study_inventory import InventoryFrame, StudyInventory
from app.models.vlm_batch_planner import plan_visual_analysis, series_plane
from app.models.vlm_grounding import SentFrame
from app.models.vlm_prompt import region_guide
from app.models.vlm_review_findings import (
    SUSPECTED_REVIEW_CODE,
    findings_from_suspected_review,
    split_technique_findings,
)
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, FindingStatus, Modality, Species
from app.schemas.findings import Finding, SystematicReviewItem

# (description, slices) like the real study: names as the Siemens console wrote them.
_SERIES = [
    ("+C Torakal t1_tse_tra", 50),
    ("Lumbal t2_tse_tra", 46),
    ("Torakal  t2_tse_stir_sag", 9),
    ("Lumbalt1_tse_tra", 46),
    ("Lumbal t2_tse_sag", 9),
    ("+C Torakal t1_tse_sag", 9),
    ("Lumbal t1_tse_sag", 18),
]


def _inventory() -> StudyInventory:
    from app.imaging.mr_sequence import MrSequenceInfo

    inv = StudyInventory()
    for s, (desc, n) in enumerate(_SERIES):
        label, contrast = label_from_name(desc)
        seq = MrSequenceInfo(label=label, contrast=contrast, source="series_description", confidence="high")
        for i in range(n):
            inv.frames.append(
                InventoryFrame(
                    quarantine_rel=f"s{s}/{i}.dcm",
                    filename=f"{i}.dcm",
                    series_instance_uid=f"1.2.{s}",
                    series_description=desc,
                    series_number=s + 1,
                    sop_instance_uid=f"1.2.{s}.{i}",
                    instance_number=i + 1,
                    frame_index=0,
                    frames_in_file=1,
                    is_localizer=False,
                    modality="MR",
                    mr_sequence=seq,
                )
            )
    return inv


def test_underscored_names_are_read() -> None:
    assert label_from_name("Torakal  t2_tse_stir_sag") == ("STIR", False)
    assert label_from_name("+C Torakal t1_tse_sag") == ("T1", True)
    assert series_plane("Lumbal t2_tse_sag") == "sag"
    assert series_plane("Lumbalt1_tse_tra") == "tra"
    assert series_plane("AX T2") == "tra"


def test_spine_plan_reads_sagittal_t2_stir_first_one_series_per_batch() -> None:
    plan = plan_visual_analysis(_inventory(), max_total_frames=160, per_batch_images=12, region="THORACOLUMBAR")
    first = [b[0].series_description for b in plan.batches[:3]]
    assert set(first) == {"Torakal  t2_tse_stir_sag", "Lumbal t2_tse_sag", "+C Torakal t1_tse_sag"}
    for batch in plan.batches:
        assert len({f.series_instance_uid for f in batch}) == 1  # never mixed
        nums = [f.instance_number for f in batch]
        assert nums == sorted(nums)
    # A short sagittal stack goes in whole; a long one keeps its middle slices.
    by_desc = {b[0].series_description: b for b in plan.batches}
    assert len(by_desc["Lumbal t2_tse_sag"]) == 9
    assert [f.instance_number for f in by_desc["Lumbal t1_tse_sag"]] == list(range(4, 16))
    assert plan.planned_count <= 160


def test_spine_plan_respects_budget() -> None:
    plan = plan_visual_analysis(_inventory(), max_total_frames=20, per_batch_images=12, region="THORACOLUMBAR")
    assert plan.planned_count == 20


def test_brain_plan_unchanged_mixes_by_budget() -> None:
    plan = plan_visual_analysis(_inventory(), max_total_frames=24, per_batch_images=8, region="BRAIN")
    assert all(len(b) <= 8 for b in plan.batches)


def test_region_guide_is_spine_specific() -> None:
    spine = region_guide("THORACOLUMBAR")
    assert "SPINAL_CORD_INTRAMEDULLARY_LESION" in spine and "ventrikül" in spine  # told NOT to use brain terms
    assert region_guide("BRAIN") != spine
    assert region_guide("THORAX") == ""


def _case() -> CaseRecord:
    return CaseRecord(
        case_id="c1",
        patient_name="x",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.THORACOLUMBAR,
    )


def _finding(code: str, desc: str = "d") -> Finding:
    return Finding(
        finding_id=f"f-{code}",
        finding_code=code,
        description=desc,
        anatomical_location="THORACOLUMBAR",
        finding_status=FindingStatus.UNCERTAIN,
        source_model="vlm",
        source_model_version="1",
        requires_review=True,
        evidence_references=[],
        synthetic=False,
    )


def _sent() -> list[SentFrame]:
    return [
        SentFrame(index=1, png=b"x", sop_instance_uid="1", series_instance_uid="s", instance_number=1,
                  frame_index=0, series_description="Torakal t2_tse_sag", is_localizer=False)
    ]


def test_suspected_checklist_item_becomes_finding_when_batch_had_only_quality() -> None:
    items = [
        SystematicReviewItem(region="Spinal kord (çap, sinyal)", status="abnormality_suspected",
                             note="Torakolomber geçişte kord içi sinyal düzensizliği", source_image_index=1),
        SystematicReviewItem(region="Disk aralıkları", status="no_abnormality_seen", note="ok", source_image_index=1),
    ]
    out = findings_from_suspected_review(
        _case(), items, [_finding("TECH_QUALITY")], sent=_sent(), batch_index=0, model_id="vlm", version="1"
    )
    assert len(out) == 1
    assert out[0].finding_code == SUSPECTED_REVIEW_CODE
    assert "kord içi sinyal" in out[0].description


def test_no_duplicate_when_batch_already_has_a_real_finding() -> None:
    items = [SystematicReviewItem(region="Spinal kord", status="abnormality_suspected", note="x", source_image_index=1)]
    out = findings_from_suspected_review(
        _case(), items, [_finding("SPINAL_CORD_INTRAMEDULLARY_LESION")], sent=_sent(), batch_index=0,
        model_id="vlm", version="1",
    )
    assert out == []


def test_quality_findings_leave_when_real_ones_exist() -> None:
    real, notes = split_technique_findings([_finding("IMAGE-QUALITY", "kalite iyi"), _finding("SPINAL_CORD_SWELLING")])
    assert [f.finding_code for f in real] == ["SPINAL_CORD_SWELLING"]
    assert notes == ["Teknik: kalite iyi"]


def test_quality_findings_stay_when_alone() -> None:
    real, notes = split_technique_findings([_finding("IMAGE-QUALITY")])
    assert len(real) == 1 and notes == []


def test_zero_quota_is_detected() -> None:
    from app.models.vlm_vision import _quota_is_zero

    assert _quota_is_zero("Quota exceeded for metric: free_tier_requests, limit: 0, model: gemini-pro")
    assert not _quota_is_zero("This model is currently experiencing high demand.")
    assert not _quota_is_zero("limit: 10, retry in 20s")
