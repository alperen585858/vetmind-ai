"""Image check: does a finding's stated side match where its marked region lies on the image?

The image model may say "left" while the box it drew is on the patient's right. The text checks
cannot see that — they compare the draft with the findings, and the findings agree with
themselves. Here the box position and the DICOM orientation decide (``app.imaging.laterality``):
metadata only, so it adds no measurable time to an analysis.
"""

from __future__ import annotations

from typing import Any

from app.imaging.evidence_renderer import native_bbox_from_evidence
from app.imaging.laterality import side_of_box
from app.llm.consistency import finding_sides
from app.schemas.findings import Finding, StructuredFindings

_SIDE_EN = {"LEFT": "left", "RIGHT": "right"}


def stated_side(f: Finding) -> str | None:
    """LEFT / RIGHT the finding claims: its laterality field, else one side named in its text."""
    if f.laterality in _SIDE_EN:
        return f.laterality
    sides = finding_sides(f)
    return next(iter(sides)).upper() if len(sides) == 1 else None


def _frames(case: object) -> dict[str, Any]:
    model_input = getattr(case, "model_input", None)
    if model_input is None:
        return {}
    return {fr.sop_instance_uid: fr for s in model_input.series for fr in s.frames if fr.sop_instance_uid}


def image_side_mismatches(findings: StructuredFindings | None, case: object | None) -> list[tuple[Finding, str, str]]:
    """(finding, stated side, side of its box) for every finding whose boxes all sit on the other side."""
    if findings is None or case is None:
        return []
    frames = _frames(case)
    if not frames:
        return []
    out: list[tuple[Finding, str, str]] = []
    for f in findings.findings:
        said = stated_side(f)
        if said is None:
            continue
        seen = set()
        for ev in f.evidence_references:
            if ev.bbox is None or ev.review_status == "rejected":
                continue
            fr = frames.get(ev.sop_instance_uid or "")
            if fr is None:
                continue
            side = side_of_box(
                fr.image_orientation_patient,
                columns=fr.columns,
                rows=fr.rows,
                box=native_bbox_from_evidence(ev.bbox),
            )
            if side:
                seen.add(side)
        # Only a clear contradiction counts: every box with a known side is on the other side.
        if seen and said not in seen:
            out.append((f, said, next(iter(seen))))
    return out


def check_image_sides(
    findings: StructuredFindings | None, case: object | None, citation_map: dict[str, str] | None = None
) -> list[str]:
    """Warnings in the validator's English style (parsed into Turkish by the frontend). Findings are
    named by the draft's own [F#] alias when the draft has one."""
    alias = {f.finding_id: f"F{i}" for i, f in enumerate(findings.findings, 1)} if findings else {}
    alias.update({fid: a for a, fid in (citation_map or {}).items() if a.startswith("F")})
    return [
        f"Image check: finding {alias.get(f.finding_id, f.finding_id)} says {_SIDE_EN[said]} but its marked "
        f"region is on the patient's {_SIDE_EN[seen]} side of the image (DICOM orientation) — verify on the images."
        for f, said, seen in image_side_mismatches(findings, case)
    ]
