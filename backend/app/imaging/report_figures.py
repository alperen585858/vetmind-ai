"""Radiologist-composed report figures in the style of an expert (VRM) spine report.

- level map: one or two sagittal slices side by side; every marked disc / vertebral body gets a
  label pill in a gutter with a leader line to its point. Lesion levels are red, normal discs teal.
- panel: up to four slices (usually transverse) lettered A–D, each with a "sequence · level · plane"
  caption.

Every slice carries a true 10 mm scale bar (only when PixelSpacing is known — never guessed) and a
"date · sequence · plane" footer. The radiologist places every label; nothing here detects anatomy.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from typing import Sequence

import numpy as np

SCALE_MM = 10.0
LESION = (229, 72, 77)
NORMAL = (45, 212, 191)
PILL_DARK = (16, 32, 44)
PANEL_BG = (12, 14, 18)
PAGE_BG = (255, 255, 255)
TEXT_DARK = (30, 41, 59)
TEXT_MUTED = (100, 116, 139)
WHITE = (255, 255, 255)
ARROW_COLORS = {"yellow": (250, 204, 21), "cyan": (34, 211, 238), "red": LESION}

LEVEL_MAP_HEIGHT = 900
PANEL_CELL = 380
GUTTER = 150

_FONT_CANDIDATES = (
    Path("/System/Library/Fonts/Supplemental/Arial Unicode.ttf"),
    Path("/Library/Fonts/Arial Unicode.ttf"),
    Path("C:/Windows/Fonts/arial.ttf"),
    Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
    Path("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"),
    Path(__file__).resolve().parent.parent / "assets" / "DejaVuSans.ttf",
)

PLANE_TR = {"sag": "sagittal", "cor": "dorsal", "tra": "transvers"}


@lru_cache(maxsize=16)
def figure_font(size: int):  # noqa: ANN202 — Pillow font
    from PIL import ImageFont

    for path in _FONT_CANDIDATES:
        if path.is_file():
            try:
                return ImageFont.truetype(str(path), size)
            except OSError:
                continue
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


@dataclass
class SliceInput:
    """One decoded slice plus what the figure needs to say about it."""

    pixels: np.ndarray  # 2D grayscale, native size
    spacing_mm: tuple[float, float] | None = None  # (row, col)
    series: str = ""
    date: str = ""  # already formatted, e.g. 28.11.2026
    plane: str = ""  # sagittal / transvers / dorsal
    label: str = ""
    crop: tuple[float, float, float, float] | None = None  # x0, y0, x1, y1 native
    marks: list[tuple[float, float, str, bool]] = field(default_factory=list)  # x, y, label, lesion
    arrows: list[tuple[float, float, str]] = field(default_factory=list)  # tip x, y (native), color


def display_u8(gray: np.ndarray) -> np.ndarray:
    """Percentile window (1–99.5 %) like a reading station's auto W/L; robust to bright fat/fluid."""
    g = np.asarray(gray, dtype=np.float32)
    if g.ndim != 2:
        raise ValueError(f"expected 2D slice, got {g.shape}")
    lo, hi = np.percentile(g, (1.0, 99.5))
    if hi <= lo:
        hi = lo + 1.0
    return np.clip((g - lo) / (hi - lo) * 255.0, 0, 255).astype(np.uint8)


def _crop_box(sl: SliceInput) -> tuple[int, int, int, int]:
    h, w = sl.pixels.shape[:2]
    if sl.crop is None:
        return 0, 0, w, h
    x0, y0, x1, y1 = sl.crop
    x0, x1 = sorted((max(0, int(x0)), min(w, int(round(x1)))))
    y0, y1 = sorted((max(0, int(y0)), min(h, int(round(y1)))))
    if x1 - x0 < 8 or y1 - y0 < 8:
        return 0, 0, w, h
    return x0, y0, x1, y1


def _scaled_slice(sl: SliceInput, *, height: int | None = None, box: int | None = None):
    """(PIL RGB image, scale, crop box) for one slice, resized to a target height or square box."""
    from PIL import Image

    x0, y0, x1, y1 = _crop_box(sl)
    img = Image.fromarray(display_u8(sl.pixels)[y0:y1, x0:x1]).convert("RGB")
    w, h = img.size
    scale = (height / h) if height else (box / max(w, h))  # type: ignore[operator]
    size = (max(1, round(w * scale)), max(1, round(h * scale)))
    return img.resize(size, Image.Resampling.LANCZOS), scale, (x0, y0, x1, y1)


def _scale_bar(draw, img_w: int, img_h: int, spacing_mm, scale: float, unit: int) -> None:  # noqa: ANN001
    if not spacing_mm or spacing_mm[1] <= 0:
        return
    bar = SCALE_MM / spacing_mm[1] * scale
    if not 6 <= bar <= img_w * 0.6:
        return
    margin = 14 * unit
    x1, y = img_w - margin, img_h - margin
    x0 = x1 - bar
    draw.line([(x0 - unit, y), (x1 + unit, y)], fill=(0, 0, 0), width=5 * unit)  # dark edge: visible on bright tissue
    draw.line([(x0, y), (x1, y)], fill=WHITE, width=3 * unit)
    font = figure_font(13 * unit)
    text = f"{SCALE_MM:g} mm"
    tw = draw.textlength(text, font=font)
    draw.text((x1 - tw, y - 20 * unit), text, fill=WHITE, font=font, stroke_width=2 * unit, stroke_fill=(0, 0, 0))


def _footer(draw, img_h: int, text: str, unit: int) -> None:  # noqa: ANN001
    if text:
        draw.text((10 * unit, img_h - 22 * unit), text, fill=(220, 226, 232), font=figure_font(12 * unit))


def _footer_text(sl: SliceInput) -> str:
    return " · ".join(p for p in (sl.date, sl.series, sl.plane) if p)


def _arrow(draw, tip: tuple[float, float], color: str, size: tuple[int, int], unit: int) -> None:  # noqa: ANN001
    """Arrow pointing at ``tip`` from the side with the most room, dark-outlined to show on any tissue."""
    import math

    w, h = size
    tx, ty = tip
    length, head = 46 * unit, 14 * unit
    best = None
    for dx, dy in ((-1, -1), (1, -1), (-1, 1), (1, 1)):
        sx, sy = tx + dx * length / math.sqrt(2), ty + dy * length / math.sqrt(2)
        room = min(sx, w - sx, sy, h - sy)
        if best is None or room > best[0]:
            best = (room, sx, sy)
    _, sx, sy = best  # type: ignore[misc]
    ang = math.atan2(ty - sy, tx - sx)
    # Stop the shaft at the head's base so the tip stays sharp.
    bx, by = tx - head * 0.8 * math.cos(ang), ty - head * 0.8 * math.sin(ang)
    wing = [
        (tx, ty),
        (tx - head * math.cos(ang - 0.45), ty - head * math.sin(ang - 0.45)),
        (tx - head * math.cos(ang + 0.45), ty - head * math.sin(ang + 0.45)),
    ]
    rgb = ARROW_COLORS.get(color, ARROW_COLORS["yellow"])
    draw.line([(sx, sy), (bx, by)], fill=(0, 0, 0), width=6 * unit)
    draw.line([(sx, sy), (bx, by)], fill=rgb, width=3 * unit)
    draw.polygon(wing, fill=rgb, outline=(0, 0, 0))


def _draw_arrows(draw, sl: SliceInput, scale: float, origin: tuple[float, float], offset: tuple[float, float],  # noqa: ANN001
                 size: tuple[int, int], unit: int) -> None:
    ox, oy = origin  # crop origin, native px
    px, py = offset  # where the scaled slice sits in the tile
    for x, y, color in sl.arrows:
        tip = (px + (x - ox) * scale, py + (y - oy) * scale)
        if 0 <= tip[0] <= size[0] and 0 <= tip[1] <= size[1]:
            _arrow(draw, tip, color, size, unit)


def _spread(ys: list[float], gap: float, top: float, bottom: float) -> list[float]:
    """Move label centres apart so pills do not overlap, keeping order and the given range."""
    out: list[float] = []
    for y in ys:
        y = max(y, top)
        if out and y - out[-1] < gap:
            y = out[-1] + gap
        out.append(y)
    overflow = (out[-1] - bottom) if out else 0
    if overflow > 0:
        out = [y - overflow for y in out]
        for i in range(len(out) - 2, -1, -1):  # push back up where the shift caused overlaps
            if out[i + 1] - out[i] < gap:
                out[i] = out[i + 1] - gap
    return out


def _pill(draw, x: float, cy: float, text: str, lesion: bool, unit: int) -> float:  # noqa: ANN001
    """Draw a label pill whose left edge is ``x``; returns its right edge."""
    font = figure_font(14 * unit)
    tw = draw.textlength(text, font=font)
    pad, h = 9 * unit, 22 * unit
    box = [x, cy - h / 2, x + tw + 2 * pad, cy + h / 2]
    if lesion:
        draw.rounded_rectangle(box, radius=h / 2, fill=LESION)
        draw.text((x + pad, cy), text, fill=WHITE, font=font, anchor="lm")
    else:
        draw.rounded_rectangle(box, radius=h / 2, fill=PILL_DARK, outline=(120, 140, 150), width=unit)
        draw.text((x + pad, cy), text, fill=(226, 232, 240), font=font, anchor="lm")
    return box[2]


def _level_map_tile(sl: SliceInput, unit: int):  # noqa: ANN202 — PIL image
    from PIL import Image, ImageDraw

    img, scale, (cx0, cy0, _, _) = _scaled_slice(sl, height=LEVEL_MAP_HEIGHT * unit)
    gutter = GUTTER * unit
    tile = Image.new("RGB", (img.width + gutter, img.height), PANEL_BG)
    tile.paste(img, (gutter, 0))
    draw = ImageDraw.Draw(tile)
    marks = sorted(sl.marks, key=lambda m: m[1])
    pts = [(gutter + (mx - cx0) * scale, (my - cy0) * scale, lab, les) for mx, my, lab, les in marks]
    ys = _spread([p[1] for p in pts], 28 * unit, 16 * unit, img.height - 40 * unit)
    for (px, py, lab, les), ly in zip(pts, ys):
        right = _pill(draw, 8 * unit, ly, lab, les, unit)
        color = LESION if les else NORMAL
        draw.line([(right, ly), (px, py)], fill=color, width=2 * unit)
        r = 4 * unit
        draw.ellipse([px - r, py - r, px + r, py + r], fill=color, outline=(0, 0, 0))
    sub = ImageDraw.Draw(tile)
    _draw_arrows(sub, sl, scale, (cx0, cy0), (gutter, 0), tile.size, unit)
    _scale_bar(sub, tile.width, tile.height, sl.spacing_mm, scale, unit)
    _footer(sub, tile.height, _footer_text(sl), unit)
    return tile


def _legend(draw, x: float, y: float, unit: int) -> None:  # noqa: ANN001
    font = figure_font(14 * unit)
    for color, text in ((LESION, "lezyon ya da bası düzeyi"), (NORMAL, "olağan disk")):
        r = 6 * unit
        draw.ellipse([x, y - r, x + 2 * r, y + r], fill=color)
        draw.text((x + 2 * r + 8 * unit, y), text, fill=TEXT_DARK, font=font, anchor="lm")
        x += 2 * r + 8 * unit + draw.textlength(text, font=font) + 36 * unit


def render_level_map(slices: Sequence[SliceInput], *, unit: int = 1) -> bytes:
    from PIL import Image, ImageDraw

    if not 1 <= len(slices) <= 2:
        raise ValueError("a level map needs one or two slices")
    tiles = [_level_map_tile(s, unit) for s in slices]
    gap, margin, legend_h = 16 * unit, 8 * unit, 40 * unit
    width = sum(t.width for t in tiles) + gap * (len(tiles) - 1) + 2 * margin
    height = max(t.height for t in tiles) + 2 * margin + legend_h
    page = Image.new("RGB", (width, height), PAGE_BG)
    x = margin
    for t in tiles:
        page.paste(t, (x, margin))
        x += t.width + gap
    _legend(ImageDraw.Draw(page), margin + 4 * unit, height - legend_h / 2, unit)
    return _png(page)


def render_panel(slices: Sequence[SliceInput], *, unit: int = 1) -> bytes:
    from PIL import Image, ImageDraw

    if not 1 <= len(slices) <= 4:
        raise ValueError("a panel needs one to four slices")
    cell = PANEL_CELL * unit
    gap, margin, head, foot = 12 * unit, 8 * unit, 40 * unit, 44 * unit
    width = len(slices) * cell + gap * (len(slices) - 1) + 2 * margin
    height = head + cell + foot + 2 * margin
    page = Image.new("RGB", (width, height), PAGE_BG)
    draw = ImageDraw.Draw(page)
    for i, sl in enumerate(slices):
        img, scale, (cx0, cy0, _, _) = _scaled_slice(sl, box=cell)
        x = margin + i * (cell + gap)
        tile = Image.new("RGB", (cell, cell), PANEL_BG)
        off = ((cell - img.width) // 2, (cell - img.height) // 2)
        tile.paste(img, off)
        tdraw = ImageDraw.Draw(tile)
        _draw_arrows(tdraw, sl, scale, (cx0, cy0), off, (cell, cell), unit)
        _scale_bar(tdraw, cell, cell, sl.spacing_mm, scale, unit)
        page.paste(tile, (x, margin + head))
        draw.text((x, margin + head / 2), chr(ord("A") + i), fill=TEXT_DARK, font=figure_font(30 * unit), anchor="lm")
        caption = " · ".join(p for p in (sl.label, sl.plane) if p) or sl.series
        draw.text((x, margin + head + cell + foot / 2), caption[:40], fill=TEXT_DARK, font=figure_font(22 * unit), anchor="lm")
    return _png(page)


def _png(img) -> bytes:  # noqa: ANN001
    buf = BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def format_dicom_date(raw: str | None) -> str:
    text = (raw or "").strip()
    if len(text) == 8 and text.isdigit():
        return f"{text[6:8]}.{text[4:6]}.{text[0:4]}"
    return ""
