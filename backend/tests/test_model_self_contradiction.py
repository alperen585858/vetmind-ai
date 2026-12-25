"""Model Performance counts, per model, how often its reading fields went against its own text.

Synthetic findings only. Counts from the model's own output; no radiologist decision is needed.
"""

from __future__ import annotations

from app.evaluation.model_review import CaseReview, summarize_reviews
from app.schemas.enums import FindingStatus, SourceKind
from app.schemas.findings import Finding
from app.schemas.model_runs import ModelRun
from tests.test_model_runs import A, _analyze, _runs


def _finding(fid: str, desc: str, **fields: str) -> Finding:
    return Finding(
        finding_id=fid,
        finding_code="VENTRICLE_ASYMMETRY",
        description=desc,
        anatomical_location="lateral ventrikül",
        finding_status=FindingStatus.SUSPECTED,
        source_model="vlm",
        **fields,
    )


AGREES = _finding("ok", "Lateral ventriküller simetrik.", ventricle_symmetry="SYMMETRIC")
AGAINST = _finding("bad", "Lateral ventriküller simetrik.", ventricle_symmetry="ASYMMETRIC")
PLAIN = _finding("plain", "Lateral ventriküller simetrik.")


def _base(client) -> ModelRun:
    case_id, _ = _analyze(client)
    return ModelRun.model_validate(_runs(client, case_id)[A])


def _run(base: ModelRun, rid: str, job: str, findings: list[Finding], started: str = "2026-12-25T10:00:00+00:00") -> ModelRun:
    assert base.output is not None
    return base.model_copy(update={
        "run_id": rid, "job_id": job, "started_at": started,
        "declared_source_kind": SourceKind.REAL, "source_kind": SourceKind.REAL,
        "output": base.output.model_copy(update={"findings": findings}),
    })


def _self_check(reviews: list[CaseReview]) -> dict:
    (model,) = summarize_reviews(reviews)["models"]
    return model["self_check"]


def test_counts_findings_with_fields_and_those_against_their_own_text(client) -> None:
    base = _base(client)
    reviews = [
        CaseReview("c1", {"j1": [_run(base, "r1", "j1", [AGREES, AGAINST, PLAIN])]}, []),
        CaseReview("c2", {"j2": [_run(base, "r2", "j2", [AGAINST])]}, []),
        CaseReview("c3", {"j3": [_run(base, "r3", "j3", [PLAIN])]}, []),
    ]
    assert _self_check(reviews) == {"cases": 2, "with_fields": 3, "against_text": 2, "cases_against": 2}


def test_a_re_analysed_case_counts_only_its_newest_analysis(client) -> None:
    base = _base(client)
    old = _run(base, "old", "j-old", [AGAINST, AGAINST], "2026-12-24T10:00:00+00:00")
    new = _run(base, "new", "j-new", [AGREES], "2026-12-25T10:00:00+00:00")
    assert _self_check([CaseReview("c1", {"j-old": [old], "j-new": [new]}, [])]) == {
        "cases": 1, "with_fields": 1, "against_text": 0, "cases_against": 0,
    }


def test_no_fields_gives_zero_and_needs_no_decision(client) -> None:
    base = _base(client)
    assert _self_check([CaseReview("c1", {"j1": [_run(base, "r1", "j1", [PLAIN])]}, [])]) == {
        "cases": 0, "with_fields": 0, "against_text": 0, "cases_against": 0,
    }
