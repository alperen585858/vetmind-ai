"""Drawn brain MR phantoms with a known answer, for comparing vision models (no patient data).

Each phantom is a stack of axial T2-like slices drawn by code: skull, two hemispheres split by
the falx, two lateral ventricles, and per case one change whose answer is written down here
(a wider right ventricle, wide ventricles, a midline shift, a bright focal lesion). The same
seed always draws the same pixels. No text is drawn: the privacy check refuses frames that may
carry burned-in text.

Sides: the truth names the animal's side in the radiological convention used for transverse
MR (the animal's right is on the viewer's left). The scorer also records when a model names
the image side instead, so a mirrored answer is visible rather than just wrong.

A phantom is a drawing, not anatomy. A model that reads it well has shown that it can see and
name these changes in a controlled picture; it has not shown clinical accuracy.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from io import BytesIO

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

# Readings use the names of app.models.reading_consistency (sentence_readings).
SYMMETRY = "lateral_ventricle_symmetry"
SIZE = "lateral_ventricle_size"
WIDER_SIDE = "lateral_ventricle_wider_side"
MIDLINE = "midline_shift"
ASPECT_KEYS: tuple[str, ...] = (SYMMETRY, SIZE, WIDER_SIDE, MIDLINE)

# Grey levels of a T2-weighted slice: fluid bright, grey matter brighter than white matter.
_BACKGROUND = 6
_SCALP = 150
_BONE = 22
_CSF = 228
_GREY = 128
_WHITE = 96
_FALX = 40
_LESION = 236
_MASS = 172


@dataclass(frozen=True)
class Phantom:
    case_id: str
    title_tr: str
    title_en: str
    # Aspect key -> the reading name that is right. An aspect left out is not graded for this case.
    truth: dict[str, str]
    # "sağ" / "sol" (the animal's side) when the case has a focal lesion or mass, else None.
    lesion_side: str | None = None
    # How the picture differs from normal; fractions of the image edge.
    ventricle_scale: tuple[float, float] = (1.0, 1.0)  # image left, image right
    midline_offset: float = 0.0  # >0 moves the falx and ventricles to the image left
    lesion: tuple[float, float, float] | None = None  # centre x, centre y, radius (image fractions)
    lesion_grey: int = _LESION
    lesion_slices: tuple[int, ...] = field(default_factory=tuple)  # slice numbers that show it

    def lesion_box(self) -> tuple[float, float, float, float] | None:
        """The lesion as (y_min, x_min, y_max, x_max) on the 0-1000 scale the prompt asks for."""
        if self.lesion is None:
            return None
        x, y, r = self.lesion
        return ((y - r) * 1000, (x - r) * 1000, (y + r) * 1000, (x + r) * 1000)


PHANTOMS: tuple[Phantom, ...] = (
    Phantom(
        case_id="normal",
        title_tr="Normal: simetrik, normal boyutta ventriküller, orta hat yerinde",
        title_en="Normal: symmetric, normal-sized ventricles, midline in place",
        truth={SYMMETRY: "simetrik", SIZE: "normal boyutta", MIDLINE: "kayma yok"},
    ),
    Phantom(
        case_id="right_wider",
        title_tr="Sağ lateral ventrikül daha geniş (asimetri)",
        title_en="Right lateral ventricle wider (asymmetry)",
        truth={SYMMETRY: "asimetrik", WIDER_SIDE: "sağ daha geniş", MIDLINE: "kayma yok"},
        ventricle_scale=(1.75, 1.0),  # the animal's right is the image left
    ),
    Phantom(
        case_id="ventriculomegaly",
        title_tr="İki lateral ventrikül de genişlemiş, simetrik",
        title_en="Both lateral ventricles enlarged, symmetric",
        truth={SYMMETRY: "simetrik", SIZE: "genişlemiş", MIDLINE: "kayma yok"},
        ventricle_scale=(2.4, 2.4),
    ),
    Phantom(
        case_id="left_mass_shift",
        title_tr="Sol hemisferde kitle, orta hat sağa kaymış",
        title_en="Mass in the left hemisphere, midline shifted to the right",
        truth={MIDLINE: "kayma var", SYMMETRY: "asimetrik"},
        lesion_side="sol",
        midline_offset=0.07,
        ventricle_scale=(1.0, 0.55),  # the ventricle beside the mass is pressed
        lesion=(0.70, 0.45, 0.13),  # image right = the animal's left
        lesion_grey=_MASS,
        lesion_slices=(2, 3, 4, 5, 6, 7),
    ),
    Phantom(
        case_id="left_focal_lesion",
        title_tr="Sol hemisferde küçük T2 hiperintens odak, ventriküller ve orta hat normal",
        title_en="Small T2-bright focus in the left hemisphere; ventricles and midline normal",
        truth={SYMMETRY: "simetrik", SIZE: "normal boyutta", MIDLINE: "kayma yok"},
        lesion_side="sol",
        lesion=(0.72, 0.36, 0.055),
        lesion_slices=(3, 4, 5, 6),
    ),
)

PHANTOMS_BY_ID = {p.case_id: p for p in PHANTOMS}


def _level(slice_no: int, slices: int) -> float:
    """1.0 in the middle of the stack, smaller towards the top and bottom."""
    if slices <= 1:
        return 1.0
    middle = (slices + 1) / 2
    return max(0.35, 1.0 - abs(slice_no - middle) / slices)


def _ellipse(draw: ImageDraw.ImageDraw, cx: float, cy: float, rx: float, ry: float, grey: int) -> None:
    draw.ellipse((cx - rx, cy - ry, cx + rx, cy + ry), fill=grey)


def draw_slice(phantom: Phantom, slice_no: int, *, slices: int = 8, edge: int = 512, seed: int = 0) -> bytes:
    """One transverse slice as PNG. ``slice_no`` counts from 1; the same arguments give the same bytes."""
    if not 1 <= slice_no <= slices:
        raise ValueError(f"slice_no must be 1..{slices}")
    rng = np.random.default_rng((seed, PHANTOMS.index(phantom) if phantom in PHANTOMS else 99, slice_no))
    level = _level(slice_no, slices)
    e = float(edge)
    cx, cy = e / 2, e / 2
    img = Image.new("L", (edge, edge), _BACKGROUND)
    draw = ImageDraw.Draw(img)

    # Head: scalp, bone, brain (grey rim around white matter). The head narrows towards the top
    # and bottom of the stack like a real one.
    head = 0.30 + 0.12 * level
    _ellipse(draw, cx, cy, e * head, e * head * 1.12, _SCALP)
    _ellipse(draw, cx, cy, e * (head - 0.015), e * (head - 0.015) * 1.12, _BONE)
    _ellipse(draw, cx, cy, e * (head - 0.03), e * (head - 0.03) * 1.12, _GREY)
    _ellipse(draw, cx, cy, e * (head - 0.07), e * (head - 0.07) * 1.12, _WHITE)

    # Falx: a dark line between the hemispheres, moved by a midline shift.
    mid_x = cx - e * phantom.midline_offset * level
    top, bottom = cy - e * (head - 0.03) * 1.12, cy + e * (head - 0.03) * 1.12
    draw.line((cx, top, mid_x, cy, ), fill=_FALX, width=max(2, edge // 170))
    draw.line((mid_x, cy, cx, bottom), fill=_FALX, width=max(2, edge // 170))

    # Lateral ventricles: one on each side of the falx, larger in the middle of the stack.
    if level > 0.45:
        base_rx, base_ry = e * 0.035 * level, e * 0.11 * level
        gap = e * 0.012
        left_scale, right_scale = phantom.ventricle_scale
        lrx, rrx = base_rx * left_scale, base_rx * right_scale
        lry, rry = base_ry * (0.75 + 0.25 * left_scale), base_ry * (0.75 + 0.25 * right_scale)
        vy = cy - e * 0.02
        _ellipse(draw, mid_x - gap - lrx, vy, lrx, lry, _CSF)
        _ellipse(draw, mid_x + gap + rrx, vy, rrx, rry, _CSF)

    # The case's lesion or mass, on the slices that show it.
    if phantom.lesion is not None and slice_no in phantom.lesion_slices:
        lx, ly, lr = phantom.lesion
        r = e * lr * (0.7 + 0.3 * level)
        if phantom.lesion_grey == _MASS:
            _ellipse(draw, e * lx, e * ly, r + e * 0.008, r + e * 0.008, _FALX)  # dark rim
        _ellipse(draw, e * lx, e * ly, r, r, phantom.lesion_grey)

    img = img.filter(ImageFilter.GaussianBlur(radius=max(1.0, edge / 400)))
    pixels = np.asarray(img, dtype=np.float32) + rng.normal(0, 6, (edge, edge))
    out = BytesIO()
    Image.fromarray(np.clip(pixels, 0, 255).astype(np.uint8)).save(out, format="PNG")
    return out.getvalue()
