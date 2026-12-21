"""Which modality and region the automated imaging pipeline can analyse.

Shared by the DICOM confirmation step and the clinic's later correction of a sent case,
so both refuse the same combinations with the same error codes.
"""

from __future__ import annotations

from fastapi import HTTPException, status

from app.http_errors import api_error
from app.schemas.enums import AnatomicalRegion, Modality

ROUTABLE_REGIONS = frozenset(
    {
        AnatomicalRegion.BRAIN,
        AnatomicalRegion.CERVICAL,
        AnatomicalRegion.THORAX,
        AnatomicalRegion.THORACOLUMBAR,
    }
)
ROUTABLE_MODALITIES = frozenset({Modality.MR, Modality.CT, Modality.XR})


def assert_routable(modality: Modality, region: AnatomicalRegion) -> None:
    """Raise 409 with the code the screen translates when the pipeline cannot route this pair."""
    if modality not in ROUTABLE_MODALITIES:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=api_error(
                "unsupported_modality",
                "Confirmed modality is unsupported for the mock imaging pipeline "
                "(use MR/CT/XR; CR/DX/DR map to XR).",
            ),
        )
    if region not in ROUTABLE_REGIONS:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=api_error(
                "unsupported_region",
                "Confirmed anatomical region must be BRAIN, CERVICAL, THORAX or THORACOLUMBAR "
                "for automated routing. Use manual synthetic CaseCreate if you need OTHER/UNKNOWN demos.",
            ),
        )
    if modality == Modality.XR and region != AnatomicalRegion.THORAX:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=api_error("xr_thorax_only", "XR mock pipeline currently routes THORAX only."),
        )
    if modality in {Modality.MR, Modality.CT} and region == AnatomicalRegion.THORAX:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=api_error(
                "mr_ct_no_thorax",
                "MR/CT mock pipeline currently routes BRAIN, CERVICAL or THORACOLUMBAR (not THORAX).",
            ),
        )
