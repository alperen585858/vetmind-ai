"""Citation numbers of an earlier draft, in the numbers of today's prompt.

[F#] and [S#] are positions in one prompt's lists. When a radiologist's decision takes a finding
out, or the search returns other passages, an old number points at something else. The earlier
draft's ``citation_map`` says what each number meant.
"""

from __future__ import annotations

import re

from app.llm.structured_output import MARKER_GROUP_RE

NO_LONGER_LISTED = {"tr": "[artık listede yok]", "en": "[no longer listed]"}

# A marker group, "(F1, F2)", or a bare F1. A bare or parenthesised S1 is the sacral vertebra.
_CITATION_RE = re.compile(
    r"(?P<lead>[ \t]*)(?:" + MARKER_GROUP_RE.pattern + r"|\(\s*(F\d+(?:\s*[,;]\s*F\d+)*)\s*\))|\b(?P<bare>F\d+)\b"
)


def renumber_citations(text: str, before: dict[str, str], today: dict[str, str], *, gone: str = "") -> str:
    """``text`` with each number replaced by today's number of the same finding or passage.

    ``before`` / ``today``: alias -> id. A number whose finding or passage is not listed today
    becomes ``gone``, so it can never be read as another one.
    """
    alias_of = {i: a for a, i in reversed(today.items())}

    def now(alias: str) -> str | None:
        meant = before.get(alias)
        if meant is None:
            return None
        return alias if today.get(alias) == meant else alias_of.get(meant)

    def replace(m: re.Match[str]) -> str:
        if m["bare"]:
            return now(m["bare"]) or gone
        old = re.split(r"\s*[,;]\s*", m[2] or m[3])
        new = [now(a) for a in old]
        if new == old:
            return m[0]
        kept = ", ".join(dict.fromkeys(a for a in new if a))
        parts = [f"[{kept}]" if m[2] else f"({kept})"] if kept else []
        if gone and None in new:
            parts.append(gone)
        return m["lead"] + " ".join(parts) if parts else ""

    return _CITATION_RE.sub(replace, text)
