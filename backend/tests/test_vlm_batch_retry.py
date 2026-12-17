"""Batches that fail on a provider overload are retried after a cooldown and counted once."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

from app.models.interfaces import ImagingAdapterError
from app.models.vlm_vision import OpenAiCompatibleVlmVisionModel
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, Modality, Species
from app.schemas.model_input import ImagingModelInput, ModelInputFrameRef, ModelInputSeriesRef
from app.storage.quarantine import QuarantineStore

_REPLY = {
    "execution_status": "success",
    "findings": [
        {
            "finding_code": "IMAGE-QUALITY",
            "description": "ok",
            "anatomical_location": "beyin",
            "finding_status": "not_assessed",
            "source_image_index": 1,
        }
    ],
}


def _write_dcm(path: Path) -> str:
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = generate_uid()
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(str(path), {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = meta.MediaStorageSOPClassUID
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.StudyInstanceUID = generate_uid()
    ds.SeriesInstanceUID = generate_uid()
    ds.Modality = "MR"
    ds.SeriesDescription = "T2 FLAIR"
    ds.Rows = 4
    ds.Columns = 4
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = 16
    ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 0
    ds.PixelData = np.arange(16, dtype=np.uint16).tobytes()
    ds.save_as(path, write_like_original=False)
    return str(ds.SOPInstanceUID)


def _adapter_and_case(tmp_path: Path) -> tuple[OpenAiCompatibleVlmVisionModel, CaseRecord]:
    root = tmp_path / "q"
    store = QuarantineStore(root)
    (root / "p").mkdir(parents=True)
    frames = [
        ModelInputFrameRef(
            sop_instance_uid=_write_dcm(root / "p" / f"{i}.dcm"),
            series_instance_uid="1.2.3",
            filename=f"{i}.dcm",
            has_pixel_data=True,
            quarantine_relative_path=f"p/{i}.dcm",
            instance_number=i + 1,
        )
        for i in range(4)
    ]
    case = CaseRecord(
        imaging_analysis_consent_verified=True,
        imaging_source_permission_verified=True,
        case_id="case-retry",
        patient_name="Demo",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        model_input=ImagingModelInput(
            case_id="case-retry",
            species=Species.CANINE,
            modality=Modality.MR,
            anatomical_region=AnatomicalRegion.BRAIN,
            series=[
                ModelInputSeriesRef(
                    series_instance_uid="1.2.3",
                    series_description="T2 FLAIR",
                    modality=Modality.MR,
                    frame_count=4,
                    frames=frames,
                    selected_for_model=True,
                )
            ],
            total_instances=4,
            metadata_only=True,
        ),
    )
    adapter = OpenAiCompatibleVlmVisionModel(
        model_id="vlm-vision-v1",
        chat_model_id="gemini-test",
        base_url="https://example.test/v1",
        api_key="k",
        quarantine=store,
        max_images=2,
        max_total_frames=4,
        cache_root=tmp_path / "cache",
        retry_cooldown_s=7,
    )
    return adapter, case


def _fail_first(adapter: OpenAiCompatibleVlmVisionModel, failures: int, monkeypatch: pytest.MonkeyPatch) -> list[float]:
    calls = {"n": 0}

    def fake_call(case, sent, **kw):  # noqa: ANN001, ANN003
        calls["n"] += 1
        if calls["n"] <= failures:
            raise ImagingAdapterError("VLM HTTP 503: high demand")
        return dict(_REPLY)

    sleeps: list[float] = []
    monkeypatch.setattr(adapter, "_call_vlm", fake_call)
    monkeypatch.setattr("app.models.vlm_vision.time.sleep", lambda s: sleeps.append(s))
    return sleeps


def test_retry_success_is_not_counted_as_failed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    adapter, case = _adapter_and_case(tmp_path)
    sleeps = _fail_first(adapter, 1, monkeypatch)
    out = adapter.analyze(case)
    cov = out.analysis_coverage
    assert cov is not None and cov.batches_failed == 0
    assert 7 not in sleeps  # no cooldown round needed
    assert not any("Görüntü analizi eksik" in w for w in out.warnings)


def test_batch_failing_twice_is_retried_after_cooldown(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    adapter, case = _adapter_and_case(tmp_path)
    sleeps = _fail_first(adapter, 2, monkeypatch)  # first batch: call + immediate retry fail
    out = adapter.analyze(case)
    cov = out.analysis_coverage
    assert 7 in sleeps
    assert cov is not None and cov.batches_failed == 0
    assert cov.frames_visually_analyzed == 4


def test_batch_still_failing_after_cooldown_counts_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    adapter, case = _adapter_and_case(tmp_path)

    def always_fail(case, sent, **kw):  # noqa: ANN001, ANN003
        if kw.get("batch_index") == 0:
            raise ImagingAdapterError("VLM HTTP 503: high demand")
        return dict(_REPLY)

    monkeypatch.setattr(adapter, "_call_vlm", always_fail)
    monkeypatch.setattr("app.models.vlm_vision.time.sleep", lambda s: None)
    out = adapter.analyze(case)
    assert out.analysis_coverage is not None and out.analysis_coverage.batches_failed == 1


def test_daily_quota_is_recognised() -> None:
    import httpx

    from app.models.vlm_vision import _quota_exhausted

    day = httpx.Response(429, text='{"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}')
    long_wait = httpx.Response(429, text='{"retryDelay": "55821s"}')
    minute = httpx.Response(429, text='{"retryDelay": "20s"}')
    busy = httpx.Response(503, text="high demand")
    assert _quota_exhausted(day) and _quota_exhausted(long_wait)
    assert not _quota_exhausted(minute) and not _quota_exhausted(busy)


def _quota_by_model(adapter, monkeypatch, closed: set[str]) -> list[str]:  # noqa: ANN001
    from app.models.vlm_vision import VlmQuotaExhaustedError

    seen: list[str] = []

    def fake_call(case, sent, **kw):  # noqa: ANN001, ANN003
        seen.append(kw["model"])
        if kw["model"] in closed:
            raise VlmQuotaExhaustedError("kota doldu.")
        return dict(_REPLY)

    monkeypatch.setattr(adapter, "_call_vlm", fake_call)
    monkeypatch.setattr("app.models.vlm_vision.time.sleep", lambda s: None)
    return seen


def test_spent_quota_switches_to_fallback_model(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    adapter, case = _adapter_and_case(tmp_path)
    adapter._fallback_chat_model_ids = ("gemini-lite",)
    seen = _quota_by_model(adapter, monkeypatch, {"gemini-test"})
    out = adapter.analyze(case)
    assert seen == ["gemini-test", "gemini-lite", "gemini-lite"]  # primary tried once, then the rest
    assert out.analysis_coverage.batches_failed == 0
    assert out.processing_metadata["vlm_models_used"] == "gemini-lite"
    assert any("kotası doldu" in w and "gemini-lite" in w for w in out.warnings)


def test_spent_quota_without_fallback_stops_sending(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.models.interfaces import ImagingAdapterError

    adapter, case = _adapter_and_case(tmp_path)
    seen = _quota_by_model(adapter, monkeypatch, {"gemini-test"})
    with pytest.raises(ImagingAdapterError, match="kota"):
        adapter.analyze(case)
    assert seen == ["gemini-test"]  # one request, no retries, no cooldown round


def test_rerun_after_quota_only_requests_missing_batches(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.models.vlm_vision import VlmQuotaExhaustedError

    adapter, case = _adapter_and_case(tmp_path)
    monkeypatch.setattr("app.models.vlm_vision.time.sleep", lambda s: None)
    calls: list[int] = []
    closed = {"on": True}

    def fake_call(case, sent, **kw):  # noqa: ANN001, ANN003
        calls.append(kw["batch_index"])
        if closed["on"] and kw["batch_index"] == 1:
            raise VlmQuotaExhaustedError("kota doldu.")
        return dict(_REPLY)

    monkeypatch.setattr(adapter, "_call_vlm", fake_call)
    first = adapter.analyze(case)
    assert first.analysis_coverage.batches_failed == 1
    assert calls == [0, 1]

    calls.clear()
    closed["on"] = False  # quota reset the next day
    second = adapter.analyze(case)
    assert calls == [1]  # batch 0 comes from the cache, only the missing one is sent
    assert second.analysis_coverage.batches_failed == 0
