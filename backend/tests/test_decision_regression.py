"""Regression set from radiologist decisions, and the old-versus-new comparison (#348)."""

from __future__ import annotations

import importlib.util
import json
from datetime import datetime
from pathlib import Path

import pytest

from app.container import AppContainer
from app.evaluation.decision_regression import (
    Prediction,
    RegressionCase,
    RegressionLabel,
    RegressionSet,
    Spot,
    build_regression_set,
    case_key,
    compare_versions,
    render_markdown,
    same_spot,
    stored_predictions,
)
from app.settings import Settings
from tests.conftest import make_payload
from tests.test_model_decisions import _decide, _post
from tests.test_model_runs import A, B, _analyze, _runs, _wrap

MASS, EDEMA, DISC, CYST = "MENINGIOMA", "HYDROCEPHALUS", "IVDD", "FRACTURE"
SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "decision_regression.py"


def _build(container, **kw):
    return build_regression_set(
        container.repo.list_model_reviews(), container.repo.get_case, name="t", **{"include_synthetic": True, **kw}
    )


def test_correct_incorrect_and_missed_become_labels(client, container) -> None:
    case_id, _ = _analyze(client)
    runs = _runs(client, case_id)
    _decide(client, case_id, runs[A], "correct", "gizli not")
    _decide(client, case_id, runs[B], "incorrect")
    _post(client, case_id, job_id=runs[A]["job_id"], kind="missed", missed_by_run_ids=[runs[A]["run_id"]],
          missed={"description": "Pax için L1-L2 düzeyinde solda disk çıkıntısı"})
    made = _build(container)
    [case] = made.cases
    by_basis = {x.basis: x for x in case.labels}
    assert by_basis["confirmed"].expected == "present" and by_basis["confirmed"].finding_code
    assert by_basis["rejected"].expected == "absent"
    missed = by_basis["missed"]
    assert missed.expected == "present" and missed.finding_code is None
    assert missed.sides == ("left",) and len(missed.levels) == 1
    # No ids, names, notes or reviewers.
    text = made.model_dump_json()
    reviewer = container.repo.list_model_decisions(case_id)[0].reviewer_id
    for secret in (case_id, "Pax", "gizli not", reviewer, runs[A]["run_id"], "Demo Owner"):
        assert secret not in text


def test_only_agreed_usable_decisions_count(client, container) -> None:
    for verdict in ("partially_correct", "not_assessable"):
        case_id, _ = _analyze(client)
        _decide(client, case_id, _runs(client, case_id)[A], verdict)
    case_id, _ = _analyze(client)
    run = _runs(client, case_id)[A]
    first = _decide(client, case_id, run, "correct")
    stored = container.repo.list_model_decisions(case_id)[0]
    container.repo.add_model_decision(
        stored.model_copy(update={"decision_id": "dec-other", "reviewer_id": "someone-else", "verdict": "incorrect"})
    )
    withdrawn, _ = _analyze(client)
    run = _runs(client, withdrawn)[A]
    _decide(client, withdrawn, run, "correct")
    _post(client, withdrawn, job_id=run["job_id"], kind="finding", run_id=run["run_id"], finding_index=0, withdraw=True)
    made = _build(container)
    assert first["verdict"] == "correct" and made.cases == []
    assert made.left_out == {"disputed": 1, "not_assessable": 1, "partially_correct": 1}


def test_mock_models_stay_out_by_default_and_personal_data_always(client, container) -> None:
    case_id, _ = _analyze(client)
    run = _runs(client, case_id)[A]
    _decide(client, case_id, run, "correct")
    out = _build(container, include_synthetic=False)
    assert out.cases == [] and out.left_out == {"synthetic": 1} and not out.synthetic
    assert _build(container).synthetic


def test_a_demo_case_read_by_a_real_model_is_still_synthetic(client, container, monkeypatch) -> None:
    import app.evaluation.decision_regression as regression

    case_id, _ = _analyze(client)
    _decide(client, case_id, _runs(client, case_id)[A], "correct")
    monkeypatch.setattr(regression, "source_label", lambda *a: "real")
    assert len(_build(container, include_synthetic=False).cases) == 1
    case = container.repo.get_case(case_id)
    case.demo_seed = True
    container.repo.save_case(case)
    out = _build(container, include_synthetic=False)
    assert out.cases == [] and out.left_out == {"synthetic": 1}
    assert _build(container).synthetic


def test_text_the_scanner_still_flags_is_left_out(client, container, monkeypatch) -> None:
    import app.evaluation.decision_regression as module

    case_id, _ = _analyze(client)
    _decide(client, case_id, _runs(client, case_id)[A], "correct")
    monkeypatch.setattr(module, "check_text", lambda text, rel: ["leak"])
    made = _build(container)
    assert made.cases == [] and made.left_out == {"personal_data_left": 1}


def test_one_patient_stays_in_one_split(client, container) -> None:
    ids = []
    for i in range(12):
        case_id, _ = _analyze(client)
        case = container.repo.get_case(case_id)
        case.patient_id = f"pat-{i // 3}"  # three studies each
        container.repo.save_case(case)
        _decide(client, case_id, _runs(client, case_id)[A], "correct")
        ids.append(case_id)
    split = {c.key: c.split for c in _build(container).cases}
    for p in range(4):
        assert len({split[case_key(cid)] for cid in ids[p * 3 : p * 3 + 3]}) == 1
    assert "pat-" not in _build(container).model_dump_json()


@pytest.mark.parametrize(("a", "b", "same"), [
    ({"finding_code": "X"}, {"finding_code": "X"}, True),
    ({"finding_code": "X"}, {"finding_code": "Y"}, False),
    ({"finding_code": None}, {"finding_code": None}, False),
    ({"finding_code": "X", "sides": ("left",)}, {"finding_code": "X", "sides": ("right",)}, False),
    ({"finding_code": "X", "sides": ("left",)}, {"finding_code": "X", "sides": ("left", "right")}, True),
    ({"finding_code": "X", "sides": ("left",)}, {"finding_code": "X"}, True),
    ({"finding_code": "X", "levels": ((20, 21),)}, {"finding_code": "X", "levels": ((21, 22),)}, False),  # next disc
    ({"finding_code": "X", "levels": ((20, 21),)}, {"finding_code": "X", "levels": ((19, 22),)}, True),
    ({"finding_code": "X", "levels": ((20, 21),)}, {"finding_code": "X", "levels": ((23, 24),)}, False),
])
def test_same_spot(a, b, same) -> None:
    assert same_spot(Spot(**a), Spot(**b)) is same


def _label(code, expected="present", basis="confirmed"):
    return RegressionLabel(finding_code=code, expected=expected, basis=basis, description="d")


def _set(*cases):
    return RegressionSet(name="s", synthetic=True, cases=[
        RegressionCase(key=k, split=sp, species="canine", modality="MR", region="brain", labels=labels)
        for k, sp, labels in cases
    ])


def _said(*codes, answered=True):
    return Prediction(answered=answered, spots=[Spot(finding_code=c) for c in codes])


def test_changes_are_counted_per_split_and_regression_is_marked() -> None:
    s = _set(
        ("a", "dev", [_label(MASS), _label(EDEMA, "absent", "rejected")]),
        ("b", "test", [_label(MASS), _label(DISC, basis="missed"), _label(None, basis="missed")]),
    )
    old = {"a": _said(MASS, EDEMA), "b": _said(MASS)}
    new = {"a": _said(MASS), "b": _said(DISC, CYST)}
    r = compare_versions(s, old, new)
    assert r["splits"]["dev"] == {"cases": 1, "points": 2, "both_met": 1, "both_failed": 0, "fixed": 1, "regressed": 0}
    assert r["splits"]["test"] == {"cases": 1, "points": 2, "both_met": 0, "both_failed": 0, "fixed": 1, "regressed": 1}
    assert r["regression"] is True and r["agreement"] == 0.25 and r["needs_code"] == 1
    assert r["unlabelled"] == {"baseline": 0, "candidate": 1}
    assert [(p["case"], p["change"]) for p in r["changes"]] == [("a", "fixed"), ("b", "regressed"), ("b", "fixed")]
    assert "GERİLEME" in render_markdown({**r, "baseline": "m@1", "candidate": "m@2"})
    same = compare_versions(s, old, old)
    assert same["regression"] is False and same["agreement"] == 1.0
    assert compare_versions(s, old, new) == r


def test_a_version_that_stops_answering_is_a_regression() -> None:
    s = _set(("a", "test", [_label(MASS)]), ("b", "test", [_label(MASS)]), ("c", "dev", [_label(MASS)]))
    old = {"a": _said(MASS), "b": _said(MASS), "c": _said(answered=False)}
    r = compare_versions(s, old, {"a": _said(MASS), "b": _said(answered=False), "c": _said(MASS)})
    assert r["coverage"] == {"baseline_failed": 1, "candidate_failed": 1, "compared": 1}
    assert r["total"]["points"] == 1 and r["regression"] is True
    text = render_markdown({**r, "baseline": "m@1", "candidate": "m@2"})
    assert "Gerileme görülmedi" not in text and "1 vakada yanıt veremedi" in text
    nothing = compare_versions(s, old, {})
    assert nothing["total"]["points"] == 0 and nothing["agreement"] is None and nothing["regression"] is False


def test_a_new_version_is_compared_on_the_same_cases(client, container) -> None:
    case_id, _ = _analyze(client)
    run = _runs(client, case_id)[A]
    _decide(client, case_id, run, "correct")
    _wrap(container, A, version="new", mutate=lambda out: (out.findings.clear(), setattr(out, "source_model_version", "new")))
    assert client.post(f"/api/v1/cases/{case_id}/analyze").status_code == 200
    reviews = container.repo.list_model_reviews()
    old = stored_predictions(reviews, A, run["model_version"])
    new = stored_predictions(reviews, A, "new")
    r = compare_versions(_build(container), old, new)
    assert r["total"]["regressed"] == 1 and r["regression"] is True


# ------------------------------------------------------------------ the command


@pytest.fixture
def script(container, tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location("decision_regression_script", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, "VRM_DIR", tmp_path / "vrm")
    monkeypatch.setattr(module, "_repo", lambda: container.repo)
    monkeypatch.setattr(module, "_container", lambda: container)
    monkeypatch.setenv("VETMIND_LOCAL_MODELS_ONLY", "")
    return module


def test_command_exports_compares_and_flags(client, container, script, tmp_path, capsys) -> None:
    case_id, _ = _analyze(client)
    run = _runs(client, case_id)[A]
    _decide(client, case_id, run, "correct")
    assert script.main(["export", "--name", "s"]) == 1  # mock decisions need --include-synthetic
    assert script.main(["export", "--name", "s", "--include-synthetic"]) == 0
    assert script.main(["export", "--name", "s", "--include-synthetic"]) == 2  # never overwrites by itself
    assert script.main(["export", "--name", "../s", "--include-synthetic"]) == 2
    set_file = tmp_path / "vrm" / "s.json"
    version = f"{A}@{run['model_version']}"
    before = container.repo.get_case(case_id).model_dump_json()
    args = ["compare", "--set", str(set_file), "--baseline", version]
    assert script.main([*args, "--candidate", A, "--run"]) == 0
    assert container.repo.get_case(case_id).model_dump_json() == before  # a run changes nothing in the app
    _wrap(container, A, exc=RuntimeError("failed on /data/Pax/slice.dcm"))
    assert script.main([*args, "--candidate", A, "--run"]) == 3
    assert "Pax" not in "".join(capsys.readouterr())
    assert script.main([*args, "--candidate", "nope", "--run"]) == 2
    assert script.main([*args, "--candidate", f"{A}@nope"]) == 2
    results = sorted((tmp_path / "vrm" / "runs").glob("reg-*.json"))
    assert len(results) == 2  # two runs in the same second do not overwrite each other
    assert case_id not in results[-1].read_text(encoding="utf-8")


@pytest.mark.parametrize("flag", [True, False])
def test_run_never_sends_a_case_to_an_outside_model(client, container, script, tmp_path, monkeypatch, capsys, flag) -> None:
    """Whatever the file claims: a set marked synthetic may still name real cases."""
    case_id, _ = _analyze(client)
    run = _runs(client, case_id)[A]
    _decide(client, case_id, run, "correct")
    script.main(["export", "--name", "s", "--include-synthetic"])
    path = tmp_path / "vrm" / "s.json"
    path.write_text(json.dumps({**json.loads(path.read_text()), "synthetic": flag}))
    monkeypatch.setenv("GEMINI_KEY", "test-key")
    outside = AppContainer(repo=container.repo, settings=Settings(
        storage_backend="memory", sqlite_path=tmp_path / "u", quarantine_root=tmp_path / "q",
        analyze_gate_path=tmp_path / "g", vlm_enabled=True,
        vlm_models_json=json.dumps(
            [{"id": "vlm-out", "provider": "gemini", "model": "gemini-2.5-flash", "api_key_env": "GEMINI_KEY"}]
        ),
    ))
    monkeypatch.setattr(script, "_container", lambda: outside)
    args = ["compare", "--set", str(path), "--baseline", f"{A}@{run['model_version']}", "--candidate", "vlm-out", "--run"]
    assert script.main(args) == 2
    assert "VETMIND_LOCAL_MODELS_ONLY" in capsys.readouterr().err
    assert not (tmp_path / "vrm" / "runs").exists()  # a refused model is not a worse model


def test_the_same_version_twice_gives_the_same_result(client, container, script, tmp_path, monkeypatch) -> None:
    class StoppedClock(datetime):
        @classmethod
        def now(cls, tz=None):  # noqa: ANN001, ANN206
            return cls(2026, 1, 1, tzinfo=tz)

    monkeypatch.setattr(script, "datetime", StoppedClock)  # two results at the same time are both kept
    for _ in range(4):
        case_id, _ = _analyze(client)
        runs = _runs(client, case_id)
        _decide(client, case_id, runs[A], "correct")
        _decide(client, case_id, runs[B], "incorrect")
    # The order the database returns must not matter.
    reviews = container.repo.list_model_reviews()
    turned = {c: (dict(reversed(r.items())), d[::-1]) for c, (r, d) in reversed(reviews.items())}
    sets = [build_regression_set(r, container.repo.get_case, name="s", include_synthetic=True) for r in (reviews, turned)]
    assert sets[0] == sets[1] and sets[0].digest() == sets[1].digest()
    script.main(["export", "--name", "s", "--include-synthetic"])
    version = f"{A}@{runs[A]['model_version']}"
    for extra in ([version], [version], [A, "--run"], [A, "--run"]):
        script.main(["compare", "--set", str(tmp_path / "vrm" / "s.json"), "--baseline", version, "--candidate", *extra])
    results = [json.loads(p.read_text()) for p in sorted((tmp_path / "vrm" / "runs").glob("reg-*.json"))]
    assert len(results) == 4 and all(r == results[0] for r in results)
    assert results[0]["agreement"] == 1.0 and results[0]["total"]["points"] > 0


def test_hand_edited_sets_are_checked() -> None:
    with pytest.raises(ValueError, match="ontology"):
        _label("Boncuk", basis="missed")
    assert _label("", basis="missed").finding_code is None
    with pytest.raises(ValueError, match="twice"):
        _set(("a", "dev", [_label(MASS)]), ("a", "test", [_label(MASS)]))


def test_cases_without_decisions_are_not_in_the_set(client, container) -> None:
    client.post("/api/v1/cases", json=make_payload().model_dump(mode="json"))
    _analyze(client)
    assert _build(container).cases == []


def test_latest_result_is_for_admins_and_empty_is_not_an_error(tmp_path, monkeypatch) -> None:
    import app.api.model_decisions as api
    from tests.test_phase5_security import _auth, _client, _token

    monkeypatch.setattr(api, "REGRESSION_RUNS_DIR", tmp_path / "runs")
    client = _client(tmp_path)
    url = "/api/v1/models/regression/latest"
    admin = _auth(_token(client, "admin@demo.local"))
    assert client.get(url).status_code in {401, 403}
    for who in ("vet@demo.local", "expert@demo.local"):
        assert client.get(url, headers=_auth(_token(client, who))).status_code == 403
    assert client.get(url, headers=admin).status_code == 204
    runs = tmp_path / "runs"
    runs.mkdir()
    result = {"baseline": "m@1", "candidate": "m@2", "note": "Boncuk",
              **compare_versions(_set(("a", "dev", [_label(MASS)])), {"a": _said(MASS)}, {"a": _said()})}
    for day in ("16", "17"):
        (runs / f"reg-202612{day}-100000.json").write_text(json.dumps({**result, "set": day}))
    got = client.get(url, headers=admin).json()
    assert (got["set"], got["file"], got["regression"]) == ("17", "reg-20261217-100000.json", True)
    assert "Boncuk" not in json.dumps(got)  # only known fields leave the file
    # A damaged newest file does not hide the older result.
    for i, bad in enumerate(('{"set": "x"', "[]", json.dumps({**result, "splits": {}}))):
        (runs / f"reg-2026121{8 + i % 2}-10000{i}.json").write_text(bad)
    assert client.get(url, headers=admin).json()["set"] == "17"
    for day in ("16", "17"):
        (runs / f"reg-202612{day}-100000.json").unlink()
    assert client.get(url, headers=admin).status_code == 500  # not "nothing compared yet"
