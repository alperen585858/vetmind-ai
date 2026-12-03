"""Real-DICOM compatibility: diffusion series and b-values (VRM test set findings).

A Siemens TRACEW series holds b=0 and b=1000 images at the same 18 positions (36 files). It used
to win the 3D pick by sheer frame count, and sorting it by position interleaved the two b-values.
"""

from __future__ import annotations

from io import BytesIO

from pydicom import dcmread

from app.dicom.fixtures import build_synthetic_instance
from app.dicom.parser import parse_dicom_bytes
from app.imaging.series_selection import select_series_for_modality
from app.schemas.enums import Modality
from app.schemas.model_input import ModelInputFrameRef, ModelInputSeriesRef


def _frame(series: str, i: int, z: float, *, b: float | None = None, image_type: str | None = None) -> ModelInputFrameRef:
    return ModelInputFrameRef(
        sop_instance_uid=f"{series}-{i}",
        series_instance_uid=series,
        instance_number=i,
        has_pixel_data=True,
        image_position_patient=f"0\\0\\{z}",
        diffusion_b_value=b,
        image_type=image_type,
    )


def _series(uid: str, desc: str, frames: list[ModelInputFrameRef]) -> ModelInputSeriesRef:
    return ModelInputSeriesRef(
        series_instance_uid=uid, modality=Modality.MR, series_description=desc,
        frame_count=len(frames), frames=frames,
    )


def _tracew(uid: str = "trace", positions: int = 18) -> ModelInputSeriesRef:
    frames = [_frame(uid, i + 1, float(i), b=0.0) for i in range(positions)]
    frames += [_frame(uid, positions + i + 1, float(i), b=1000.0) for i in range(positions)]
    return _series(uid, "ep2d_diff_4scan-trace_p2_TRACEW", frames)


def _plain(uid: str, desc: str, n: int) -> ModelInputSeriesRef:
    return _series(uid, desc, [_frame(uid, i + 1, float(i)) for i in range(n)])


def test_anatomical_stack_beats_larger_diffusion_series() -> None:
    series = [_plain("t2", "t2_tse_tra", 20), _tracew(), _plain("adc", "ep2d_diff_ADC", 18)]
    sel = select_series_for_modality(series, Modality.MR)
    assert sel.series_instance_uids == ("t2",)
    assert len(sel.frames) == 20


def test_diffusion_detected_from_image_type_without_a_telling_name() -> None:
    odd = _series("x", "Seri 6", [_frame("x", i + 1, float(i), image_type="DERIVED\\PRIMARY\\DIFFUSION\\ADC")
                                  for i in range(30)])
    sel = select_series_for_modality([odd, _plain("t1", "t1_tse_tra", 20)], Modality.MR)
    assert sel.series_instance_uids == ("t1",)


def test_only_diffusion_keeps_highest_b_value_one_per_position() -> None:
    sel = select_series_for_modality([_tracew()], Modality.MR)
    assert sel.series_instance_uids == ("trace",)
    assert len(sel.frames) == 18
    assert {f.diffusion_b_value for f in sel.frames} == {1000.0}
    zs = [float(f.image_position_patient.split("\\")[2]) for f in sel.frames]
    assert zs == sorted(zs) and len(set(zs)) == 18
    assert "kept b=1000" in sel.reason


def test_repeated_positions_without_b_values_keep_one_per_position() -> None:
    frames = [_frame("echo", i + 1, float(i % 10)) for i in range(20)]  # two echoes, 10 positions
    sel = select_series_for_modality([_series("echo", "t2_multi_echo", frames)], Modality.MR)
    assert len(sel.frames) == 10
    assert [f.instance_number for f in sel.frames] == list(range(1, 11))
    assert "kept one per position" in sel.reason


def test_clean_series_unchanged() -> None:
    sel = select_series_for_modality([_plain("t2", "t2_tse_sag", 14)], Modality.MR)
    assert len(sel.frames) == 14
    assert "kept" not in sel.reason


def _bytes_with(setup) -> bytes:
    ds = dcmread(BytesIO(build_synthetic_instance(include_pixels=False)))
    setup(ds)
    buf = BytesIO()
    ds.save_as(buf)
    return buf.getvalue()


def test_parser_reads_standard_b_value_and_image_type() -> None:
    def setup(ds):
        ds.DiffusionBValue = 800
        ds.ImageType = ["DERIVED", "PRIMARY", "DIFFUSION", "TRACEW"]
    p = parse_dicom_bytes(_bytes_with(setup), "a.dcm")
    assert p.diffusion_b_value == 800.0
    assert p.image_type == "DERIVED\\PRIMARY\\DIFFUSION\\TRACEW"


def test_parser_reads_siemens_private_b_value_only_for_siemens() -> None:
    def siemens(ds):
        ds.Manufacturer = "SIEMENS"
        ds.add_new((0x0019, 0x0010), "LO", "SIEMENS MR HEADER")
        ds.add_new((0x0019, 0x100C), "IS", "1000")
    def other(ds):
        ds.Manufacturer = "OTHER VENDOR"
        ds.add_new((0x0019, 0x0010), "LO", "SOMETHING ELSE")
        ds.add_new((0x0019, 0x100C), "IS", "1000")
    assert parse_dicom_bytes(_bytes_with(siemens), "s.dcm").diffusion_b_value == 1000.0
    assert parse_dicom_bytes(_bytes_with(other), "o.dcm").diffusion_b_value is None


def test_parser_falls_back_to_sequence_name_after_deid() -> None:
    def b1000(ds):
        ds.SequenceName = "*ep_b1000t"
    def b0(ds):
        ds.SequenceName = "*ep_b0"
    def adc(ds):
        ds.SequenceName = "*ep_b0_1000"
    def plain(ds):
        ds.SequenceName = "*tse2d1_15"
    assert parse_dicom_bytes(_bytes_with(b1000), "1.dcm").diffusion_b_value == 1000.0
    assert parse_dicom_bytes(_bytes_with(b0), "2.dcm").diffusion_b_value == 0.0
    assert parse_dicom_bytes(_bytes_with(adc), "3.dcm").diffusion_b_value is None
    assert parse_dicom_bytes(_bytes_with(plain), "4.dcm").diffusion_b_value is None
