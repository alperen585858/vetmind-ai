"""Refuse to decode pixel data whose declared size would exhaust memory.

A small compressed file can declare a huge image (Rows × Columns × frames): ``pixel_array``
then allocates that much before anything else runs. The header is checked first.
"""

from __future__ import annotations

from typing import Any

# Decoded size of one instance. A 2000-frame 512×512 16-bit CT series is ~1 GiB; 2 GiB leaves
# room for real studies and stops a forged header from taking the whole worker.
MAX_DECODED_BYTES = 2 * 1024**3


class PixelBudgetError(ValueError):
    """The instance declares more decoded pixel data than one decode may allocate."""


def _int(ds: Any, name: str, default: int) -> int:
    try:
        value = int(getattr(ds, name, default) or default)
    except (TypeError, ValueError):
        raise PixelBudgetError(f"{name} is not a number") from None
    if value < 0:
        raise PixelBudgetError(f"{name} is negative")
    return value


def declared_pixel_bytes(ds: Any) -> int:
    rows, cols = _int(ds, "Rows", 0), _int(ds, "Columns", 0)
    frames = max(1, _int(ds, "NumberOfFrames", 1))
    samples = max(1, _int(ds, "SamplesPerPixel", 1))
    bits = _int(ds, "BitsAllocated", 16) or 16
    return rows * cols * frames * samples * max(1, (bits + 7) // 8)


def check_pixel_budget(ds: Any, limit: int = MAX_DECODED_BYTES) -> None:
    """Raise :class:`PixelBudgetError` before ``ds.pixel_array`` would exceed ``limit`` bytes."""
    size = declared_pixel_bytes(ds)
    if size > limit:
        raise PixelBudgetError(
            f"declared pixel data of {size / 1024**2:.0f} MiB exceeds the decode limit "
            f"of {limit / 1024**2:.0f} MiB"
        )
