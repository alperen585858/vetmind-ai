"""scripts/phantom_benchmark.py sends the drawn phantoms through the real slice-reading request."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from typing import Any

import pytest

from app.evaluation.phantom_benchmark import PhantomBenchmarkRun
from app.evaluation.phantoms import PHANTOMS
from app.models import vlm_vision
from tests import fake_ollama
from tests.fake_ollama import FakeOllamaServer, OllamaState, local_model

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
# Every phantom gets the same answer: symmetric, normal-sized ventricles, midline in place.
ANSWER = json.dumps({
    "findings": [],
    "systematic_review": [
        {"region": "Lateral ventriküller (boyut, simetri)", "status": "no_abnormality_seen",
         "note": "Lateral ventriküller simetrik ve normal boyutta", "source_image_index": 1},
        {"region": "Orta hat (şift)", "status": "no_abnormality_seen", "note": "korunmuş", "source_image_index": 1},
    ],
})


def _load(name: str, monkeypatch: pytest.MonkeyPatch) -> Any:
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, name, module)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def runner(monkeypatch: pytest.MonkeyPatch):  # noqa: ANN201
    bench = _load("vlm_bench", monkeypatch)
    monkeypatch.setattr(bench, "UNLOAD_WAIT_S", 0)
    module = _load("phantom_benchmark", monkeypatch)
    answer = fake_ollama.answer

    def with_unload(state: OllamaState, method: str, path: str, body: Any) -> tuple[int, Any]:
        reply = answer(state, method, path, body)
        if path == "/api/generate" and any(m["name"] == body["model"] for m in state.models):
            return 200, {"done": True}
        return reply

    monkeypatch.setattr(fake_ollama, "answer", with_unload)
    return module


def _run(runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, state: OllamaState, *extra: str) -> tuple[int, Path]:
    with FakeOllamaServer(state) as srv:
        monkeypatch.setattr(sys, "argv", [
            "phantom_benchmark.py", "--base-url", f"{srv.url}/v1", "--slices", "4", "--images", "2", "--edge", "64",
            "--timeout", "10", "--out", str(tmp_path), "--label", "test", *extra,
        ])
        code = runner.main()
    files = sorted(tmp_path.glob("phantom-*.json"))
    return code, files[-1]


def test_every_phantom_goes_through_the_real_request_and_is_scored(
    runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
) -> None:
    ledger = vlm_vision.record_call
    state = OllamaState(models=[local_model("good:1")], chat_content=ANSWER)
    code, path = _run(runner, monkeypatch, tmp_path, state, "--models", "good:1")
    assert code == 0
    run = PhantomBenchmarkRun.model_validate_json(path.read_text(encoding="utf-8"))
    (model,) = run.models
    assert [c.case_id for c in model.cases] == [p.case_id for p in PHANTOMS]
    assert model.summary.batches == model.summary.answered == 2 * len(PHANTOMS)
    by_case = {c.case_id: c for c in model.cases}
    assert by_case["normal"].aspects["lateral_ventricle_symmetry"].outcome == "correct"
    assert by_case["right_wider"].aspects["lateral_ventricle_symmetry"].outcome == "wrong"
    assert by_case["ventriculomegaly"].aspects["lateral_ventricle_size"].outcome == "wrong"
    assert by_case["left_mass_shift"].lesion.outcome == "missed"
    chats = [b for _m, p, b in state.requests if p.endswith("/chat/completions")]
    images = [part for part in chats[0]["messages"][-1]["content"] if part["type"] == "image_url"]
    assert len(chats) == 2 * len(PHANTOMS) and len(images) == 2
    assert sum(p == "/api/generate" for _m, p, _b in state.requests) == 2  # unloaded before and after
    assert vlm_vision.record_call is ledger
    assert path.with_suffix(".md").read_text(encoding="utf-8").startswith("# Fantom karşılaştırması")
    assert "127.0.0.1" not in path.read_text(encoding="utf-8")  # the address is not kept


def test_an_empty_answer_is_asked_again_once(runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    state = OllamaState(models=[local_model("quiet:1")], chat_content=json.dumps({"findings": []}))
    code, path = _run(runner, monkeypatch, tmp_path, state, "--models", "quiet:1", "--cases", "normal")
    run = PhantomBenchmarkRun.model_validate_json(path.read_text(encoding="utf-8"))
    assert code == 0 and run.models[0].summary.empty == 2
    assert sum(p.endswith("/chat/completions") for _m, p, _b in state.requests) == 4


def test_a_missing_model_is_all_failures_and_does_not_stop_the_next(
    runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
) -> None:
    state = OllamaState(models=[local_model("good:1")], chat_content=ANSWER)
    code, path = _run(runner, monkeypatch, tmp_path, state, "--models", "missing:1,good:1", "--cases", "normal")
    run = PhantomBenchmarkRun.model_validate_json(path.read_text(encoding="utf-8"))
    missing, good = run.models
    assert code == 0
    assert "127.0.0.1" not in path.read_text(encoding="utf-8")  # the 404 message names the URL
    assert missing.summary.failed == 2 and missing.summary.accuracy == 0.0
    assert good.summary.accuracy == 1.0


def test_a_refused_request_counts_as_failed(runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    state = OllamaState(models=[local_model("cloud:1")], chat_content=ANSWER, cloud_disabled=False)
    _code, path = _run(runner, monkeypatch, tmp_path, state, "--models", "cloud:1", "--cases", "normal")
    run = PhantomBenchmarkRun.model_validate_json(path.read_text(encoding="utf-8"))
    assert run.models[0].summary.failed == 2
    assert not any(p.endswith("/chat/completions") for _m, p, _b in state.requests)


def test_a_saved_run_is_scored_again(runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    state = OllamaState(models=[local_model("good:1")], chat_content=ANSWER)
    _code, path = _run(runner, monkeypatch, tmp_path, state, "--models", "good:1", "--cases", "normal")
    saved = PhantomBenchmarkRun.model_validate_json(path.read_text(encoding="utf-8"))
    out = tmp_path / "again"
    monkeypatch.setattr(sys, "argv", ["phantom_benchmark.py", "--rescore", str(path), "--out", str(out)])
    assert runner.main() == 0
    (again,) = out.glob("phantom-*.json")
    assert PhantomBenchmarkRun.model_validate_json(again.read_text(encoding="utf-8")).models == saved.models


def test_bad_arguments_are_refused(runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    for argv in (["--cases", "nope", "--models", "m"], ["--images", "9", "--models", "m"], ["--models", "m", "--into", "x.json"], []):
        monkeypatch.setattr(sys, "argv", ["phantom_benchmark.py", "--out", str(tmp_path), *argv])
        with pytest.raises(SystemExit):
            runner.main()


def test_a_frame_the_text_screen_flags_is_not_sent(runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    from app.imaging.burned_in_text import TextVerdict

    monkeypatch.setattr(runner, "assess_frame", lambda _png: TextVerdict(True, "pixel_text"))
    state = OllamaState(models=[local_model("good:1")], chat_content=ANSWER)
    _code, path = _run(runner, monkeypatch, tmp_path, state, "--models", "good:1", "--cases", "normal")
    run = PhantomBenchmarkRun.model_validate_json(path.read_text(encoding="utf-8"))
    assert run.models[0].summary.failed == 2
    assert "burned-in text" in run.models[0].cases[0].batches[0].error
    assert not any(p.endswith("/chat/completions") for _m, p, _b in state.requests)


def test_an_address_cut_by_the_length_limit_is_still_removed(runner: Any) -> None:
    """The error is cleaned before it is shortened: a cut address would slip past the pattern."""
    from app.evaluation.phantoms import PHANTOMS_BY_ID
    from app.models.errors import ImagingAdapterError

    class Failing:
        def _call_vlm(self, *_a: Any, **_kw: Any) -> dict[str, Any]:
            # Cut at 200 characters, the old order left "100.68.141": three octets, no pattern match.
            raise ImagingAdapterError("x" * 186 + " at 100.68.141.98:11434 refused")

    (batch,) = runner.read_phantom(Failing(), PHANTOMS_BY_ID["normal"], slices=4, images=4, edge=64, seed=0)
    assert batch.outcome == "failed" and "100." not in batch.error and "100.68" not in batch.error


def test_a_model_that_gives_fields_gets_them_scored_and_reported(
    runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
) -> None:
    answer = json.dumps({
        "findings": [{
            "finding_code": "VENTRICLE_ASYMMETRY", "description": "The left lateral ventricle is wider; the midline is in place.",
            "anatomical_location": "lateral ventricles", "source_image_index": 1,
            "ventricle_symmetry": "ASYMMETRIC", "wider_ventricle": "LEFT", "midline_shift": "ABSENT",
        }],
        "systematic_review": [],
    })
    state = OllamaState(models=[local_model("fields:1")], chat_content=answer)
    _code, path = _run(runner, monkeypatch, tmp_path, state, "--models", "fields:1", "--cases", "right_wider")
    (model,) = PhantomBenchmarkRun.model_validate_json(path.read_text(encoding="utf-8")).models
    aspects = model.cases[0].aspects
    assert aspects["lateral_ventricle_symmetry"].field_outcome == "correct"
    assert aspects["lateral_ventricle_wider_side"].field_outcome == "mirrored"
    assert model.summary.fields.graded == 3
    report = path.with_suffix(".md").read_text(encoding="utf-8")
    assert "## Alan olarak verilen okumalar" in report and "alan: mirrored (sol daha geniş)" in report


def test_a_run_without_fields_has_no_field_section(runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    state = OllamaState(models=[local_model("good:1")], chat_content=ANSWER)
    _code, path = _run(runner, monkeypatch, tmp_path, state, "--models", "good:1", "--cases", "normal")
    report = path.with_suffix(".md").read_text(encoding="utf-8")
    assert "Alan olarak" not in report and "alan:" not in report


def test_one_model_measured_again_keeps_the_other_models(
    runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    broken = OllamaState(models=[local_model("eye-1")], chat_content=ANSWER)
    code, first = _run(runner, monkeypatch, tmp_path / "a", broken, "--models", "eye-1,eye-2")
    assert code == 0
    before = PhantomBenchmarkRun.model_validate_json(first.read_text(encoding="utf-8"))
    assert before.models[1].summary.failed == before.models[1].summary.batches

    fixed = OllamaState(models=[local_model("eye-2")], chat_content=ANSWER)
    code, second = _run(runner, monkeypatch, tmp_path / "b", fixed, "--models", "eye-2", "--into", str(first))
    assert code == 0
    after = PhantomBenchmarkRun.model_validate_json(second.read_text(encoding="utf-8"))
    assert [m.model for m in after.models] == ["eye-1", "eye-2"]
    assert after.models[0].cases == before.models[0].cases
    assert [m.measured_at for m in after.models] == [before.created_at, after.created_at]
    assert after.models[1].summary.failed == 0


def test_a_run_that_got_no_reply_does_not_replace_a_measured_row(
    runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    up = OllamaState(models=[local_model("eye-1")], chat_content=ANSWER)
    _, first = _run(runner, monkeypatch, tmp_path, up, "--models", "eye-1")

    down = OllamaState(models=[], chat_content=ANSWER)  # the model does not load: every batch fails
    code, newest = _run(runner, monkeypatch, tmp_path, down, "--models", "eye-1", "--into", str(first))
    assert code == 1
    assert newest == first  # what the page would show
    kept = PhantomBenchmarkRun.model_validate_json(next(tmp_path.glob("unmerged-phantom-*.json")).read_text(encoding="utf-8"))
    assert kept.models[0].summary.failed == kept.models[0].summary.batches > 0


def test_the_model_that_replied_is_merged_when_another_did_not(
    runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    both = OllamaState(models=[local_model("eye-1"), local_model("eye-2")], chat_content=ANSWER)
    _, first = _run(runner, monkeypatch, tmp_path / "a", both, "--models", "eye-1,eye-2")
    one = OllamaState(models=[local_model("eye-2")], chat_content=ANSWER)
    code, merged = _run(runner, monkeypatch, tmp_path / "b", one, "--models", "eye-1,eye-2", "--into", str(first))
    unmerged = next((tmp_path / "b").glob("unmerged-phantom-*.json"))
    # The kept answers can be merged later too, without a traceback.
    code_later, later = _run(runner, monkeypatch, tmp_path / "c", one, "--rescore", str(unmerged), "--into", str(first))

    assert (code, code_later) == (1, 1)  # eye-1 still has to be measured
    for path in (merged, later):
        run = PhantomBenchmarkRun.model_validate_json(path.read_text(encoding="utf-8"))
        assert [(m.model, m.summary.failed) for m in run.models] == [("eye-1", 0), ("eye-2", 0)]


def test_the_setup_of_a_model_survives_a_merge_and_a_rescore(
    runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    state = OllamaState(models=[local_model("eye-1"), local_model("eye-2")], chat_content=ANSWER)
    _, first = _run(runner, monkeypatch, tmp_path / "a", state, "--models", "eye-1", "--setup", "FLAG=1")
    _, merged = _run(runner, monkeypatch, tmp_path / "b", state, "--models", "eye-2", "--into", str(first))
    _, again = _run(runner, monkeypatch, tmp_path / "c", state, "--rescore", str(merged))
    for path in (first, merged, again):
        run = PhantomBenchmarkRun.model_validate_json(path.read_text(encoding="utf-8"))
        assert {m.model: m.setup for m in run.models}.items() >= {"eye-1": "FLAG=1"}.items()
        assert "FLAG=1" in path.with_suffix(".md").read_text(encoding="utf-8")
    assert [m.setup for m in run.models] == ["FLAG=1", ""]  # only on the model that was measured with it


@pytest.mark.parametrize("extra", [["--seed", "1"], ["--reasoning-effort", "high"], ["--label", "another machine"], ["--timeout", "9"]])
def test_another_test_is_not_merged_and_its_answers_are_kept_off_the_page(
    runner: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, extra: list[str]
) -> None:
    state = OllamaState(models=[local_model("eye-1")], chat_content=ANSWER)
    _, first = _run(runner, monkeypatch, tmp_path, state, "--models", "eye-1")

    code, newest = _run(runner, monkeypatch, tmp_path, state, "--models", "eye-1", "--into", str(first), *extra)
    assert code == 1
    assert newest == first  # what the page would show
    kept = PhantomBenchmarkRun.model_validate_json(next(tmp_path.glob("unmerged-phantom-*.json")).read_text(encoding="utf-8"))
    assert kept.models[0].summary.answered == kept.models[0].summary.batches > 0
