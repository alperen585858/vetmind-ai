"""Radiologist-composed report figures: level map + A–D panel, saved on the draft, frozen at approve."""

from __future__ import annotations

from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from pydantic import ValidationError

from app.imaging.report_figures import (
    LESION,
    SliceInput,
    _spread,
    format_dicom_date,
    render_level_map,
    render_panel,
)
from app.models.evidence_store import EvidenceArtifactStore
from app.schemas.report import ReportFigureSpec
from app.services import report_figures as svc
from tests.conftest import make_payload


def _slice(**kw) -> SliceInput:
    yy, xx = np.mgrid[0:200, 0:120]
    return SliceInput(pixels=(xx + yy).astype(np.float32), spacing_mm=(0.5, 0.5), **kw)


def _img(png: bytes) -> np.ndarray:
    return np.asarray(Image.open(BytesIO(png)).convert("RGB"))


def test_level_map_draws_red_lesion_labels_and_legend() -> None:
    sl = _slice(series="t2_tse_sag", date="28.11.2026", plane="sagittal",
                marks=[(60, 50, "T13–L1", True), (60, 120, "L3–L4", False)])
    out = _img(render_level_map([sl]))
    red = np.all(np.abs(out.astype(int) - np.array(LESION)) < 12, axis=-1)
    assert red.sum() > 200  # lesion pill + dot + leader line
    assert out.shape[0] > 900  # rendered at reading size


def test_level_map_two_slices_side_by_side_and_limits() -> None:
    one = _img(render_level_map([_slice()]))
    two = _img(render_level_map([_slice(), _slice()]))
    assert two.shape[1] > one.shape[1] * 1.8
    with pytest.raises(ValueError):
        render_level_map([_slice()] * 3)


def test_panel_letters_cells() -> None:
    out = _img(render_panel([_slice(label="L2", plane="transvers")] * 4))
    assert out.shape[1] > 4 * 380
    with pytest.raises(ValueError):
        render_panel([])


def test_label_spread_keeps_order_and_gap() -> None:
    ys = _spread([10, 12, 13, 500], gap=28, top=16, bottom=480)
    assert ys == sorted(ys)
    assert all(b - a >= 28 for a, b in zip(ys, ys[1:]))
    assert ys[-1] <= 480


def test_dicom_date_format() -> None:
    assert format_dicom_date("20261128") == "28.11.2026"
    assert format_dicom_date("") == ""


def _spec(kind: str = "level_map", n: int = 1) -> ReportFigureSpec:
    return ReportFigureSpec(
        figure_id="f1",
        kind=kind,
        items=[{"sop_instance_uid": f"1.2.{i}", "marks": [{"x": 5, "y": 5, "label": "L1–L2", "lesion": True}]} for i in range(n)],
    )


def test_spec_validation() -> None:
    with pytest.raises(ValidationError):
        _spec("level_map", 3)
    assert len(_spec("panel", 4).items) == 4
    with pytest.raises(ValidationError):
        ReportFigureSpec(figure_id="bad id!", kind="panel", items=[{"sop_instance_uid": "1"}])


def test_freeze_renders_specs_before_evidence(monkeypatch, tmp_path: Path) -> None:
    from app.schemas.report import ReportEvidenceFigure

    monkeypatch.setattr(
        svc,
        "load_slice_with_header",
        lambda case, sop, frame: (np.ones((64, 64), np.float32), (0.5, 0.5), {"series": "t2_tse_sag", "date": "20261128"}),
    )

    class _Case:
        case_id = "case-x"

    class _Draft:
        version = 1
        figure_specs = [_spec("level_map"), _spec("panel", 2).model_copy(update={"figure_id": "f2"})]
        validation_warnings: list[str] = []
        evidence_figures = [ReportEvidenceFigure(finding_id="F", evidence_id="ev1", overlay_ref="x.png")]

    draft = svc.freeze_figure_specs(_Case(), _Draft(), store=EvidenceArtifactStore(tmp_path))
    ids = [f.evidence_id for f in draft.evidence_figures]
    assert ids == ["fig-f1", "fig-f2", "ev1"]
    assert "lezyon / bası düzeyleri: L1–L2" in draft.evidence_figures[0].caption
    assert (tmp_path / draft.evidence_figures[0].overlay_ref).is_file()


def test_freeze_reports_missing_slice(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setattr(svc, "load_slice_with_header", lambda case, sop, frame: None)

    class _Case:
        case_id = "case-y"

    class _Draft:
        version = 1
        figure_specs = [_spec()]
        validation_warnings: list[str] = []
        evidence_figures: list = []

    draft = svc.freeze_figure_specs(_Case(), _Draft(), store=EvidenceArtifactStore(tmp_path))
    assert draft.evidence_figures == []
    assert any("oluşturulamadı" in w for w in draft.validation_warnings)


def test_api_rejects_unknown_slices_and_accepts_empty(client: TestClient) -> None:
    case_id = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
    client.post(f"/api/v1/cases/{case_id}/analyze")
    bad = client.put(f"/api/v1/cases/{case_id}/report/figures", json={"specs": [_spec().model_dump(mode="json")]})
    assert bad.status_code == 422
    ok = client.put(f"/api/v1/cases/{case_id}/report/figures", json={"specs": []})
    assert ok.status_code == 200, ok.text
    assert ok.json()["figure_specs"] == []
    prev = client.post(f"/api/v1/cases/{case_id}/report/figures/preview", json=_spec().model_dump(mode="json"))
    assert prev.status_code == 422


def test_panel_draws_arrows_in_their_colour() -> None:
    from app.imaging.report_figures import ARROW_COLORS

    yellow = np.array(ARROW_COLORS["yellow"])
    plain = _img(render_panel([_slice()]))
    marked = _img(render_panel([_slice(arrows=[(60, 100, "yellow")])]))
    hits = lambda img: np.all(np.abs(img.astype(int) - yellow) < 20, axis=-1).sum()  # noqa: E731
    assert hits(plain) == 0 and hits(marked) > 60


def test_level_map_draws_arrows_too() -> None:
    from app.imaging.report_figures import ARROW_COLORS

    cyan = np.array(ARROW_COLORS["cyan"])
    out = _img(render_level_map([_slice(arrows=[(60, 100, "cyan")])]))
    assert np.all(np.abs(out.astype(int) - cyan) < 20, axis=-1).sum() > 60


def test_panel_caption_uses_title_and_per_image_notes() -> None:
    spec = ReportFigureSpec.model_validate({
        "figure_id": "panel2", "kind": "panel", "title": "T2A transvers görüntüler",
        "items": [
            {"sop_instance_uid": "a", "label": "T9–T10", "note": "olağan omurilik ve BOS halkası"},
            {"sop_instance_uid": "b", "label": "L2", "note": "omurilik içi sinyal artışı.",
             "arrows": [{"x": 3, "y": 4}]},
            {"sop_instance_uid": "c", "note": "sinyal artışının sınırı belirsiz"},
        ],
    })
    assert svc.default_caption(spec) == (
        "T2A transvers görüntüler. A (T9–T10): olağan omurilik ve BOS halkası; "
        "B (L2): omurilik içi sinyal artışı; C: sinyal artışının sınırı belirsiz."
    )
    assert spec.items[1].arrows[0].color == "yellow"


def test_panel_caption_without_notes_keeps_level_list() -> None:
    spec = ReportFigureSpec.model_validate({
        "figure_id": "panel", "kind": "panel",
        "items": [{"sop_instance_uid": "a", "label": "T12–T13"}, {"sop_instance_uid": "b", "label": "L1"}],
    })
    assert svc.default_caption(spec) == "Transvers kesitler (A: T12–T13, B: L1)."


def test_arrow_limits() -> None:
    with pytest.raises(ValidationError):
        ReportFigureSpec.model_validate({
            "figure_id": "p", "kind": "panel",
            "items": [{"sop_instance_uid": "a", "arrows": [{"x": 1, "y": 1}] * 9}],
        })
    with pytest.raises(ValidationError):
        ReportFigureSpec.model_validate({
            "figure_id": "p", "kind": "panel",
            "items": [{"sop_instance_uid": "a", "arrows": [{"x": 1, "y": 1, "color": "pink"}]}],
        })
