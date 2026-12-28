"""Grounding checks for prompt-generated drafts (the "validation layer").

Runs inside ``ReportValidator`` so it re-checks after expert edits too. Only applies
to drafts with ``generation.prompt_version`` set — template/mock drafts carry no
inline citation markers. Produces warnings, never errors: a radiologist decides.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from app.llm.structured_output import (
    AUTO_FINDINGS_HEADER,
    MARKER_GROUP_RE,
    extract_markers,
    is_placeholder_text,
)
from app.schemas.report import DraftReport

SECTIONS = ("technique", "findings", "impression", "recommendations")
CITED_SECTIONS = ("findings", "impression")
MIN_CLAIM_CHARS = 25
MAX_LISTED_PER_SECTION = 3

# Certainty / absence claims a draft must not make. Hedged forms ("ekarte edilemez",
# "cannot be ruled out") are deliberately not matched.
OVERCLAIM_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("definitive diagnosis", re.compile(r"\bkesin\s+tan[ıi]|\bdefinitive(ly)?\b|\bdefinite diagnosis", re.I)),
    ("certainty", re.compile(r"\bkesinlikle\b|\bkesin olarak\b|\bwithout (any )?doubt\b|\bşüphesiz\b", re.I)),
    # (?![ae]?m[ae](?!k)) skips negated forms ("kesinleşmemiştir", "doğrulanamaz") while
    # "kesinleşmiştir" and "doğrulanmaktadır" still match.
    (
        "confirmed diagnosis",
        re.compile(
            r"\btan[ıi]\w*\s+(doğrulan|kesinleş)(?![ae]?m[ae](?!k))\w*|\bconfirm(s|ed)? the diagnosis\b"
            # "tanısı konulmuştur / konmuştur / konur", "tanı kesindir" ("konulamaz" is not matched).
            r"|\btan[ıi]\w*\s+kon(?:ul)?(?:muş|du|ur|maktad)\w*|\btan[ıi]\w*\s+kesindir\b", re.I
        ),
    ),
    (
        "excluded diagnosis",
        re.compile(r"\b(ekarte edil|dışlan)(di|mıştır|miştir|ır)\b|\bruled out\b|\brules out\b", re.I),
    ),
    (
        "absence of disease",
        re.compile(
            # Past and reported forms too: "saptanmamıştır", "izlenmemiştir", "görülmedi", "rastlanmadı".
            r"\b(patoloji|lezyon|anormallik)\w*\s+(?:\w+\s+)?"
            r"(saptanma(?:d|m[ıi]ş)|izlenme(?:d|miş)|görülme(?:d|miş)|rastlanma(?:d|m[ıi]ş)|yoktur|bulunmamaktad)\w*"
            r"|\bnormal sınırlarda\b|\b(çalışma|inceleme|tetkik)\s+normal(?:dir|di|\b)"
            r"|\bno (evidence of )?(abnormalit|patholog|lesion)\w*"
            r"|\b(normal study|within normal limits)\b"
            r"|\bno (disease|abnormality) (is |was )?(present|detected|seen|identified)"
            r"|\bhastalık\s+(yoktur|bulunmamaktad|saptanmad)\w*",
            re.I,
        ),
    ),
)

# A matched phrase used as a goal or negated is hedged, not a claim:
# "kesin tanı için biyopsi gerekir", "kesinlikle tanımlanamamış", "to confirm the diagnosis",
# "kesin tanı konulamaz", "cannot be definitively …".
_HEDGE_AFTER = re.compile(
    r"^[\s,]*(?:"
    r"için\b|amacıyla\b|açısından\b|koymak\b|konula(?:ma|mı|bil)|"
    r"(?:\w+\s+){0,2}\w*(?:ma|me)(?:z|mış|miş|maktadır|mektedir|dı|di)(?:t[ıi]r|d[ıi]r)?\b|"
    r"(?:\w+\s+){0,2}değil"
    r")",
    re.I,
)
_HEDGE_BEFORE = re.compile(
    r"(?:\bto|\bcannot|\bcan't|\bnot|\bunable to|\bwithout a|\bno)\s+(?:be\s+)?$", re.I
)


def is_hedged(text: str, start: int, end: int) -> bool:
    return bool(
        _HEDGE_AFTER.match(text[end: end + 60]) or _HEDGE_BEFORE.search(text[max(0, start - 25): start])
    )


def find_overclaim(pattern: re.Pattern[str], text: str) -> re.Match[str] | None:
    """First match of ``pattern`` that is not hedged by negation or a purpose clause."""
    for m in pattern.finditer(text):
        if not is_hedged(text, m.start(), m.end()):
            return m
    return None


# A full stop ends a sentence only before a word that does not start in lower case, so
# "örn. iskemik", "vs. simetri" and "3. ve 4. ventrikül" stay one sentence (case-sensitive on purpose).
_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+(?![a-zçğıöşü])|\n+")


# "1. ", "2) ", "1.1. ", "- ", "• " in front of a sentence; not the "12" of "12 mm kitle" or the ordinal of
# "4. lomber vertebra" and "3. ventrikül".
_LIST_MARK_RE = re.compile(r"^(?:[\s\-•*.)]+|\d{1,2}(?:\.\d{1,2})*(?:\)|\.(?=\s*$|\s+(?!"
    r"(?:servikal|tora[ks]|lomber|lumbar|sakral|cervical|thoracic|sacral|ventrik|ve\s+\d))))" + r")+"
)


def report_sentences(text: str) -> list[str]:
    """The sentences of a report section, list marks taken off (markers stay with their sentence)."""
    return _sentences(text)


def _sentences(text: str) -> list[str]:
    out: list[str] = []
    for raw in _SENTENCE_SPLIT_RE.split(text):
        s = _LIST_MARK_RE.sub("", raw).strip()
        if not s:
            continue
        # A marker placed after the full stop ("… var. [F1].") belongs to the previous sentence.
        if out and not MARKER_GROUP_RE.sub("", s).strip(" .;,"):
            out[-1] = f"{out[-1]} {s}"
        else:
            out.append(s)
    return out


# Lines that need no [F#]/[S#] marker: scoped pertinent negatives (from the checklist, not a
# finding) and DICOM-header safety alerts (record checks, not imaging claims).
_NEEDS_NO_CITATION_RE = re.compile(
    r"^(?:güvenlik(?: uyarısı)?|safety(?: alert)?)\s*:"
    r"|\bDICOM\b[^.]{0,80}\b(?:kilo|weight|tür|species)"
    # Scoped negatives and "preserved / unremarkable" checklist statements (Turkish verb forms
    # like izlenmedi, izlenmemiştir, saptanmamaktadır, değerlendirilememiştir).
    r"|\b(?:izlen|saptan|görül|gözlen|tespit edil|değerlendiril(?:e)?)m[ae](?:d[ıi]|m[ıi]ş(?:t[ıi]r)?|mekte(?:dir)?|makta(?:dır)?|z)\b"
    # Negated in the same sentence ("olağan dışı", "olağan değildir", "olağan olmayan",
    # "olağan sınırların dışında", "korunmuş değil"), it is abnormal: a finding that keeps its [F#].
    r"|\b(?:olağan(?:dır)?|korunmuş(?:tur)?)\b(?![^.;\n]{0,40}?\b(?:dış|değil|olmay|olmadı))"
    r"|\b(?:not|no)\b[^.]{0,60}\b(?:seen|identified|observed|detected)\b"
    # The code's own hedges for opposite readings (app/llm/opposing_readings.py, #485): their
    # markers sit in the sentence before, and they state no finding.
    r"|^Hangi okumanın doğru olduğu görüntülerin uzman|^Which reading is correct must be determined"
    r"|kesitler arasında tutarsız okuma vardır; bu konuda kesin bir yargı|inconsistent across slices; no firm conclusion",
    re.IGNORECASE,
)


# The label in front of a safety alert, also as a list item or in bold.
SAFETY_LABEL_RE = re.compile(
    r"^[ \t\-•*]*(?:\d{1,2}[.)][ \t]*)?\**(?:güvenlik(?: uyarı(?:sı|ları))?|safety(?: alerts?)?)[ \t*]*:\**", re.I | re.M
)


def needs_no_citation(sentence: str) -> bool:
    return bool(_NEEDS_NO_CITATION_RE.search(sentence))


def _is_claim(sentence: str) -> bool:
    return (
        len(sentence) >= MIN_CLAIM_CHARS
        and not sentence.endswith(":")
        and not needs_no_citation(sentence)
    )


def cited_claims(text: str) -> list[tuple[str, list[str]]]:
    """Claim sentences that carry markers, with their markers in order."""
    return [(s, extract_markers(s)) for s in _sentences(text) if _is_claim(s) and MARKER_GROUP_RE.search(s)]


def uncited_claims(text: str) -> list[str]:
    """Claim sentences in ``text`` without any [F#]/[S#] marker."""
    return [s for s in _sentences(text) if _is_claim(s) and not MARKER_GROUP_RE.search(s)]


def _short(sentence: str, n: int = 90) -> str:
    return sentence if len(sentence) <= n else sentence[: n - 1] + "…"


@dataclass
class GroundingStats:
    """Raw grounding measurements; ``check_grounding`` turns them into warnings and
    ``app.evaluation`` aggregates them into scores."""

    claim_sentences: int = 0
    uncited: dict[str, list[str]] = field(default_factory=dict)  # section -> sentences
    unknown_refs: dict[str, list[str]] = field(default_factory=dict)  # section -> aliases
    overclaims: list[tuple[str, str, str]] = field(default_factory=list)  # (section, label, text)
    finding_aliases: list[str] = field(default_factory=list)
    omitted_findings: list[str] = field(default_factory=list)
    uncited_differentials: list[str] = field(default_factory=list)  # differential names
    invented_safety: list[str] = field(default_factory=list)  # sections with an alert no check raised
    blank_sections: list[str] = field(default_factory=list)  # filled with placeholder text
    # (section, sentence, aliases of the other reading): one of two opposite readings stated alone
    one_sided: list[tuple[str, str, list[str]]] = field(default_factory=list)

    @property
    def uncited_count(self) -> int:
        return sum(len(v) for v in self.uncited.values())

    @property
    def citation_coverage(self) -> float:
        """Share of claim sentences in findings/impression that carry a citation."""
        if not self.claim_sentences:
            return 1.0
        return 1 - self.uncited_count / self.claim_sentences

    @property
    def finding_coverage(self) -> float:
        if not self.finding_aliases:
            return 1.0
        return 1 - len(self.omitted_findings) / len(self.finding_aliases)


def analyze_grounding(report: DraftReport) -> GroundingStats:
    known = report.citation_map
    stats = GroundingStats(finding_aliases=[a for a in known if a.startswith("F")])
    cited_anywhere: set[str] = set()

    for name in SECTIONS:
        text = getattr(report, name).text
        # Our own placeholder for a section the model left blank: never a model claim.
        if is_placeholder_text(text):
            stats.blank_sections.append(name)
            continue
        if text.startswith(tuple(AUTO_FINDINGS_HEADER.values())):
            # Rebuilt from structured findings; its [F#] markers still count as mentions.
            stats.blank_sections.append(name)
            cited_anywhere.update(extract_markers(text))
            continue
        markers = extract_markers(text)
        cited_anywhere.update(markers)
        unknown = [m for m in markers if m not in known]
        if unknown:
            stats.unknown_refs[name] = unknown
        if report.generation.safety_alerts == [] and SAFETY_LABEL_RE.search(text):
            stats.invented_safety.append(name)
        for label, pattern in OVERCLAIM_PATTERNS:
            match = find_overclaim(pattern, text)
            if match:
                stats.overclaims.append((name, label, match.group(0)))

    diff_unknown: list[str] = []
    for d in report.differentials:
        cited_anywhere.update(d.citations)
        diff_unknown += [a for a in d.citations if a not in known and a not in diff_unknown]
        if not d.citations:
            stats.uncited_differentials.append(d.name)
    if diff_unknown:
        stats.unknown_refs["differentials"] = diff_unknown

    for name in CITED_SECTIONS:
        if name in stats.blank_sections:
            continue
        claims = [s for s in _sentences(getattr(report, name).text) if _is_claim(s)]
        stats.claim_sentences += len(claims)
        uncited = [s for s in claims if not MARKER_GROUP_RE.search(s)]
        if uncited:
            stats.uncited[name] = uncited

    stats.one_sided = _one_sided_readings(report, skip=set(stats.blank_sections))
    stats.omitted_findings = [a for a in stats.finding_aliases if a not in cited_anywhere]
    return stats


def _one_sided_readings(report: DraftReport, *, skip: set[str]) -> list[tuple[str, str, list[str]]]:
    """Sentences citing findings of only one of two opposite readings (#183): slices disagree,
    so a sentence must give both readings, not one of them as a plain fact."""
    conflicts = report.generation.opposing_readings or []
    if not conflicts:
        return []
    alias_of = {fid: alias for alias, fid in report.citation_map.items()}
    sides_by_conflict = [
        [{alias_of[f] for f in side if f in alias_of} for side in sides] for sides in conflicts
    ]
    out: list[tuple[str, str, list[str]]] = []
    for name in CITED_SECTIONS:
        if name in skip:
            continue
        for sentence, markers in cited_claims(getattr(report, name).text):
            cited = set(markers)
            for sides in sides_by_conflict:
                hit = [bool(cited & side) for side in sides]
                if sum(hit) == 1:
                    other = sorted(a for side, h in zip(sides, hit) if not h for a in side)
                    if other:
                        out.append((name, sentence, other))
                        break
    return out


# Prompt guidance (expert lessons, style examples) steers the wording; it is never a source and
# never belongs in the report. A model that cites or copies it is flagged.
_GUIDANCE_LEAK_RE = re.compile(
    r"\[[^\]\n]*\b(?:expert[_ ]lessons?|style[_ ]examples?|lessons?)\b[^\]\n]*\]"
    r"|</?\s*(?:expert_lessons|style_examples?|example_report)\s*>"
    r"|EXPERT LESSONS FROM PAST REVISIONS|EXPERT REPORT (?:STYLE )?EXAMPLES?",
    re.I,
)


def check_grounding(report: DraftReport) -> list[str]:
    if not report.generation.prompt_version:
        return []
    stats = analyze_grounding(report)
    known = report.citation_map
    warnings: list[str] = []
    for name in SECTIONS:
        match = _GUIDANCE_LEAK_RE.search(getattr(report, name).text or "")
        if match:
            warnings.append(
                f"Grounding: {name} cites or copies prompt guidance (\"{_short(match.group(0), 60)}\") — "
                "expert lessons and style examples are not sources; remove it."
            )
    for name in SECTIONS:
        if name in stats.unknown_refs:
            warnings.append(
                f"Grounding: {name} cites unknown reference(s) {', '.join(stats.unknown_refs[name])} — "
                "not in the findings/passages given to the model."
            )
        for section, label, text in stats.overclaims:
            if section == name:
                warnings.append(
                    f"Grounding: {name} contains a {label} statement (\"{text}\"); "
                    "drafts must keep findings hedged."
                )
        if name in stats.invented_safety:
            warnings.append(
                f"Grounding: {name} has a safety alert line, but no DICOM header check raised one — "
                "the model wrote it; verify or remove it."
            )
        for line in report.generation.removed_safety_lines:
            if line.section == name:
                warnings.append(
                    f"Grounding: {name} had a safety alert no DICOM header check raised; it was removed "
                    f"from the draft: \"{line.text}\""
                )
    if stats.blank_sections:
        warnings.append(
            f"Grounding: model left section(s) empty: {', '.join(stats.blank_sections)} — "
            "placeholder or auto-listed findings were inserted; write these sections manually."
        )
    if "differentials" in stats.unknown_refs:
        warnings.append(
            f"Grounding: differentials cites unknown reference(s) {', '.join(stats.unknown_refs['differentials'])} — "
            "not in the findings/passages given to the model."
        )
    if stats.uncited_differentials:
        warnings.append(
            f"Grounding: {len(stats.uncited_differentials)} differential(s) without citation: "
            + ", ".join(f'"{_short(n, 60)}"' for n in stats.uncited_differentials)
            + "."
        )
    for name in CITED_SECTIONS:
        uncited = stats.uncited.get(name)
        if uncited:
            listed = "; ".join(f'"{_short(s)}"' for s in uncited[:MAX_LISTED_PER_SECTION])
            more = f" (+{len(uncited) - MAX_LISTED_PER_SECTION} more)" if len(uncited) > MAX_LISTED_PER_SECTION else ""
            warnings.append(f"Grounding: {len(uncited)} uncited statement(s) in {name}: {listed}{more}.")
    for name, sentence, other in stats.one_sided[:MAX_LISTED_PER_SECTION]:
        warnings.append(
            f"Grounding: {name} states one of two opposite readings alone: \"{_short(sentence)}\" — "
            f"other slices read it the other way ({', '.join(other)}); give both readings."
        )
    warnings.extend(_verification_warnings(report))
    if stats.omitted_findings:
        warnings.append(
            "Grounding: imaging finding(s) not mentioned in the draft: "
            + ", ".join(f"{a} ({known[a]})" for a in stats.omitted_findings)
            + "."
        )
    return warnings


def _verification_warnings(report: DraftReport) -> list[str]:
    """Judge verdicts that still apply: a sentence the expert has since rewritten is skipped."""
    if report.verification is None:
        return []
    out = []
    for v in report.verification.verdicts:
        if v.label == "supported" or v.sentence not in getattr(report, v.section).text:
            continue
        note = f" — {v.note}" if v.note else ""
        out.append(
            f"Verification: {v.section} sentence is {v.label} ({v.error_type}): \"{_short(v.sentence)}\"{note}"
        )
    return out
