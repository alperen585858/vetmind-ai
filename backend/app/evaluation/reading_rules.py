"""Scorecard for the slice-reading rules (`app.models.reading_consistency`).

The rules read a finding's text for four aspects: lateral ventricle symmetry, ventricle size,
the wider side and a midline shift. Conflicts between slices and the fixed wording of #485 rest
on them, so a reading that is reversed ("kaymamış" read as a shift) is worse than one that is
missed. This module runs the rules on sentences whose answers are known and counts, per
aspect and per group, readings that are right, reversed, missed or invented.

Sentence file, one sentence per line (UTF-8):

    # group: negation
    Orta hat kaymamıştır. | orta=yok
    Sağ lateral ventrikül soldan geniş. | simetri=asimetrik taraf=sag
    L7-S1 düzeyinde kayma izlenmektedir.

Keys: ``simetri`` (simetrik | asimetrik), ``boyut`` (normal | genis), ``taraf`` (sag | sol),
``orta`` (yok | var), ``kod`` (the finding code, default ``BRAIN-FINDING``). An aspect that a
line does not name must give no reading. A line that cannot be read is refused with its
number, never skipped.

A file holds one language: ``sentences.txt`` Turkish, ``sentences_en.txt`` English (the VLM writes
its findings in English when ``VETMIND_LLM_REPORT_LANGUAGE=en``). The keys keep their Turkish
names in both. A scorecard counts each language on its own as well.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.models.reading_consistency import ASPECTS, finding_reading, wider_side
from app.schemas.enums import FindingStatus
from app.schemas.findings import EvidenceReference, Finding

AspectKey = Literal["symmetry", "size", "wider_side", "midline"]
Language = Literal["tr", "en"]
Outcome = Literal["right", "reversed", "missed", "invented"]

ASPECT_KEYS: tuple[AspectKey, ...] = ("symmetry", "size", "wider_side", "midline")
ASPECT_LABELS_TR: dict[AspectKey, str] = {
    "symmetry": "Lateral ventrikül simetrisi",
    "size": "Ventrikül boyutu",
    "wider_side": "Geniş taraf",
    "midline": "Orta hat kayması",
}
DEFAULT_CODE = "BRAIN-FINDING"

# File key → (aspect, {file value: reading the rules give}).
_KEYS: dict[str, tuple[AspectKey, dict[str, str]]] = {
    "simetri": ("symmetry", {"simetrik": "normal", "asimetrik": "abnormal"}),
    "boyut": ("size", {"normal": "normal", "genis": "abnormal"}),
    "taraf": ("wider_side", {"sag": "sağ", "sol": "sol"}),
    "orta": ("midline", {"yok": "normal", "var": "abnormal"}),
}
_OPPOSITE = {"normal": "abnormal", "abnormal": "normal", "sağ": "sol", "sol": "sağ"}
_SHOWN = {
    "symmetry": {"normal": "simetrik", "abnormal": "asimetrik"},
    "size": {"normal": "normal boyutta", "abnormal": "genişlemiş"},
    "wider_side": {"sağ": "sağ daha geniş", "sol": "sol daha geniş"},
    "midline": {"normal": "kayma yok", "abnormal": "kayma var"},
}


class SentenceFileError(ValueError):
    """A line of a sentence file that cannot be read."""

    def __init__(self, line_no: int, reason: str) -> None:
        super().__init__(f"line {line_no}: {reason}")
        self.line_no = line_no
        self.reason = reason


@dataclass(frozen=True)
class Sentence:
    line_no: int
    group: str
    text: str
    expected: dict[AspectKey, str]
    code: str = DEFAULT_CODE
    language: Language = "tr"


def parse_sentences(content: str, language: Language = "tr") -> list[Sentence]:
    """Read a sentence file; raise SentenceFileError on the first line that cannot be read."""
    group = ""
    sentences: list[Sentence] = []
    seen: dict[str, int] = {}
    for line_no, raw in enumerate(content.splitlines(), start=1):
        line = raw.strip()
        if not line:
            continue
        if line.startswith("#"):
            head = line.lstrip("#").strip()
            if head.lower().startswith("group:"):
                group = head.split(":", 1)[1].strip()
                if not group:
                    raise SentenceFileError(line_no, "empty group name")
            continue
        if not group:
            raise SentenceFileError(line_no, "sentence before the first '# group:' line")
        text, _, spec = line.partition("|")
        text = text.strip()
        if not text:
            raise SentenceFileError(line_no, "empty sentence")
        if "|" in spec:
            raise SentenceFileError(line_no, "more than one '|'")
        if text in seen:
            raise SentenceFileError(line_no, f"same sentence as line {seen[text]}")
        seen[text] = line_no
        expected: dict[AspectKey, str] = {}
        code = DEFAULT_CODE
        for token in spec.split():
            key, eq, value = token.partition("=")
            if not eq or not value:
                raise SentenceFileError(line_no, f"'{token}' is not key=value")
            if key == "kod":
                code = value
                continue
            if key not in _KEYS:
                raise SentenceFileError(line_no, f"unknown key '{key}'")
            aspect, values = _KEYS[key]
            if value not in values:
                raise SentenceFileError(line_no, f"'{key}' must be one of {', '.join(values)}")
            if aspect in expected:
                raise SentenceFileError(line_no, f"'{key}' given twice")
            expected[aspect] = values[value]
        sentences.append(Sentence(line_no, group, text, expected, code, language))
    if not sentences:
        raise SentenceFileError(0, "no sentences")
    return sentences


def read(sentence: Sentence) -> dict[AspectKey, str | None]:
    """What the rules read in one sentence, as one finding of the given code."""
    finding = Finding(
        finding_id=f"s{sentence.line_no}",
        finding_code=sentence.code,
        description=sentence.text,
        anatomical_location="Beyin",
        finding_status=FindingStatus.UNCERTAIN,
        source_model="reading-rules-eval",
        evidence_references=[
            EvidenceReference(evidence_id=f"e{sentence.line_no}", description="cümle", series_instance_uid="s")
        ],
    )
    symmetry, size, midline = ASPECTS
    return {
        "symmetry": finding_reading(finding, symmetry),
        "size": finding_reading(finding, size),
        "wider_side": wider_side(finding),
        "midline": finding_reading(finding, midline),
    }


def outcome(expected: str | None, got: str | None) -> Outcome:
    if expected == got:
        return "right"
    if expected is None:
        return "invented"
    if got is None:
        return "missed"
    return "reversed" if _OPPOSITE.get(expected) == got else "invented"


def shown(aspect: AspectKey, reading: str | None) -> str:
    return "-" if reading is None else _SHOWN[aspect].get(reading, reading)


class Tally(BaseModel):
    sentences: int = 0
    right: int = 0
    reversed: int = 0
    missed: int = 0
    invented: int = 0

    @property
    def wrong(self) -> int:
        return self.reversed + self.missed + self.invented

    def add(self, result: Outcome) -> None:
        self.sentences += 1
        setattr(self, result, getattr(self, result) + 1)

    def accuracy(self) -> float:
        return round(self.right / self.sentences, 4) if self.sentences else 0.0


class Miss(BaseModel):
    line: int
    language: Language = "tr"
    group: str
    text: str
    aspect: AspectKey
    expected: str
    got: str
    outcome: Outcome


class GroupScore(BaseModel):
    group: str
    sentences: int
    wrong_sentences: int
    tally: Tally


class AspectScore(BaseModel):
    aspect: AspectKey
    label_tr: str
    tally: Tally
    accuracy: float


class LanguageScore(BaseModel):
    language: Language
    sentences: int
    sentences_all_right: int
    tally: Tally = Field(description="all four aspects of this language's sentences together")


class Scorecard(BaseModel):
    kind: Literal["reading-rules-scorecard"] = "reading-rules-scorecard"
    schema_version: int = 2
    created_at: str
    label: str = ""
    source: str = Field(description="which sentence file, as a name and not a path")
    sentences: int
    sentences_all_right: int
    aspects: list[AspectScore]
    groups: list[GroupScore]
    misses: list[Miss]
    # Empty in scorecards from before the English set (schema 1): all Turkish.
    languages: list[LanguageScore] = Field(default_factory=list)

    @property
    def reversed(self) -> int:
        return sum(a.tally.reversed for a in self.aspects)


@dataclass
class _GroupAcc:
    sentences: int = 0
    wrong: int = 0
    tally: Tally = field(default_factory=Tally)


def score(sentences: list[Sentence], *, source: str, label: str = "") -> Scorecard:
    by_aspect = {key: Tally() for key in ASPECT_KEYS}
    by_group: dict[str, _GroupAcc] = {}
    by_language: dict[Language, _GroupAcc] = {}
    misses: list[Miss] = []
    all_right = 0
    for sentence in sentences:
        got = read(sentence)
        acc = by_group.setdefault(sentence.group, _GroupAcc())
        lang = by_language.setdefault(sentence.language, _GroupAcc())
        lang.sentences += 1
        acc.sentences += 1
        wrong = False
        for key in ASPECT_KEYS:
            expected = sentence.expected.get(key)
            result = outcome(expected, got[key])
            by_aspect[key].add(result)
            acc.tally.add(result)
            lang.tally.add(result)
            if result != "right":
                wrong = True
                misses.append(
                    Miss(
                        line=sentence.line_no,
                        language=sentence.language,
                        group=sentence.group,
                        text=sentence.text,
                        aspect=key,
                        expected=shown(key, expected),
                        got=shown(key, got[key]),
                        outcome=result,
                    )
                )
        acc.wrong += wrong
        lang.wrong += wrong
        all_right += not wrong
    return Scorecard(
        created_at=datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        label=label,
        source=source,
        sentences=len(sentences),
        sentences_all_right=all_right,
        aspects=[
            AspectScore(aspect=key, label_tr=ASPECT_LABELS_TR[key], tally=t, accuracy=t.accuracy())
            for key, t in by_aspect.items()
        ],
        groups=[
            GroupScore(group=name, sentences=a.sentences, wrong_sentences=a.wrong, tally=a.tally)
            for name, a in by_group.items()
        ],
        misses=misses,
        languages=[
            LanguageScore(language=name, sentences=a.sentences, sentences_all_right=a.sentences - a.wrong, tally=a.tally)
            for name, a in by_language.items()
        ],
    )


_OUTCOME_TR = {"reversed": "tersine", "missed": "kaçtı", "invented": "uydurdu"}
_LANGUAGE_TR = {"tr": "Türkçe", "en": "İngilizce"}


def render(card: Scorecard) -> str:
    """Turkish markdown for people."""
    lines = [
        f"# Okuma kuralları karnesi — {card.created_at}",
        "",
        f"Kaynak: {card.source}" + (f" · {card.label}" if card.label else ""),
        f"{card.sentences} cümle; dört konuda da doğru okunan: {card.sentences_all_right}.",
        "",
        "| Konu | Doğru | Tersine | Kaçtı | Uydurdu |",
        "|---|---|---|---|---|",
    ]
    for a in card.aspects:
        t = a.tally
        lines.append(
            f"| {a.label_tr} | {t.right}/{t.sentences} ({round(a.accuracy * 100)}%) | {t.reversed} | {t.missed} | {t.invented} |"
        )
    if len(card.languages) > 1:
        lines += ["", "## Diller", "", "| Dil | Cümle | Dördü de doğru | Doğru okuma | Tersine | Kaçtı | Uydurdu |", "|---|---|---|---|---|---|---|"]
        for lang in card.languages:
            t = lang.tally
            lines.append(
                f"| {_LANGUAGE_TR[lang.language]} | {lang.sentences} | {lang.sentences_all_right} | {t.right}/{t.sentences} | {t.reversed} | {t.missed} | {t.invented} |"
            )
    lines += ["", "## Gruplar", "", "| Grup | Cümle | Hatalı cümle | Tersine |", "|---|---|---|---|"]
    for g in card.groups:
        lines.append(f"| {g.group} | {g.sentences} | {g.wrong_sentences} | {g.tally.reversed} |")
    if card.misses:
        lines += ["", "## Hatalar", "", "| Satır | Grup | Konu | Beklenen | Okunan | Tür | Cümle |", "|---|---|---|---|---|---|---|"]
        order = {"reversed": 0, "invented": 1, "missed": 2}
        for m in sorted(card.misses, key=lambda m: (order[m.outcome], m.language != "tr", m.line)):
            text = m.text.replace("|", "/")
            where = m.line if m.language == "tr" else f"en {m.line}"
            lines.append(
                f"| {where} | {m.group} | {ASPECT_LABELS_TR[m.aspect]} | {m.expected} | {m.got} | {_OUTCOME_TR[m.outcome]} | {text} |"
            )
    return "\n".join(lines) + "\n"


RESULT_PREFIX = "reading-rules-"  # file names: reading-rules-YYYYMMDD-HHMMSS.json
MAX_MISSES_SHOWN = 60


class ScorecardTotals(BaseModel):
    file: str
    created_at: str
    label: str
    readings: int
    right: int
    reversed: int


class ScorecardView(BaseModel):
    """What admins see: the newest scorecard, and the one before it to compare with."""

    latest: ScorecardTotals
    previous: ScorecardTotals | None
    sentences: int
    sentences_all_right: int
    aspects: list[AspectScore]
    groups: list[GroupScore]
    languages: list[LanguageScore] = Field(description="empty for a scorecard from before the English set")
    misses: list[Miss] = Field(description="reversed first, then invented, then missed; at most MAX_MISSES_SHOWN")
    misses_total: int


def totals(card: Scorecard, file: str) -> ScorecardTotals:
    return ScorecardTotals(
        file=file,
        created_at=card.created_at,
        label=card.label,
        readings=sum(a.tally.sentences for a in card.aspects),
        right=sum(a.tally.right for a in card.aspects),
        reversed=card.reversed,
    )


def view(card: Scorecard, file: str, previous: tuple[Scorecard, str] | None = None) -> ScorecardView:
    order = {"reversed": 0, "invented": 1, "missed": 2}
    misses = sorted(card.misses, key=lambda m: (order[m.outcome], m.language != "tr", m.line))
    return ScorecardView(
        latest=totals(card, file),
        previous=totals(*previous) if previous else None,
        sentences=card.sentences,
        sentences_all_right=card.sentences_all_right,
        aspects=card.aspects,
        groups=card.groups,
        languages=card.languages,
        misses=misses[:MAX_MISSES_SHOWN],
        misses_total=len(misses),
    )
