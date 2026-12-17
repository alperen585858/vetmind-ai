"""Regression set from radiologist decisions, and a comparison of two model versions on it (#348).

Labels are what radiologists said about stored model outputs: a finding called correct must be
found again, one called incorrect must not come back, a missed one should be found. The comparison
answers one question: is the new version better or worse than the old one on these known points?
It is not an accuracy figure: the labels come from what earlier models said, so the old version is
tested on its own findings.

Privacy: no case ids, names, notes, reviewers or images. Texts are redacted and scanned again; a
label the scanner still flags is left out. The set file still describes real cases and belongs in
``backend/eval/vrm/`` (git-ignored).
"""

from __future__ import annotations

import hashlib
import json
from collections import Counter
from collections.abc import Callable, Mapping
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.evaluation.deid_check import check_text
from app.evaluation.model_review import source_label
from app.llm.consistency import finding_levels, finding_sides
from app.llm.privacy import case_known_values, redact_personal_data
from app.models.ontology import canonicalize_finding_code, code_family, is_known_finding_code, is_technique_code
from app.schemas.case import CaseRecord
from app.schemas.enums import FindingStatus
from app.schemas.findings import Finding, StructuredFindings
from app.schemas.model_decisions import DecisionVerdict, ModelDecision, current_decisions
from app.schemas.model_runs import ModelRun, ModelRunOutcome

SCHEMA_VERSION = "1.0.0"
TEST_SHARE = 0.5
ANSWERED = frozenset({ModelRunOutcome.FINDINGS, ModelRunOutcome.NO_FINDINGS, ModelRunOutcome.INCONCLUSIVE})
Expected = Literal["present", "absent"]
Basis = Literal["confirmed", "rejected", "missed"]
_DECIDES: dict[DecisionVerdict, tuple[Expected, Basis]] = {
    DecisionVerdict.CORRECT: ("present", "confirmed"),
    DecisionVerdict.INCORRECT: ("absent", "rejected"),
}

Reviews = Mapping[str, tuple[dict[str, list[ModelRun]], list[ModelDecision]]]


class Spot(BaseModel):
    """What and where, in a form two models can be compared on."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    finding_code: Optional[str] = None
    sides: tuple[str, ...] = ()  # left / right; empty = not stated
    levels: tuple[tuple[int, int], ...] = ()  # vertebral spans as ordinals; empty = not stated


class RegressionLabel(Spot):
    """A missed finding is free text: it is scored once a person fills in ``finding_code``."""

    expected: Expected
    basis: Basis
    description: str
    anatomical_location: str = ""

    @field_validator("finding_code")
    @classmethod
    def _one_spelling(cls, value: str | None) -> str | None:
        return canonicalize_finding_code(value) if value else None

    @model_validator(mode="after")
    def _typed_code_is_known(self) -> RegressionLabel:
        # Typed by a person: free text would reach the results and the page.
        if self.basis == "missed" and self.finding_code and not is_known_finding_code(self.finding_code):
            raise ValueError("finding_code is not in finding_ontology.yaml")
        return self


class RegressionCase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str
    split: Literal["dev", "test"]
    species: str
    modality: str
    region: str
    labels: list[RegressionLabel]


class RegressionSet(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: str = SCHEMA_VERSION
    name: str
    synthetic: bool
    cases: list[RegressionCase] = Field(default_factory=list)
    left_out: dict[str, int] = Field(default_factory=dict)  # reason → number of labels

    @model_validator(mode="after")
    def _one_entry_per_case(self) -> RegressionSet:
        if len({c.key for c in self.cases}) != len(self.cases):
            raise ValueError("the same case is in the set twice")
        return self

    def digest(self) -> str:
        """Version of the content: the same labels give the same value, whatever the name."""
        blob = json.dumps([c.model_dump(mode="json") for c in self.cases], sort_keys=True, ensure_ascii=False)
        return hashlib.sha256(blob.encode("utf-8")).hexdigest()


class Prediction(BaseModel):
    """What one model version said about one case. ``answered`` is False when it failed."""

    model_config = ConfigDict(extra="forbid")

    answered: bool
    spots: list[Spot] = Field(default_factory=list)


class SplitCounts(BaseModel):
    cases: int
    points: int
    both_met: int
    both_failed: int
    fixed: int
    regressed: int


class Change(BaseModel):
    case: str
    split: Literal["dev", "test"]
    change: Literal["fixed", "regressed"]
    basis: Basis
    expected: Expected
    finding_code: str


class RegressionResult(BaseModel):
    """What the admin page may show of a result file; anything else in the file is dropped."""

    set: str
    set_sha256: str
    synthetic: bool
    baseline: str
    candidate: str
    n_cases: int
    coverage: dict[str, int]
    total: SplitCounts
    splits: dict[Literal["dev", "test"], SplitCounts] = Field(min_length=2)
    agreement: Optional[float] = None
    needs_code: int
    changes: list[Change]
    regression: bool


class RegressionResultView(RegressionResult):
    file: str


def case_key(case_id: str) -> str:
    """Stable, non-reversible: case ids are random."""
    return "reg-" + hashlib.sha256(f"regression:{case_id}".encode("utf-8")).hexdigest()[:12]


def _patient(case: CaseRecord) -> str:
    """Only used to keep a patient's cases in one split. Never written: such values can be guessed."""
    study = case.dicom_study
    study_id = study.patient_id_synthetic if study else None
    if case.patient_id:
        return f"registry:{case.patient_id}"
    if study_id:
        return f"dicom:{case.referring_clinic or ''}:{study_id}".lower()
    return f"name:{case.referring_clinic or ''}:{case.patient_name}:{case.species.value}".lower()


def _split_of(patient: str) -> Literal["dev", "test"]:
    bucket = int(hashlib.sha256(f"vetmind-regression:{patient}".encode("utf-8")).hexdigest()[:8], 16) / 0xFFFFFFFF
    return "test" if bucket < TEST_SHARE else "dev"


def spot_of(finding: Finding) -> Spot:
    sides = finding_sides(finding)
    if not sides and finding.laterality in {"LEFT", "RIGHT"}:
        sides = {finding.laterality.lower()}
    return Spot(
        finding_code=canonicalize_finding_code(finding.finding_code),
        sides=tuple(sorted(sides)),
        levels=tuple(finding_levels(finding)),
    )


def same_spot(a: Spot, b: Spot) -> bool:
    """Same kind of finding, and no stated side or vertebral level that rules it out."""
    if not a.finding_code or not b.finding_code or code_family(a.finding_code) != code_family(b.finding_code):
        return False
    if a.sides and b.sides and not set(a.sides) & set(b.sides):
        return False
    if a.levels and b.levels:
        return any(x[0] <= y[1] and y[0] <= x[1] for x in a.levels for y in b.levels)
    return True


def prediction_of(output: StructuredFindings | None, outcome: ModelRunOutcome) -> Prediction:
    if output is None or outcome not in ANSWERED:
        return Prediction(answered=False)
    return Prediction(
        answered=True,
        spots=[
            spot_of(f)
            for f in output.findings
            if f.finding_status != FindingStatus.NOT_ASSESSED and not is_technique_code(f.finding_code)
        ],
    )


def _case_labels(
    case: CaseRecord,
    runs_by_job: dict[str, list[ModelRun]],
    decisions: list[ModelDecision],
    include_synthetic: bool,
    left_out: Counter[str],
) -> tuple[list[RegressionLabel], bool]:
    """(labels, every one of them from a mock model)."""
    runs = {r.run_id: r for rs in runs_by_job.values() for r in rs}
    known = case_known_values(case)
    only_mock = True

    def clean(text: str) -> str:
        return redact_personal_data(text, known=known).text.strip()

    threads: dict[str, list[ModelDecision]] = {}
    for d in current_decisions(decisions):
        threads.setdefault(d.thread_id, []).append(d)

    labels: list[RegressionLabel] = []
    expected: Expected
    basis: Basis
    for thread in (threads[k] for k in sorted(threads)):
        first = thread[0]
        mock = all(source_label(r.declared_source_kind, r.source_kind) == "mock" for r in first.runs)
        if mock and not include_synthetic:
            left_out["synthetic"] += 1
            continue
        if first.kind == "missed":
            missed = first.missed
            if missed is None:
                continue
            text, place = missed.description, missed.anatomical_location
            probe = _Text(description=text, anatomical_location=place)
            spot = Spot(sides=tuple(sorted(finding_sides(probe))), levels=tuple(finding_levels(probe)))
            expected, basis = "present", "missed"
        else:
            verdicts = {d.verdict for d in thread}
            if len(verdicts) > 1:
                left_out["disputed"] += 1
                continue
            verdict = verdicts.pop()
            if verdict is None or verdict not in _DECIDES:
                left_out[verdict.value if verdict else "no_verdict"] += 1
                continue
            run = runs.get(first.runs[0].run_id)
            index = first.finding_index
            if run is None or run.output is None or index is None or index >= len(run.output.findings):
                left_out["output_missing"] += 1
                continue
            finding = run.output.findings[index]
            if is_technique_code(finding.finding_code):
                left_out["not_a_finding"] += 1
                continue
            text, place, spot = finding.description, finding.anatomical_location, spot_of(finding)
            expected, basis = _DECIDES[verdict]
        text, place = clean(text), clean(place)
        if check_text(f"{text} {place}", "regression"):
            left_out["personal_data_left"] += 1
            continue
        label = RegressionLabel(
            **spot.model_dump(), expected=expected, basis=basis, description=text, anatomical_location=place
        )
        # Two models with the same confirmed finding are one point to check, not two.
        if any(_key(label) == _key(other) for other in labels):
            left_out["duplicate"] += 1
            continue
        labels.append(label)
        only_mock = only_mock and mock

    # "Present" and "absent" for the same spot cannot both be met: the point decides nothing.
    clash = {
        i
        for i, a in enumerate(labels)
        for b in labels
        if a.expected != b.expected and same_spot(a, b)
    }
    left_out["contradictory"] += len(clash)
    return [x for i, x in enumerate(labels) if i not in clash], only_mock


class _Text(BaseModel):
    description: str
    anatomical_location: str


def _key(label: RegressionLabel) -> tuple[Any, ...]:
    if not label.finding_code:
        return ("text", label.description.lower(), label.anatomical_location.lower())
    return (label.expected, code_family(label.finding_code), label.sides, label.levels)


def build_regression_set(
    reviews: Reviews,
    get_case: Callable[[str], CaseRecord | None],
    *,
    name: str,
    include_synthetic: bool = False,
) -> RegressionSet:
    """Only findings every reviewer agreed on. Mock outputs are left out unless asked for."""
    left_out: Counter[str] = Counter()
    cases: list[RegressionCase] = []
    synthetic = True
    for cid, (runs_by_job, decisions) in reviews.items():
        if not decisions:
            continue
        case = get_case(cid)
        if case is None:
            continue
        labels, only_mock = _case_labels(case, runs_by_job, decisions, include_synthetic, left_out)
        if not labels:
            continue
        synthetic = synthetic and only_mock
        cases.append(
            RegressionCase(
                key=case_key(cid),
                split=_split_of(_patient(case)),
                species=case.species.value,
                modality=case.modality.value,
                region=case.anatomical_region.value,
                labels=labels,
            )
        )
    cases.sort(key=lambda c: c.key)
    return RegressionSet(
        name=name,
        synthetic=bool(cases) and synthetic,
        cases=cases,
        left_out={k: n for k, n in sorted(left_out.items()) if n},
    )


# ---------------------------------------------------------------- comparing two versions


def stored_predictions(reviews: Reviews, model_id: str, version: str) -> dict[str, Prediction]:
    """case key → newest stored run of exactly this version. An answer counts before a failure."""
    out: dict[str, Prediction] = {}
    for cid, (runs_by_job, _) in reviews.items():
        runs = [
            r
            for rs in runs_by_job.values()
            for r in rs
            if r.model_id == model_id and (r.model_version or "") == version and r.outcome != ModelRunOutcome.NOT_RUN
        ]
        if runs:
            best = max(
                runs,
                key=lambda r: (r.outcome in ANSWERED, r.started_at.timestamp() if r.started_at else 0.0, r.run_id),
            )
            out[case_key(cid)] = prediction_of(best.output, best.outcome)
    return out


def _met(label: RegressionLabel, prediction: Prediction) -> bool:
    found = any(same_spot(label, s) for s in prediction.spots)
    return found == (label.expected == "present")


def _empty() -> dict[str, int]:
    return {"cases": 0, "points": 0, "both_met": 0, "both_failed": 0, "fixed": 0, "regressed": 0}


def compare_versions(
    regression_set: RegressionSet,
    baseline: Mapping[str, Prediction],
    candidate: Mapping[str, Prediction],
) -> dict[str, Any]:
    """Point by point on the cases both versions answered. No texts in the result."""
    splits = {"dev": _empty(), "test": _empty()}
    by_basis: dict[str, Counter[str]] = {}
    points: list[dict[str, Any]] = []
    coverage: Counter[str] = Counter()
    unlabelled = Counter({"baseline": 0, "candidate": 0})
    need_code = 0
    for case in regression_set.cases:
        need_code += sum(not x.finding_code for x in case.labels)
        scored = [x for x in case.labels if x.finding_code]
        old, new = baseline.get(case.key), candidate.get(case.key)
        if old is None or new is None:
            coverage["baseline_not_run" if old is None else "candidate_not_run"] += 1
            continue
        if not old.answered or not new.answered:
            # A version that stops answering is worse, even though no point can be compared.
            coverage["candidate_failed" if old.answered else "baseline_failed"] += 1
            continue
        if not scored:
            coverage["nothing_to_score"] += 1
            continue
        coverage["compared"] += 1
        bucket = splits[case.split]
        bucket["cases"] += 1
        for side, prediction in (("baseline", old), ("candidate", new)):
            unlabelled[side] += sum(not any(same_spot(x, s) for x in scored) for s in prediction.spots)
        for label in scored:
            before, after = _met(label, old), _met(label, new)
            change = ("both_met" if after else "regressed") if before else ("fixed" if after else "both_failed")
            bucket["points"] += 1
            bucket[change] += 1
            by_basis.setdefault(label.basis, Counter())[change] += 1
            if change in {"regressed", "fixed"}:
                points.append({
                    "case": case.key, "split": case.split, "change": change, "basis": label.basis,
                    "expected": label.expected, "finding_code": label.finding_code,
                })
    total = {k: splits["dev"][k] + splits["test"][k] for k in _empty()}
    same = total["both_met"] + total["both_failed"]
    return {
        "set": regression_set.name,
        "set_sha256": regression_set.digest(),
        "synthetic": regression_set.synthetic,
        "n_cases": len(regression_set.cases),
        "coverage": dict(sorted(coverage.items())),
        "total": total,
        "splits": splits,
        "by_basis": {k: {c: n[c] for c in ("both_met", "both_failed", "fixed", "regressed")} for k, n in sorted(by_basis.items())},
        "agreement": round(same / total["points"], 3) if total["points"] else None,
        "needs_code": need_code,
        # Findings no radiologist decided on: neither right nor wrong here.
        "unlabelled": dict(unlabelled),
        "changes": points,
        "regression": bool(total["regressed"] or coverage["candidate_failed"]),
        "clinical_evidence": False,
    }


def render_markdown(result: Mapping[str, Any]) -> str:
    """Turkish summary for the terminal and the .md file next to the result."""
    t = result["total"]
    lines = [
        f"# Model karşılaştırması — {result['set']}",
        "",
        f"- Önceki: `{result['baseline']}`",
        f"- Yeni: `{result['candidate']}`",
        f"- Set sürümü: `{result['set_sha256'][:12]}`{' (sentetik)' if result['synthetic'] else ''}",
        "",
    ]
    if not t["points"]:
        lines.append("**Karşılaştırılacak ortak nokta yok.** İki sürüm de aynı vakalarda çalışmış olmalı.")
    elif t["regressed"]:
        lines.append(f"**⚠ GERİLEME:** {t['regressed']} nokta kötüleşti.")
    elif not result["regression"]:
        lines.append("**Gerileme görülmedi.**")
    lost = result["coverage"].get("candidate_failed", 0)
    if lost:
        lines += ["", f"**⚠ GERİLEME:** Yeni sürüm, öncekinin yanıt verdiği {lost} vakada yanıt veremedi."]
    lines += [
        "",
        "| Bölüm | Vaka | Nokta | İkisi de tuttu | Düzelen | Kötüleşen | İkisi de tutmadı |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ]
    for title, row in (("Geliştirme", result["splits"]["dev"]), ("Test", result["splits"]["test"]), ("Toplam", t)):
        cells = (row[k] for k in ("cases", "points", "both_met", "fixed", "regressed", "both_failed"))
        lines.append(f"| {title} | " + " | ".join(str(c) for c in cells) + " |")
    lines += ["", f"Vakalar: {', '.join(f'{k}={n}' for k, n in result['coverage'].items()) or '-'}"]
    if result["needs_code"]:
        lines.append(f"Puanlanmayan kaçırılan bulgu (finding_code elle yazılmalı): {result['needs_code']}")
    lines += ["", "Klinik doğruluk ölçümü değildir: yalnızca uzmanların karar verdiği noktalarda iki sürüm karşılaştırılır."]
    return "\n".join(lines) + "\n"
