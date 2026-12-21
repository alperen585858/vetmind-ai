"""Repeated runs: one run of a small model says little, so report mean ± sd per case."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

from app.evaluation.reference_eval import (
    load_reference_set,
    merged_case_list,
    render_markdown,
    repeat_stability,
    results_payload,
    run_reference_eval,
)
from tests.test_reference_eval import EXAMPLE, FakeJudge, _err

ROOT = Path(__file__).resolve().parents[1]


def _graded(matched: int, missed: int) -> dict:
    return {"matched_findings": [f"f{i}" for i in range(matched)], "errors": [_err("missed_finding")] * missed}


def _given_runs(*answers: tuple[dict, dict], group: str = "given · fake-judge") -> list:
    s = load_reference_set(EXAMPLE)  # 2 cases carry a candidate
    runs = []
    for k, pair in enumerate(answers, start=1):
        run = run_reference_eval(s, FakeJudge(*pair), mode="given", label=f"{group} #{k}")
        run.group = group
        runs.append(run)
    return runs


def test_stability_per_case_and_over_run_means() -> None:
    # cervical: 1/2 then 3/4 → 0.5, 0.75; brain: 1.0 both times
    runs = _given_runs((_graded(1, 1), _graded(0, 0)), (_graded(3, 1), _graded(0, 0)))
    (st,) = repeat_stability(runs)
    assert st["n_runs"] == 2 and st["group"] == "given · fake-judge"
    cerv = st["cases"]["example-cervical-01"]
    assert (cerv["n"], cerv["mean"], cerv["std"], cerv["min"], cerv["max"]) == (2, 0.625, 0.125, 0.5, 0.75)
    assert st["cases"]["example-brain-normal-01"]["std"] == 0.0
    assert st["green_mean"] == round((0.75 + 0.875) / 2, 3) and st["green_std"] == 0.062

    md = render_markdown(runs, load_reference_set(EXAMPLE))
    assert "## Tekrar tutarlılığı — `given · fake-judge` (2 çalıştırma)" in md
    assert "| example-cervical-01 | 2 | 0.62 | 0.12 | 0.50 | 0.75 |" in md
    assert results_payload(runs, load_reference_set(EXAMPLE))["stability"] == [st]


def test_single_runs_and_failed_cases_are_not_counted_as_repeats() -> None:
    (one,) = _given_runs((_graded(1, 0), _graded(0, 0)))
    assert repeat_stability([one]) == []
    assert "Tekrar tutarlılığı" not in render_markdown([one], load_reference_set(EXAMPLE))
    # different groups (e.g. two writer models) are kept apart
    a = _given_runs((_graded(1, 0), _graded(0, 0)), (_graded(1, 0), _graded(0, 0)), group="m1")
    b = _given_runs((_graded(1, 0), _graded(0, 0)), group="m2")
    assert [s["group"] for s in repeat_stability(a + b)] == ["m1"]
    # a failed case in one run leaves n=1 for that case
    s = load_reference_set(EXAMPLE)
    ok = run_reference_eval(s, FakeJudge(_graded(1, 0), _graded(0, 0)), mode="given", label="g")
    bad = run_reference_eval(s, FakeJudge({"bad": 1}, _graded(0, 0)), mode="given", label="g")
    (st,) = repeat_stability([ok, bad])
    assert st["cases"]["example-cervical-01"]["n"] == 1 and st["cases"]["example-cervical-01"]["std"] is None


def test_merged_case_list_keeps_every_case_once() -> None:
    full = load_reference_set(EXAMPLE)
    first, second = full.model_copy(deep=True), full.model_copy(deep=True)
    first.cases = full.cases[1:]  # e.g. case 0's analysis failed in run 1
    second.cases = full.cases[:2]
    merged = merged_case_list([first, second])
    assert [c.id for c in merged.cases] == [c.id for c in full.cases[1:]] + [full.cases[0].id]
    assert merged.name == first.name and first.cases == full.cases[1:]  # inputs untouched
    second.synthetic = False
    assert merged_case_list([first, second]).synthetic is False


def _cli():
    spec = importlib.util.spec_from_file_location("reference_eval_cli", ROOT / "scripts" / "reference_eval.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_cli_expands_globs_in_natural_order_without_the_run_log(tmp_path: Path) -> None:
    for name in ["s.app.1.json", "s.app.2.json", "s.app.10.json", "s.app-runs.json", "s.json"]:
        (tmp_path / name).write_text("{}")
    cli = _cli()
    got = cli.expand_set_paths([tmp_path / "s.app.*.json"])
    assert [p.name for p in got] == ["s.app.1.json", "s.app.2.json", "s.app.10.json"]
    plain = tmp_path / "s.json"
    assert cli.expand_set_paths([plain]) == [plain]


@pytest.mark.parametrize(
    "extra",
    [
        ["--repeat", "0"],
        ["--mode", "generate", "--set", str(EXAMPLE), str(EXAMPLE)],  # several sets need --mode given
    ],
)
def test_cli_rejects_bad_repeat_and_several_sets_outside_given(
    extra: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("sys.argv", ["reference_eval.py", "--set", str(EXAMPLE), *extra])
    assert _cli().main() == 2


def test_long_reports_keep_the_impression_for_the_judge() -> None:
    from app.evaluation.reference_eval import MAX_REPORT_CHARS, ReportText

    real_size = ReportText(findings="x" * 9000, impression="Bası yapan disk hernisi izlenmemiştir.")
    assert "Bası yapan disk hernisi" in real_size.as_text() and "x" * 9000 in real_size.as_text()
    huge = ReportText(findings="y" * 50_000, impression="SONUÇ")
    text = huge.as_text()
    assert len(text) <= MAX_REPORT_CHARS and text.endswith("Impression:\nSONUÇ") and "…" in text


def test_cli_provider_override_rederives_the_reasoning_default(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.settings import load_settings, with_llm_provider

    monkeypatch.setenv("VETMIND_LLM_PROVIDER", "gemini")
    monkeypatch.delenv("VETMIND_LLM_REASONING_EFFORT", raising=False)
    base = load_settings()
    assert base.llm_reasoning_effort is None
    assert with_llm_provider(base, "ollama").llm_reasoning_effort == "none"
    monkeypatch.setenv("VETMIND_LLM_REASONING_EFFORT", "low")  # an explicit choice is kept
    assert with_llm_provider(load_settings(), "ollama").llm_reasoning_effort == "low"


def test_cases_used_for_tuning_are_kept_out_of_the_held_out_green() -> None:
    from app.evaluation.reference_eval import RefCaseResult, ReferenceSet, RefRunResult, render_markdown

    run = RefRunResult(
        label="m",
        mode="given",
        writer_model="",
        judge_model="j",
        prompt_version="",
        cases=[
            RefCaseResult(case_id="spine", ok=True, green=0.9, used_for_tuning=True),
            RefCaseResult(case_id="brain-1", ok=True, green=0.5),
            RefCaseResult(case_id="brain-2", ok=True, green=0.3),
        ],
    )
    s = run.summary()
    assert s["green"] == 0.567
    assert s["green_held_out"] == 0.4
    assert s["n_tuning"] == 1

    ref_set = ReferenceSet.model_validate(
        {
            "name": "t",
            "synthetic": True,
            "cases": [
                {
                    "id": cid,
                    "species": "canine",
                    "modality": "MR",
                    "region": "BRAIN",
                    "reference_report": {"findings": "x", "impression": "y"},
                    "used_for_tuning": cid == "spine",
                }
                for cid in ("spine", "brain-1", "brain-2")
            ],
        }
    )
    md = render_markdown([run], ref_set)
    assert "GREEN — yalnız test vakaları | 0.40" in md
    assert "| spine (şablon) |" in md
    assert "1 vaka şablon/istem hazırlanırken kullanıldı" in md


def test_without_tuning_cases_the_markdown_has_no_held_out_row() -> None:
    from app.evaluation.reference_eval import RefCaseResult, RefRunResult, load_reference_set, render_markdown

    ref_set = load_reference_set(EXAMPLE)
    run = RefRunResult("m", "given", "", "j", "", [RefCaseResult(case_id=ref_set.cases[0].id, ok=True, green=0.5)])
    assert run.summary()["green_held_out"] == 0.5
    assert "yalnız test vakaları" not in render_markdown([run], ref_set)


@pytest.mark.parametrize(("extra", "expected"), [([], 0.0), (["--judge-temperature", "0.3"], 0.3)])
def test_cli_judge_runs_at_temperature_zero_by_default(
    extra: list[str], expected: float, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.llm.interfaces import LLMConfigError

    cli = _cli()
    seen = []

    def fake_build(settings):
        seen.append(settings.llm_temperature)
        raise LLMConfigError("stop here")

    monkeypatch.setattr(cli, "build_llm_provider", fake_build)
    monkeypatch.setattr(
        "sys.argv", ["reference_eval.py", "--set", str(EXAMPLE), "--provider", "ollama", "--judge-model", "j", *extra]
    )
    assert cli.main() == 2
    assert seen == [expected]


@pytest.mark.parametrize(("failed", "code"), [(False, 0), (True, 1)])
def test_cli_does_not_look_complete_when_a_case_failed(
    failed: bool, code: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    from types import SimpleNamespace

    from app.evaluation.reference_eval import RefCaseResult, RefRunResult

    cli = _cli()
    cases = [
        RefCaseResult(case_id="example-tl-ivdd-01", ok=not failed, green=None if failed else 1.0, error="HTTP 500"),
        RefCaseResult(case_id="example-cervical-01", ok=True, green=1.0),
    ]
    monkeypatch.setattr(
        cli, "build_llm_provider",
        lambda settings: SimpleNamespace(complete_json=None, provider_id="ollama", model_id="m"),
    )
    monkeypatch.setattr(
        cli, "run_reference_eval", lambda *a, label, **kw: RefRunResult(label, "generate", "m", "j", "v", cases)
    )
    monkeypatch.setattr(
        "sys.argv", ["reference_eval.py", "--set", str(EXAMPLE), "--provider", "ollama", "--models", "m",
                     "--out", str(tmp_path)],
    )
    assert cli.main() == code
    assert len(list(tmp_path.glob("ref-*.json"))) == 1  # the scored part is kept
    assert ("--cases example-tl-ivdd-01" in capsys.readouterr().err) is failed
