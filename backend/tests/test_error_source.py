"""Is an error of the draft a reading or a writing error (#459)."""

from __future__ import annotations

import json
from typing import Any

import pytest

from app.evaluation.error_source import CandidateFinding, find_sources, quoted_finding, source_of
from app.evaluation.pipeline_cases import PipelineRun, with_candidates
from app.evaluation.reference_eval import JudgeError, render_markdown, results_payload, run_reference_eval
from app.llm.interfaces import LLMTimeoutError
from tests.test_pipeline_cases import _api, _client, _set, _study
from tests.test_reference_eval import FakeJudge, _err

SEEN = [
    CandidateFinding(finding_id="x-1", description="Kitle.", location="frontal lob", laterality="LEFT", status="suspected"),
    CandidateFinding(finding_id="x-2", description="Ödem.", laterality="UNKNOWN", status="suspected"),
]


@pytest.mark.parametrize(
    ("category", "listed", "source"),
    [
        ("false_finding", True, "reading"),  # the reader invented it
        ("false_finding", False, "writing"),  # the draft invented it
        ("missed_finding", True, "writing"),  # read, then dropped
        ("missed_finding", False, "reading"),  # never read
        ("wrong_location", False, "unclear"),
        # Decided by the values in the texts, not by this rule (test_error_values.py).
        ("wrong_location", True, "unclear"),
        ("wrong_severity", True, "unclear"),
    ],
)
def test_the_rule(category: str, listed: bool, source: str) -> None:
    assert source_of(category, listed=listed) == source


def test_the_words_decide_not_the_line_number() -> None:
    seen = [*SEEN, CandidateFinding(finding_id="checklist-1", description="Diskler: şüpheli — C5–C6 dar. | C3–C4 taşma var.")]
    assert quoted_finding({"quote": "C3-C4  Taşma var", "finding": 1}, seen).finding_id == "checklist-1"
    assert quoted_finding({"quote": "", "finding": 0}, seen) is None
    for bad in ({"quote": "böbrekte taş", "finding": 1}, {"quote": "", "finding": 2}, {"quote": "C3", "finding": 3},
                {"finding": 1}, {"quote": None}, "junk"):
        with pytest.raises(ValueError):
            quoted_finding(bad, seen)


def _scored(findings: list[CandidateFinding] | None, *answers: Any):
    ref = with_candidates(_set(), [PipelineRun(
        case_id="c1", draft=_set().cases[0].reference_report, findings=findings,
    )], label="m")
    judge = FakeJudge(*answers)
    return run_reference_eval(ref, judge, mode="given"), judge, ref


def test_every_error_gets_its_source_and_the_score_stays() -> None:
    first = {"matched_findings": ["a"], "errors": [_err("false_finding"), _err("missed_finding"), _err("missed_finding", False)]}
    answers = [{"quote": "Kitle. (frontal lob", "finding": 1}, {"quote": "ödem. (suspected", "finding": 1}, {"quote": "", "finding": 0}]
    run, judge, ref = _scored(SEEN, first, *answers)
    (case,) = run.cases
    assert case.green == round(1 / 3, 3)
    assert [(e["source"], e["finding_id"]) for e in case.errors] == [("reading", "x-1"), ("writing", "x-2"), ("reading", None)]
    # The first question is the one of earlier evaluations: it does not know the findings.
    assert "Ödem" not in judge.users[0]
    assert "1. Kitle. (frontal lob; LEFT; suspected)" in judge.users[1] and "2. Ödem.\n" not in judge.users[1]
    summary = run.summary()["error_sources"]
    assert summary["significant"] == {"reading": 1, "writing": 1, "unclear": 0}
    assert summary["minor"] == {"reading": 1, "writing": 0, "unclear": 0}
    assert (summary["n_cases"], summary["n_unknown"]) == (1, 0)
    md = render_markdown([run], ref)
    assert "| **Toplam** | 1 · 1 | 1 · 0 | 0 · 0 |" in md and "| c1 | 1 · 1 | 1 · 0 | 0 · 0 |" in md
    json.dumps(results_payload([run], ref))


def test_nothing_read_needs_no_question_and_unknown_is_not_counted() -> None:
    first = {"matched_findings": [], "errors": [_err("false_finding"), _err("missed_finding")]}
    run, judge, _ = _scored([], first)
    assert [e["source"] for e in run.cases[0].errors] == ["writing", "reading"] and len(judge.users) == 1
    run, judge, ref = _scored(None, first)
    assert run.cases[0].sources is None and "source" not in run.cases[0].errors[0] and len(judge.users) == 1
    assert run.summary()["error_sources"] is None and "Hatalar nereden" not in render_markdown([run], ref)


def test_a_failed_question_keeps_the_score_and_the_other_sources() -> None:
    errors = [_err("false_finding"), _err("wrong_location"), _err("false_finding")]
    run, judge, _ = _scored(SEEN, {"matched_findings": ["a"], "errors": errors}, {"same": 0}, {"same": 0},
                            LLMTimeoutError(), LLMTimeoutError(), {"quote": "", "finding": 0})
    (case,) = run.cases
    assert case.ok and case.green == 0.25
    assert [e["source"] for e in case.errors] == ["unclear", "unclear", "writing"]
    assert not judge.answers


def test_old_style_errors_need_no_judge_when_nothing_was_read() -> None:
    assert find_sources(None, [], [JudgeError("missed_finding", True, "x")]) == [("reading", None)]


def test_the_runner_keeps_the_findings_the_draft_was_written_from(tmp_path) -> None:
    from app.evaluation.pipeline_cases import run_case

    files = _study(tmp_path)
    with _client(_api([])) as client:
        run = run_case(client, _set().cases[0], files, poll_s=0)
    # The checklist too, in the words the writer got: what it says was not invented by the draft.
    assert [(f.finding_id, f.description.split(":")[0]) for f in run.findings] == [
        ("x-1", "Kitle."), ("checklist-1", "Diskler"),
    ]
    assert "C3–C4 taşma" in run.findings[1].description
    assert with_candidates(_set(), [run], label="m").cases[0].candidate_findings == run.findings
    assert json.loads(json.dumps(run.to_log()))["findings"][0]["description"] == "Kitle."
    assert "draft" not in run.to_log()
    with _client(_api([], model_runs=False)) as client:
        assert run_case(client, _set().cases[0], files, poll_s=0).findings is None


def test_the_page_gets_the_counts_but_no_text(client, monkeypatch, tmp_path) -> None:
    from app.api import llm_feedback

    run, _, ref = _scored([], {"matched_findings": ["a"], "errors": [_err("missed_finding")]})
    (tmp_path / "ref-29990101-000000.json").write_text(json.dumps(results_payload([run], ref)), encoding="utf-8")
    monkeypatch.setattr(llm_feedback, "EVAL_RESULTS_DIR", tmp_path)
    got = client.get("/api/v1/llm/eval/reference/latest", headers={"X-VetMind-Demo-Role": "admin"})
    assert got.status_code == 200, got.text
    (case,) = got.json()["runs"][0]["cases"]
    assert case["sources"]["significant"] == {"missed_finding": {"reading": 1}} and "errors" not in case


