"""Render radiologist-composed figure specs (level map, A–D panel) from the case's DICOM."""

from __future__ import annotations

from app.imaging.report_figures import (
    PLANE_TR,
    SliceInput,
    format_dicom_date,
    render_level_map,
    render_panel,
)
from app.models.evidence_attach import load_slice_with_header
from app.models.evidence_store import EvidenceArtifactStore
from app.models.vlm_batch_planner import series_plane
from app.schemas.case import CaseRecord
from app.schemas.report import DraftReport, ReportEvidenceFigure, ReportFigureSpec

FIGURE_DISCLAIMER = (
    "Radyolog tarafından işaretlenmiş görsel; seviye etiketleri ve işaretler radyoloğa aittir."
)


class FigureRenderError(ValueError):
    """A slice of the figure could not be loaded from the study."""


def _slice_input(case: CaseRecord, item, *, with_marks: bool) -> SliceInput:  # noqa: ANN001
    loaded = load_slice_with_header(case, item.sop_instance_uid, item.frame_index)
    if loaded is None:
        raise FigureRenderError(f"Slice {item.sop_instance_uid} is not available in this study.")
    pixels, spacing, header = loaded
    series = header.get("series", "")
    crop = item.crop
    return SliceInput(
        pixels=pixels,
        spacing_mm=spacing,
        series=series,
        date=format_dicom_date(header.get("date")),
        plane=PLANE_TR.get(series_plane(series) or "", ""),
        label=item.label,
        crop=(crop.x_min, crop.y_min, crop.x_max, crop.y_max) if crop else None,
        marks=[(m.x, m.y, m.label, m.lesion) for m in item.marks] if with_marks else [],
        arrows=[(a.x, a.y, a.color) for a in item.arrows],
    )


def render_figure_spec(case: CaseRecord, spec: ReportFigureSpec) -> bytes:
    if spec.kind == "level_map":
        return render_level_map([_slice_input(case, it, with_marks=True) for it in spec.items])
    return render_panel([_slice_input(case, it, with_marks=False) for it in spec.items])


_REGION_ORDER = {"C": 0, "T": 1, "L": 2, "S": 3}


def _spine_order(label: str) -> tuple[int, int, int]:
    """Cranial → caudal order for "T13–L1", "L1 gövdesi" (body before the disc caudal to it)."""
    head = label.split()[0].split("–")[0]
    try:
        return (_REGION_ORDER.get(head[0], 9), int(head[1:]), 1 if "–" in label else 0)
    except ValueError:
        return (9, 0, 0)


def default_caption(spec: ReportFigureSpec) -> str:
    if spec.caption.strip():
        return spec.caption.strip()
    if spec.kind == "level_map":
        lesion = sorted(
            dict.fromkeys(m.label for it in spec.items for m in it.marks if m.lesion), key=_spine_order
        )
        base = spec.title.strip().rstrip(".") or "Sagittal seviye haritası"
        return f"{base}; lezyon / bası düzeyleri: {', '.join(lesion)}." if lesion else f"{base}."
    title = spec.title.strip().rstrip(".") or "Transvers kesitler"
    if not any(it.note.strip() for it in spec.items):
        levels = ", ".join(f"{chr(65 + i)}: {it.label}" for i, it in enumerate(spec.items) if it.label)
        return f"{title} ({levels})." if levels else f"{title}."
    parts = []
    for i, it in enumerate(spec.items):
        letter, label, note = chr(65 + i), it.label.strip(), it.note.strip().rstrip(".")
        if label and note:
            parts.append(f"{letter} ({label}): {note}")
        else:
            parts.append(f"{letter}: {note or label}" if (note or label) else letter)
    return f"{title}. {'; '.join(parts)}."


def freeze_figure_specs(case: CaseRecord, draft: DraftReport, *, store: EvidenceArtifactStore) -> DraftReport:
    """Render every spec into the approved report package; figures go before evidence overlays."""
    rendered: list[ReportEvidenceFigure] = []
    for spec in draft.figure_specs:
        try:
            png = render_figure_spec(case, spec)
        except (FigureRenderError, ValueError, OSError) as exc:
            draft.validation_warnings = [
                *draft.validation_warnings,
                f"Rapor görseli '{spec.figure_id}' oluşturulamadı: {exc}",
            ]
            continue
        art = store.write_bytes(
            case.case_id,
            f"fig-{spec.figure_id}",
            filename="figure.png",
            data=png,
            working=False,
            report_version=int(draft.version),
        )
        rendered.append(
            ReportEvidenceFigure(
                finding_id="",
                evidence_id=f"fig-{spec.figure_id}",
                origin="vet_manual",
                overlay_ref=art.relative_path,
                overlay_content_sha256=art.content_sha256,
                caption=default_caption(spec),
                disclaimer=FIGURE_DISCLAIMER,
                sop_instance_uid=spec.items[0].sop_instance_uid,
                frame_index=spec.items[0].frame_index,
            )
        )
    draft.evidence_figures = [*rendered, *[f for f in draft.evidence_figures if not f.evidence_id.startswith("fig-")]]
    return draft
