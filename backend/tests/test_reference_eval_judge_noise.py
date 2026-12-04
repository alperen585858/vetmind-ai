"""Judge self-agreement: grade the same candidate several times to see how noisy the judge is."""

from __future__ import annotations

import json

import pytest

from app.evaluation.reference_eval import (
    judge_noise,
    load_reference_set,
    render_markdown,
    repeat_stability,
    results_payload,
    run_reference_eval,
    scorable_cases,
    writer_share_sd,
)
from app.llm.interfaces import LLMTimeoutError
from tests.test_reference_eval import EXAMPLE, FakeJudge
from tests.test_reference_eval_repeats import _cli, _graded


def _given(judge: FakeJudge, repeats: int, label: str = "given · fake-judge"):
    # EXAMPLE: 2 cases carry a candidate (cervical first, then brain).
    run = run_reference_eval(load_reference_set(EXAMPLE), judge, mode="given", label=label, judge_repeats=repeats)
    run.group = "given · fake-judge"
    return run


def test_case_keeps_the_median_judge_call_and_records_every_call() -> None:
    # cervical: GREEN 0.0, 0.5, 1.0 → keeps 0.5; brain: 1.0 three times
    run = _given(
        FakeJudge(_graded(0, 1), _graded(1, 1), _graded(2, 0), _graded(1, 0), _graded(1, 0), _graded(1, 0)),
        repeats=3,
    )
    cervical, brain = run.cases
    assert cervical.green == 0.5
    assert [j["green"] for j in cervical.judge_runs] == [0.0, 0.5, 1.0]
    assert brain.green == 1.0 and len(brain.judge_runs) == 3


def test_judge_noise_reports_spread_and_verdict_flips() -> None:
    run = _given(
        FakeJudge(_graded(0, 1), _graded(1, 1), _graded(2, 0), _graded(1, 0), _graded(1, 0), _graded(1, 0)),
        repeats=3,
    )
    noise = run.summary()["judge_noise"]
    assert noise["n_cases"] == 2 and noise["judge_repeats"] == 3
    # cervical sd of (0, .5, 1) = .408, brain 0 → mean .204
    assert noise["green_sd"] == pytest.approx(0.204, abs=1e-3)
    assert noise["green_range_max"] == 1.0
    # cervical: two calls find a missed finding, one does not → flips; brain never does
    assert noise["verdict_flip_rate"] == 0.5
    assert noise["categories"]["missed_finding"]["flip_rate"] == 0.5
    assert noise["categories"]["false_finding"]["flip_rate"] == 0.0


def test_single_judge_call_has_no_noise_section() -> None:
    run = _given(FakeJudge(_graded(1, 1), _graded(1, 0)), repeats=1)
    assert all(c.judge_runs == [] for c in run.cases)
    assert run.summary()["judge_noise"] is None
    assert judge_noise(run.cases) is None
    assert "Hakem tutarlılığı" not in render_markdown([run], load_reference_set(EXAMPLE))


def test_a_failed_judge_call_is_dropped_while_another_succeeds() -> None:
    timeout = LLMTimeoutError("judge timed out")
    run = _given(FakeJudge(timeout, _graded(1, 1), _graded(1, 0), _graded(1, 0)), repeats=2)
    cervical, brain = run.cases
    assert cervical.ok and cervical.green == 0.5 and len(cervical.judge_runs) == 1
    assert brain.ok and len(brain.judge_runs) == 2
    # only brain was judged twice
    assert run.summary()["judge_noise"]["n_cases"] == 1


def test_all_judge_calls_failing_fails_the_case() -> None:
    timeout = LLMTimeoutError("judge timed out")
    run = _given(FakeJudge(timeout, timeout, _graded(1, 0), _graded(1, 0)), repeats=2)
    assert not run.cases[0].ok and "timed out" in run.cases[0].error
    assert run.cases[1].ok


def test_judge_repeats_must_be_positive() -> None:
    with pytest.raises(ValueError):
        run_reference_eval(load_reference_set(EXAMPLE), FakeJudge(), mode="given", judge_repeats=0)


def test_writer_share_takes_judge_noise_out_of_run_spread() -> None:
    assert writer_share_sd(0.5, 0.3) == 0.4
    assert writer_share_sd(0.2, 0.3) == 0.0  # judge explains it all
    assert writer_share_sd(None, 0.3) is None and writer_share_sd(0.2, None) is None


def test_stability_splits_run_spread_into_judge_and_writer() -> None:
    # Two runs × two judge calls. cervical: run 1 → 0.5,0.5 ; run 2 → 1.0,1.0 (judge steady,
    # runs differ); brain: 1.0 everywhere.
    r1 = _given(FakeJudge(_graded(1, 1), _graded(1, 1), _graded(1, 0), _graded(1, 0)), repeats=2, label="g #1")
    r2 = _given(FakeJudge(_graded(1, 0), _graded(1, 0), _graded(1, 0), _graded(1, 0)), repeats=2, label="g #2")
    (st,) = repeat_stability([r1, r2])
    assert st["judge_sd"] == 0.0
    # mean over cases: cervical sd(0.5, 1.0) = 0.25, brain 0
    assert st["case_sd"] == 0.125
    assert st["writer_sd"] == 0.125
    md = render_markdown([r1, r2], load_reference_set(EXAMPLE))
    assert "Hakem tutarlılığı" in md and "yazıcı ≈ 0.12" in md
    payload = results_payload([r1, r2], load_reference_set(EXAMPLE))
    assert payload["runs"][0]["summary"]["judge_noise"]["green_sd"] == 0.0
    assert payload["stability"][0]["writer_sd"] == 0.125


# ── pipeline-only cases (no expert report) are never scored ─────────────────────


def _pipeline_only_set(tmp_path):
    data = json.loads(EXAMPLE.read_text(encoding="utf-8"))
    for case in data["cases"]:
        case["reference_report"] = None
        case.pop("expert_judgement", None)
    path = tmp_path / "pipeline.app.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


def test_cases_without_a_reference_are_skipped_not_scored_zero(tmp_path) -> None:
    s = load_reference_set(_pipeline_only_set(tmp_path))
    assert scorable_cases(s, "given") == []
    run = run_reference_eval(s, FakeJudge(), mode="given")  # judge never called
    assert run.cases == [] and run.summary()["green"] is None


def test_cli_writes_no_result_when_nothing_can_be_scored(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    out = tmp_path / "out"
    monkeypatch.setattr(
        "sys.argv",
        ["reference_eval.py", "--set", str(_pipeline_only_set(tmp_path)), "--mode", "given", "--out", str(out)],
    )
    assert _cli().main() == 2
    assert not out.exists()
