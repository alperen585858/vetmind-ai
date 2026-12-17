"""Real DICOM pixels for the tiny XR trainer (offline, never part of the running service).

The training export (``backend/app/ml/training_export.py``) names images by
``study_instance_uid`` / ``sop_instance_uid`` / ``frame_index`` and carries no file
path. This module finds those images in a folder of ``.dcm`` files copied to the
training machine (``--dicom-root``) and turns each one into a fixed-size float
array in ``[0, 1]`` shaped ``(1, H, W)``.

Only numpy and pydicom are needed: torch stays in the trainer. Files that cannot
be read or decoded (encrypted quarantine blobs, compressed transfer syntaxes
without a decoder, no pixel data) are skipped and reported by evidence id and
reason, never by path or patient name, so the report can be kept with a run.
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

DEFAULT_SIZE = 64
# Percentile window: robust to burned-in text and a few hot pixels.
LOW_PCT, HIGH_PCT = 1.0, 99.0


@dataclass
class Skipped:
    """One image the loader left out, with a reason a person can act on."""

    image_key: str
    evidence_ids: list[str]
    reason: str

    def as_dict(self) -> dict[str, Any]:
        return {"image_key": self.image_key, "evidence_ids": self.evidence_ids, "reason": self.reason}


@dataclass
class DicomIndex:
    """``(study_uid, sop_uid)`` → file, built by reading headers only."""

    files: dict[tuple[str, str], Path] = field(default_factory=dict)
    by_sop: dict[str, list[Path]] = field(default_factory=dict)
    unreadable: int = 0
    duplicates: int = 0

    def lookup(self, study_uid: str | None, sop_uid: str) -> Path | None:
        if study_uid:
            hit = self.files.get((study_uid, sop_uid))
            if hit is not None:
                return hit
        paths = self.by_sop.get(sop_uid) or []
        # Without a study UID a SOP UID is only trusted when it is unique on disk.
        return paths[0] if len(paths) == 1 else None


def _iter_candidates(root: Path) -> Iterator[Path]:
    for path in sorted(root.rglob("*")):
        if path.is_file() and not path.is_symlink():
            yield path


def build_index(root: Path | str) -> DicomIndex:
    """Scan ``root`` once; non-DICOM and unreadable files are counted, not raised."""
    import pydicom
    from pydicom.errors import InvalidDicomError

    base = Path(root)
    if not base.is_dir():
        raise FileNotFoundError(f"DICOM root is not a directory: {base}")
    index = DicomIndex()
    for path in _iter_candidates(base):
        try:
            ds = pydicom.dcmread(str(path), stop_before_pixels=True)
        except (InvalidDicomError, OSError, ValueError, EOFError, AttributeError):
            index.unreadable += 1
            continue
        sop = str(getattr(ds, "SOPInstanceUID", "") or "").strip()
        study = str(getattr(ds, "StudyInstanceUID", "") or "").strip()
        if not sop:
            index.unreadable += 1
            continue
        key = (study, sop)
        if key in index.files:
            index.duplicates += 1
            continue
        index.files[key] = path
        index.by_sop.setdefault(sop, []).append(path)
    return index


def _resize(img: np.ndarray, size: int) -> np.ndarray:
    """Nearest-neighbour resize to ``size`` x ``size`` (no extra dependency)."""
    h, w = img.shape
    rows = np.minimum((np.arange(size) * h / size).astype(np.int64), h - 1)
    cols = np.minimum((np.arange(size) * w / size).astype(np.int64), w - 1)
    return img[np.ix_(rows, cols)]


def decode_chw(path: Path | str, *, frame_index: int = 0, size: int = DEFAULT_SIZE) -> np.ndarray:
    """Read one frame as ``float32 (1, size, size)`` in ``[0, 1]``.

    Applies rescale slope/intercept, inverts MONOCHROME1 so bone is bright in every
    image, then windows at the 1st/99th percentile. Raises on anything it cannot
    turn into a single grey image; the caller decides to skip.
    """
    import pydicom

    ds = pydicom.dcmread(str(path))
    if "PixelData" not in ds:
        raise ValueError("no_pixel_data")
    photometric = str(getattr(ds, "PhotometricInterpretation", "MONOCHROME2") or "MONOCHROME2").upper()
    if photometric not in ("MONOCHROME1", "MONOCHROME2"):
        raise ValueError(f"unsupported_photometric:{photometric}")
    arr = np.asarray(ds.pixel_array, dtype=np.float32)
    frames = int(getattr(ds, "NumberOfFrames", 1) or 1)
    if frames > 1 or arr.ndim == 3:
        if arr.ndim != 3:
            raise ValueError("unexpected_frame_shape")
        if not 0 <= frame_index < arr.shape[0]:
            raise IndexError("frame_index_out_of_range")
        arr = arr[frame_index]
    elif frame_index not in (0, None):
        raise IndexError("frame_index_out_of_range")
    if arr.ndim != 2 or arr.size == 0:
        raise ValueError("unexpected_pixel_shape")
    slope = float(getattr(ds, "RescaleSlope", 1) or 1)
    intercept = float(getattr(ds, "RescaleIntercept", 0) or 0)
    arr = arr * slope + intercept
    lo, hi = np.percentile(arr, [LOW_PCT, HIGH_PCT])
    if not np.isfinite(lo) or not np.isfinite(hi):
        raise ValueError("non_finite_pixels")
    if hi <= lo:
        out = np.zeros_like(arr)
    else:
        out = np.clip((arr - lo) / (hi - lo), 0.0, 1.0)
    if photometric == "MONOCHROME1":
        out = 1.0 - out
    return _resize(out, size)[None, :, :].astype(np.float32)


def _reason(exc: BaseException) -> str:
    text = str(exc)
    # Our own reasons are short tokens; anything else is reduced to its class name so
    # no path or header value ends up in the report.
    if text and text.replace("_", "").replace(":", "").replace("-", "").isalnum() and len(text) <= 60:
        return text
    return type(exc).__name__


def load_images(
    images: Iterable[dict[str, Any]],
    index: DicomIndex,
    *,
    size: int = DEFAULT_SIZE,
) -> tuple[list[tuple[dict[str, Any], np.ndarray]], list[Skipped]]:
    """Decode the pixels of each grouped image; return (kept, skipped).

    ``images`` are the dicts the trainer builds per image; each needs ``key`` and
    the ``ref`` the trainer attached: ``study_uid``, ``sop_uid``, ``frame_index``
    and ``evidence_ids``.
    """
    kept: list[tuple[dict[str, Any], np.ndarray]] = []
    skipped: list[Skipped] = []
    for im in images:
        ref = im.get("ref") or {}
        evidence = sorted(str(e) for e in ref.get("evidence_ids") or [] if e)
        sop = str(ref.get("sop_uid") or "").strip()
        if not sop:
            skipped.append(Skipped(im["key"], evidence, "no_sop_instance_uid"))
            continue
        path = index.lookup(str(ref.get("study_uid") or "").strip() or None, sop)
        if path is None:
            skipped.append(Skipped(im["key"], evidence, "file_not_found"))
            continue
        try:
            chw = decode_chw(path, frame_index=int(ref.get("frame_index") or 0), size=size)
        except Exception as exc:  # noqa: BLE001 - every failure is reported, none stops the run
            skipped.append(Skipped(im["key"], evidence, _reason(exc)))
            continue
        kept.append((im, chw))
    return kept, skipped
