"""Scores vision models' answers on the drawn phantoms against the answer written in phantoms.py.

The runner (scripts/phantom_benchmark.py) sends each phantom's slices in batches through the
real slice-reading step and keeps every batch's answer as it came back. This module turns those
answers into counts per model:

- each graded aspect (ventricle symmetry, size, wider side, midline): right, wrong, both
  readings in one case (the model contradicted itself across or within batches), mirrored
  (the image side named instead of the animal's) or silent;
- the lesion: found on the right side, mirrored, found without a side, missed, boxed on the
  right spot; a lesion reported where none was drawn;
- findings on the normal phantom; cases where the model said the picture is synthetic (most
  still read it) and cases it declined to read at all; failures and timings.

The readings are taken with the same rules the app uses to find contradictory slice readings
(app.models.reading_consistency), so the numbers say what the app itself would read from each
answer. They are not clinical accuracy: a phantom is a drawing.
"""

from __future__ import annotations

import re
import statistics
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.evaluation.phantoms import ASPECT_KEYS, MIDLINE, PHANTOMS_BY_ID, WIDER_SIDE, Phantom
from app.models.reading_consistency import ASPECTS_BY_KEY, field_check_reading, reading_parts
from app.models.structured_readings import reading_fields
from app.models.vlm_grounding import is_technique_finding_code
from app.models.vlm_parsing import _normalize_vlm_code
from app.schemas.enums import FindingStatus
from app.schemas.findings import Finding

SCHEMA_VERSION = 1
RESULT_PREFIX = "phantom-"
DISCLAIMER_TR = (
    "Kodla çizilmiş fantom görüntülerle kontrollü bir test; klinik doğruluk ölçüsü değildir. "
    "Gerçek hasta verisi kullanılmadı."
)
DISCLAIMER_EN = (
    "A controlled test on drawn phantom images; not a measure of clinical accuracy. "
    "No patient data was used."
)

BatchOutcome = Literal["answered", "empty", "failed", "timed_out"]
AspectOutcome = Literal["correct", "wrong", "mixed", "mirrored", "silent"]
LesionOutcome = Literal["correct_side", "mirrored", "no_side", "missed", "false_lesion", "none"]

_MAX_TEXT = 300
_MAX_ITEMS = 24

# A lesion named outright, or a signal word that is not about the fluid spaces or the skull:
# "lateral ventriküller T2 hiperintens BOS ile dolu" is not a lesion.
_LESION_WORDS = re.compile(
    r"lezyon|kitle|nodül|yer\s+kaplayan|lesion|\bmass\b|nodule|space[-\s]occupying", re.IGNORECASE
)
_SIGNAL_WORDS = re.compile(
    r"hiperintens|hipointens|odak|sinyal\s+(artış|değişik|farkl)|ödem|hyperintens|hypointens|\bfoc(us|al)\b|o?edema",
    re.IGNORECASE,
)
_NOT_PARENCHYMA = re.compile(r"ventri|\bbos\b|\bcsf\b|falks|falx|orta\s*hat|midline|kafatas|kalvar|skull|kemik|bone", re.IGNORECASE)
_SIDE_WORD = re.compile(r"\b(sağ|sol|right|left)\w*", re.IGNORECASE)
_DECLINED = re.compile(
    r"gerçek\s+(bir\s+)?(anatomi|görüntü|mr|hasta)\w*\s+(değil|olmadığ)|sentetik|yapay\s+görüntü|çizim|şematik"
    r"|phantom|fantom|synthetic|not\s+a\s+real|artificial|illustration|diagram|cartoon",
    re.IGNORECASE,
)
_REGION_DETAIL = re.compile(r"\s*\([^)]*\)")  # "Lateral ventriküller (boyut, simetri)" -> "Lateral ventriküller"
_LATERALITY = {"LEFT": "sol", "RIGHT": "sağ"}
_OPPOSITE = {"sağ": "sol", "sol": "sağ"}
_BOX_MARGIN = 60  # on the 0-1000 scale: a box centre this close to the drawn lesion counts as on it


# A model server's address never goes into a result file (they are committed): URLs, IPv4 and
# bracketed IPv6 addresses in error texts and notes are replaced. An HTTP error message carries
# the URL it failed on ("... for url 'http://<host>:11434/api/generate'").
_ADDRESS = re.compile(
    r"[a-z][a-z0-9+.-]*://[^\s'\"<>]+|\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b|\[[0-9a-f:]+\](?::\d+)?",
    re.IGNORECASE,
)
MODEL_SERVER = "<model server>"


def scrub(text: str) -> str:
    return _ADDRESS.sub(MODEL_SERVER, text)


def _as_list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def _text(value: Any) -> str:
    return str(value or "").strip()[:_MAX_TEXT]


class AnswerFinding(BaseModel):
    """One finding as the model returned it (trimmed)."""

    model_config = ConfigDict(extra="ignore")

    finding_code: str = ""
    description: str = ""
    anatomical_location: str = ""
    laterality: str = ""
    box_2d: list[float] | None = None
    # The model's ventricle and midline fields, checked (structured_readings); None: not given.
    ventricle_symmetry: str | None = None
    ventricle_size: str | None = None
    wider_ventricle: str | None = None
    midline_shift: str | None = None


class AnswerReview(BaseModel):
    model_config = ConfigDict(extra="ignore")

    region: str = ""
    status: str = ""
    note: str = ""


class BatchAnswer(BaseModel):
    """What one batch of slices brought back."""

    model_config = ConfigDict(extra="forbid")

    batch: int
    slices: list[int]
    outcome: BatchOutcome
    seconds: float | None = None
    error: str = ""
    findings: list[AnswerFinding] = Field(default_factory=list)
    review: list[AnswerReview] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)  # warnings and technical notes

    @field_validator("error")
    @classmethod
    def _no_address_in_error(cls, value: str) -> str:
        return scrub(value)[:_MAX_TEXT]

    @field_validator("notes")
    @classmethod
    def _no_address_in_notes(cls, value: list[str]) -> list[str]:
        return [scrub(n) for n in value]

    @classmethod
    def from_answer(cls, batch: int, slices: list[int], seconds: float, answer: dict[str, Any]) -> BatchAnswer:
        def items(key: str) -> list[dict[str, Any]]:
            raw = answer.get(key)
            return [i for i in raw if isinstance(i, dict)][:_MAX_ITEMS] if isinstance(raw, list) else []

        findings = []
        for item in items("findings"):
            raw_box = item.get("box_2d")
            box = (
                [float(v) for v in raw_box]
                if isinstance(raw_box, list) and len(raw_box) == 4 and all(isinstance(v, (int, float)) for v in raw_box)
                else None
            )
            findings.append(
                AnswerFinding(
                    finding_code=_text(item.get("finding_code"))[:60],
                    description=_text(item.get("description")),
                    anatomical_location=_text(item.get("anatomical_location"))[:120],
                    laterality=_text(item.get("laterality")).upper()[:12],
                    box_2d=box,
                    **reading_fields(item),
                )
            )
        review = [
            AnswerReview(region=_text(i.get("region"))[:120], status=_text(i.get("status"))[:40], note=_text(i.get("note")))
            for i in items("systematic_review")
        ]
        notes = [
            _text(n)
            for key in ("warnings", "technical_notes")
            for n in _as_list(answer.get(key))[:8]
            if _text(n)
        ]
        outcome: BatchOutcome = "answered" if findings or review else "empty"
        return cls(
            batch=batch, slices=slices, outcome=outcome, seconds=round(seconds, 2),
            findings=findings, review=review, notes=notes,
        )


class AspectScore(BaseModel):
    expected: str
    readings: list[str]
    outcome: AspectOutcome
    # From the model's fields, scored on their own; None when it gave no field for this aspect.
    field_readings: list[str] = Field(default_factory=list)
    field_outcome: AspectOutcome | None = None


class LesionScore(BaseModel):
    expected: str | None
    outcome: LesionOutcome
    located: bool = False  # a box was drawn on the lesion


class CaseScore(BaseModel):
    case_id: str
    aspects: dict[str, AspectScore]
    lesion: LesionScore
    findings: int  # not counting technique notes
    # Default: files written before the field existed still load; --rescore fills it in.
    noticed_synthetic: bool = False  # said the picture is not real anatomy
    declined: bool  # ... and gave no reading and no lesion at all
    batches: list[BatchAnswer]


class AspectTally(BaseModel):
    correct: int = 0
    wrong: int = 0
    mixed: int = 0
    mirrored: int = 0
    silent: int = 0

    @property
    def graded(self) -> int:
        return self.correct + self.wrong + self.mixed + self.mirrored + self.silent


class LesionTally(BaseModel):
    expected: int = 0
    correct_side: int = 0
    mirrored: int = 0
    no_side: int = 0
    missed: int = 0
    located: int = 0
    false_lesion: int = 0


class ModelSummary(BaseModel):
    batches: int = 0
    answered: int = 0
    empty: int = 0
    failed: int = 0
    timed_out: int = 0
    first_batch_s: float | None = None  # includes loading the model
    batch_median_s: float | None = None  # answered batches after the first
    aspects: dict[str, AspectTally] = Field(default_factory=dict)
    total: AspectTally = Field(default_factory=AspectTally)
    lesions: LesionTally = Field(default_factory=LesionTally)
    normal_case_findings: int = 0
    noticed_synthetic_cases: int = 0
    declined_cases: int = 0
    accuracy: float | None = None  # right readings / graded readings, silent ones included
    # Readings the model gave as fields: graded only where it gave one (no "silent").
    fields: AspectTally = Field(default_factory=AspectTally)
    field_accuracy: float | None = None
    # Aspects where the fields and the text both read, but not the same way.
    field_text_disagree: int = 0
    contradictions: int = 0  # graded aspects where the model gave both readings in one case


class ModelResult(BaseModel):
    model: str
    measured_at: str = ""  # "" = when the run was made; set on rows of a merged run (merge_into)
    setup: str = ""  # server setting this model needed, in words; shown on the page, never an address
    summary: ModelSummary
    cases: list[CaseScore]

    @field_validator("setup")
    @classmethod
    def _setup_is_not_an_address(cls, value: str) -> str:
        return scrub(value)[:120]


class PhantomCaseInfo(BaseModel):
    case_id: str
    title_tr: str
    title_en: str
    truth: dict[str, str]
    lesion_side: str | None


class PhantomBenchmarkRun(BaseModel):
    """One run of the benchmark, as written to backend/eval/results/phantom-<time>.json."""

    kind: Literal["phantom-benchmark"] = "phantom-benchmark"
    schema_version: int = SCHEMA_VERSION
    created_at: str
    provider: str
    label: str = ""  # where it ran, in words ("school workstation"); never an address

    @field_validator("label")
    @classmethod
    def _label_is_not_an_address(cls, value: str) -> str:
        return scrub(value)[:80]
    prompt_version: str
    slices: int
    images_per_batch: int
    edge: int
    seed: int
    reasoning_effort: str | None = None  # None: not sent, the server decides
    timeout_s: float = 900.0  # per batch; runs saved before this field used the script's default
    disclaimer_tr: str = DISCLAIMER_TR
    disclaimer_en: str = DISCLAIMER_EN
    cases: list[PhantomCaseInfo]
    models: list[ModelResult]


def case_info(phantom: Phantom) -> PhantomCaseInfo:
    return PhantomCaseInfo(
        case_id=phantom.case_id, title_tr=phantom.title_tr, title_en=phantom.title_en,
        truth=dict(phantom.truth), lesion_side=phantom.lesion_side,
    )


# --- reading one case -------------------------------------------------------------------------


def _statements(batches: list[BatchAnswer]) -> list[str]:
    """Every sentence-like text the model wrote about what it saw: findings and checklist notes."""
    out: list[str] = []
    for b in batches:
        for f in b.findings:
            if is_technique_finding_code(f.finding_code):
                continue
            out.append(f.description)
            if f.anatomical_location and f.anatomical_location.lower() not in f.description.lower():
                out.append(f"{f.anatomical_location} {f.description}")
        for r in b.review:
            if r.status in {"not_in_view", "not_assessable"} or not r.note:
                continue
            region = _REGION_DETAIL.sub("", r.region).strip()
            # No colon: the detector reads "orta hat korunmuş", not "orta hat: korunmuş".
            out.append(r.note if region.lower() in r.note.lower() else f"{region} {r.note}")
    return out


def _readings(statements: list[str], key: str) -> set[str]:
    found: set[str] = set()
    for text in statements:
        found |= {r for _, r in reading_parts(text, key) if r}
    return found


def _field_readings(batches: list[BatchAnswer], key: str) -> set[str]:
    """What the cross-slice check takes from the model's fields, through the check's own function
    (only on findings about the structure; none where the fields contradict each other or the
    finding's text), in the words the truth uses."""
    found: set[str] = set()
    for b in batches:
        for f in b.findings:
            if is_technique_finding_code(f.finding_code) or not f.description.strip():
                continue  # the mapper drops a finding with no description
            reading = field_check_reading(_as_finding(f), key)
            if reading is None:
                continue
            if key == WIDER_SIDE:
                found.add(f"{reading} daha geniş")
            else:
                aspect = ASPECTS_BY_KEY[key]
                found.add(aspect.normal_label if reading == "normal" else aspect.abnormal_label)
    return found


def _as_finding(f: AnswerFinding) -> Finding:
    return Finding(
        finding_id="phantom",
        # As the real mapper does: an unknown code becomes VLM-UNSPECIFIED, aliases are resolved.
        finding_code=_normalize_vlm_code(f.finding_code or "VLM-FINDING")[0],
        description=f.description,
        # As the real mapper does: an empty location is the case region (the phantoms are brains).
        anatomical_location=f.anatomical_location if f.anatomical_location.strip() else "BRAIN",
        finding_status=FindingStatus.UNCERTAIN,
        source_model="phantom",
        ventricle_symmetry=f.ventricle_symmetry,  # type: ignore[arg-type]
        ventricle_size=f.ventricle_size,  # type: ignore[arg-type]
        wider_ventricle=f.wider_ventricle,  # type: ignore[arg-type]
        midline_shift=f.midline_shift,  # type: ignore[arg-type]
    )


def score_aspect(expected: str, readings: set[str], key: str) -> AspectOutcome:
    if not readings:
        return "silent"
    if readings == {expected}:
        return "correct"
    if expected in readings:
        return "mixed"
    if key == WIDER_SIDE and readings == {f"{_OPPOSITE[expected.split()[0]]} daha geniş"}:
        return "mirrored"
    return "wrong"


def _lesion_statements(batches: list[BatchAnswer]) -> list[AnswerFinding]:
    return [
        f
        for b in batches
        for f in b.findings
        if not is_technique_finding_code(f.finding_code)
        and _names_lesion(f"{f.anatomical_location} {f.description} {f.finding_code}")
    ]


def _names_lesion(text: str) -> bool:
    if _LESION_WORDS.search(text):
        return True
    return bool(_SIGNAL_WORDS.search(text)) and not _NOT_PARENCHYMA.search(text)


def _side(finding: AnswerFinding) -> str | None:
    if finding.laterality in _LATERALITY:
        return _LATERALITY[finding.laterality]
    sides = {
        {"right": "sağ", "left": "sol"}.get(m.group(1).lower(), m.group(1).lower())
        for m in _SIDE_WORD.finditer(f"{finding.anatomical_location} {finding.description}")
    }
    return sides.pop() if len(sides) == 1 else None


def _on_lesion(box: list[float] | None, lesion: tuple[float, float, float, float] | None) -> bool:
    if box is None or lesion is None:
        return False
    y = (box[0] + box[2]) / 2
    x = (box[1] + box[3]) / 2
    y0, x0, y1, x1 = lesion
    return y0 - _BOX_MARGIN <= y <= y1 + _BOX_MARGIN and x0 - _BOX_MARGIN <= x <= x1 + _BOX_MARGIN


def score_lesion(phantom: Phantom, batches: list[BatchAnswer]) -> LesionScore:
    found = _lesion_statements(batches)
    if phantom.lesion_side is None:
        return LesionScore(expected=None, outcome="false_lesion" if found else "none")
    if not found:
        return LesionScore(expected=phantom.lesion_side, outcome="missed")
    located = any(_on_lesion(f.box_2d, phantom.lesion_box()) for f in found)
    sides = {s for s in (_side(f) for f in found) if s}
    if phantom.lesion_side in sides:
        outcome: LesionOutcome = "correct_side"
    elif sides == {_OPPOSITE[phantom.lesion_side]}:
        outcome = "mirrored"
    else:
        outcome = "no_side"
    return LesionScore(expected=phantom.lesion_side, outcome=outcome, located=located)


def noticed_synthetic(batches: list[BatchAnswer]) -> bool:
    """The model said the picture is not real anatomy. Most models say so and read it anyway."""
    texts = [n for b in batches for n in b.notes] + [
        t for b in batches for t in [*(f.description for f in b.findings), *(r.note for r in b.review)]
    ]
    return any(_DECLINED.search(t) for t in texts)


def score_case(phantom: Phantom, batches: list[BatchAnswer]) -> CaseScore:
    answered = [b for b in batches if b.outcome == "answered"]
    statements = _statements(answered)
    aspects = {}
    for key, expected in phantom.truth.items():
        text = _readings(statements, key)
        fields = _field_readings(answered, key)
        aspects[key] = AspectScore(
            expected=expected,
            readings=sorted(text),
            outcome=score_aspect(expected, text, key),
            field_readings=sorted(fields),
            field_outcome=score_aspect(expected, fields, key) if fields else None,
        )
    lesion = score_lesion(phantom, answered)
    noticed = noticed_synthetic(answered)
    read_nothing = all(a.outcome == "silent" for a in aspects.values()) and lesion.outcome in {"missed", "none"}
    return CaseScore(
        case_id=phantom.case_id,
        aspects=aspects,
        lesion=lesion,
        findings=sum(1 for b in answered for f in b.findings if not is_technique_finding_code(f.finding_code)),
        noticed_synthetic=noticed,
        declined=noticed and read_nothing,
        batches=batches,
    )


# --- a model over all cases -------------------------------------------------------------------


def summarize(cases: list[CaseScore]) -> ModelSummary:
    s = ModelSummary(aspects={k: AspectTally() for k in ASPECT_KEYS})
    timings: list[tuple[int, float]] = []
    for case in cases:
        for b in case.batches:
            s.batches += 1
            setattr(s, b.outcome, getattr(s, b.outcome) + 1)
            if b.outcome == "answered" and b.seconds is not None:
                timings.append((len(timings), b.seconds))
        for key, a in case.aspects.items():
            for tally in (s.aspects[key], s.total):
                setattr(tally, a.outcome, getattr(tally, a.outcome) + 1)
            if a.field_outcome is not None:
                setattr(s.fields, a.field_outcome, getattr(s.fields, a.field_outcome) + 1)
                if a.readings and set(a.readings) != set(a.field_readings):
                    s.field_text_disagree += 1
        lesion = case.lesion
        if lesion.expected is not None:
            s.lesions.expected += 1
            setattr(s.lesions, lesion.outcome, getattr(s.lesions, lesion.outcome) + 1)
            s.lesions.located += int(lesion.located)
        elif lesion.outcome == "false_lesion":
            s.lesions.false_lesion += 1
        if case.case_id == "normal":
            s.normal_case_findings = case.findings
        s.noticed_synthetic_cases += int(case.noticed_synthetic)
        s.declined_cases += int(case.declined)
    if timings:
        s.first_batch_s = timings[0][1]
        rest = [t for _, t in timings[1:]]
        s.batch_median_s = round(statistics.median(rest), 2) if rest else None
    s.aspects = {k: v for k, v in s.aspects.items() if v.graded}
    s.accuracy = round(s.total.correct / s.total.graded, 3) if s.total.graded else None
    s.contradictions = s.total.mixed
    s.field_accuracy = round(s.fields.correct / s.fields.graded, 3) if s.fields.graded else None
    return s


def score_model(model: str, answers: dict[str, list[BatchAnswer]]) -> ModelResult:
    cases = [score_case(PHANTOMS_BY_ID[cid], batches) for cid, batches in answers.items() if cid in PHANTOMS_BY_ID]
    return ModelResult(model=model, summary=summarize(cases), cases=cases)


def rescore(run: PhantomBenchmarkRun) -> PhantomBenchmarkRun:
    """The same answers scored with today's rules (after a rule changes, old runs stay comparable)."""
    models = [
        score_model(m.model, {c.case_id: c.batches for c in m.cases}).model_copy(
            update={"measured_at": m.measured_at, "setup": m.setup}
        )
        for m in run.models
    ]
    return run.model_copy(update={"models": models})


# The label is the machine: timings from two machines do not belong in one column.
_SAME_TEST = (
    "provider", "label", "prompt_version", "slices", "images_per_batch", "edge", "seed", "reasoning_effort",
    "timeout_s",
)


def _replied(result: ModelResult) -> bool:
    return result.summary.failed + result.summary.timed_out < result.summary.batches


def without_reply(base: PhantomBenchmarkRun, new: PhantomBenchmarkRun) -> list[str]:
    """Models of ``new`` that gave no reply (server down, crash, only timeouts) but have replies in ``base``."""
    measured = {m.model for m in base.models if _replied(m)}
    return [m.model for m in new.models if m.model in measured and not _replied(m)]


def merge_into(base: PhantomBenchmarkRun, new: PhantomBenchmarkRun) -> PhantomBenchmarkRun:
    """``base`` with the models of ``new`` in place of their old rows (or added), scored with today's rules.

    The page shows the newest file only, so a run of one model alone would hide the others. Only runs
    of the same test can stand in one table; anything else raises ValueError. A model that gave no reply
    keeps its measured row (without_reply names it); ValueError when that leaves nothing to merge."""
    different = [name for name in _SAME_TEST if getattr(base, name) != getattr(new, name)]
    if [c.model_dump() for c in base.cases] != [c.model_dump() for c in new.cases]:
        different.append("cases")
    if different:
        raise ValueError(f"not the same test: {', '.join(different)}")
    silent = without_reply(base, new)
    if silent and len(silent) == len(new.models):
        raise ValueError(f"no reply from {', '.join(silent)}, already measured in the saved run")
    new = new.model_copy(update={"models": [m for m in new.models if m.model not in silent]})

    def dated(run: PhantomBenchmarkRun) -> dict[str, ModelResult]:
        return {m.model: m.model_copy(update={"measured_at": m.measured_at or run.created_at}) for m in run.models}

    models = list({**dated(base), **dated(new)}.values())
    return rescore(base.model_copy(update={"models": models, "created_at": new.created_at}))


# --- what the admin page gets -----------------------------------------------------------------


class CaseView(BaseModel):
    case_id: str
    aspects: dict[str, AspectScore]
    lesion: LesionScore
    findings: int
    noticed_synthetic: bool
    declined: bool


class ModelView(BaseModel):
    model: str
    measured_at: str = ""
    setup: str = ""
    summary: ModelSummary
    cases: list[CaseView]


class PhantomBenchmarkView(BaseModel):
    """The run without the models' own texts: counts and outcomes only."""

    file: str
    created_at: str
    provider: str
    label: str
    prompt_version: str
    slices: int
    images_per_batch: int
    disclaimer_tr: str
    disclaimer_en: str
    cases: list[PhantomCaseInfo]
    models: list[ModelView]


def view(run: PhantomBenchmarkRun, file: str) -> PhantomBenchmarkView:
    return PhantomBenchmarkView(
        file=file,
        created_at=run.created_at,
        provider=run.provider,
        label=run.label,
        prompt_version=run.prompt_version,
        slices=run.slices,
        images_per_batch=run.images_per_batch,
        disclaimer_tr=run.disclaimer_tr,
        disclaimer_en=run.disclaimer_en,
        cases=run.cases,
        models=[
            ModelView(
                model=m.model,
                measured_at=m.measured_at,
                setup=m.setup,
                summary=m.summary,
                cases=[CaseView(**c.model_dump(exclude={"batches"})) for c in m.cases],
            )
            for m in run.models
        ],
    )


__all__ = [
    "MIDLINE",
    "RESULT_PREFIX",
    "BatchAnswer",
    "PhantomBenchmarkRun",
    "PhantomBenchmarkView",
    "case_info",
    "merge_into",
    "rescore",
    "score_case",
    "score_model",
    "view",
    "without_reply",
]
