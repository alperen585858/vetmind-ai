"""A second judge grades the same candidates; the report says how far the two agree."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from app.evaluation.reference_eval import (
    add_second_judge,
    load_reference_set,
    render_markdown,
    results_payload,
    run_reference_eval,
)
from app.llm.interfaces import LLMTimeoutError
from tests.test_reference_eval import EXAMPLE, FakeJudge
from tests.test_reference_eval_repeats import _cli, _graded


def _two(first: FakeJudge, second: FakeJudge):
    ref_set = load_reference_set(EXAMPLE)  # 2 cases carry a candidate: cervical, then brain
    run = run_reference_eval(ref_set, first, mode="given")
    second.model_id = "other-judge"
    add_second_judge(run, ref_set, second)
    return run, ref_set


def test_both_judges_see_the_same_report_and_the_first_keeps_the_score() -> None:
    first, second = FakeJudge(_graded(1, 1), _graded(1, 0)), FakeJudge(_graded(1, 0), _graded(1, 0))
    run, ref_set = _two(first, second)
    assert first.users == second.users
    assert [c.green for c in run.cases] == [0.5, 1.0]
    pair = run.summary()["second_judge_agreement"]
    assert pair["n"] == 2
    assert pair["green_mae"] == 0.25 and pair["green_bias"] == 0.25  # the second is milder
    assert pair["verdict_agreement"] == 0.5
    assert pair["categories"]["missed_finding"]["agreement"] == 0.5
    assert pair["categories"]["false_finding"]["agreement"] == 1.0
    md = render_markdown([run], ref_set)
    assert "İki hakemin uyumu" in md and "`fake-judge` ↔ `other-judge`" in md and "doğruluğunu değil" in md


def test_a_failed_second_grade_is_reported_and_left_out() -> None:
    run, ref_set = _two(
        FakeJudge(_graded(1, 1), _graded(1, 0)), FakeJudge(LLMTimeoutError("judge timed out"), _graded(1, 0))
    )
    assert all(c.ok for c in run.cases)
    assert run.summary()["second_judge_agreement"]["n"] == 1
    assert "ikinci hakem` · example-cervical-01" in render_markdown([run], ref_set)


def test_a_case_the_first_judge_could_not_grade_is_not_sent_to_the_second() -> None:
    second = FakeJudge(_graded(1, 0))
    run, _ = _two(FakeJudge(LLMTimeoutError("judge timed out"), _graded(1, 0)), second)
    assert len(second.users) == 1 and run.cases[0].second is None


def test_one_judge_gives_no_section_and_no_report_text_is_written() -> None:
    ref_set = load_reference_set(EXAMPLE)
    run = run_reference_eval(ref_set, FakeJudge(_graded(1, 1), _graded(1, 0)), mode="given")
    assert run.summary()["second_judge_agreement"] is None
    assert "İki hakemin uyumu" not in render_markdown([run], ref_set)
    payload = json.dumps(results_payload([run], ref_set), ensure_ascii=False)
    assert run.candidates and not any(text.findings in payload for text in run.candidates.values())


def test_a_report_without_expert_grades_warns_about_the_score() -> None:
    ref_set = load_reference_set(EXAMPLE)
    warning = "uzman puanıyla karşılaştırılmadı"
    run = run_reference_eval(ref_set, FakeJudge(_graded(1, 1), _graded(1, 0)), mode="given")
    assert warning not in render_markdown([run], ref_set)  # the example set carries an expert grade
    for case in run.cases:
        case.expert = None
    assert warning in render_markdown([run], ref_set)


def _main(monkeypatch: pytest.MonkeyPatch, tmp_path, second: FakeJudge, second_id: str) -> tuple[int, list[str]]:
    cli = _cli()
    built: list[str] = []

    def build(settings):
        built.append(settings.llm_model_id)
        judge = FakeJudge(_graded(1, 1), _graded(1, 0)) if len(built) == 1 else second
        judge.model_id = settings.llm_model_id
        return judge

    monkeypatch.setattr(cli, "build_llm_provider", build)
    monkeypatch.setattr(
        "sys.argv", ["reference_eval.py", "--set", str(EXAMPLE), "--mode", "given", "--provider", "ollama",
                     "--judge-model", "a", "--second-judge-model", second_id, "--out", str(tmp_path)],
    )
    return cli.main(), built


def test_command_writes_the_agreement(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    assert _main(monkeypatch, tmp_path, FakeJudge(_graded(1, 1), _graded(1, 0)), "b") == (0, ["a", "b"])
    [run] = json.loads(next(tmp_path.glob("ref-*.json")).read_text(encoding="utf-8"))["runs"]
    assert run["second_judge_model"] == "b" and run["summary"]["second_judge_agreement"]["green_mae"] == 0.0


def test_command_fails_when_the_second_judge_failed(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    second = FakeJudge(LLMTimeoutError("t"), _graded(1, 0))
    assert _main(monkeypatch, tmp_path, second, "b")[0] == 1


def test_command_refuses_the_same_model_twice(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    assert _main(monkeypatch, tmp_path, FakeJudge(), "a") == (2, [])


def test_real_cases_never_reach_a_cloud_second_judge(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    data = json.loads(EXAMPLE.read_text(encoding="utf-8"))
    data["synthetic"] = False
    path = tmp_path / "real.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    cli = _cli()
    monkeypatch.setattr(cli, "build_llm_provider", lambda s: SimpleNamespace(boom=1 / 0))
    monkeypatch.setattr(
        "sys.argv", ["reference_eval.py", "--set", str(path), "--mode", "given", "--provider", "gemini",
                     "--judge-model", "a", "--second-judge-model", "b", "--out", str(tmp_path)],
    )
    assert cli.main() == 2
