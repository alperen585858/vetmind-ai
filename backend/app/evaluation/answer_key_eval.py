"""Score a draft report against an expert answer key (deterministic, no LLM judge).

An answer key is the short list a radiologist would tick off when grading the draft:

    {
      "case": "mia-thoracolumbar-mr",
      "must_find": [{"id": "cord_lesion", "points": 3, "keywords": ["intramedüller", "hiperintens"]}],
      "must_not":  [{"id": "ivdd_top", "penalty": 3, "keywords": ["IVDD", "disk ekstrüzyon"],
                     "scope": "lead"}]
    }

must_find items score their points when any keyword appears (optionally only in ``section``).
must_not items cost their penalty when a keyword appears in a sentence that is not negated
("bası izlenmedi" does not claim compression). ``scope: "lead"`` checks only the first
impression line: "IVDD as the leading diagnosis", not "IVDD is less likely".

Keyword matching is crude on purpose: it is fast, free and repeatable, so a prompt change
can be scored before and after on the same draft. The judge-based reference evaluation
(``reference_eval``) is the slower, finer tool.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Iterable, Literal

SECTIONS = ("technique", "findings", "impression", "recommendations")

# A sentence with one of these is a negation or a down-ranking, not a claim.
_NEGATION_RE = re.compile(
    # -medi / -memiş(tir) / -memekte forms; "izlenmekle" (is seen) must not match.
    r"(?:izlen|saptan|görül|gözlen|bulun|tespit edil)m[ae](?:d[ıi]|m[ıi][şs]|mekte|makta|yen|yan)|"
    r"yoktur|\byok\b|bas[ıi]s[ıi]z|kompresyonsuz|non-?kompres|"
    r"daha az olası|olası değil|düşük olasılık|dışlan|ekarte|"
    r"\bno\b|\bnot\b|without|less likely|unlikely|ruled out",
    re.IGNORECASE,
)
_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?;])\s+|\n+")


def _fold(text: str) -> str:
    """Case- and accent-insensitive form ("İ"/"ı" and "I"/"i" compare equal)."""
    text = text.replace("İ", "i").replace("I", "ı").lower().replace("ı", "i")
    return "".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c))


def _sentences(text: str) -> list[str]:
    return [s.strip() for s in _SENTENCE_SPLIT_RE.split(text or "") if s.strip()]


def _hits(text: str, keywords: Iterable[str]) -> list[str]:
    folded = _fold(text)
    return [k for k in keywords if k and _fold(k) in folded]


def _lead_line(impression: str) -> str:
    for line in (impression or "").splitlines():
        line = line.strip().lstrip("-•*0123456789. )").strip()
        if line:
            return _sentences(line)[0] if _sentences(line) else line
    return ""


@dataclass(frozen=True)
class ItemResult:
    id: str
    kind: Literal["must_find", "must_not"]
    points: float
    max_points: float
    matched: list[str] = field(default_factory=list)
    what: str = ""


@dataclass(frozen=True)
class AnswerKeyScore:
    case: str
    score: float
    max_score: float
    penalties: float
    items: list[ItemResult]

    @property
    def net(self) -> float:
        return self.score - self.penalties

    @property
    def percent(self) -> float:
        return round(100.0 * max(0.0, self.net) / self.max_score, 1) if self.max_score else 0.0

    def as_dict(self) -> dict[str, Any]:
        return {
            "case": self.case,
            "score": self.score,
            "max_score": self.max_score,
            "penalties": self.penalties,
            "net": self.net,
            "percent": self.percent,
            "items": [item.__dict__ for item in self.items],
        }


def report_sections(report: Any, *, prefer_ai: bool = True) -> dict[str, str]:
    """Section texts of a DraftReport (or a plain dict). ``prefer_ai`` scores the model's own
    text (``ai_sections``), not the radiologist's edits made before approval."""
    if isinstance(report, dict):
        ai = report.get("ai_sections") or {}
        get = lambda k: report.get(k)  # noqa: E731
    else:
        ai = getattr(report, "ai_sections", None) or {}
        get = lambda k: getattr(report, k, None)  # noqa: E731
    out: dict[str, str] = {}
    for key in SECTIONS:
        if prefer_ai and ai.get(key):
            out[key] = str(ai[key])
            continue
        value = get(key)
        if isinstance(value, dict):
            value = value.get("text")
        elif value is not None and hasattr(value, "text"):
            value = value.text
        out[key] = str(value or "")
    return out


def score_report(sections: dict[str, str], key: dict[str, Any]) -> AnswerKeyScore:
    full = "\n".join(sections.get(s, "") for s in SECTIONS)
    items: list[ItemResult] = []
    score = 0.0
    max_score = 0.0
    for item in key.get("must_find", []):
        pts = float(item.get("points", 1))
        max_score += pts
        text = sections.get(item["section"], "") if item.get("section") else full
        matched = _hits(text, item.get("keywords", []))
        got = pts if matched else 0.0
        score += got
        items.append(ItemResult(item["id"], "must_find", got, pts, matched, item.get("what", "")))

    penalties = 0.0
    for item in key.get("must_not", []):
        pen = float(item.get("penalty", 1))
        keywords = item.get("keywords", [])
        if item.get("scope") == "lead":
            candidates = [_lead_line(sections.get("impression", ""))]
        else:
            text = sections.get(item["section"], "") if item.get("section") else full
            candidates = _sentences(text)
        negation_aware = item.get("negation_aware", True)
        matched: list[str] = []
        for sentence in candidates:
            if negation_aware and _NEGATION_RE.search(sentence):
                continue
            matched.extend(h for h in _hits(sentence, keywords) if h not in matched)
        lost = pen if matched else 0.0
        penalties += lost
        items.append(ItemResult(item["id"], "must_not", -lost, 0.0, matched, item.get("what", "")))
    return AnswerKeyScore(
        case=str(key.get("case", "")),
        score=score,
        max_score=max_score,
        penalties=penalties,
        items=items,
    )


def format_score(result: AnswerKeyScore) -> str:
    lines = [
        f"{result.case}: {result.net:g}/{result.max_score:g} "
        f"(bulunan {result.score:g}, ceza {result.penalties:g}) — %{result.percent:g}"
    ]
    for item in result.items:
        if item.kind == "must_find":
            mark = "✓" if item.points else "✗"
            lines.append(f"  {mark} {item.id} ({item.points:g}/{item.max_points:g}) {', '.join(item.matched)}")
        elif item.points:
            lines.append(f"  ! {item.id} ({item.points:g}) {', '.join(item.matched)}")
    return "\n".join(lines)
