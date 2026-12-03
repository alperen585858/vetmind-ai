"""Privacy gate for images leaving this machine: is there text burned into the pixels?

De-identification cleans DICOM tags, not pixels. Some images carry the patient, owner or clinic
name written into the picture (screenshots, secondary captures, ultrasound-style overlays).
Before a frame is sent to a VLM endpoint that is not on this machine, it is checked here;
frames that may carry text are held back. Local endpoints (Ollama on localhost, a Docker
service) are not gated: the pixels do not leave the deployment.

Three signals, cheapest first:
1. ``BurnedInAnnotation = YES`` — the modality says so.
2. Secondary Capture SOP classes / ``ConversionType`` — screenshots and scanned pictures,
   where text is common.
3. Pixels: a row band near the image border where bright, thin strokes alternate with gaps
   (how a line of letters looks), several rows tall. numpy only; tuned to keep plain MR/CT/XR
   slices passing. It is a screen, not OCR: it can miss small or low-contrast text.
"""

from __future__ import annotations

import ipaddress
from dataclasses import dataclass
from io import BytesIO
from typing import Any
from urllib.parse import urlparse

import numpy as np

# Secondary Capture Image Storage and its multi-frame variants.
_SECONDARY_CAPTURE_PREFIX = "1.2.840.10008.5.1.4.1.1.7"

_LOCAL_HOSTNAMES = {"localhost", "host.docker.internal"}


def endpoint_is_local(base_url: str) -> bool:
    """True when the URL points at this machine or the private deployment network.

    Loopback, ``*.localhost``, ``host.docker.internal``, single-label names (Docker Compose
    service names such as ``ollama``) and private / link-local IPs count as local.
    Anything else (a public hostname such as generativelanguage.googleapis.com) is external.
    """
    host = (urlparse(base_url).hostname or "").strip().lower().rstrip(".")
    if not host:
        return False
    if host in _LOCAL_HOSTNAMES or host.endswith(".localhost") or "." not in host:
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return ip.is_loopback or ip.is_private or ip.is_link_local


@dataclass(frozen=True)
class TextVerdict:
    risky: bool
    reason: str | None = None  # machine code: burned_in_tag | secondary_capture | text_like_pixels


def dicom_header_risk(ds: Any) -> str | None:
    """Reason code when the DICOM header says the pixels may carry text, else None."""
    if str(getattr(ds, "BurnedInAnnotation", "") or "").strip().upper() == "YES":
        return "burned_in_tag"
    sop = str(getattr(ds, "SOPClassUID", "") or "")
    if sop.startswith(_SECONDARY_CAPTURE_PREFIX) or str(getattr(ds, "ConversionType", "") or "").strip():
        return "secondary_capture"
    return None


def _gray(png: bytes) -> np.ndarray | None:
    try:
        from PIL import Image

        with Image.open(BytesIO(png)) as im:
            return np.asarray(im.convert("L"), dtype=np.uint8)
    except Exception:  # noqa: BLE001 — undecodable image: let the caller decide
        return None


def _text_rows(band: np.ndarray, threshold: int) -> np.ndarray:
    """Per row: does it look like part of a line of letters?

    A text row crosses many short bright strokes: lots of dark→bright transitions, with
    short bright runs, on a dark field (overlays are placed outside the anatomy). Bright
    speckle in tissue that fills the frame edge has grey, not dark, gaps.
    """
    mask = band >= threshold
    width = band.shape[1]
    rises = np.count_nonzero(mask[:, 1:] & ~mask[:, :-1], axis=1)
    bright = np.count_nonzero(mask, axis=1)
    dark = np.count_nonzero(band < threshold * 0.3, axis=1)
    mean_run = np.divide(bright, np.maximum(rises, 1))
    # Real overlay text gave 13-25 rises per row at 512 px; anatomy speckle at a band edge 7-9.
    min_rises = max(10, width // 40)
    max_run = max(4.0, width / 80)
    return (
        (rises >= min_rises)
        & (mean_run <= max_run)
        & (bright <= width * 0.5)
        & (dark >= width * 0.4)
    )


def _has_text_line(rows: np.ndarray, min_height: int) -> bool:
    """At least ``min_height`` consecutive text-like rows (one line of characters)."""
    run = 0
    for flag in rows:
        run = run + 1 if flag else 0
        if run >= min_height:
            return True
    return False


def pixels_look_like_text(gray: np.ndarray) -> bool:
    """Screen the top and bottom border bands for a line of text."""
    if gray.ndim != 2 or min(gray.shape) < 64:
        return False
    h, w = gray.shape
    # Overlay text is drawn near-white on the dark field outside the anatomy. Windowed MR is
    # often saturated (99.5th percentile = 255), and anti-aliased letters never reach 255,
    # so the threshold is capped.
    threshold = int(np.clip(np.percentile(gray, 99.5), 150, 200))
    band_h = max(12, h // 7)
    min_height = max(4, h // 120)
    # Corner text blocks sit inside these bands too. Full-height side strips are not scanned:
    # they cover anatomy, whose texture looked like text on real MR.
    bands = [gray[:band_h, :], gray[h - band_h :, :]]
    return any(_has_text_line(_text_rows(b, threshold), min_height) for b in bands)


def assess_frame(png: bytes, *, dicom_dataset: Any | None = None) -> TextVerdict:
    """Header signals first (exact), then the pixel screen on the PNG that would be sent."""
    if dicom_dataset is not None:
        reason = dicom_header_risk(dicom_dataset)
        if reason:
            return TextVerdict(True, reason)
    gray = _gray(png)
    if gray is None:
        # Cannot inspect → do not send outside (fail closed).
        return TextVerdict(True, "undecodable")
    if pixels_look_like_text(gray):
        return TextVerdict(True, "text_like_pixels")
    return TextVerdict(False)


REASON_TR = {
    "burned_in_tag": "DICOM görüntüde yazı olduğunu bildiriyor (BurnedInAnnotation)",
    "secondary_capture": "ekran görüntüsü / ikincil çekim (yazı içerebilir)",
    "text_like_pixels": "görüntünün kenarında yazıya benzeyen alan var",
    "undecodable": "görüntü kontrol edilemedi",
}
