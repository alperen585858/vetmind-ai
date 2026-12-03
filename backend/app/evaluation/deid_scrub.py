"""De-identify a delivered case folder into a new folder (originals are never modified).

Pairs with ``deid_check``: the same ``IDENTITY_TAGS`` are removed here and looked for there,
so a scrubbed copy should check clean. Like ``app/dicom/anonymize.py`` this is a scrub, not
certified de-identification (Supplement 142): UIDs are kept (series grouping needs them) and
burned-in text in the pixels is not touched — look at a few images.

- PatientName / PatientID become ``ANON`` (type-2 tags stay present); every other identity
  tag and all private tags are removed.
- Patient age is kept: when PatientAge is empty it is computed from the birth date and the
  study date before the birth date goes.
- Case folders get neutral codes (``vaka_01`` …). The code -> original-folder map is written
  next to the ORIGINAL delivery, never into the de-identified copy.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

from pydicom import dcmread
from pydicom.dataset import Dataset

from app.evaluation.deid_check import IDENTITY_TAGS, _is_dicom

KEEP_AS_ANON = frozenset({"PatientName", "PatientID"})
CODE_MAP_NAME = "vaka_kodlari.json"


@dataclass
class ScrubSummary:
    cases: dict[str, int] = field(default_factory=dict)  # code -> DICOM files written
    skipped: list[str] = field(default_factory=list)  # non-DICOM files left out
    code_map_path: Path | None = None


def age_from_dates(ds: Dataset) -> str | None:
    """DICOM AS age (e.g. ``005Y``, ``018M``) from birth + study date, if PatientAge is empty."""
    if str(ds.get("PatientAge", "") or "").strip():
        return None
    birth = str(ds.get("PatientBirthDate", "") or "").strip()
    seen = str(ds.get("StudyDate", "") or ds.get("SeriesDate", "") or "").strip()
    try:
        b, s = datetime.strptime(birth, "%Y%m%d"), datetime.strptime(seen, "%Y%m%d")
    except ValueError:
        return None
    months = (s.year - b.year) * 12 + (s.month - b.month) - (s.day < b.day)
    if months < 0:
        return None
    return f"{months // 12:03d}Y" if months >= 24 else f"{months:03d}M"


def scrub_dataset(ds: Dataset) -> Dataset:
    age = age_from_dates(ds)
    if age:
        ds.PatientAge = age
    for tag in IDENTITY_TAGS:
        if tag in ds:
            if tag in KEEP_AS_ANON:
                setattr(ds, tag, "ANON")
            else:
                delattr(ds, tag)
    ds.remove_private_tags()
    ds.PatientIdentityRemoved = "YES"
    ds.DeidentificationMethod = "VetMind scrub: identity tags and private tags removed"
    return ds


def scrub_tree(src_root: Path, dst_root: Path, *, prefix: str = "vaka") -> ScrubSummary:
    """Copy every case folder (first level under ``src_root``) to ``dst_root/<prefix>_NN``."""
    src_root, dst_root = Path(src_root), Path(dst_root)
    if dst_root.exists() and any(dst_root.iterdir()):
        raise FileExistsError(f"{dst_root} is not empty")
    if dst_root.resolve().is_relative_to(src_root.resolve()):
        raise ValueError("Write the de-identified copy outside the delivery folder.")
    summary = ScrubSummary()
    mapping: dict[str, str] = {}
    case_dirs = sorted(p for p in src_root.iterdir() if p.is_dir())
    for i, case in enumerate(case_dirs, 1):
        code = f"{prefix}_{i:02d}"
        mapping[code] = case.name
        written = 0
        for path in sorted(p for p in case.rglob("*") if p.is_file()):
            if not _is_dicom(path):
                summary.skipped.append(str(path.relative_to(src_root)))
                continue
            out = dst_root / code / path.relative_to(case)
            out.parent.mkdir(parents=True, exist_ok=True)
            scrub_dataset(dcmread(path)).save_as(out)
            written += 1
        summary.cases[code] = written
    summary.code_map_path = src_root / CODE_MAP_NAME
    summary.code_map_path.write_text(json.dumps(mapping, ensure_ascii=False, indent=2), encoding="utf-8")
    return summary
