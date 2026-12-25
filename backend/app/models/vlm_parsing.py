"""Pure helpers for the VLM vision adapter: code normalisation, dedupe, JSON / image sniffing."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from io import BytesIO
from typing import Any

from pydicom import dcmread
from pydicom.errors import InvalidDicomError

from app.models.interfaces import ImagingAdapterError
from app.models.ontology import (
    canonicalize_finding_code,
    is_known_finding_code,
    is_technique_code,
)
from app.models.reading_consistency import applied_field_values, check_readings
from app.models.structured_readings import field_values
from app.models.vlm_grounding import (
    SentFrame,
)
from app.schemas.enums import FindingStatus
from app.schemas.findings import Finding

_VALID_FINDING_STATUS = {s.value for s in FindingStatus}
_VLM_MAX_EDGE = 1024

# Merge keeps the *more uncertain* status (never upgrade certainty across batches).
_STATUS_UNCERTAINTY_RANK = {
    FindingStatus.SUSPECTED: 0,
    FindingStatus.POSSIBLE: 1,
    FindingStatus.NOT_ASSESSED: 2,
    FindingStatus.UNCERTAIN: 3,
}


class VlmUnreadableAnswerError(ImagingAdapterError):
    """The model answered, but with nothing that can be read (empty, cut off, not JSON)."""


def _normalize_vlm_code(raw: str) -> tuple[str, bool]:
    """Return (canonical_code, was_unknown). Unknown free-form → VLM-UNSPECIFIED."""
    code = canonicalize_finding_code(raw)
    if is_known_finding_code(code) or is_technique_code(code):
        return code, False
    # Keep structured clinical-ish tokens not yet in ontology; reject free prose codes.
    upper = (raw or "").strip().upper().replace("_", "-")
    if re.search(
        r"(MASS|LESION|TUMOR|TUMOUR|HEMOR|EDEMA|INFARCT|HERNIA|FRACTURE|NODULE|CYST|"
        r"VENTRICLE|HYDROCEPHAL|PARENCHYM|IVDD|MENINGIOMA|CORD|MYEL|INTRAMEDULL|COMPRESS|"
        r"STENOSIS|SWELL|ENHANC|BLADDER|EXTRUSION|DISC)",
        upper,
    ):
        return canonicalize_finding_code(raw) if raw.strip() else "VLM-UNSPECIFIED", False
    return "VLM-UNSPECIFIED", True


def dedupe_key(f: Finding) -> tuple[str, str, str]:
    """Findings of different batches with the same key are one finding (see ``_dedupe_findings``)."""
    loc = "" if is_technique_code(f.finding_code) else (f.anatomical_location or "").strip().lower()
    return f.finding_code.strip().upper(), loc, f.laterality if loc else ""


def _dedupe_findings(findings: list[Finding], into: dict[str, str] | None = None) -> list[Finding]:
    """Merge duplicate code+location+side across batches; keep evidence refs.

    Technique codes (e.g. IMAGE-QUALITY) collapse to a single entry regardless of
    location. Status merge never upgrades certainty. Answers with reading fields merge only when
    their four fields are the same and the merged finding reads exactly as each of them did
    (the longer text is kept, and it must not change a reading); otherwise both stay, so the
    cross-slice check sees each. ``into`` receives, per answer, the id of the finding it went to.
    """
    out: list[Finding] = []
    index: dict[tuple[str, str, str], list[int]] = {}
    for f in findings:
        key = dedupe_key(f)
        kept = index.setdefault(key, [])
        target, merged = None, None
        for n in kept:
            candidate = _merge_pair(out[n], f)
            if candidate is not None:
                target, merged = n, candidate
                break
        if target is None or merged is None:
            kept.append(len(out))
            out.append(f)
            if into is not None:
                into[f.finding_id] = f.finding_id
            continue
        out[target] = merged
        if into is not None:
            into[f.finding_id] = merged.finding_id
    return out


def _merge_pair(prev: Finding, f: Finding) -> Finding | None:
    """``prev`` with ``f`` merged in, or None when answers with reading fields would read
    differently merged (findings without fields merge as they always did)."""
    values_prev, values_f = applied_field_values(prev), applied_field_values(f)
    with_fields = any(v is not None for v in (*values_prev, *values_f))
    if with_fields and values_prev != values_f:
        return None
    refs = list(prev.evidence_references) + [
        r for r in f.evidence_references if r.evidence_id not in {x.evidence_id for x in prev.evidence_references}
    ]
    desc = prev.description if len(prev.description) >= len(f.description) else f.description
    prev_rank = _STATUS_UNCERTAINTY_RANK.get(prev.finding_status, 0)
    new_rank = _STATUS_UNCERTAINTY_RANK.get(f.finding_status, 0)
    status = f.finding_status if new_rank > prev_rank else prev.finding_status
    note = prev.uncertainty_note or f.uncertainty_note
    if new_rank > prev_rank and f.uncertainty_note:
        note = f.uncertainty_note
    merged = prev.model_copy(
        update={
            "description": desc,
            "evidence_references": refs[:8],
            "finding_status": status,
            "uncertainty_note": note,
        }
    )
    # Any field, even one that does not count on either answer, may count on the merged text.
    raw_fields = any(v is not None for v in (*field_values(prev), *field_values(f)))
    if raw_fields and not (check_readings(merged) == check_readings(prev) == check_readings(f)):
        return None
    return merged

# Bump when the prompt or the expected JSON shape changes: part of the batch cache key.
def _review_locus(frame: SentFrame) -> str:
    bits = [f"IMG-{frame.index}"]
    if frame.series_label:
        bits.append(frame.series_label)
    if frame.instance_number is not None:
        bits.append(f"instance #{frame.instance_number}")
    return ", ".join(bits)


@dataclass(frozen=True)
class _ImageCandidate:
    rel: str
    filename: str
    series_description: str | None
    sop_instance_uid: str | None
    series_instance_uid: str | None
    instance_number: int | None
    is_localizer: bool


def _extract_json_object(text: str) -> dict[str, Any]:
    raw = (text or "").strip()
    if not raw:
        raise VlmUnreadableAnswerError("VLM returned empty content.")
    try:
        data = json.loads(raw)
        if isinstance(data, dict):
            return data
    except json.JSONDecodeError:
        pass
    # A cut-off answer has no whole object: report it like any other failed answer, so it is asked again.
    pieces = []
    fence = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", raw, flags=re.DOTALL | re.IGNORECASE)
    if fence:
        pieces.append(fence.group(1))
    start = raw.find("{")
    end = raw.rfind("}")
    if start >= 0 and end > start:
        pieces.append(raw[start : end + 1])
    for piece in pieces:
        try:
            data = json.loads(piece)
        except json.JSONDecodeError:
            continue
        if isinstance(data, dict):
            return data
    raise VlmUnreadableAnswerError("VLM response was not valid JSON.")


def _mime_for(data: bytes) -> str:
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:2] == b"\xff\xd8":
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return "image/png"


def _dicom_frame_count(data: bytes) -> int:
    try:
        ds = dcmread(BytesIO(data), force=True, stop_before_pixels=True)
    except (InvalidDicomError, Exception):
        return 1
    n = int(getattr(ds, "NumberOfFrames", 1) or 1)
    return max(1, n)


def _looks_like_dicom(name: str, data: bytes) -> bool:
    lower = (name or "").lower()
    if lower.endswith((".dcm", ".dicom")):
        return True
    return data[:132].find(b"DICM") >= 0


def _png_size(data: bytes) -> tuple[int, int] | None:
    if data[:8] != b"\x89PNG\r\n\x1a\n" or len(data) < 24:
        return None
    import struct

    w, h = struct.unpack(">II", data[16:24])
    if w <= 0 or h <= 0:
        return None
    return int(w), int(h)
