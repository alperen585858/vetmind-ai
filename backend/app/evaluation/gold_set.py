"""Gold set: reports radiologists approved, as a reference set for ``reference_eval.py``.

Every approved report is an expert reference written for exactly the findings the system showed.
Exported in the ``ReferenceSet`` format (docs/VRM_TEST_SETI.md §3), each new model or prompt can be
measured against the radiologists' own words instead of hand-written synthetic cases.

Privacy: the output holds report text from real cases. Names, owners, clinics and contacts are
replaced (``redact_personal_data`` with the case's own values), case ids become hashes, and the
text is checked again with the de-identification scanner; cases it flags are left out. The file
belongs in ``backend/eval/vrm/`` (git-ignored) and must only be judged with a local model.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from typing import Iterable

from app.evaluation.deid_check import check_text
from app.evaluation.llm_eval import EvalFinding
from app.evaluation.reference_eval import ReferenceCase, ReferenceSet, ReportText
from app.llm.gateway import compose_history
from app.llm.privacy import case_known_values, redact_personal_data
from app.schemas.case import CaseRecord
from app.schemas.enums import FindingStatus, ReportStatus
from app.schemas.findings import Finding

_SIDE_TR = {"LEFT": "sol", "RIGHT": "sağ", "MIDLINE": "orta hat"}


@dataclass
class GoldExport:
    reference_set: ReferenceSet
    skipped: dict[str, int] = field(default_factory=dict)  # reason → number of cases


def gold_case_id(case_id: str) -> str:
    """Stable, non-reversible id: the same case keeps its id across exports."""
    return "gold-" + hashlib.sha256(case_id.encode("utf-8")).hexdigest()[:10]


def _rejected(f: Finding) -> bool:
    """The radiologist marked every image mark of this finding wrong."""
    marks = [ev for ev in f.evidence_references if ev.origin == "ai_proposed"]
    return bool(marks) and all(ev.review_status == "rejected" for ev in marks)


def _eval_finding(f: Finding, redact) -> EvalFinding:  # noqa: ANN001 — callable(str) -> str
    location = redact(f.anatomical_location or "")
    side = _SIDE_TR.get(f.laterality)
    if side and side not in location.lower():
        location = f"{location}, {side}" if location else side
    status = f.finding_status if isinstance(f.finding_status, FindingStatus) else FindingStatus.SUSPECTED
    return EvalFinding(code=f.finding_code, description=redact(f.description), location=location or "-", status=status)


def gold_case(case: CaseRecord) -> tuple[ReferenceCase | None, str]:
    """(reference case, "") or (None, reason it was left out)."""
    report = case.draft_report
    if report is None or report.status != ReportStatus.APPROVED:
        return None, "not_approved"
    known = case_known_values(case)

    def redact(text: str) -> str:
        return redact_personal_data(text, known=known).text

    reference = ReportText(findings=redact(report.findings.text or ""), impression=redact(report.impression.text or ""))
    if not reference.findings.strip():
        return None, "empty_report"
    findings = case.structured_findings
    kept = [f for f in (findings.findings if findings else []) if not _rejected(f)]
    history = redact(compose_history(case))[:2000]
    texts = [reference.findings, reference.impression, history] + [f"{f.description} {f.anatomical_location}" for f in kept]
    if any(check_text(redact(t), "gold") for t in texts):
        return None, "personal_data_left"  # an e-mail, phone or id number survived redaction
    age = case.patient_age_years
    # Free-text breed sometimes holds the patient's name: drop it when redaction would change it.
    breed = (case.breed or "").strip() or None
    if breed and redact(breed) != breed:
        breed = None
    return (
        ReferenceCase(
            id=gold_case_id(case.case_id),
            title=f"{case.modality.value} {case.anatomical_region.value}",
            species=case.species,
            breed=breed,
            age_years=round(age) if age is not None else None,
            modality=case.modality,
            region=case.anatomical_region,
            clinical_history=history,
            no_findings_returned=not kept,
            findings=[_eval_finding(f, redact) for f in kept],
            reference_report=reference,
        ),
        "",
    )


def build_gold_set(
    cases: Iterable[CaseRecord],
    *,
    name: str,
    require_opt_in: bool = True,
    include_synthetic: bool = False,
) -> GoldExport:
    """Approved reports → ``ReferenceSet``. By default only cases the radiologist marked usable for
    training (``training_opt_in``) and no demo cases or synthetic findings."""
    out: list[ReferenceCase] = []
    skipped: dict[str, int] = {}
    # The set counts as synthetic only when every included case is wholly synthetic: one real
    # report makes it real data, and real data keeps the cloud / output-folder protections (#218).
    all_synthetic = True

    def skip(reason: str) -> None:
        skipped[reason] = skipped.get(reason, 0) + 1

    for case in cases:
        if case.draft_report is None or case.draft_report.status != ReportStatus.APPROVED:
            continue  # not part of the pool at all: no count
        findings = case.structured_findings.findings if case.structured_findings else []
        # A seeded demo case stays synthetic when a real model read its made-up images.
        synthetic = case.demo_seed or any(f.synthetic for f in findings)
        wholly_synthetic = case.demo_seed or (bool(findings) and all(f.synthetic for f in findings))
        if synthetic and not include_synthetic:
            skip("synthetic")
            continue
        if require_opt_in and not case.training_opt_in:
            skip("no_opt_in")
            continue
        gold, reason = gold_case(case)
        if gold is None:
            skip(reason)
            continue
        all_synthetic = all_synthetic and wholly_synthetic
        out.append(gold)
    return GoldExport(
        ReferenceSet(
            name=name,
            synthetic=bool(out) and all_synthetic,
            source="VetMind: radiologist-approved reports (scripts/gold_set_export.py)",
            deidentified_by="automatic: redact_personal_data + deid_check; read it once by hand before use",
            note="Reference = the approved report; findings = the system's findings the radiologist did not reject.",
            cases=out,
        ),
        skipped,
    )
