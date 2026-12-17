"""Privacy gate: frames that may carry burned-in text never reach an external VLM endpoint."""

from __future__ import annotations

import json
from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw, ImageFont
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, MRImageStorage, generate_uid

from app.imaging.burned_in_text import assess_frame, dicom_header_risk, endpoint_is_local
from app.models.interfaces import ImagingAdapterError
from app.models.vlm_grounding import SentFrame
from app.models.vlm_vision import OpenAiCompatibleVlmVisionModel
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, Modality, Species
from app.schemas.model_input import ImagingModelInput, ModelInputFrameRef, ModelInputSeriesRef
from app.storage.quarantine import QuarantineStore

EXTERNAL = "https://generativelanguage.googleapis.com/v1beta/openai"
LOCAL = "http://127.0.0.1:11434/v1"


@pytest.mark.parametrize(
    ("url", "local"),
    [
        (LOCAL, True),
        ("http://localhost:11434/v1", True),
        ("http://ollama:11434/v1", False),  # Compose service name: only when listed as trusted
        ("http://host.docker.internal:11434/v1", True),
        ("http://192.168.1.20:11434/v1", False),  # another computer on the network
        ("http://localhost:11434/v1", True),
        ("http://[::1]:8080/v1", True),
        (EXTERNAL, False),
        ("https://api.openai.com/v1", False),
        ("https://example.test/v1", False),
        ("https://8.8.8.8/v1", False),
        ("not a url", False),
    ],
)
def test_endpoint_is_local(url: str, local: bool) -> None:
    assert endpoint_is_local(url) is local


def _ds(**tags: str) -> Dataset:
    ds = Dataset()
    ds.SOPClassUID = MRImageStorage
    for k, v in tags.items():
        setattr(ds, k, v)
    return ds


def test_header_signals() -> None:
    assert dicom_header_risk(_ds()) is None
    assert dicom_header_risk(_ds(BurnedInAnnotation="YES")) == "burned_in_tag"
    assert dicom_header_risk(_ds(BurnedInAnnotation="NO")) is None
    assert dicom_header_risk(_ds(SOPClassUID="1.2.840.10008.5.1.4.1.1.7")) == "secondary_capture"
    assert dicom_header_risk(_ds(SOPClassUID="1.2.840.10008.5.1.4.1.1.7.4")) == "secondary_capture"
    assert dicom_header_risk(_ds(ConversionType="WSD")) == "secondary_capture"


def _slice(size: int = 512) -> Image.Image:
    """MR-like slice: dark field with a bright, textured ellipse in the middle (no text)."""
    rng = np.random.default_rng(7)
    yy, xx = np.mgrid[0:size, 0:size]
    inside = ((xx - size / 2) / (size * 0.33)) ** 2 + ((yy - size / 2) / (size * 0.38)) ** 2 <= 1
    img = rng.normal(12, 5, (size, size))
    img[inside] = rng.normal(150, 45, inside.sum())
    return Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).convert("RGB")


def _png(im: Image.Image) -> bytes:
    buf = BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def _with_text(im: Image.Image, *, bottom: bool = False) -> Image.Image:
    im = im.copy()
    draw = ImageDraw.Draw(im)
    size = max(10, im.height // 40)
    try:
        font = ImageFont.load_default(size=size)
    except TypeError:  # older Pillow
        font = ImageFont.load_default()
    y = im.height - size - 8 if bottom else 6
    draw.text((6, y), "ANON KOPEK ID 12345 Klinik", fill=(255, 255, 255), font=font)
    return im


def test_plain_slice_passes_and_text_is_caught() -> None:
    base = _slice()
    assert assess_frame(_png(base)).risky is False
    top = assess_frame(_png(_with_text(base)))
    assert top.risky and top.reason == "text_like_pixels"
    assert assess_frame(_png(_with_text(base, bottom=True))).risky


def test_header_wins_over_clean_pixels() -> None:
    verdict = assess_frame(_png(_slice()), dicom_dataset=_ds(BurnedInAnnotation="YES"))
    assert verdict.risky and verdict.reason == "burned_in_tag"


def test_undecodable_image_is_held_back() -> None:
    verdict = assess_frame(b"not an image")
    assert verdict.risky and verdict.reason == "undecodable"


def _frame(i: int, png: bytes) -> SentFrame:
    return SentFrame(
        index=i, png=png, sop_instance_uid=f"1.2.{i}", series_instance_uid="1.2",
        instance_number=i, frame_index=0, series_description="t2", is_localizer=False,
    )


def _adapter(tmp_path: Path, base_url: str) -> OpenAiCompatibleVlmVisionModel:
    return OpenAiCompatibleVlmVisionModel(
        model_id="vlm-vision-v1", chat_model_id="m", base_url=base_url, api_key="k",
        quarantine=QuarantineStore(tmp_path / "q"), timeout_s=5.0,
    )


def test_external_endpoint_drops_text_frames_and_renumbers(tmp_path: Path) -> None:
    clean, texty = _png(_slice()), _png(_with_text(_slice()))
    adapter = _adapter(tmp_path, EXTERNAL)
    adapter._tls.text_held = {}
    kept = adapter._hold_back_text_frames([_frame(1, clean), _frame(2, texty), _frame(3, clean)])
    assert [f.index for f in kept] == [1, 2]
    assert [f.sop_instance_uid for f in kept] == ["1.2.1", "1.2.3"]
    assert adapter._text_held_counts() == {"text_like_pixels": 1}


def test_local_endpoint_is_not_gated(tmp_path: Path) -> None:
    texty = _png(_with_text(_slice()))
    adapter = _adapter(tmp_path, LOCAL)
    adapter._tls.gate_external = False  # what analyze() sets after a verified local route
    kept = adapter._hold_back_text_frames([_frame(1, texty)])
    assert len(kept) == 1


def _write_dicom(path: Path, *, burned_in: bool) -> None:
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = MRImageStorage
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(str(path), {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = MRImageStorage
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.StudyInstanceUID = generate_uid()
    ds.SeriesInstanceUID = generate_uid()
    ds.Modality = "MR"
    if burned_in:
        ds.BurnedInAnnotation = "YES"
    arr = np.asarray(_slice(128).convert("L"), dtype=np.uint16)
    ds.Rows, ds.Columns = arr.shape
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = 16
    ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 0
    ds.PixelData = arr.tobytes()
    ds.save_as(path, enforce_file_format=True)


def _case(rel: str) -> CaseRecord:
    frame = ModelInputFrameRef(
        sop_instance_uid="1.2.3.4", series_instance_uid="1.2.3", filename="slice.dcm",
        has_pixel_data=True, quarantine_relative_path=rel,
    )
    return CaseRecord(
        imaging_analysis_consent_verified=True,
        imaging_source_permission_verified=True,
        case_id="case-gate", patient_name="Demo", species=Species.CANINE, modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN, clinical_history="Ataksi",
        model_input=ImagingModelInput(
            case_id="case-gate", species=Species.CANINE, modality=Modality.MR,
            anatomical_region=AnatomicalRegion.BRAIN,
            series=[ModelInputSeriesRef(series_instance_uid="1.2.3", modality=Modality.MR, frame_count=1,
                                        frames=[frame], selected_for_model=True)],
            total_instances=1, metadata_only=True,
        ),
    )


def _fake_http(monkeypatch: pytest.MonkeyPatch, calls: list[dict]) -> None:
    class _Resp:
        status_code = 200
        text = ""

        def json(self) -> dict:
            payload = {"execution_status": "success", "warnings": [], "findings": []}
            return {"choices": [{"message": {"content": json.dumps(payload)}}]}

    class _Client:
        def __init__(self, *args, **kwargs) -> None:
            pass

        def __enter__(self) -> "_Client":
            return self

        def __exit__(self, *args) -> None:
            return None

        def post(self, url: str, json: dict, headers: dict) -> _Resp:
            calls.append(json)
            return _Resp()

    monkeypatch.setattr("app.models.vlm_vision.httpx.Client", _Client)


def _stored_case(tmp_path: Path, *, burned_in: bool) -> tuple[QuarantineStore, CaseRecord]:
    root = tmp_path / "q"
    (root / "ing").mkdir(parents=True)
    _write_dicom(root / "ing" / "slice.dcm", burned_in=burned_in)
    return QuarantineStore(root), _case("ing/slice.dcm")


def test_analyze_sends_nothing_outside_when_every_frame_is_held(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store, case = _stored_case(tmp_path, burned_in=True)
    calls: list[dict] = []
    _fake_http(monkeypatch, calls)
    adapter = OpenAiCompatibleVlmVisionModel(
        model_id="vlm-vision-v1", chat_model_id="m", base_url=EXTERNAL, api_key="k",
        quarantine=store, timeout_s=5.0,
    )
    with pytest.raises(ImagingAdapterError, match="Gizlilik"):
        adapter.analyze(case)
    assert calls == []  # no request left the machine


def test_analyze_sends_clean_frame_outside_and_burned_in_frame_locally(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[dict] = []
    _fake_http(monkeypatch, calls)
    store, case = _stored_case(tmp_path / "clean", burned_in=False)
    OpenAiCompatibleVlmVisionModel(
        model_id="vlm-vision-v1", chat_model_id="m", base_url=EXTERNAL, api_key="k",
        quarantine=store, timeout_s=5.0,
    ).analyze(case)
    sent_outside = len(calls)
    assert sent_outside >= 1  # (an empty reply is retried once, so 1-2 requests)

    # A verified local model (fake Ollama on this machine): not gated, the pixels stay here.
    from tests.fake_ollama import FakeOllamaServer, OllamaState, local_model

    monkeypatch.undo()
    store, case = _stored_case(tmp_path / "local", burned_in=True)
    vlm_reply = '{"execution_status": "success", "warnings": [], "findings": []}'
    with FakeOllamaServer(OllamaState(models=[local_model("m:latest")], chat_content=vlm_reply)) as srv:
        OpenAiCompatibleVlmVisionModel(
            model_id="vlm-vision-v1", chat_model_id="m", base_url=f"{srv.url}/v1", api_key=None,
            quarantine=store, timeout_s=5.0, provider="ollama", retry_cooldown_s=0,
        ).analyze(case)
        assert srv.sent("/chat/completions")  # sent, not held back
