"""Model-specific preprocessing profiles for MRI, CT, and X-ray.

Profiles are PreprocessingContract factories. They do not authorize or decode pixels.
"""

from __future__ import annotations

from app.imaging.contracts import PreprocessingContract, pixel_2d_contract, pixel_3d_contract
from app.imaging.pixel_ops import (
    TRANSFORM_APPLY_SPACING,
    TRANSFORM_EXTRACT_PIXELS,
    TRANSFORM_HU_RESCALE,
    TRANSFORM_HU_WINDOW,
    TRANSFORM_MONOCHROME_INVERT,
    TRANSFORM_NORMALIZE,
    TRANSFORM_ORDER_SLICES,
    TRANSFORM_PREPARE_3D,
    TRANSFORM_QUALITY_CHECK,
    TRANSFORM_RESIZE_2D,
)
from app.schemas.enums import AnatomicalRegion, Modality, Species

# Common uncompressed / little-endian transfer syntaxes (explicit allow-list when set).
_EXPLICIT_LE = "1.2.840.10008.1.2.1"
_IMPLICIT_LE = "1.2.840.10008.1.2"
# Lossless compressed syntaxes decoded by pylibjpeg-libjpeg (GE MR exports use JPEG Lossless).
# Decoded pixels equal the original, so models see the same input. Lossy JPEG stays out.
_JPEG_LOSSLESS = "1.2.840.10008.1.2.4.57"
_JPEG_LOSSLESS_SV1 = "1.2.840.10008.1.2.4.70"
_JPEG_LS_LOSSLESS = "1.2.840.10008.1.2.4.80"
_RLE_LOSSLESS = "1.2.840.10008.1.2.5"
_PIXEL_SYNTAXES = frozenset(
    {_EXPLICIT_LE, _IMPLICIT_LE, _JPEG_LOSSLESS, _JPEG_LOSSLESS_SV1, _JPEG_LS_LOSSLESS, _RLE_LOSSLESS}
)


def mri_volume_profile(
    model_id: str,
    *,
    version: str = "1.0.0",
    regions: frozenset[AnatomicalRegion] | None = None,
    species: frozenset[Species] | None = None,
) -> PreprocessingContract:
    """MRI 3D stack: extract → MONOCHROME → order → spacing → normalize → DHW."""
    base = pixel_3d_contract(
        model_id,
        version=version,
        modalities=frozenset({Modality.MR}),
        regions=regions,
        species=species,
        transfer_syntaxes=_PIXEL_SYNTAXES,
    )
    return PreprocessingContract(
        contract_id=f"profile.mri_volume:{model_id}",
        model_id=model_id,
        model_version=version,
        modalities=frozenset({Modality.MR}),
        regions=regions or frozenset(),
        species=species,
        requires_pixels=True,
        allowed_transfer_syntaxes=base.allowed_transfer_syntaxes,
        allowed_transforms=(
            TRANSFORM_EXTRACT_PIXELS,
            TRANSFORM_MONOCHROME_INVERT,
            TRANSFORM_ORDER_SLICES,
            TRANSFORM_APPLY_SPACING,
            TRANSFORM_NORMALIZE,
            TRANSFORM_PREPARE_3D,
            TRANSFORM_QUALITY_CHECK,
        ),
        output_tensor_layout="dhw",
        notes="MRI volume profile — no HU window; intensity normalize only.",
    )


def ct_volume_profile(
    model_id: str,
    *,
    version: str = "1.0.0",
    regions: frozenset[AnatomicalRegion] | None = None,
    species: frozenset[Species] | None = None,
    window_center: float | None = None,
    window_width: float | None = None,
) -> PreprocessingContract:
    """CT 3D stack with optional HU window (must be supplied at preprocess time)."""
    _ = (window_center, window_width)  # documented for callers; applied at preprocess
    return PreprocessingContract(
        contract_id=f"profile.ct_volume:{model_id}",
        model_id=model_id,
        model_version=version,
        modalities=frozenset({Modality.CT}),
        regions=regions or frozenset(),
        species=species,
        requires_pixels=True,
        allowed_transfer_syntaxes=_PIXEL_SYNTAXES,
        allowed_transforms=(
            TRANSFORM_EXTRACT_PIXELS,
            TRANSFORM_MONOCHROME_INVERT,
            TRANSFORM_ORDER_SLICES,
            TRANSFORM_APPLY_SPACING,
            TRANSFORM_HU_RESCALE,
            TRANSFORM_HU_WINDOW,
            TRANSFORM_NORMALIZE,
            TRANSFORM_PREPARE_3D,
            TRANSFORM_QUALITY_CHECK,
        ),
        output_tensor_layout="dhw",
        notes=(
            "CT volume profile — RescaleSlope/Intercept → HU then explicit WW/WC "
            "(no silent presets)."
        ),
    )


def xray_2d_profile(
    model_id: str,
    *,
    version: str = "1.0.0",
    regions: frozenset[AnatomicalRegion] | None = None,
    species: frozenset[Species] | None = None,
) -> PreprocessingContract:
    """Projection radiograph 2D CHW package."""
    base = pixel_2d_contract(
        model_id,
        version=version,
        modalities=frozenset({Modality.XR}),
        regions=regions,
        species=species,
        transfer_syntaxes=_PIXEL_SYNTAXES,
    )
    # Radiographs have no Hounsfield units: drop hu_window, which would otherwise demand a
    # CT-style WW/WC. Then extend with optional resize + quality (still contract-gated).
    transforms = tuple(t for t in base.allowed_transforms if t != TRANSFORM_HU_WINDOW) + (
        TRANSFORM_RESIZE_2D,
        TRANSFORM_QUALITY_CHECK,
    )
    return PreprocessingContract(
        contract_id=f"profile.xray_2d:{model_id}",
        model_id=model_id,
        model_version=version,
        modalities=frozenset({Modality.XR}),
        regions=regions or frozenset(),
        species=species,
        requires_pixels=True,
        allowed_transfer_syntaxes=base.allowed_transfer_syntaxes,
        allowed_transforms=transforms,
        output_tensor_layout="chw",
        notes="X-ray 2D profile — single-frame CHW; optional OpenCV resize when sized.",
    )


def profile_for_modality(
    modality: Modality,
    model_id: str,
    *,
    version: str = "1.0.0",
    regions: frozenset[AnatomicalRegion] | None = None,
    species: frozenset[Species] | None = None,
) -> PreprocessingContract:
    if modality == Modality.MR:
        return mri_volume_profile(model_id, version=version, regions=regions, species=species)
    if modality == Modality.CT:
        return ct_volume_profile(model_id, version=version, regions=regions, species=species)
    if modality == Modality.XR:
        return xray_2d_profile(model_id, version=version, regions=regions, species=species)
    from app.models.errors import IncompatibleInputError

    raise IncompatibleInputError(
        f"No preprocessing profile for modality={modality.value}."
    )
