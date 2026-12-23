"""Radiologist verdicts on validation warnings: how often each check misfires.

A check that warns wrongly too often teaches the radiologist to skip the whole warning card,
so every check needs its own false-alarm rate. Radiologists mark single warnings "wrong" (or
"useful") on the draft (``DraftReport.warning_verdicts``); this module groups them by check.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterable
from typing import TYPE_CHECKING, Any

from app.schemas.case import CaseRecord

if TYPE_CHECKING:
    from app.services.app_settings_store import AppSettingsStore

# (check id, pattern on the warning text) — first match wins. Texts: app/llm/grounding.py,
# app/llm/consistency.py, app/validation/image_side.py.
_KINDS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("side", re.compile(r"^Consistency: \w+ says (?:left|right) ")),
    ("level", re.compile(r"^Consistency: \w+ names level ")),
    ("size", re.compile(r"^Consistency: \w+ gives a size of ")),
    ("species", re.compile(r"^Consistency: \w+ names another species ")),
    ("sex", re.compile(r"^Consistency: \w+ gives another sex ")),
    ("english", re.compile(r"^Consistency: \w+ has an English sentence ")),
    ("compression", re.compile(r"^Consistency: \w+ reports a disc herniation")),
    ("unsupported_normal", re.compile(r"^Consistency: \w+ calls a structure normal ")),
    ("certainty", re.compile(r"^Consistency: \w+ states an uncertain finding as certain ")),
    ("clinical_prediction", re.compile(r"^Consistency: \w+ predicts a clinical exam result")),
    ("contradiction", re.compile(r"^Consistency: the draft calls the ")),
    ("overclaim", re.compile(r"^Grounding: \w+ contains a .+ statement")),
    ("one_sided_reading", re.compile(r"^Grounding: \w+ (?:states|gave) one of two opposite readings")),
    ("uncited", re.compile(r"^Grounding: \d+ (?:uncited statement|differential\(s\) without citation)")),
    ("unknown_reference", re.compile(r"^Grounding: \w+ cites unknown reference")),
    ("invented_safety", re.compile(r"^Grounding: \w+ (?:has a safety alert line|had a safety alert)")),
    ("omitted_finding", re.compile(r"^Grounding: imaging finding\(s\) not mentioned")),
    ("empty_section", re.compile(r"^Grounding: model left section")),
    ("image_side", re.compile(r"^Image check: finding \S+ says (?:left|right) ")),
    ("verifier", re.compile(r"^Verification: ")),
)
CHECK_KINDS = tuple(k for k, _ in _KINDS)

# Admin setting (app_settings store): checks shown as minor warnings even when their kind is
# serious, because radiologists marked them wrong too often. Nothing is hidden, only grouped.
MINOR_CHECKS_KEY = "warning_checks"


def minor_checks(store: AppSettingsStore | None) -> list[str]:
    """Checks an admin demoted to minor warnings (unknown ids from older versions dropped)."""
    row = store.get(MINOR_CHECKS_KEY) if store is not None else None
    return sorted(k for k in (row or {}).get("minor", []) if k in CHECK_KINDS)


def set_minor_check(store: AppSettingsStore, check: str, minor: bool, *, updated_by: str | None = None) -> list[str]:
    """Demote (``minor=True``) or restore one check; returns the new list."""
    if check not in CHECK_KINDS:
        raise KeyError(check)
    current = set(minor_checks(store))
    current = current | {check} if minor else current - {check}
    store.set(MINOR_CHECKS_KEY, {"minor": sorted(current)}, updated_by=updated_by)
    return sorted(current)


def warning_kind(warning: str) -> str | None:
    """The check that produced ``warning``; None for structural notes nobody needs to judge."""
    for kind, pattern in _KINDS:
        if pattern.search(warning):
            return kind
    return None


def summarize_verdicts(cases: Iterable[CaseRecord], minor: list[str] | None = None) -> dict:
    """Per check: warnings shown on drafts, and how radiologists judged them."""
    shown: dict[str, int] = defaultdict(int)
    wrong: dict[str, int] = defaultdict(int)
    useful: dict[str, int] = defaultdict(int)
    for case in cases:
        report = case.draft_report
        if report is None:
            continue
        for w in report.validation_warnings:
            kind = warning_kind(w)
            if kind:
                shown[kind] += 1
        for v in report.warning_verdicts:
            kind = warning_kind(v.warning)
            if kind:
                (wrong if v.verdict == "wrong" else useful)[kind] += 1
    checks: list[dict[str, Any]] = []
    for kind in CHECK_KINDS:
        # A demoted check stays listed even with no warnings yet, so the admin can restore it.
        if not (shown[kind] or wrong[kind] or useful[kind] or kind in (minor or ())):
            continue
        judged = wrong[kind] + useful[kind]
        checks.append({
            "check": kind,
            "shown": shown[kind],
            "wrong": wrong[kind],
            "useful": useful[kind],
            # Share of judged warnings marked wrong; None until someone judged one.
            "wrong_rate": round(wrong[kind] / judged, 3) if judged else None,
            "minor": kind in (minor or ()),
        })
    checks.sort(key=lambda c: (-(c["wrong_rate"] or 0.0), -c["shown"]))
    return {
        "checks": checks,
        "judged": sum(c["wrong"] + c["useful"] for c in checks),
        "minor": sorted(minor or ()),
        "note": "Only warnings a radiologist judged count in wrong_rate; unjudged ones are not assumed right.",
    }
