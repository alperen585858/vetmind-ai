"""Stage B planning — allocate a visual-analysis budget across series honestly.

Never marks unselected frames as analyzed. Prefer non-localizer series; ensure each
eligible series gets at least a few frames when budget allows; sample evenly within
a series. Multi-frame objects are already expanded into InventoryFrame rows.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.models.study_inventory import InventoryFrame, StudyInventory, evenly_pick
from app.schemas.analysis_coverage import AnalysisCoverage, SeriesCoverage


@dataclass
class AnalysisPlan:
    frames: list[InventoryFrame]
    coverage: AnalysisCoverage
    batches: list[list[InventoryFrame]]

    @property
    def planned_count(self) -> int:
        return len(self.frames)


def _frame_key(f: InventoryFrame) -> tuple:
    return (f.quarantine_rel, f.frame_index, f.sop_instance_uid or "")


def _allocate_per_series(series_frames: list[InventoryFrame], quota: int) -> list[InventoryFrame]:
    if quota <= 0 or not series_frames:
        return []
    ordered = sorted(
        series_frames,
        key=lambda f: (
            f.instance_number is None,
            f.instance_number or 0,
            f.frame_index,
            f.sop_instance_uid or "",
        ),
    )
    return evenly_pick(ordered, quota)


def _series_key(f: InventoryFrame) -> str:
    return f.series_instance_uid or f"file:{f.quarantine_rel}"


_SPINE_REGIONS = {"THORACOLUMBAR", "CERVICAL"}
_SAG = re.compile(r"(?<![A-Z])SAG")
_TRA = re.compile(r"(?<![A-Z])(TRA|TRANS|AX|AXIAL)(?![A-Z]{2,})")
_COR = re.compile(r"(?<![A-Z])COR")


def series_plane(description: str | None) -> str | None:
    """sag | tra | cor from the series name ("Lumbal t2_tse_sag", "AX T2"), else None."""
    up = (description or "").upper().replace("_", " ")
    if _SAG.search(up):
        return "sag"
    if _COR.search(up):
        return "cor"
    if _TRA.search(up):
        return "tra"
    return None


def spine_series_rank(frames: list[InventoryFrame]) -> int:
    """Reading order for a spine MR: lower comes first.

    Sagittal T2 / STIR show a cord lesion's length and level best, then sagittal post-contrast
    T1; transverse slices follow to show what the cord looks like in cross-section.
    """
    f = frames[0]
    plane = series_plane(f.series_description)
    seq = f.mr_sequence
    label = seq.label if seq is not None else None
    contrast = bool(seq.contrast) if seq is not None else False
    if plane == "sag" and label in {"T2", "STIR"}:
        return 0
    if plane == "sag" and label == "T1" and contrast:
        return 1
    if plane == "tra" and label in {"T2", "STIR"}:
        return 2
    if plane == "sag":
        return 3
    if plane == "tra" and contrast:
        return 4
    if plane == "tra":
        return 5
    return 6


def _ordered(frames: list[InventoryFrame]) -> list[InventoryFrame]:
    return sorted(
        frames,
        key=lambda f: (f.instance_number is None, f.instance_number or 0, f.frame_index, f.sop_instance_uid or ""),
    )


def _central(frames: list[InventoryFrame], n: int) -> list[InventoryFrame]:
    """The n middle slices in order: on a sagittal series the cord sits near the midline."""
    if len(frames) <= n:
        return frames
    start = (len(frames) - n) // 2
    return frames[start : start + n]


def _plan_spine(
    series_items: list[tuple[str, list[InventoryFrame]]], *, max_total_frames: int, per_batch_images: int
) -> tuple[list[InventoryFrame], list[list[InventoryFrame]]]:
    """One batch per series, best series first, so the model reads each series as a stack."""
    planned: list[InventoryFrame] = []
    batches: list[list[InventoryFrame]] = []
    remaining = max_total_frames
    for _key, frames in sorted(series_items, key=lambda kv: spine_series_rank(kv[1])):
        if remaining <= 0:
            break
        ordered = _ordered(frames)
        take = min(per_batch_images, remaining)
        if series_plane(ordered[0].series_description) == "sag":
            chosen = _central(ordered, take)
        else:
            chosen = evenly_pick(ordered, take)
        if not chosen:
            continue
        planned.extend(chosen)
        batches.append(chosen)
        remaining -= len(chosen)
    return planned, batches


def plan_visual_analysis(
    inventory: StudyInventory,
    *,
    max_total_frames: int,
    per_batch_images: int,
    include_localizers: bool = False,
    region: str | None = None,
) -> AnalysisPlan:
    max_total_frames = max(1, int(max_total_frames))
    per_batch_images = max(1, min(int(per_batch_images), 12))

    coverage = inventory.coverage_skeleton(
        per_batch_image_cap=per_batch_images,
        total_frame_budget=max_total_frames,
        include_localizers=include_localizers,
    )

    eligible = [f for f in inventory.frames if include_localizers or not f.is_localizer]
    used_localizer_fallback = False
    if not eligible and inventory.frames:
        eligible = list(inventory.frames)
        used_localizer_fallback = True
        coverage = coverage.model_copy(update={"include_localizers": True})

    groups: dict[str, list[InventoryFrame]] = {}
    for fr in eligible:
        groups.setdefault(_series_key(fr), []).append(fr)
    series_items = list(groups.items())
    n_series = max(1, len(series_items))

    if (region or "").upper() in _SPINE_REGIONS and series_items:
        planned_spine, spine_batches = _plan_spine(
            series_items, max_total_frames=max_total_frames, per_batch_images=per_batch_images
        )
        return _finish(inventory, coverage, series_items, planned_spine, spine_batches,
                       include_localizers or used_localizer_fallback)

    floor = 0
    if max_total_frames >= n_series:
        floor = min(3, max(1, max_total_frames // n_series))

    planned: list[InventoryFrame] = []
    remaining = max_total_frames
    planned_keys: set[tuple] = set()

    def _add(frames: list[InventoryFrame]) -> None:
        nonlocal remaining
        for fr in frames:
            k = _frame_key(fr)
            if k in planned_keys or remaining <= 0:
                continue
            planned.append(fr)
            planned_keys.add(k)
            remaining -= 1

    for _key, frames in series_items:
        if remaining <= 0:
            break
        _add(_allocate_per_series(frames, min(floor, len(frames), remaining)))

    if remaining > 0:
        total_size = sum(len(frames) for _, frames in series_items) or 1
        for _key, frames in series_items:
            if remaining <= 0:
                break
            left = [f for f in frames if _frame_key(f) not in planned_keys]
            share = max(1, int(round(max_total_frames * (len(frames) / total_size))))
            # Only use remaining budget for this share.
            take = min(share, len(left), remaining)
            _add(_allocate_per_series(left, take))

    planned = planned[:max_total_frames]
    batches: list[list[InventoryFrame]] = [
        planned[i : i + per_batch_images] for i in range(0, len(planned), per_batch_images)
    ] if planned else []
    return _finish(inventory, coverage, series_items, planned, batches,
                   include_localizers or used_localizer_fallback)


def _finish(
    inventory: StudyInventory,
    coverage: AnalysisCoverage,
    series_items: list[tuple[str, list[InventoryFrame]]],
    planned: list[InventoryFrame],
    batches: list[list[InventoryFrame]],
    include_localizers: bool,
) -> AnalysisPlan:
    new_series: list[SeriesCoverage] = []
    for sc in coverage.series:
        count = 0
        for fr in planned:
            if sc.series_instance_uid and fr.series_instance_uid == sc.series_instance_uid:
                count += 1
            elif (
                not sc.series_instance_uid
                and fr.series_description == sc.series_description
                and (fr.series_instance_uid is None)
            ):
                count += 1
        new_series.append(sc.model_copy(update={"frames_planned": count}))

    # If series list empty but we planned file-only frames, synthesize coverage rows.
    if not new_series and planned:
        for key, frames in series_items:
            count = sum(1 for fr in planned if _series_key(fr) == key)
            new_series.append(
                SeriesCoverage(
                    series_instance_uid=None if key.startswith("file:") else key,
                    series_description=frames[0].series_description,
                    is_localizer=all(f.is_localizer for f in frames),
                    frames_detected=len(frames),
                    frames_planned=count,
                )
            )

    coverage = coverage.model_copy(
        update={
            "frames_planned": len(planned),
            "series": new_series,
            "batches_total": len(batches),
            "include_localizers": include_localizers,
        }
    )
    return AnalysisPlan(frames=planned, coverage=coverage, batches=batches)
