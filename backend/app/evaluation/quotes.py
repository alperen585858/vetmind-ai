"""Look up words a judge model says it copied from a text."""

from __future__ import annotations

import re

MIN_QUOTE_CHARS = 6
_UNIT_END = re.compile(r"[.!?](?=\s)|[\n|;]")


def plain(text: str) -> str:
    text = text.replace("İ", "i")  # str.lower() would add a combining dot
    return " ".join(text.replace("–", "-").replace("—", "-").lower().split()).strip(" .…\"'")


def find_quote(quote: str, text: str) -> tuple[str, str]:
    """(the words, the sentence or list entry they stand in), both in plain form.
    Raises ValueError when the words are too short to identify a place, or are not in the text."""
    words = plain(quote)
    if len(words) < MIN_QUOTE_CHARS:
        raise ValueError("the quote is too short to identify a place")
    if words not in plain(text):
        raise ValueError("the quoted words are not in the text")
    units = [plain(u) for u in _UNIT_END.split(text)]
    return words, next((u for u in units if words in u), plain(text))
